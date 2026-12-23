from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg

from .config import Context

SOFTWARE_ENCODER = "libx264"
SOFTWARE_ARGS = ["-preset", "veryfast", "-crf", "23"]
HW_ENCODERS: dict[str, dict] = {
    "h264_nvenc": {"args": ["-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "23", "-b:v", "0"], "platforms": ("win32", "darwin", "linux")},
    "h264_videotoolbox": {"args": ["-q:v", "65"], "platforms": ("darwin",)},
    "h264_qsv": {"args": ["-global_quality", "25"], "platforms": ("win32", "linux")},
    "h264_amf": {"args": ["-quality", "balanced", "-rc", "vbr"], "platforms": ("win32",)},
}


def find_ffmpeg() -> str | None:
    override = os.environ.get("PYVID_FFMPEG")
    if override:
        if Path(override).is_file():
            return override
        found = shutil.which(override)
        if found:
            return found
    system = shutil.which("ffmpeg")
    if system:
        return system
    try:
        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).is_file():
            return bundled
    except Exception:
        return None
    return None


def ffmpeg_version(binary: str) -> str | None:
    code, out, _err = run(binary, ["-version"], timeout=15)
    if code != 0 or not out:
        return None
    for line in out.splitlines():
        if line.startswith("ffmpeg version"):
            return line.split("version", 1)[1].strip()
    return None


def encoder_args(name: str) -> list[str]:
    if name == SOFTWARE_ENCODER:
        return list(SOFTWARE_ARGS)
    return list(HW_ENCODERS.get(name, {}).get("args", []))


def pick_encoder(ctx: Context, allow_hw: bool) -> str:
    if allow_hw and ctx.hw_encoder:
        return ctx.hw_encoder
    return SOFTWARE_ENCODER


def candidates() -> list[str]:
    platform = sys.platform
    return [name for name, spec in HW_ENCODERS.items() if platform in spec["platforms"]]


def test_encoder(binary: str, name: str) -> bool:
    args = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=256x144:rate=10", "-t", "0.4", "-c:v", name, *encoder_args(name), "-pix_fmt", "yuv420p", "-f", "null", "-"]
    try:
        code, _out, _err = run(binary, args, timeout=30)
    except subprocess.TimeoutExpired:
        return False
    return code == 0


def has_filter(binary: str, name: str) -> bool:
    code, out, _err = run(binary, ["-hide_banner", "-filters"], timeout=15)
    if code != 0:
        return False
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[1] == name:
            return True
    return False


def detect_hardware(ctx: Context, binary: str, version: str | None) -> str | None:
    cached_version = ctx.hardware.get("ffmpeg_version")
    if cached_version == version and ctx.hardware.get("encoder_checked"):
        cached = ctx.hardware.get("encoder")
        return cached if cached else None
    found: str | None = None
    try:
        listed = run(binary, ["-hide_banner", "-encoders"], timeout=15)[1]
    except subprocess.TimeoutExpired:
        listed = ""
    for name in candidates():
        if name in listed and test_encoder(binary, name):
            found = name
            break
    ctx.hardware.data.update({"encoder": found, "ffmpeg_version": version, "encoder_checked": True})
    ctx.hardware.save()
    return found


def run(binary: str, args: list[str], timeout: float | None = None) -> tuple[int, str, str]:
    proc = subprocess.run([binary, *args], capture_output=True, text=True, errors="replace", timeout=timeout)
    return proc.returncode, proc.stdout, proc.stderr


def extract_subtitle(binary: str, video: Path, index: int, out: Path) -> bool:
    code, _out, err = run(binary, ["-hide_banner", "-loglevel", "error", "-y", "-i", str(video), "-map", f"0:s:{index}", "-f", "webvtt", str(out)], timeout=600)
    if code != 0 or not out.exists() or out.stat().st_size == 0:
        if out.exists():
            out.unlink(missing_ok=True)
        raise RuntimeError(err.strip().splitlines()[-1] if err.strip() else "subtitle extraction failed")
    return True


def convert_subtitle(binary: str, source: Path, out: Path) -> bool:
    code, _out, err = run(binary, ["-hide_banner", "-loglevel", "error", "-y", "-i", str(source), "-f", "webvtt", str(out)], timeout=120)
    if code != 0 or not out.exists() or out.stat().st_size == 0:
        if out.exists():
            out.unlink(missing_ok=True)
        raise RuntimeError(err.strip().splitlines()[-1] if err.strip() else "subtitle conversion failed")
    return True
