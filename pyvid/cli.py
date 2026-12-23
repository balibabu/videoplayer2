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
from .config import Context


def port_open(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


def find_port(host: str, start: int, attempts: int = 30) -> int:
    check_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    for offset in range(attempts):
        port = start + offset
        if not port_open(check_host, port):
            return port
    return start


def lan_ip() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="pyvid", description="Local video library that plays in your browser.")
    parser.add_argument("folder", nargs="*", help="folders to add to the library (scanned recursively)")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (use 0.0.0.0 to share on your LAN)")
    parser.add_argument("--port", type=int, default=8000, help="preferred port; the next free one is used if busy")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser automatically")
    parser.add_argument("--no-recursive", action="store_true", help="only scan the top level of added folders")
    parser.add_argument("--cache-dir", type=Path, help="where thumbnails, subtitles and settings are cached")
    parser.add_argument("--log-level", default="warning", help="uvicorn log level")
    parser.add_argument("--version", action="version", version=f"pyvid {__version__}")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    ctx = Context(args.cache_dir)
    folders = ctx.folders()
    for raw in args.folder:
        path = Path(raw).expanduser()
        if not path.is_dir():
            print(f"Not a folder: {raw}", file=sys.stderr)
            return 2
        resolved = str(path.resolve())
        if not any(f["path"] == resolved for f in folders):
            folders.append({"path": resolved, "recursive": not args.no_recursive})
    ctx.set_folders(folders)
    app = create_app(ctx)
    port = find_port(args.host, args.port)
    display_host = "127.0.0.1" if args.host in ("0.0.0.0", "::", "") else args.host
    url = f"http://{display_host}:{port}"
    print(f"\n  pyvid {__version__}\n\n  Open {url}  (Ctrl+C to stop)\n", flush=True)
    if args.host in ("0.0.0.0", "::"):
        ip = lan_ip()
        if ip:
            print(f"  On your network: http://{ip}:{port}\n", flush=True)
    if not args.no_browser:
        threading.Thread(target=wait_and_open, args=(url,), daemon=True).start()
    uvicorn.run(app, host=args.host, port=port, log_level=args.log_level)
    return 0
