from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ENV_FILE = ".env"
TRUTHY = {"1", "true", "yes", "on"}
FALSY = {"", "0", "false", "no", "off"}


class ConfigError(ValueError):
    pass


def load_env_file(path: Path) -> bool:
    path = path.expanduser()
    if not path.is_file():
        return False
    return load_dotenv(path, override=False)


def env_str(name: str, default: str = "") -> str:
    value = os.environ.get(name)
    if value is None or not value.strip():
        return default
    return value.strip()


def env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    value = raw.strip().lower()
    if value in TRUTHY:
        return True
    if value in FALSY:
        return False
    raise ConfigError(f"{name} must be true or false, got {raw!r}")


def env_int(name: str, default: int, low: int, high: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        raise ConfigError(f"{name} must be a whole number, got {raw!r}") from None
    if not low <= value <= high:
        raise ConfigError(f"{name} must be between {low} and {high}, got {value}")
    return value


def env_paths(name: str) -> tuple[str, ...]:
    raw = os.environ.get(name, "")
    return tuple(item.strip() for item in raw.split(os.pathsep) if item.strip())


@dataclass(frozen=True)
class EnvSettings:
    host: str
    port: int
    folders: tuple[str, ...]
    cache_dir: Path | None
    log_level: str
    no_browser: bool
    no_recursive: bool

    @classmethod
    def load(cls) -> EnvSettings:
        cache = env_str("PYVID_CACHE_DIR")
        return cls(
            host=env_str("PYVID_HOST", "127.0.0.1"),
            port=env_int("PYVID_PORT", 8000, 1, 65535),
            folders=env_paths("PYVID_FOLDERS"),
            cache_dir=Path(cache).expanduser() if cache else None,
            log_level=env_str("PYVID_LOG_LEVEL", "warning"),
            no_browser=env_bool("PYVID_NO_BROWSER", False),
            no_recursive=env_bool("PYVID_NO_RECURSIVE", False),
        )
