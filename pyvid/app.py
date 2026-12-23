from __future__ import annotations

import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.types import Scope

from . import __version__
from . import ffmpeg as ff
from .auth import Auth, BasicAuthMiddleware
from .compat import decide, default_audio_index
from .config import Context
from .httprange import file_response
from .probe import Prober
from .scan import Library, Video
from .streams import StreamManager
from .subs import SubtitleService

STATIC_DIR = Path(__file__).parent / "static"
QUALITIES = {"original", "2160", "1440", "1080", "720", "480", "360"}


class FolderIn(BaseModel):
    path: str
    recursive: bool = True


class StreamIn(BaseModel):
    start: float = 0
    audio: int | None = None
    quality: str | None = None
    burn: str | None = None
    force: str | None = None
    caps_direct: dict[str, Any] = {}
    caps_mse: dict[str, Any] = {}


class ProgressIn(BaseModel):
    t: float
    d: float | None = None


class ScanIn(BaseModel):
    thumbs: bool = False


def friendly_error(text: str) -> str:
    text = re.sub(r"^\[Errno -?\d+\] ", "", text or "")
    text = re.sub(r":\s*'[^']*'", "", text)
    return text.strip().capitalize() or "This file could not be read"


def has_tk() -> bool:
    try:
        import tkinter  # noqa: F401
        return True
    except Exception:
        return False


class RevalidatedStaticFiles(StaticFiles):
    def file_response(self, full_path: Path, stat_result: os.stat_result, scope: Scope, status_code: int = 200) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        response.headers["Cache-Control"] = "no-cache"
        return response


def pick_folder_dialog() -> str | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        path = filedialog.askdirectory(title="Choose a video folder", mustexist=True)
    finally:
        root.destroy()
    return path or None


def create_app(ctx: Context, auth: Auth | None = None) -> FastAPI:
    library = Library()
    prober = Prober(ctx)
    subs = SubtitleService(ctx, None)
    manager = StreamManager(ctx, None)
    scanning = threading.Lock()

    def rescan() -> dict[str, int]:
        with scanning:
            return library.rescan(ctx.folders())

    def require_video(video_id: str) -> Video:
        video = library.get(video_id)
        if video is None:
            library.rescan(ctx.folders())
            video = library.get(video_id)
        if video is None:
            raise HTTPException(404, "Video not found in the library")
        return video

    def summary(video: Video) -> dict[str, Any]:
        prev_video, next_video = library.siblings(video)
        return {
            "id": video.id,
            "name": video.name,
            "title": video.title,
            "episode": video.episode,
            "year": video.year,
            "ext": video.ext,
            "size": video.size,
            "mtime": video.mtime,
            "root": str(video.root),
            "rel_dir": video.rel_dir,
            "probe": prober.cached(video),
            "thumb": prober.thumb_url(video),
            "position": ctx.progress(video.id),
            "subtitles": len(library.sidecar_list(video.id)),
            "prev": prev_video.id if prev_video else None,
            "next": next_video.id if next_video else None,
        }

    def detect_hardware() -> None:
        binary = ctx.ffmpeg
        if not binary:
            return
        ctx.ffmpeg_version = ff.ffmpeg_version(binary)
        manager.has_subtitles_filter = ff.has_filter(binary, "subtitles")
        if ctx.settings.get("prefer_hw"):
            ctx.hw_encoder = ff.detect_hardware(ctx, binary, ctx.ffmpeg_version)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        ctx.ffmpeg = ff.find_ffmpeg()
        subs.ffmpeg = ctx.ffmpeg
        manager.ffmpeg = ctx.ffmpeg
        rescan()
        threading.Thread(target=detect_hardware, daemon=True, name="pyvid-hw").start()
        manager.start()
        try:
            yield
        finally:
            manager.shutdown()
            prober.shutdown()

    app = FastAPI(title="pyvid", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None)
    app.mount("/static", RevalidatedStaticFiles(directory=str(STATIC_DIR)), name="static")
    if auth is not None:
        app.add_middleware(BasicAuthMiddleware, auth=auth)

    @app.get("/", include_in_schema=False)
    async def index():
        return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/favicon.ico", include_in_schema=False)
    async def favicon():
        return FileResponse(STATIC_DIR / "img" / "favicon.svg", media_type="image/svg+xml")

    @app.get("/api/health")
    async def health():
        return {"ok": True, "version": __version__}

    @app.get("/api/system")
    async def system():
        return {
            "version": __version__,
            "ffmpeg": ctx.ffmpeg is not None,
            "ffmpeg_version": ctx.ffmpeg_version,
            "hw_encoder": ctx.hw_encoder,
            "subtitle_burn": manager.has_subtitles_filter,
            "has_tk": has_tk(),
            "cache_dir": str(ctx.cache_dir),
            "count": len(library.all()),
            "folders": ctx.folders(),
        }

    @app.get("/api/folders")
    async def folders():
        return ctx.folders()

    @app.post("/api/folders")
    async def add_folder(body: FolderIn):
        path = Path(body.path).expanduser()
        if not path.is_dir():
            raise HTTPException(400, f"Not a folder: {body.path}")
        current = ctx.folders()
        resolved = str(path.resolve())
        if not any(f["path"] == resolved for f in current):
            current.append({"path": resolved, "recursive": body.recursive})
            ctx.set_folders(current)
        result = await run_in_threadpool(rescan)
        return {"ok": True, "folders": current, **result}

    @app.delete("/api/folders")
    async def remove_folder(body: FolderIn):
        current = [f for f in ctx.folders() if f["path"] != body.path]
        ctx.set_folders(current)
        result = await run_in_threadpool(rescan)
        return {"ok": True, "folders": current, **result}

    @app.post("/api/folders/pick")
    async def pick_folder():
        if not has_tk():
            raise HTTPException(501, "Native folder picker is unavailable with this Python build")
        path = await run_in_threadpool(pick_folder_dialog)
        return {"path": path}

    @app.post("/api/scan")
    async def scan(body: ScanIn | None = None):
        def run() -> dict[str, int]:
            result = rescan()
            if body is not None and body.thumbs:
                result["thumbs_cleared"], result["thumbs_queued"] = prober.rebuild_thumbs(library.all())
            return result
        return await run_in_threadpool(run)

    @app.get("/api/library")
    async def get_library():
        def build() -> dict[str, Any]:
            videos = library.all()
            return {"videos": [summary(v) for v in videos], "folders": ctx.folders(), "generated_at": time.time()}
        return await run_in_threadpool(build)

    @app.get("/api/videos/{video_id}")
    async def video_detail(video_id: str):
        video = require_video(video_id)
        probe = await run_in_threadpool(prober.ensure, video)
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        data = summary(video)
        data["probe"] = probe
        data["subtitles"] = [t.to_dict() for t in tracks]
        data["folder_count"] = len(library.folder_videos(video))
        return data

    @app.get("/api/videos/{video_id}/probe")
    async def probe_video(video_id: str):
        video = require_video(video_id)
        return await run_in_threadpool(prober.ensure, video)

    @app.get("/api/videos/{video_id}/thumb")
    async def thumb(video_id: str):
        video = require_video(video_id)
        path = await run_in_threadpool(prober.thumb, video)
        if path is None:
            raise HTTPException(404, "Thumbnail unavailable")
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.get("/api/videos/{video_id}/storyboard")
    async def storyboard(video_id: str):
        video = require_video(video_id)
        return await run_in_threadpool(prober.board_status, video)

    @app.get("/api/videos/{video_id}/storyboard.jpg")
    async def storyboard_image(video_id: str):
        video = require_video(video_id)
        path = prober.board_image_path(video)
        if not path.exists() or prober._board_valid(video) is None:
            raise HTTPException(404, "Storyboard not ready")
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.api_route("/api/videos/{video_id}/file", methods=["GET", "HEAD"])
    async def video_file(video_id: str, request: Request):
        video = require_video(video_id)
        if not video.path.is_file():
            raise HTTPException(410, "File no longer exists on disk")
        mime = "video/webm" if video.ext == "webm" else "video/mp4"
        return file_response(video.path, mime, request)

    @app.post("/api/videos/{video_id}/stream")
    async def stream(video_id: str, body: StreamIn):
        video = require_video(video_id)
        if not video.path.is_file():
            raise HTTPException(410, "File no longer exists on disk")
        probe = await run_in_threadpool(prober.ensure, video)
        if not probe.get("video_codec"):
            raise HTTPException(422, friendly_error(probe.get("error")) if probe.get("error") else "This file has no decodable video stream")
        settings = ctx.settings.all()
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        audio = body.audio if body.audio is not None else default_audio_index(probe)
        quality = body.quality or settings.get("quality") or "original"
        if quality not in QUALITIES:
            quality = "original"
        burn_track = next((t for t in tracks if t.id == body.burn), None) if body.burn else None
        if body.burn and burn_track is None:
            raise HTTPException(404, "Subtitle track not found")
        burn_source = None
        if burn_track is not None:
            burn_source = await run_in_threadpool(subs.burn_source, video, burn_track)
        burn_index = int(burn_track.id.split("-")[1]) if burn_track is not None and burn_track.bitmap else None
        if body.burn and burn_source is None and burn_index is None:
            raise HTTPException(422, "This subtitle cannot be rendered")
        scale = quality if quality != "original" else None
        plan = decide(probe, video.ext, audio, scale, burn_track is not None, body.force, body.caps_direct, body.caps_mse)
        duration = probe.get("duration") or 0
        start = max(0.0, min(body.start or 0, max(0.0, duration - 1))) if duration else max(0.0, body.start or 0)
        if plan.mode == "direct":
            return {"mode": "direct", "url": f"/api/videos/{video_id}/file", "offset": 0, "sid": None, "video": "copy", "audio": "copy", "encoder": None, "reason": plan.reason, "mime": plan.mime}
        encoder = ff.pick_encoder(ctx, bool(settings.get("prefer_hw")))
        try:
            session = await run_in_threadpool(manager.create, video, probe, plan, start, audio, quality, encoder, burn_source, burn_index)
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from None
        data = session.to_dict()
        data["mode"] = "hls"
        data["url"] = f"/stream/{session.sid}/master.m3u8"
        return data

    @app.get("/stream/{sid}/{name}")
    async def stream_file(sid: str, name: str, request: Request):
        path = await run_in_threadpool(manager.resolve, sid, name)
        if path is None:
            raise HTTPException(404, "Stream segment not available")
        if name.endswith(".m3u8"):
            return file_response(path, "application/vnd.apple.mpegurl", request, cache_control="no-store")
        return file_response(path, "video/mp4", request, cache_control="public, max-age=31536000, immutable")

    @app.get("/api/streams/{sid}")
    async def stream_status(sid: str):
        session = manager.get(sid)
        if session is None:
            raise HTTPException(404, "Stream session ended")
        return session.to_dict()

    @app.delete("/api/streams/{sid}")
    async def stream_stop(sid: str):
        await run_in_threadpool(manager.stop, sid)
        return {"ok": True}

    @app.get("/api/videos/{video_id}/subtitles")
    async def subtitles(video_id: str):
        video = require_video(video_id)
        probe = await run_in_threadpool(prober.ensure, video)
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        return [t.to_dict() for t in tracks]

    @app.post("/api/videos/{video_id}/subtitles")
    async def upload_subtitle(video_id: str, file: UploadFile = File(...), lang: str | None = Form(None)):
        video = require_video(video_id)
        raw = await file.read(64 * 1024 * 1024 + 1)
        if len(raw) > 64 * 1024 * 1024:
            raise HTTPException(413, "Subtitle file too large")
        filename = file.filename or "subtitle.srt"
        try:
            await run_in_threadpool(subs.upload, video, filename, raw, library.sidecar_list(video_id))
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        except Exception as exc:
            raise HTTPException(422, f"Could not convert subtitle: {exc}") from None
        probe = await run_in_threadpool(prober.ensure, video)
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        return [t.to_dict() for t in tracks]

    @app.delete("/api/videos/{video_id}/subtitles/{track_id}")
    async def delete_subtitle(video_id: str, track_id: str):
        video = require_video(video_id)
        if not await run_in_threadpool(subs.delete, video, track_id):
            raise HTTPException(404, "Uploaded subtitle not found")
        probe = await run_in_threadpool(prober.ensure, video)
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        return [t.to_dict() for t in tracks]

    @app.get("/api/videos/{video_id}/subtitles/{track_id}/file.vtt")
    async def subtitle_file(video_id: str, track_id: str):
        video = require_video(video_id)
        probe = await run_in_threadpool(prober.ensure, video)
        tracks = await run_in_threadpool(subs.tracks, video, probe, library.sidecar_list(video_id))
        track = next((t for t in tracks if t.id == track_id), None)
        if track is None:
            raise HTTPException(404, "Subtitle track not found")
        if track.bitmap:
            raise HTTPException(415, "Bitmap subtitles cannot be shown as text; burn them into the video instead")
        try:
            path = await run_in_threadpool(subs.vtt_path, video, track)
        except Exception as exc:
            raise HTTPException(422, f"Could not convert subtitle: {exc}") from None
        if path is None:
            raise HTTPException(422, "Subtitle could not be converted")
        return FileResponse(path, media_type="text/vtt", headers={"Cache-Control": "no-cache"})

    @app.get("/api/videos/{video_id}/progress")
    async def get_progress(video_id: str):
        video = require_video(video_id)
        return ctx.progress(video.id) or {"t": 0, "d": None, "updated": None}

    @app.put("/api/videos/{video_id}/progress")
    async def put_progress(video_id: str, body: ProgressIn):
        video = require_video(video_id)
        ctx.set_progress(video.id, max(0.0, body.t), body.d)
        return {"ok": True}

    @app.delete("/api/videos/{video_id}/progress")
    async def clear_progress(video_id: str):
        video = require_video(video_id)
        ctx.clear_progress(video.id)
        return {"ok": True}

    @app.get("/api/settings")
    async def get_settings():
        return ctx.settings.all()

    @app.put("/api/settings")
    async def put_settings(body: dict[str, Any]):
        if body.get("quality") is not None and body["quality"] not in QUALITIES:
            raise HTTPException(400, "Unknown quality preset")
        previous_hw = ctx.settings.get("prefer_hw")
        updated = ctx.settings.update(body)
        if updated.get("prefer_hw") and not previous_hw and ctx.ffmpeg:
            await run_in_threadpool(detect_hardware)
        return updated

    return app
