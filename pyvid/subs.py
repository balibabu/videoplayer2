from __future__ import annotations

import hashlib
import json
import re
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any

from . import ffmpeg as ff
from .config import Context
from .langs import flag_emoji, lang_code, lang_name
from .scan import Video, natural_key, parse_sub_tag

TIME_RE = re.compile(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(?:[^\n]*)")
TAG_RE = re.compile(r"\{\\[^}]*\}|</?font[^>]*>|</?(?:strike|p|div|br)\s*/?>", re.I)
UPLOAD_INDEX = "uploaded.json"


def decode_text(raw: bytes) -> str:
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def _stamp(hours: str, minutes: str, seconds: str, millis: str) -> str:
    return f"{int(hours):02d}:{int(minutes):02d}:{int(seconds):02d}.{int(millis.ljust(3, '0')):03d}"


def srt_to_vtt(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    cues: list[str] = []
    for block in re.split(r"\n[ \t]*\n", text):
        lines = [line for line in block.split("\n") if line.strip()]
        if not lines:
            continue
        if TIME_RE.search(lines[0]) is None:
            if len(lines) < 2:
                continue
            lines = lines[1:]
        match = TIME_RE.search(lines[0])
        if not match:
            continue
        start = _stamp(*match.group(1, 2, 3, 4))
        end = _stamp(*match.group(5, 6, 7, 8))
        body = [TAG_RE.sub("", line).strip() for line in lines[1:]]
        body = [line for line in body if line]
        if body:
            cues.append(f"{start} --> {end}\n" + "\n".join(body))
    return "WEBVTT\n\n" + "\n\n".join(cues) + ("\n" if cues else "")


def normalize_vtt(text: str) -> str:
    text = text.lstrip("\ufeff").replace("\r\n", "\n")
    if not text.startswith("WEBVTT"):
        text = "WEBVTT\n\n" + text
    return text


def convert_text(filename: str, raw: bytes) -> str:
    ext = Path(filename).suffix.lower()
    if ext == ".vtt":
        return normalize_vtt(decode_text(raw))
    return srt_to_vtt(decode_text(raw))


@dataclass
class Track:
    id: str
    kind: str
    lang: str | None
    label: str
    codec: str | None
    ext: str | None
    bitmap: bool
    default: bool
    url: str
    source: str
    extras: str = ""

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["srclang"] = lang_code(self.lang) or ""
        data["flag"] = flag_emoji(self.lang)
        return data


def _build_label(lang: str | None, extras: str, used: set[str]) -> str:
    base = lang or "Subtitles"
    label = f"{base} ({extras})" if extras else base
    n = 2
    while label in used:
        label = f"{base} ({extras + ' ' if extras else ''}{n})"
        n += 1
    used.add(label)
    return label


class SubtitleService:
    def __init__(self, ctx: Context, ffmpeg: str | None):
        self.ctx = ctx
        self.ffmpeg = ffmpeg
        self.sources: dict[str, list[tuple[Path, str]]] = {}

    def _dir(self, video: Video) -> Path:
        path = self.ctx.dirs["subtitles"] / video.id
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _index_path(self, video: Video) -> Path:
        return self._dir(video) / "uploaded.json"

    def _load_uploads(self, video: Video) -> dict[str, dict[str, Any]]:
        try:
            data = json.loads(self._index_path(video).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def _save_uploads(self, video: Video, data: dict[str, dict[str, Any]]) -> None:
        self._index_path(video).write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")

    def tracks(self, video: Video, probe: dict[str, Any], sidecars: list[tuple[Path, str]]) -> list[Track]:
        self.sources[video.id] = sidecars
        used: set[str] = set()
        result: list[Track] = []
        for path, tag in sidecars:
            if not path.exists():
                continue
            lang, extras = parse_sub_tag(tag)
            track_id = "side-" + hashlib.sha1(str(path).encode("utf-8", "replace")).hexdigest()[:10]
            result.append(Track(track_id, "sidecar", lang, "", None, path.suffix.lower().lstrip("."), False, tag == "", f"/api/videos/{video.id}/subtitles/{track_id}/file.vtt", path.name, extras))
        for entry in self._load_uploads(video).values():
            if not isinstance(entry, dict):
                continue
            track_id = entry.get("id", "")
            if not track_id:
                continue
            result.append(Track(track_id, "uploaded", entry.get("lang"), "", None, entry.get("ext"), False, False, f"/api/videos/{video.id}/subtitles/{track_id}/file.vtt", entry.get("name", "Uploaded"), entry.get("extras", "")))
        for stream in probe.get("subtitle_streams") or []:
            index = stream.get("index", 0)
            bitmap = bool(stream.get("bitmap"))
            raw_lang = stream.get("lang")
            lang = lang_name(raw_lang) or (raw_lang if raw_lang and raw_lang.lower() != "und" else None)
            result.append(Track(f"emb-{index}", "embedded", lang, "", stream.get("codec"), None, bitmap, bool(stream.get("default")), f"/api/videos/{video.id}/subtitles/emb-{index}/file.vtt", f"Embedded track {index + 1}", stream.get("title") or ""))
        for track in result:
            track.label = _build_label(track.lang, track.extras, used)
        result.sort(key=lambda t: (t.bitmap, not t.default, t.kind != "sidecar", t.kind != "uploaded", natural_key(t.source)))
        return result

    def vtt_path(self, video: Video, track: Track) -> Path | None:
        if track.bitmap:
            return None
        out_dir = self._dir(video)
        out = out_dir / f"{track.id}.vtt"
        if track.kind == "sidecar":
            source = self._sidecar_source(video, track)
            if source is None or not source.exists():
                return None
            if out.exists() and out.stat().st_mtime >= source.stat().st_mtime:
                return out
            if source.suffix.lower() == ".srt":
                out.write_text(srt_to_vtt(decode_text(source.read_bytes())), encoding="utf-8")
            elif source.suffix.lower() == ".vtt":
                out.write_text(normalize_vtt(decode_text(source.read_bytes())), encoding="utf-8")
            else:
                if not self.ffmpeg:
                    return None
                ff.convert_subtitle(self.ffmpeg, source, out)
            return out
        if track.kind == "uploaded":
            return out if out.exists() else None
        if out.exists() and out.stat().st_mtime >= video.mtime:
            return out
        if not self.ffmpeg:
            return None
        ff.extract_subtitle(self.ffmpeg, video.path, int(track.id.split("-")[1]), out)
        return out

    def _sidecar_source(self, video: Video, track: Track) -> Path | None:
        for path, _tag in self.sources.get(video.id, []):
            if path.name == track.source:
                return path
        return None

    def upload(self, video: Video, filename: str, raw: bytes, sidecars: list[tuple[Path, str]]) -> Track:
        ext = Path(filename).suffix.lower().lstrip(".")
        if ext not in {"srt", "vtt", "ass", "ssa", "sub", "smi"}:
            raise ValueError("Unsupported subtitle file; use .srt, .vtt, .ass, .ssa, .sub or .smi")
        if not raw.strip():
            raise ValueError("The subtitle file is empty")
        digest = hashlib.sha1(raw).hexdigest()[:12]
        track_id = f"up-{digest}"
        out_dir = self._dir(video)
        if ext in {"srt", "vtt"}:
            vtt = convert_text(filename, raw)
        else:
            if not self.ffmpeg:
                raise ValueError("ffmpeg is unavailable, so only .srt and .vtt files can be uploaded")
            original = out_dir / f"{track_id}.{ext}"
            original.write_bytes(raw)
            vtt_path = out_dir / f"{track_id}.vtt"
            ff.convert_subtitle(self.ffmpeg, original, vtt_path)
            vtt = vtt_path.read_text(encoding="utf-8", errors="replace")
        (out_dir / f"{track_id}.vtt").write_text(vtt, encoding="utf-8")
        lang, extras = parse_sub_tag(Path(filename).stem[len(video.path.stem):] if Path(filename).stem.lower().startswith(video.path.stem.lower()) else Path(filename).stem)
        uploads = self._load_uploads(video)
        uploads[track_id] = {"id": track_id, "name": filename, "ext": ext, "lang": lang, "extras": extras, "added": int(time.time())}
        self._save_uploads(video, uploads)
        return next(t for t in self.tracks(video, {}, sidecars) if t.id == track_id)

    def delete(self, video: Video, track_id: str) -> bool:
        if not track_id.startswith("up-"):
            return False
        uploads = self._load_uploads(video)
        if uploads.pop(track_id, None) is None:
            return False
        self._save_uploads(video, uploads)
        for path in self._dir(video).glob(f"{track_id}.*"):
            path.unlink(missing_ok=True)
        return True

    def burn_source(self, video: Video, track: Track) -> Path | None:
        if track.kind == "sidecar":
            source = self._sidecar_source(video, track)
            if source and source.exists():
                return source
        try:
            return self.vtt_path(video, track)
        except Exception:
            return None
