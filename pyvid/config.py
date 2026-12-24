from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

APP_NAME = "pyvid"

DEFAULT_SETTINGS: dict[str, Any] = {
    "autoplay_next": True,
    "resume": True,
    "quality": "original",
    "prefer_hw": True,
    "subtitle_langs": ["en"],
    "subtitle_size": "normal",
    "subtitle_render": "custom",
    "sidebar": False,
}


def default_cache_dir() -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        return base / APP_NAME
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / APP_NAME
    return Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache")) / APP_NAME


class JsonFile:
    def __init__(self, path: Path, defaults: dict[str, Any] | None = None):
        self.path = path
        self.defaults = dict(defaults or {})
        self.lock = threading.RLock()
        self.data: dict[str, Any] = dict(self.defaults)
        self.load()

    def load(self) -> None:
        with self.lock:
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raw = {}
            if not isinstance(raw, dict):
                raw = {}
            merged = dict(self.defaults)
            merged.update(raw)
            self.data = merged

    def save(self) -> None:
        with self.lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(self.path.name + ".tmp")
            tmp.write_text(json.dumps(self.data, indent=2, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.path)

    def get(self, key: str, default: Any = None) -> Any:
        with self.lock:
            return self.data.get(key, default)

    def all(self) -> dict[str, Any]:
        with self.lock:
            return dict(self.data)

    def update(self, values: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            for key, value in values.items():
                if key in self.defaults:
                    self.data[key] = value
            self.save()
            return dict(self.data)

    def put(self, key: str, value: Any) -> None:
        with self.lock:
            self.data[key] = value
            self.save()

    def pop(self, key: str) -> Any:
        with self.lock:
            value = self.data.pop(key, None)
            self.save()
            return value


class KeyedLocks:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.locks: dict[str, threading.Lock] = {}

    def get(self, key: str) -> threading.Lock:
        with self.lock:
            lock = self.locks.get(key)
            if lock is None:
                lock = threading.Lock()
                self.locks[key] = lock
                if len(self.locks) > 4096:
                    self.locks.clear()
                    self.locks[key] = lock
            return lock


class Context:
    def __init__(self, cache_dir: Path | None = None):
        self.cache_dir = Path(cache_dir) if cache_dir else default_cache_dir()
        self.dirs: dict[str, Path] = {}
        for name in ("probe", "thumbs", "storyboards", "subtitles", "streams"):
            path = self.cache_dir / name
            path.mkdir(parents=True, exist_ok=True)
            self.dirs[name] = path
        self.settings = JsonFile(self.cache_dir / "settings.json", DEFAULT_SETTINGS)
        self.library = JsonFile(self.cache_dir / "library.json", {"folders": []})
        self.positions = JsonFile(self.cache_dir / "positions.json")
        self.hardware = JsonFile(self.cache_dir / "hardware.json", {"encoder": None, "ffmpeg_version": None})
        self.locks = KeyedLocks()
        self.ffmpeg: str | None = None
        self.ffmpeg_version: str | None = None
        self.hw_encoder: str | None = None

    def folders(self) -> list[dict[str, Any]]:
        folders = self.library.get("folders", [])
        return [dict(f) for f in folders if isinstance(f, dict) and f.get("path")]

    def set_folders(self, folders: list[dict[str, Any]]) -> None:
        self.library.put("folders", folders)

    def progress(self, video_id: str) -> dict[str, Any] | None:
        value = self.positions.get(video_id)
        return dict(value) if isinstance(value, dict) else None

    def set_progress(self, video_id: str, position: float, duration: float | None) -> None:
        self.positions.put(video_id, {"t": round(position, 3), "d": duration, "updated": int(time.time())})

    def clear_progress(self, video_id: str) -> None:
        self.positions.pop(video_id)
