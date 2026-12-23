from __future__ import annotations

import hashlib
import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

from .langs import lang_name

VIDEO_EXTS = {
    ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".flv", ".wmv", ".mpg", ".mpeg", ".mpe", ".m2v", ".m1v",
    ".ts", ".mts", ".m2ts", ".tp", ".trp", ".vob", ".3gp", ".3g2", ".ogv", ".rm", ".rmvb", ".asf", ".divx",
    ".dv", ".mxf", ".ogm", ".qt", ".f4v", ".vro", ".amv", ".mks", ".web",
}
SUBTITLE_EXTS = {".srt", ".vtt", ".ass", ".ssa", ".sub", ".smi"}
SUBTITLE_DIRS = {"subs", "subtitles", "sub", "captions"}
SEP_CHARS = "._-([ {"
EPISODE_RE = re.compile(r"\b[Ss](\d{1,3})\s*[ ._-]*[Ee](\d{1,4})\b|\b(\d{1,2})x(\d{1,4})\b")
YEAR_RE = re.compile(r"(?<!\d)((?:19|20)\d{2})(?!\d)")
EXTRA_TOKENS = {"sdh", "forced", "foreign", "foreignonly", "commentary", "cc", "hi", "hearing", "signs", "songs", "complete", "forced/foreign"}


def video_id(path: Path) -> str:
    return hashlib.sha1(os.path.normcase(str(path)).encode("utf-8", "replace")).hexdigest()[:16]


def natural_key(text: str) -> list[Any]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text.lower())]


def clean_name(name: str) -> str:
    return name.encode("utf-8", "replace").decode("utf-8")


def parse_title(stem: str) -> tuple[str, str | None, int | None]:
    episode = None
    year = None
    cut = len(stem)
    match = EPISODE_RE.search(stem)
    if match:
        if match.group(1) is not None:
            episode = f"S{int(match.group(1)):02d}E{int(match.group(2)):02d}"
        else:
            episode = f"S{int(match.group(3)):02d}E{int(match.group(4)):02d}"
        cut = min(cut, match.start())
    match = YEAR_RE.search(stem)
    if match and match.start() > 0:
        value = int(match.group(1))
        if value <= time.localtime().tm_year + 1:
            year = value
            if match.start() >= 3:
                cut = min(cut, match.start())
    title = stem[:cut] if cut >= 2 else stem
    title = re.sub(r"[\._]+", " ", title)
    title = re.sub(r"\s*[\[\(]\s*[\]\)]", "", title)
    title = re.sub(r"\s+", " ", title).strip(" -_([{{")
    return title or stem, episode, year


def parse_sub_tag(tag: str) -> tuple[str | None, str]:
    tokens = [t for t in re.split(r"[\._\-\(\)\[\]\s]+", tag.strip()) if t]
    lang = None
    extras: list[str] = []
    for token in tokens:
        name = lang_name(token)
        if name and lang is None:
            lang = name
        elif token.lower() in EXTRA_TOKENS:
            extras.append(token.upper() if token.lower() in {"sdh", "cc", "hi"} else token.capitalize())
        elif token.lower() in {"sub", "subs", "subtitle", "subtitles"}:
            continue
        elif not name:
            extras.append(token)
    return lang, " ".join(extras)


@dataclass
class Video:
    id: str
    path: Path
    root: Path
    rel_dir: str
    title: str
    episode: str | None
    year: int | None
    ext: str
    size: int
    mtime: float

    @property
    def name(self) -> str:
        return self.path.name

    def sort_key(self) -> list[Any]:
        return [*natural_key(self.rel_dir), *natural_key(self.name)]

    def folder_key(self) -> tuple[str, str]:
        return (str(self.root), self.rel_dir)


def iter_dirs(root: Path, recursive: bool) -> Iterator[tuple[Path, list[str]]]:
    try:
        if recursive:
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                yield Path(dirpath), [n for n in filenames if not n.startswith(".")]
        else:
            yield root, [n for n in os.listdir(root) if not n.startswith(".")]
    except OSError:
        return


def make_video(path: Path, root: Path) -> Video | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    if not path.is_file():
        return None
    stem = path.stem
    title, episode, year = parse_title(stem)
    try:
        rel_dir = str(path.parent.relative_to(root))
    except ValueError:
        rel_dir = "."
    return Video(
        id=video_id(path),
        path=path,
        root=root,
        rel_dir="" if rel_dir == "." else rel_dir,
        title=title,
        episode=episode,
        year=year,
        ext=path.suffix.lower().lstrip("."),
        size=stat.st_size,
        mtime=stat.st_mtime,
    )


def sidecar_matches(video: Video, candidates: list[Path]) -> list[tuple[Path, str]]:
    stem = video.path.stem.lower()
    matches = []
    for path in candidates:
        base = path.stem.lower()
        if base == stem:
            matches.append((path, ""))
        elif base.startswith(stem) and len(base) > len(stem) and base[len(stem)] in SEP_CHARS:
            matches.append((path, base[len(stem):]))
    matches.sort(key=lambda item: (item[1] != "", natural_key(item[0].name)))
    return matches


class Library:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.videos: dict[str, Video] = {}
        self.sidecars: dict[str, list[tuple[Path, str]]] = {}
        self.scanned_at: float | None = None
        self.error: str | None = None

    def rescan(self, folders: list[dict[str, Any]]) -> dict[str, int]:
        found: dict[str, Video] = {}
        sidecars: dict[str, list[tuple[Path, str]]] = {}
        sub_files: dict[str, dict[str, Path]] = {}
        for folder in folders:
            root = folder.get("path")
            if not root:
                continue
            root_path = Path(root)
            try:
                if not root_path.is_dir():
                    continue
                root_path = root_path.resolve()
            except OSError:
                continue
            for dirpath, names in iter_dirs(root_path, bool(folder.get("recursive", True))):
                for name in names:
                    ext = os.path.splitext(name)[1].lower()
                    path = dirpath / name
                    if ext in VIDEO_EXTS:
                        video = make_video(path, root_path)
                        if video:
                            found[video.id] = video
                    elif ext in SUBTITLE_EXTS:
                        bucket = sub_files.setdefault(dirpath.as_posix().lower(), {})
                        bucket[os.path.normcase(str(path))] = path
        for video in found.values():
            parent = video.path.parent
            keys = [parent.as_posix().lower()]
            keys += [(parent / d).as_posix().lower() for d in SUBTITLE_DIRS]
            keys.append((parent / video.path.stem).as_posix().lower())
            candidates: list[Path] = []
            for key in keys:
                candidates.extend(sub_files.get(key, {}).values())
            sidecars[video.id] = sidecar_matches(video, candidates)
        with self.lock:
            previous = set(self.videos)
            current = set(found)
            added = len(current - previous)
            removed = len(previous - current) if previous else 0
            self.videos = found
            self.sidecars = sidecars
            self.scanned_at = time.time()
            return {"count": len(found), "added": added, "removed": removed}

    def get(self, video_id: str) -> Video | None:
        with self.lock:
            return self.videos.get(video_id)

    def all(self) -> list[Video]:
        with self.lock:
            videos = list(self.videos.values())
        videos.sort(key=lambda v: v.sort_key())
        return videos

    def sidecar_list(self, video_id: str) -> list[tuple[Path, str]]:
        with self.lock:
            return list(self.sidecars.get(video_id, []))

    def siblings(self, video: Video) -> tuple[Video | None, Video | None]:
        if not video.path.exists():
            return None, None
        folder = [v for v in self.all() if v.folder_key() == video.folder_key()]
        index = next((i for i, v in enumerate(folder) if v.id == video.id), -1)
        if index < 0:
            return None, None
        prev_video = folder[index - 1] if index > 0 else None
        next_video = folder[index + 1] if index + 1 < len(folder) else None
        return prev_video, next_video

    def folder_videos(self, video: Video) -> list[Video]:
        return [v for v in self.all() if v.folder_key() == video.folder_key()]
