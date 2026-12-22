from __future__ import annotations

import argparse
import subprocess
from pathlib import Path

import imageio_ffmpeg


def run(ffmpeg: str, args: list[str]) -> None:
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *args]
    print(" ".join(args[:8]), "...")
    subprocess.run(cmd, check=True)


def video_args(seconds: int, size: str = "640x360") -> list[str]:
    return ["-f", "lavfi", "-i", f"testsrc2=size={size}:rate=24:duration={seconds}"]


def audio_args(seconds: int, hz: int = 440) -> list[str]:
    return ["-f", "lavfi", "-i", f"sine=frequency={hz}:duration={seconds}"]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("out", nargs="?", default="samples")
    parser.add_argument("--seconds", type=int, default=24)
    args = parser.parse_args()
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    out = Path(args.out)
    (out / "Series").mkdir(parents=True, exist_ok=True)
    s = args.seconds
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", str(s), str(out / "Native Clip.mp4")])
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "libx264", "-c:a", "ac3", "-t", str(s), str(out / "MKV with AC3.mkv")])
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "mpeg2video", "-c:a", "mp2", "-t", str(s), str(out / "Old Recording.mpg")])
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "libvpx-vp9", "-b:v", "300k", "-cpu-used", "8", "-c:a", "libopus", "-t", str(s), str(out / "Web Clip.webm")])
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "libx265", "-x265-params", "log-level=error", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", str(s), str(out / "Holiday HEVC.mkv")])
    run(ffmpeg, [*video_args(s), *audio_args(s), "-c:v", "libx264", "-pix_fmt", "yuv420p10le", "-c:a", "aac", "-t", str(s), str(out / "Ten Bit Anime.mkv")])
    for n in (1, 2):
        run(ffmpeg, [*video_args(s, "480x270"), *audio_args(s, 300 + n * 50), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", str(s), str(out / "Series" / f"Great Show S01E0{n}.mkv")])
        (out / "Series" / f"Great Show S01E0{n}.srt").write_text("1\n00:00:01,000 --> 00:00:04,000\nHello from the sidecar subtitle\n\n2\n00:00:05,000 --> 00:00:08,500\nSecond line with <i>italics</i> and {\\an8} tags\n", encoding="utf-8")
    (out / "Series" / "Great Show S01E02.es.srt").write_text("1\n00:00:01,000 --> 00:00:04,000\nHola desde el archivo de subtítulos\n", encoding="utf-8")
    ass = out / "Series" / "Great Show S01E03.ass"
    _write_ass(ass)
    run(ffmpeg, [*video_args(s, "480x270"), *audio_args(s, 500), "-i", str(ass), "-map", "0:v", "-map", "1:a", "-map", "2:s", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "ass", "-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=Commentary", "-t", str(s), str(out / "Series" / "Great Show S01E03.mkv")])


def _write_ass(path: Path) -> None:
    path.write_text("[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Embedded style subtitle\n", encoding="utf-8")


if __name__ == "__main__":
    main()
