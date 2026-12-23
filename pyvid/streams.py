from __future__ import annotations

import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from . import ffmpeg as ff
from .compat import Plan, QUALITY_HEIGHTS
from .config import Context
from .scan import Video

SEGMENT_DURATION = 4
NAME_RE = re.compile(r"^(master\.m3u8|index\.m3u8|init\.mp4|seg\d+\.m4s)$")
IDLE_TTL = 180
FINISHED_TTL = 90
MAX_SESSIONS = 4
PROGRESS_RE = re.compile(r"^(out_time_us|out_time_ms|speed|progress)=(.*)$")


class StreamSession:
    def __init__(self, sid: str, video: Video, probe: dict[str, Any], offset: float, audio_index: int, quality: str, plan: Plan, encoder: str, workdir: Path, burn_file: str | None, burn_index: int | None = None):
        self.sid = sid
        self.video = video
        self.probe = probe
        self.offset = offset
        self.audio_index = audio_index
        self.quality = quality
        self.plan = plan
        self.encoder = encoder if plan.video == "encode" else None
        self.workdir = workdir
        self.burn_file = burn_file
        self.burn_index = burn_index
        self.state = "starting"
        self.progress = offset
        self.speed: float | None = None
        self.error: str | None = None
        self.created = time.time()
        self.last_access = time.time()
        self.proc: subprocess.Popen[bytes] | None = None
        self.log_tail = ""
        self.lock = threading.Lock()

    def touch(self) -> None:
        self.last_access = time.time()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def to_dict(self) -> dict[str, Any]:
        return {
            "sid": self.sid,
            "state": self.state,
            "progress": round(self.progress, 3),
            "speed": self.speed,
            "error": self.error,
            "offset": self.offset,
            "video": self.plan.video,
            "audio": self.plan.audio,
            "encoder": self.encoder,
            "reason": self.plan.reason,
        }

    def build_command(self, binary: str) -> list[str]:
        cmd = [binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-progress", "pipe:1"]
        if self.offset > 0:
            cmd += ["-ss", f"{self.offset:.3f}"]
        cmd += ["-i", str(self.video.path)]
        video_pos = self.probe.get("video_stream") or 0
        tracks = self.probe.get("audio_tracks") or []
        if tracks and self.plan.audio != "none":
            index = self.audio_index if 0 <= self.audio_index < len(tracks) else 0
            cmd += ["-map", f"0:a:{index}"]
        cmd += ["-sn", "-dn", "-map_metadata", "-1", "-max_muxing_queue_size", "4096"]
        height = QUALITY_HEIGHTS.get(self.quality or "")
        scale = f"scale=-2:min(ih\\,{height})" if height else ""
        filters: list[str] = []
        filter_complex: str | None = None
        if self.burn_index is not None:
            chain = f"[0:v:{video_pos}][0:s:{self.burn_index}]overlay"
            if scale:
                chain += "," + scale
            filter_complex = chain + "[vout]"
            cmd += ["-filter_complex", filter_complex, "-map", "[vout]"]
        else:
            cmd += ["-map", f"0:v:{video_pos}"]
            if scale:
                filters.append(scale)
            if self.burn_file:
                ext = self.burn_file.rsplit(".", 1)[-1]
                filters.append(("ass=" if ext in ("ass", "ssa") else "subtitles=") + self.burn_file)
        if self.plan.video == "copy":
            cmd += ["-c:v", "copy", "-fflags", "+genpts", "-avoid_negative_ts", "make_zero"]
        else:
            encoder = self.encoder or ff.SOFTWARE_ENCODER
            gop = max(1, round((self.probe.get("fps") or 24) * SEGMENT_DURATION))
            cmd += ["-c:v", encoder, *ff.encoder_args(encoder), "-pix_fmt", "yuv420p", "-g", str(gop), "-force_key_frames", f"expr:gte(t,n_forced*{SEGMENT_DURATION})"]
        if tracks and self.plan.audio != "none":
            cmd += ["-c:a", "copy"] if self.plan.audio == "copy" else ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
        if filters:
            cmd += ["-vf", ",".join(filters)]
        cmd += [
            "-f", "hls", "-hls_time", str(SEGMENT_DURATION), "-hls_list_size", "0",
            "-hls_segment_type", "fmp4", "-hls_flags", "independent_segments",
            "-hls_segment_filename", "seg%d.m4s", "-hls_fmp4_init_filename", "init.mp4",
            "-master_pl_name", "master.m3u8", "index.m3u8",
        ]
        return cmd

    def start(self, binary: str) -> None:
        self.workdir.mkdir(parents=True, exist_ok=True)
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) if os.name == "nt" else 0
        self.proc = subprocess.Popen(self.build_command(binary), cwd=str(self.workdir), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
        threading.Thread(target=self._read_progress, daemon=True).start()
        threading.Thread(target=self._read_errors, daemon=True).start()
        threading.Thread(target=self._wait_exit, daemon=True).start()
        self.state = "running"

    def _read_progress(self) -> None:
        assert self.proc is not None and self.proc.stdout is not None
        for raw in self.proc.stdout:
            line = raw.decode("utf-8", "replace").strip()
            match = PROGRESS_RE.match(line)
            if not match:
                continue
            key, value = match.groups()
            if key in ("out_time_us", "out_time_ms") and value.isdigit():
                self.progress = self.offset + int(value) / 1_000_000
            elif key == "speed":
                try:
                    self.speed = float(value.rstrip("x"))
                except ValueError:
                    pass

    def _read_errors(self) -> None:
        assert self.proc is not None and self.proc.stderr is not None
        for raw in self.proc.stderr:
            line = raw.decode("utf-8", "replace").rstrip()
            if line:
                with self.lock:
                    self.log_tail = (self.log_tail + "\n" + line).strip()[-4000:]

    def _wait_exit(self) -> None:
        assert self.proc is not None
        code = self.proc.wait()
        if self.state in ("stopped", "error"):
            return
        if code == 0:
            self.state = "done"
        else:
            self.state = "error"
            with self.lock:
                lines = [line for line in self.log_tail.splitlines() if line.strip()]
            self.error = lines[-1] if lines else f"ffmpeg exited with code {code}"

    def _ready(self, path: Path, name: str) -> bool:
        if not path.exists() or path.stat().st_size == 0:
            return False
        if name == "master.m3u8":
            return "#EXT-X-STREAM-INF" in path.read_text(encoding="utf-8", errors="replace")
        if name == "index.m3u8":
            return ".m4s" in path.read_text(encoding="utf-8", errors="replace")
        return True

    def wait_for(self, name: str, timeout: float) -> Path | None:
        path = self.workdir / name
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self._ready(path, name):
                return path
            if self.state in ("error", "stopped"):
                return None
            if not self.alive() and self.state == "done":
                break
            time.sleep(0.1)
        return path if self._ready(path, name) else None

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.state = "stopped"
            try:
                self.proc.terminate()
                self.proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
            except Exception:
                pass
        shutil.rmtree(self.workdir, ignore_errors=True)


class StreamManager:
    def __init__(self, ctx: Context, ffmpeg: str | None):
        self.ctx = ctx
        self.ffmpeg = ffmpeg
        self.sessions: dict[str, StreamSession] = {}
        self.lock = threading.RLock()
        self.stop_event = threading.Event()
        self.has_subtitles_filter = bool(ffmpeg) and ff.has_filter(ffmpeg, "subtitles")
        for stale in ctx.dirs["streams"].iterdir():
            shutil.rmtree(stale, ignore_errors=True) if stale.is_dir() else stale.unlink(missing_ok=True)

    def start(self) -> None:
        threading.Thread(target=self._reaper, daemon=True, name="pyvid-reaper").start()

    def shutdown(self) -> None:
        self.stop_event.set()
        self.stop_all()

    def create(self, video: Video, probe: dict[str, Any], plan: Plan, offset: float, audio_index: int, quality: str, encoder: str, burn_source: Path | None, burn_index: int | None = None) -> StreamSession:
        if not self.ffmpeg:
            raise RuntimeError("ffmpeg is not available")
        if (burn_source is not None or burn_index is not None) and not self.has_subtitles_filter:
            self.has_subtitles_filter = ff.has_filter(self.ffmpeg, "subtitles")
        if (burn_source is not None or burn_index is not None) and not self.has_subtitles_filter:
            raise RuntimeError("this ffmpeg build cannot render subtitles (libass missing)")
        sid = secrets.token_urlsafe(12)
        workdir = self.ctx.dirs["streams"] / sid
        session = StreamSession(sid, video, probe, offset, audio_index, quality, plan, encoder, workdir, None, burn_index)
        if burn_source is not None:
            burn_file = "sub." + burn_source.suffix.lower().lstrip(".")
            workdir.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(burn_source, workdir / burn_file)
            session.burn_file = burn_file
        with self.lock:
            others = sorted(self.sessions.values(), key=lambda s: s.last_access)
            while len(others) >= MAX_SESSIONS:
                oldest = others.pop(0)
                oldest.stop()
                self.sessions.pop(oldest.sid, None)
            self.sessions[sid] = session
        session.start(self.ffmpeg)
        return session

    def get(self, sid: str) -> StreamSession | None:
        with self.lock:
            session = self.sessions.get(sid)
        if session is not None:
            session.touch()
        return session

    def resolve(self, sid: str, name: str) -> Path | None:
        session = self.get(sid)
        if session is None or not NAME_RE.match(name):
            return None
        if name == "master.m3u8":
            return session.wait_for(name, 20)
        if name == "index.m3u8":
            return session.wait_for(name, 45)
        if name == "init.mp4":
            return session.wait_for(name, 30)
        return session.wait_for(name, 30)

    def stop(self, sid: str) -> bool:
        with self.lock:
            session = self.sessions.pop(sid, None)
        if session is None:
            return False
        session.stop()
        return True

    def stop_all(self) -> None:
        with self.lock:
            sessions = list(self.sessions.values())
            self.sessions.clear()
        for session in sessions:
            session.stop()

    def _reaper(self) -> None:
        while not self.stop_event.wait(10):
            now = time.time()
            expired: list[StreamSession] = []
            with self.lock:
                for sid, session in list(self.sessions.items()):
                    if session.state == "error":
                        ttl = 30
                    else:
                        ttl = FINISHED_TTL if not session.alive() else IDLE_TTL
                    if now - session.last_access > ttl:
                        expired.append(session)
                        self.sessions.pop(sid, None)
            for session in expired:
                session.stop()
