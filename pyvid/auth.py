from __future__ import annotations

import base64
import json
import os
import secrets
from dataclasses import dataclass

from starlette.types import ASGIApp, Receive, Scope, Send

from .env import ConfigError, env_str

REALM = "pyvid"


@dataclass(frozen=True)
class Auth:
    username: str
    password: str

    @classmethod
    def from_env(cls) -> Auth | None:
        username = env_str("PYVID_USERNAME")
        password = os.environ.get("PYVID_PASSWORD") or ""
        if not username and not password:
            return None
        if not username or not password:
            raise ConfigError("PYVID_USERNAME and PYVID_PASSWORD must be set together to enable basic auth")
        if ":" in username:
            raise ConfigError("PYVID_USERNAME cannot contain a colon")
        return cls(username, password)

    def matches(self, username: str, password: str) -> bool:
        user_ok = secrets.compare_digest(self.username.encode(), username.encode())
        pass_ok = secrets.compare_digest(self.password.encode(), password.encode())
        return user_ok and pass_ok


def parse_basic(header: str) -> tuple[str, str] | None:
    scheme, _, encoded = header.partition(" ")
    if scheme.lower() != "basic":
        return None
    try:
        decoded = base64.b64decode(encoded.strip(), validate=True).decode("utf-8")
    except ValueError:
        return None
    username, sep, password = decoded.partition(":")
    return (username, password) if sep else None


class BasicAuthMiddleware:
    def __init__(self, app: ASGIApp, auth: Auth):
        self.app = app
        self.auth = auth

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or self.authorized(scope):
            await self.app(scope, receive, send)
            return
        body = json.dumps({"detail": "Not authenticated"}).encode()
        await send({
            "type": "http.response.start",
            "status": 401,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"www-authenticate", f'Basic realm="{REALM}", charset="UTF-8"'.encode()),
                (b"cache-control", b"no-store"),
            ],
        })
        await send({"type": "http.response.body", "body": body})

    def authorized(self, scope: Scope) -> bool:
        header = next((value.decode("latin-1") for key, value in scope.get("headers", []) if key == b"authorization"), "")
        credentials = parse_basic(header)
        return credentials is not None and self.auth.matches(*credentials)
