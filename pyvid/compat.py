from __future__ import annotations

from dataclasses import dataclass
from typing import Any

H264_PIXEL_FORMATS = {"yuv420p", "yuvj420p", "nv12", "gray"}
HEVC_PIXEL_FORMATS = {"yuv420p", "yuv420p10le", "nv12", "p010le", "yuvj420p"}
VP9_PIXEL_FORMATS = {"yuv420p", "yuv420p10le", "yuv420p12le", "nv12", "p010le"}
CODEC_CAPS = {"h264": "h264", "hevc": "hevc", "vp8": "vp8", "vp9": "vp9", "av1": "av1"}
AUDIO_CAPS = {"aac": "aac", "mp3": "mp3", "opus": "opus", "vorbis": "vorbis", "flac": "flac", "ac3": "ac3", "eac3": "ac3"}
MP4_FAMILY = {"mp4", "mov", "m4a", "m4v", "3gp", "3g2", "mj2", "f4v", "psp", "ipod"}
DIRECT_MIME = {"mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm"}
QUALITY_HEIGHTS = {"2160": 2160, "1440": 1440, "1080": 1080, "720": 720, "480": 480, "360": 360}


@dataclass
class Plan:
    mode: str
    video: str
    audio: str
    reason: str
    mime: str | None = None


def default_audio_index(probe: dict[str, Any]) -> int:
    tracks = probe.get("audio_tracks") or []
    for track in tracks:
        if track.get("default"):
            return int(track.get("index", 0))
    return 0 if tracks else -1


def video_check(probe: dict[str, Any], caps: dict[str, Any]) -> tuple[bool, str]:
    codec = probe.get("video_codec")
    if not codec:
        return False, "no video stream"
    pix_fmt = probe.get("pix_fmt") or ""
    cap = CODEC_CAPS.get(codec)
    if cap is None:
        return False, f"{codec.upper()} video is not browser-decodable"
    if not caps.get(cap):
        name = "H.265/HEVC" if codec == "hevc" else codec.upper()
        return False, f"{name} video is not supported by this browser"
    allowed = {"h264": H264_PIXEL_FORMATS, "hevc": HEVC_PIXEL_FORMATS, "vp9": VP9_PIXEL_FORMATS}.get(codec)
    if allowed is not None and pix_fmt and pix_fmt not in allowed:
        return False, f"{codec.upper()} profile {probe.get('video_profile')} ({pix_fmt}) is not browser-decodable"
    return True, ""


def audio_check(probe: dict[str, Any], caps: dict[str, Any], index: int) -> tuple[bool, str]:
    tracks = probe.get("audio_tracks") or []
    if not tracks:
        return True, ""
    index = index if 0 <= index < len(tracks) else default_audio_index(probe)
    codec = tracks[index].get("codec")
    cap = AUDIO_CAPS.get(codec or "")
    if cap is None:
        return False, f"{(codec or '?').upper()} audio is not browser-decodable"
    if not caps.get(cap):
        return False, f"{codec.upper()} audio is not supported by this browser"
    return True, ""


def container_direct(ext: str, container: str | None) -> bool:
    names = set((container or "").split(","))
    if ext in ("mp4", "m4v", "mov"):
        return bool(names & MP4_FAMILY)
    if ext == "webm":
        return "webm" in names or "matroska" in names
    return False


def decide(probe: dict[str, Any], ext: str, audio_index: int, quality: str | None, burn: bool, force: str | None, caps_direct: dict[str, Any], caps_mse: dict[str, Any]) -> Plan:
    wants_filter = burn or (quality not in (None, "", "original"))
    if force == "direct":
        return Plan("direct", "copy", "copy", "Direct play (forced)", DIRECT_MIME.get(ext, "video/mp4"))
    multi_audio = bool(probe.get("audio_tracks")) and audio_index != default_audio_index(probe)
    v_direct, why_v = video_check(probe, caps_direct)
    a_direct, why_a = audio_check(probe, caps_direct, audio_index)
    if force not in ("hls", "transcode") and not wants_filter and not multi_audio and container_direct(ext, probe.get("container")) and v_direct and a_direct:
        return Plan("direct", "copy", "copy", "Direct play", DIRECT_MIME.get(ext, "video/mp4"))
    v_mse, why_v_mse = video_check(probe, caps_mse)
    a_mse, why_a_mse = audio_check(probe, caps_mse, audio_index)
    video = "encode" if wants_filter or not v_mse or force == "transcode" else "copy"
    audio = "none" if not probe.get("audio_tracks") else ("copy" if a_mse and force != "transcode" else "encode")
    reasons: list[str] = []
    if not container_direct(ext, probe.get("container")):
        reasons.append(f".{ext} container is not natively playable")
    if burn:
        reasons.append("burning subtitles into the picture")
    elif wants_filter:
        reasons.append(f"scaling to {quality}p")
    if not v_mse:
        reasons.append(why_v_mse)
    if audio == "encode" and not a_mse:
        reasons.append(why_a_mse)
    if multi_audio:
        reasons.append("selected audio track")
    if force == "transcode":
        reasons.append("transcode forced")
    action = "Transcode" if video == "encode" else "Remux"
    return Plan("hls", video, audio, f"{action}: " + "; ".join(reasons) if reasons else f"{action} for this browser", DIRECT_MIME.get(ext))
