from __future__ import annotations

import json
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

import av
from PIL import Image

from .config import Context, JsonFile
from .scan import Video

av.logging.set_level(av.logging.ERROR)

BITMAP_SUBS = {"hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub", "dvb_teletext", "dvdsub", "pgssub", "dvbsub"}
TEXT_SUBS = {"subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text", "eia_608", "arib_caption"}
THUMB_SIZE = (480, 480)
THUMB_WORKERS = 2
BOARD_COLS = 10
BOARD_FRAMES = 120
BOARD_CELL = (160, 90)


def _flag(disposition: Any, name: str) -> bool:
    mask = getattr(disposition, name, None)
    if mask is None:
        return False
    if isinstance(mask, bool):
        return mask
    value = getattr(disposition, "value", None)
    if value is None:
        return bool(mask)
    try:
        return bool(int(value) & int(mask))
    except (TypeError, ValueError):
        return bool(mask)


def _meta(stream: Any, key: str) -> str | None:
    try:
        for name, value in stream.metadata.items():
            if name.lower() == key:
                return value
    except Exception:
        return None
    return None


def probe_file(path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {
        "duration": None,
        "width": None,
        "height": None,
        "video_codec": None,
        "video_profile": None,
        "pix_fmt": None,
        "level": None,
        "fps": None,
        "bit_rate": None,
        "video_bit_rate": None,
        "container": None,
        "video_stream": None,
        "audio_codec": None,
        "audio_channels": None,
        "audio_tracks": [],
        "subtitle_streams": [],
        "error": None,
    }
    try:
        with av.open(str(path)) as container:
            info["container"] = container.format.name if container.format else None
            info["bit_rate"] = container.bit_rate
            duration = container.duration / 1_000_000 if container.duration else None
            videos = list(container.streams.video)
            real = next((s for s in videos if not _flag(s.disposition, "attached_pic")), videos[0] if videos else None)
            if real is not None:
                info["video_stream"] = videos.index(real)
                cc = real.cctx
                info["width"] = cc.width
                info["height"] = cc.height
                info["video_codec"] = cc.name
                info["video_profile"] = cc.profile
                info["pix_fmt"] = cc.pix_fmt
                info["level"] = cc.level
                info["video_bit_rate"] = cc.bit_rate
                rate = real.average_rate or real.guessed_rate
                info["fps"] = float(rate) if rate else None
                if duration is None and real.duration:
                    duration = float(real.duration * real.time_base)
            info["duration"] = duration
            for index, stream in enumerate(container.streams.audio):
                cc = stream.cctx
                layout = cc.layout
                channels = getattr(layout, "nb_channels", None) if layout else None
                info["audio_tracks"].append({
                    "index": index,
                    "abs_index": stream.index,
                    "codec": cc.name,
                    "channels": channels,
                    "sample_rate": cc.sample_rate,
                    "lang": _meta(stream, "language"),
                    "title": _meta(stream, "title"),
                    "default": _flag(stream.disposition, "default"),
                })
            if info["audio_tracks"]:
                default_track = next((t for t in info["audio_tracks"] if t["default"]), info["audio_tracks"][0])
                info["audio_codec"] = default_track["codec"]
                info["audio_channels"] = default_track["channels"]
            for index, stream in enumerate(container.streams.subtitles):
                cc = stream.cctx
                codec = cc.name
                info["subtitle_streams"].append({
                    "index": index,
                    "abs_index": stream.index,
                    "codec": codec,
                    "lang": _meta(stream, "language"),
                    "title": _meta(stream, "title"),
                    "bitmap": codec not in TEXT_SUBS,
                    "default": _flag(stream.disposition, "default"),
                })
    except Exception as exc:
        info["error"] = str(exc)
    return info


def _pick_stream(container: av.container.InputContainer, position: int | None) -> Any:
    videos = list(container.streams.video)
    if not videos:
        return None
    return videos[min(position or 0, len(videos) - 1)]


def grab_frame(path: Path, at: float, position: int | None = None) -> Image.Image | None:
    try:
        with av.open(str(path)) as container:
            stream = _pick_stream(container, position)
            if stream is None:
                return None
            stream.cctx.skip_frame = "NONKEY"
            if stream.time_base:
                try:
                    container.seek(max(0, int(at / stream.time_base)), stream=stream, backward=True)
                except av.error.FFmpegError:
                    pass
            for frame in container.decode(stream):
                return frame.to_image()
    except Exception:
        return None
    return None


def grab_frames(path: Path, times: list[float], position: int | None = None) -> list[Image.Image | None]:
    frames: list[Image.Image | None] = []
    try:
        with av.open(str(path)) as container:
            stream = _pick_stream(container, position)
            if stream is None:
                return [None] * len(times)
            stream.cctx.skip_frame = "NONKEY"
            for at in times:
                frame_img = None
                try:
                    container.seek(max(0, int(at / stream.time_base)), stream=stream, backward=True)
                    for frame in container.decode(stream):
                        frame_img = frame.to_image()
                        break
                except Exception:
                    frame_img = None
                frames.append(frame_img)
    except Exception:
        return [None] * len(times)
    return frames


class Prober:
    def __init__(self, ctx: Context):
        self.ctx = ctx
        self.pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="pyvid-board")
        self.thumb_pool = ThreadPoolExecutor(max_workers=THUMB_WORKERS, thread_name_prefix="pyvid-thumb")
        self.jobs: dict[str, Future] = {}
        self.jobs_lock = threading.Lock()
        self.thumb_epoch = 0
        self.thumb_state = JsonFile(ctx.cache_dir / "thumbs.json", {"generation": 0})

    def _probe_path(self, video: Video) -> Path:
        return self.ctx.dirs["probe"] / f"{video.id}.json"

    def cached(self, video: Video) -> dict[str, Any] | None:
        try:
            data = json.loads(self._probe_path(video).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if data.get("mtime") != video.mtime or data.get("size") != video.size:
            return None
        return data

    def ensure(self, video: Video) -> dict[str, Any]:
        with self.ctx.locks.get("probe:" + video.id):
            data = self.cached(video)
            if data is not None:
                return data
            data = probe_file(video.path)
            data["mtime"] = video.mtime
            data["size"] = video.size
            try:
                self._probe_path(video).write_text(json.dumps(data), encoding="utf-8")
            except OSError:
                pass
            return data

    def thumb_path(self, video: Video) -> Path:
        return self.ctx.dirs["thumbs"] / f"{video.id}.jpg"

    def thumb(self, video: Video) -> Path | None:
        out = self.thumb_path(video)
        fail = self.ctx.dirs["thumbs"] / f"{video.id}.fail"
        with self.ctx.locks.get("thumb:" + video.id):
            if out.exists() and out.stat().st_mtime >= video.mtime:
                return out
            if fail.exists() and fail.stat().st_mtime >= video.mtime:
                return None
            info = self.ensure(video)
            duration = info.get("duration") or 0
            at = duration * 0.5 if duration > 2 else 1.0
            img = grab_frame(video.path, at, info.get("video_stream"))
            if img is None:
                fail.touch()
                return None
            img.thumbnail(THUMB_SIZE, Image.Resampling.LANCZOS)
            img.convert("RGB").save(out, "JPEG", quality=82, optimize=True, progressive=True)
            fail.unlink(missing_ok=True)
            return out

    def thumb_url(self, video: Video) -> str:
        return f"/api/videos/{video.id}/thumb?v={self.thumb_state.get('generation', 0)}-{int(video.mtime)}"

    def clear_thumbs(self) -> int:
        removed = 0
        for entry in self.ctx.dirs["thumbs"].iterdir():
            try:
                if entry.is_file():
                    entry.unlink()
                    removed += 1
            except OSError:
                continue
        self.thumb_epoch += 1
        self.thumb_state.put("generation", self.thumb_state.get("generation", 0) + 1)
        return removed

    def rebuild_thumbs(self, videos: list[Video]) -> tuple[int, int]:
        removed = self.clear_thumbs()
        epoch = self.thumb_epoch
        for video in videos:
            self.thumb_pool.submit(self._rebuild_thumb, video, epoch)
        return removed, len(videos)

    def _rebuild_thumb(self, video: Video, epoch: int) -> None:
        if epoch != self.thumb_epoch:
            return
        try:
            self.thumb(video)
        except Exception:
            pass

    def board_meta_path(self, video: Video) -> Path:
        return self.ctx.dirs["storyboards"] / f"{video.id}.json"

    def board_image_path(self, video: Video) -> Path:
        return self.ctx.dirs["storyboards"] / f"{video.id}.jpg"

    def _board_plan(self, duration: float) -> tuple[list[float], float]:
        interval = max(1.0, duration / BOARD_FRAMES)
        count = max(1, min(BOARD_FRAMES, int(duration / interval)))
        times = [min(max(0.0, duration - 0.1), i * interval + min(interval / 2, 1.0)) for i in range(count)]
        return times, interval

    def _board_valid(self, video: Video) -> dict[str, Any] | None:
        try:
            meta = json.loads(self.board_meta_path(video).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if meta.get("mtime") != video.mtime or not self.board_image_path(video).exists():
            return None
        return meta

    def _build_board(self, video: Video) -> None:
        try:
            info = self.ensure(video)
            duration = info.get("duration")
            if not duration or duration < 2 or info.get("video_codec") is None:
                raise ValueError("no decodable video")
            times, interval = self._board_plan(duration)
            frames = grab_frames(video.path, times, info.get("video_stream"))
            usable = [(t, f) for t, f in zip(times, frames, strict=False) if f is not None]
            if not usable:
                raise ValueError("no frames")
            rows = (len(usable) + BOARD_COLS - 1) // BOARD_COLS
            sheet = Image.new("RGB", (BOARD_CELL[0] * BOARD_COLS, BOARD_CELL[1] * rows), (16, 16, 16))
            for i, (_t, frame) in enumerate(usable):
                cell = frame.copy()
                cell.thumbnail(BOARD_CELL, Image.Resampling.LANCZOS)
                x = (i % BOARD_COLS) * BOARD_CELL[0] + (BOARD_CELL[0] - cell.width) // 2
                y = (i // BOARD_COLS) * BOARD_CELL[1] + (BOARD_CELL[1] - cell.height) // 2
                sheet.paste(cell.convert("RGB"), (x, y))
            sheet.save(self.board_image_path(video), "JPEG", quality=78, optimize=True, progressive=True)
            meta = {
                "mtime": video.mtime,
                "interval": interval,
                "count": len(usable),
                "cols": BOARD_COLS,
                "rows": rows,
                "width": BOARD_CELL[0],
                "height": BOARD_CELL[1],
                "times": [round(t, 3) for t, _f in usable],
            }
            self.board_meta_path(video).write_text(json.dumps(meta), encoding="utf-8")
        except Exception:
            self.board_meta_path(video).with_suffix(".fail").touch()

    def board_status(self, video: Video) -> dict[str, Any]:
        meta = self._board_valid(video)
        if meta:
            return {"status": "ready", "url": f"/api/videos/{video.id}/storyboard.jpg?v={int(video.mtime)}", **{k: v for k, v in meta.items() if k != "mtime"}}
        fail = self.board_meta_path(video).with_suffix(".fail")
        if fail.exists() and fail.stat().st_mtime >= video.mtime:
            return {"status": "error"}
        with self.jobs_lock:
            job = self.jobs.get(video.id)
            if job is None or job.done():
                self.jobs[video.id] = self.pool.submit(self._build_board, video)
        return {"status": "pending"}

    def shutdown(self) -> None:
        self.pool.shutdown(wait=False, cancel_futures=True)
        self.thumb_pool.shutdown(wait=False, cancel_futures=True)
