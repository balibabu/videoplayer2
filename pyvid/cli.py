from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn

from . import __version__
from .app import create_app
from .auth import Auth
from .config import Context
from .env import ENV_FILE, ConfigError, EnvSettings, load_env_file

PUBLIC_HOSTS = ("0.0.0.0", "::", "")


def port_open(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


def find_port(host: str, start: int, attempts: int = 30) -> int:
    check_host = "127.0.0.1" if host in PUBLIC_HOSTS else host
    for offset in range(attempts):
        port = start + offset
        if not port_open(check_host, port):
            return port
    return start


def lan_ip() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(0.5)
            sock.connect(("10.255.255.255", 1))
            return sock.getsockname()[0]
    except OSError:
        return None


def wait_and_open(url: str, timeout: float = 20.0) -> None:
    parts = urlsplit(url)
    deadline = time.time() + timeout
    while time.time() < deadline:
        if port_open(parts.hostname or "127.0.0.1", parts.port or 80):
            time.sleep(0.3)
            webbrowser.open(url)
            return
        time.sleep(0.2)


def build_parser(env: EnvSettings) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="pyvid", description="Local video library that plays in your browser.")
    parser.add_argument("folder", nargs="*", help="folders to add to the library (scanned recursively); defaults to PYVID_FOLDERS from the env file")
    parser.add_argument("--env-file", type=Path, default=Path(ENV_FILE), help="settings file to load, see .env.example (default: .env in the current directory)")
    parser.add_argument("--host", default=env.host, help="bind address (use 0.0.0.0 to share on your LAN)")
    parser.add_argument("--port", type=int, default=env.port, help="preferred port; the next free one is used if busy")
    parser.add_argument("--browser", action=argparse.BooleanOptionalAction, default=not env.no_browser, help="open the browser automatically")
    parser.add_argument("--recursive", action=argparse.BooleanOptionalAction, default=not env.no_recursive, help="scan folders added at startup recursively")
    parser.add_argument("--cache-dir", type=Path, default=env.cache_dir, help="where thumbnails, subtitles and settings are cached")
    parser.add_argument("--log-level", default=env.log_level, help="uvicorn log level")
    parser.add_argument("--version", action="version", version=f"pyvid {__version__}")
    return parser


def resolve(argv: list[str] | None) -> tuple[argparse.Namespace, list[str], Auth | None]:
    pre = argparse.ArgumentParser(prog="pyvid", add_help=False)
    pre.add_argument("--env-file", type=Path, default=Path(ENV_FILE))
    known, _ = pre.parse_known_args(argv)
    load_env_file(known.env_file)
    env = EnvSettings.load()
    args = build_parser(env).parse_args(argv)
    return args, list(env.folders), Auth.from_env()


def add_folders(ctx: Context, paths: list[str], recursive: bool) -> str | None:
    folders = ctx.folders()
    for raw in paths:
        path = Path(raw).expanduser()
        if not path.is_dir():
            return f"Not a folder: {raw}"
        resolved = str(path.resolve())
        if not any(f["path"] == resolved for f in folders):
            folders.append({"path": resolved, "recursive": recursive})
    ctx.set_folders(folders)
    return None


def main(argv: list[str] | None = None) -> int:
    try:
        args, env_folders, auth = resolve(argv)
    except ConfigError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        return 2
    ctx = Context(args.cache_dir)
    problem = add_folders(ctx, args.folder or env_folders, args.recursive)
    if problem:
        print(problem, file=sys.stderr)
        return 2
    app = create_app(ctx, auth)
    port = find_port(args.host, args.port)
    display_host = "127.0.0.1" if args.host in PUBLIC_HOSTS else args.host
    url = f"http://{display_host}:{port}"
    public = args.host in PUBLIC_HOSTS
    print(f"\n  pyvid {__version__}\n\n  Open {url}  (Ctrl+C to stop)\n", flush=True)
    if public:
        ip = lan_ip()
        if ip:
            print(f"  On your network: http://{ip}:{port}\n", flush=True)
    if auth:
        print(f'  Sign in as "{auth.username}" when the browser asks for a password\n', flush=True)
    elif public:
        print(f"  Warning: no basic auth configured (PYVID_USERNAME / PYVID_PASSWORD in {args.env_file}); anyone on your network can open this\n", flush=True)
    if args.browser:
        threading.Thread(target=wait_and_open, args=(url,), daemon=True).start()
    uvicorn.run(app, host=args.host, port=port, log_level=args.log_level)
    return 0
