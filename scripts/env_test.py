from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from pyvid.auth import Auth, parse_basic
from pyvid.cli import lan_ip, resolve
from pyvid.cli import main as cli_main
from pyvid.env import ConfigError, EnvSettings

ROOT = Path(__file__).resolve().parent.parent
KNOWN_KEYS = {"PYVID_HOST", "PYVID_PORT", "PYVID_FOLDERS", "PYVID_USERNAME", "PYVID_PASSWORD", "PYVID_CACHE_DIR", "PYVID_LOG_LEVEL", "PYVID_NO_BROWSER", "PYVID_NO_RECURSIVE", "PYVID_FFMPEG"}
PROTECTED = ("/", "/api/health", "/api/library", "/api/system", "/static/style.css", "/static/hls.min.js", "/api/videos/abc/file", "/stream/x/master.m3u8", "/nothing/here")
failures: list[str] = []


def check(condition: bool, message: str) -> None:
    print(("  ok   " if condition else "  FAIL ") + message)
    if not condition:
        failures.append(message)


def settings_with(variables: dict[str, str]) -> EnvSettings:
    with patch.dict(os.environ, variables, clear=True):
        return EnvSettings.load()


def auth_with(variables: dict[str, str]) -> Auth | None:
    with patch.dict(os.environ, variables, clear=True):
        return Auth.from_env()


def error_from(call, variables: dict[str, str]) -> str | None:
    with patch.dict(os.environ, variables, clear=True):
        try:
            call()
        except ConfigError as exc:
            return str(exc)
    return None


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def basic(user: str, password: str) -> str:
    return "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()


def http(base: str, path: str, auth: str | None = None, method: str = "GET") -> tuple[int, dict, bytes]:
    req = urllib.request.Request(base + path, method=method)
    if auth:
        req.add_header("Authorization", auth)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()
    except (urllib.error.URLError, ConnectionError, socket.timeout, TimeoutError):
        return 0, {}, b""


class Server:
    def __init__(self, cwd: Path, env: dict[str, str] | None = None):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("PYVID_")}
        self.proc = subprocess.Popen(
            [sys.executable, "-c", "import sys; from pyvid.cli import main; sys.exit(main())"],
            cwd=cwd,
            env={**clean, **(env or {})},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def wait_ready(self, base: str) -> bool:
        deadline = time.time() + 30
        while time.time() < deadline:
            if self.proc.poll() is not None:
                return False
            if http(base, "/api/health")[0] in (200, 401):
                return True
            time.sleep(0.2)
        return False

    def stop(self) -> str:
        if self.proc.poll() is None:
            self.proc.terminate()
        try:
            out, _ = self.proc.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            out, _ = self.proc.communicate()
        return out


def unit_checks() -> None:
    print("[env parsing]")
    s = settings_with({})
    check(s.host == "127.0.0.1" and s.port == 8000 and s.folders == () and s.cache_dir is None and not s.no_browser and not s.no_recursive, "defaults when nothing is set")
    sep = os.pathsep
    s = settings_with({"PYVID_HOST": "0.0.0.0", "PYVID_PORT": " 9123 ", "PYVID_FOLDERS": f"/a/b{sep} /c/d {sep}{sep}", "PYVID_CACHE_DIR": "~/cache", "PYVID_NO_BROWSER": "YES", "PYVID_NO_RECURSIVE": "0", "PYVID_LOG_LEVEL": "info"})
    check(s.host == "0.0.0.0" and s.port == 9123, "host and port parsed with whitespace trimmed")
    check(s.folders == ("/a/b", "/c/d"), f"folders split on {sep!r} and blanks dropped: {s.folders}")
    check(s.cache_dir == Path("~/cache").expanduser() and s.log_level == "info", "cache dir expanded, log level read")
    check(s.no_browser is True and s.no_recursive is False, "boolean parsing (YES / 0)")
    err = error_from(EnvSettings.load, {"PYVID_PORT": "abc"})
    check(err is not None and "PYVID_PORT" in err and "whole number" in err, f"non-numeric port rejected: {err}")
    err = error_from(EnvSettings.load, {"PYVID_PORT": "70000"})
    check(err is not None and "between 1 and 65535" in err, f"out-of-range port rejected: {err}")
    err = error_from(EnvSettings.load, {"PYVID_NO_BROWSER": "maybe"})
    check(err is not None and "PYVID_NO_BROWSER" in err, f"bad boolean rejected: {err}")

    print("\n[auth config]")
    check(auth_with({}) is None, "no auth when both are empty")
    a = auth_with({"PYVID_USERNAME": "me", "PYVID_PASSWORD": "s3cret"})
    check(a is not None and a.matches("me", "s3cret") and not a.matches("me", "wrong") and not a.matches("you", "s3cret"), "credentials verified, wrong ones rejected")
    err = error_from(Auth.from_env, {"PYVID_USERNAME": "me"})
    check(err is not None and "together" in err, f"username without password rejected: {err}")
    check(error_from(Auth.from_env, {"PYVID_PASSWORD": "x"}) is not None, "password without username rejected")
    err = error_from(Auth.from_env, {"PYVID_USERNAME": "a:b", "PYVID_PASSWORD": "x"})
    check(err is not None and "colon" in err, f"colon in username rejected: {err}")
    check(parse_basic("Basic " + base64.b64encode(b"me:s3:cret").decode()) == ("me", "s3:cret"), "password may contain colons")
    no_colon = "Basic " + base64.b64encode(b"nocolon").decode()
    check(parse_basic("Basic !!!") is None and parse_basic("Bearer abc") is None and parse_basic("") is None and parse_basic(no_colon) is None, "malformed authorization headers rejected")

    print("\n[precedence]")
    with tempfile.TemporaryDirectory() as tmp:
        env_file = Path(tmp) / ".env"
        env_file.write_text("PYVID_PORT=9100\nPYVID_HOST=localhost\nPYVID_FOLDERS=/from/env\nPYVID_NO_BROWSER=true\n")
        def run(argv: list[str], environment: dict[str, str] | None = None):
            with patch.dict(os.environ, environment or {}, clear=True):
                return resolve(argv)

        args, folders, auth = run(["--env-file", str(env_file)])
        check(args.port == 9100 and args.host == "localhost" and folders == ["/from/env"] and args.browser is False and auth is None, "values come from the env file")
        args, folders, _ = run(["--env-file", str(env_file), "--port", "9200", "--browser", "/from/cli"])
        check(args.port == 9200 and args.browser is True and args.folder == ["/from/cli"], "flags override the env file")
        args, folders, _ = run(["--env-file", str(env_file), "--port", "9200"])
        check(args.port == 9200 and folders == ["/from/env"], "env folders still apply when unrelated flags are given")
        args, _, _ = run(["--env-file", str(env_file)], {"PYVID_PORT": "9300"})
        check(args.port == 9300, "process environment overrides the env file")
        args, folders, _ = run(["--env-file", str(Path(tmp) / "missing.env")])
        check(args.port == 8000 and folders == [], "missing env file falls back to defaults")

    print("\n[startup errors]")
    with patch.dict(os.environ, {"PYVID_PORT": "abc"}, clear=True):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = cli_main(["--env-file", "/nonexistent/.env"])
    check(code == 2 and "Configuration error: PYVID_PORT" in err.getvalue(), f"bad port exits 2 with a clear message: {err.getvalue().strip()!r}")
    with tempfile.TemporaryDirectory() as tmp:
        env_file = Path(tmp) / ".env"
        env_file.write_text(f"PYVID_CACHE_DIR={tmp}/cache\nPYVID_NO_BROWSER=true\nPYVID_FOLDERS={tmp}/missing\n")
        with patch.dict(os.environ, {}, clear=True):
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = cli_main(["--env-file", str(env_file)])
    check(code == 2 and "Not a folder" in err.getvalue(), f"missing env folder exits 2: {err.getvalue().strip()!r}")

    print("\n[.env.example]")
    keys = set(re.findall(r"^\s*#?\s*(PYVID_[A-Z_]+)\s*=", (ROOT / ".env.example").read_text(), re.M))
    check(keys == KNOWN_KEYS, f".env.example documents exactly the settings pyvid reads: extra {sorted(keys - KNOWN_KEYS)} missing {sorted(KNOWN_KEYS - keys)}")


def server_with_auth() -> None:
    print("\n[server configured by .env, basic auth]")
    with tempfile.TemporaryDirectory(prefix="pyvid-env-test-") as tmp_name:
        tmp = Path(tmp_name)
        shows, films = tmp / "shows", tmp / "films"
        for folder in (shows, films):
            folder.mkdir()
        port = free_port()
        (tmp / ".env").write_text(
            f"PYVID_PORT={port}\n"
            "PYVID_USERNAME=tester\n"
            "PYVID_PASSWORD='s3cret: pass'\n"
            f"PYVID_FOLDERS={shows}{os.pathsep}{films}\n"
            f"PYVID_CACHE_DIR={tmp}/cache\n"
            "PYVID_NO_BROWSER=true\n"
        )
        base = f"http://127.0.0.1:{port}"
        server = Server(tmp)
        try:
            check(server.wait_ready(base), f"listening on port {port} taken from .env")
            for path in PROTECTED:
                code, headers, _body = http(base, path)
                check(code == 401 and headers.get("www-authenticate", "").startswith('Basic realm="pyvid"'), f"401 without credentials: {path}")
            code, headers, body = http(base, "/api/health")
            check("no-store" in headers.get("cache-control", "") and json.loads(body) == {"detail": "Not authenticated"}, "401 is JSON with Cache-Control: no-store")
            check(http(base, "/api/health", basic("tester", "wrong"))[0] == 401, "wrong password rejected")
            check(http(base, "/api/health", basic("nobody", "s3cret: pass"))[0] == 401, "wrong username rejected")
            check(http(base, "/api/health", "Bearer abc")[0] == 401 and http(base, "/api/health", "Basic not-base64!")[0] == 401, "malformed credentials rejected")
            good = basic("tester", "s3cret: pass")
            code, _h, body = http(base, "/", good)
            check(code == 200 and b"<html" in body.lower(), "index served with credentials")
            code, _h, body = http(base, "/static/style.css", good)
            check(code == 200 and len(body) > 100, "static files served with credentials")
            code, _h, body = http(base, "/api/system", good)
            system = json.loads(body)
            check(code == 200 and [f["path"] for f in system["folders"]] == [str(shows), str(films)], "folders from .env registered in order")
            check(all(f["recursive"] for f in system["folders"]), "env folders scanned recursively by default")
            check(system["cache_dir"] == str(tmp / "cache"), "cache dir from .env")
            check(http(base, "/static/style.css", good, method="HEAD")[0] == 200, "HEAD allowed with credentials")
            check(http(base, "/api/health", good, method="POST")[0] == 405, "routing still works behind auth (405 for bad method)")
        finally:
            out = server.stop()
        check(f"Open {base}" in out, "banner shows the URL with the env port")
        check('Sign in as "tester"' in out, "banner names the username")
        check("s3cret" not in out, "banner never prints the password")
        check("Warning" not in out, "no unprotected warning when auth is on")


def server_public_without_auth() -> None:
    print("\n[0.0.0.0 without auth, process env overrides .env]")
    with tempfile.TemporaryDirectory(prefix="pyvid-env-test-") as tmp_name:
        tmp = Path(tmp_name)
        file_port, env_port = free_port(), free_port()
        (tmp / ".env").write_text(f"PYVID_PORT={file_port}\nPYVID_HOST=0.0.0.0\nPYVID_CACHE_DIR={tmp}/cache\nPYVID_NO_BROWSER=true\n")
        base = f"http://127.0.0.1:{env_port}"
        server = Server(tmp, {"PYVID_PORT": str(env_port)})
        try:
            check(server.wait_ready(base), f"process env wins: listening on {env_port}, not {file_port}")
            check(http(base, "/api/health")[0] == 200, "no credentials required when auth is unset")
            check(http(f"http://127.0.0.1:{file_port}", "/api/health")[0] == 0, "nothing listens on the port from .env")
            listing = subprocess.run(["ss", "-ltn"], capture_output=True, text=True).stdout
            check(f"0.0.0.0:{env_port} " in listing, f"socket bound to 0.0.0.0:{env_port}")
        finally:
            out = server.stop()
        check("Warning: no basic auth" in out, "warns when exposed without auth")
        ip = lan_ip()
        if ip:
            check(f"On your network: http://{ip}:{env_port}" in out, f"banner lists the LAN address ({ip})")


def git_checks() -> None:
    print("\n[git]")
    def ignored(name: str) -> bool:
        return subprocess.run(["git", "check-ignore", "-q", name], cwd=ROOT).returncode == 0
    check(ignored(".env"), ".env is git-ignored")
    check(ignored(".env.local"), ".env.local is git-ignored")
    check(not ignored(".env.example"), ".env.example is not ignored")
    check((ROOT / ".env.example").is_file(), ".env.example exists")


def main() -> int:
    unit_checks()
    server_with_auth()
    server_public_without_auth()
    git_checks()
    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILURES'}")
    for item in failures:
        print("  - " + item)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
