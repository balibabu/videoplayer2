from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

FULL = {"h264": True, "hevc": True, "vp8": True, "vp9": True, "av1": True, "aac": True, "mp3": True, "opus": True, "vorbis": True, "flac": True, "ac3": True}
CHROME_LINUX = {**FULL, "hevc": False, "ac3": False}

failures: list[str] = []
AUTH = {}
if os.environ.get("PYVID_USERNAME"):
    AUTH["Authorization"] = "Basic " + base64.b64encode(f"{os.environ['PYVID_USERNAME']}:{os.environ.get('PYVID_PASSWORD', '')}".encode()).decode()


def check(condition: bool, message: str) -> None:
    print(("  ok   " if condition else "  FAIL ") + message)
    if not condition:
        failures.append(message)


def request(base: str, method: str, path: str, body: dict | bytes | None = None, headers: dict | None = None, raw: bool = False):
    data = None
    hdrs = {**AUTH, **dict(headers or {})}
    if isinstance(body, dict):
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    elif isinstance(body, bytes):
        data = body
    req = urllib.request.Request(base + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = resp.read()
            return resp.status, dict(resp.headers), payload if raw else (json.loads(payload) if payload and "json" in resp.headers.get("content-type", "") else payload)
    except urllib.error.HTTPError as exc:
        payload = exc.read()
        try:
            parsed = json.loads(payload)
        except Exception:
            parsed = payload
        return exc.code, dict(exc.headers), parsed


def upload(base: str, path: str, filename: str, content: bytes) -> tuple[int, dict, object]:
    boundary = "----pyvidboundary"
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: text/plain\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
    return request(base, "POST", path, body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})


def by_name(videos: list[dict], prefix: str) -> dict:
    return next(v for v in videos if v["name"].startswith(prefix))


def wait_session(base: str, sid: str, timeout: float = 90) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        code, _h, status = request(base, "GET", f"/api/streams/{sid}")
        if code != 200:
            return {"state": "gone"}
        if status["state"] in ("done", "error"):
            return status
        time.sleep(0.5)
    return status


def hls_flow(base: str, info: dict, label: str) -> None:
    sid = info["sid"]
    code, headers, master = request(base, "GET", info["url"], raw=True)
    check(code == 200 and b"#EXTM3U" in master and b"index.m3u8" in master, f"{label}: master playlist")
    check(headers.get("content-type", "").startswith("application/vnd.apple.mpegurl"), f"{label}: master content type")
    code, _h, index = request(base, "GET", f"/stream/{sid}/index.m3u8", raw=True)
    segments = [line for line in index.decode().splitlines() if line.endswith(".m4s")]
    check(code == 200 and len(segments) >= 1, f"{label}: index lists {len(segments)} segments")
    status = wait_session(base, sid)
    check(status["state"] == "done", f"{label}: session finished ({status.get('error')})")
    code, _h, index = request(base, "GET", f"/stream/{sid}/index.m3u8", raw=True)
    text = index.decode()
    check("#EXT-X-ENDLIST" in text, f"{label}: playlist closed with ENDLIST")
    code, _h, seg = request(base, "GET", f"/stream/{sid}/{segments[0]}", raw=True)
    check(code == 200 and len(seg) > 1000, f"{label}: first segment {len(seg)} bytes")
    code, _h, init = request(base, "GET", f"/stream/{sid}/init.mp4", raw=True)
    check(code == 200 and b"ftyp" in init[:16], f"{label}: init segment is fMP4")
    request(base, "DELETE", f"/api/streams/{sid}")
    code, _h, _b = request(base, "GET", f"/api/streams/{sid}")
    check(code == 404, f"{label}: session removed after DELETE")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:8765")
    parser.add_argument("--srt", default="samples/Series/Great Show S01E01.srt")
    args = parser.parse_args()
    base = args.base
    code, _h, system = request(base, "GET", "/api/system")
    check(code == 200 and system["ffmpeg"], "system reports ffmpeg")
    code, headers, script = request(base, "GET", "/static/js/player.js", raw=True)
    check(code == 200 and headers.get("cache-control") == "no-cache" and b"toggleFullscreen" in script, "static scripts are revalidated on every load")
    code, headers, _b = request(base, "GET", "/static/js/player.js", headers={"If-None-Match": headers.get("etag", "")}, raw=True)
    check(code == 304 and headers.get("cache-control") == "no-cache", "static 304 responses carry the same policy")
    code, _h, library = request(base, "GET", "/api/library")
    videos = library["videos"]
    check(len(videos) >= 9, f"library has {len(videos)} videos")
    names = [v["name"] for v in videos]
    check(names.index("Great Show S01E01.mkv") < names.index("Great Show S01E02.mkv"), "natural episode ordering")

    print("\n[direct play]")
    native = by_name(videos, "Native Clip")
    code, _h, info = request(base, "POST", f"/api/videos/{native['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL})
    check(info.get("mode") == "direct", f"native mp4 plays directly ({info.get('reason')})")
    code, headers, body = request(base, "GET", "/api/videos/" + native["id"] + "/file", headers={"Range": "bytes=100-199"})
    check(code == 206 and len(body) == 100 and headers.get("content-range") == f"bytes 100-199/{native['size']}", "range request returns 206 with 100 bytes")
    code, headers, body = request(base, "GET", "/api/videos/" + native["id"] + "/file")
    check(code == 200 and int(headers.get("content-length", "0")) == native["size"], "full file served with content-length")
    code, _h, body = request(base, "GET", "/api/videos/" + native["id"] + "/file", headers={"Range": "bytes=99999999999-"})
    check(code == 416, "unsatisfiable range returns 416")
    webm = by_name(videos, "Web Clip")
    code, _h, info = request(base, "POST", f"/api/videos/{webm['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL})
    check(info.get("mode") == "direct" and info.get("mime") == "video/webm", "webm plays directly")

    print("\n[remux]")
    mkv = by_name(videos, "MKV with AC3")
    code, _h, info = request(base, "POST", f"/api/videos/{mkv['id']}/stream", {"caps_direct": CHROME_LINUX, "caps_mse": CHROME_LINUX})
    check(info.get("mode") == "hls" and info.get("video") == "copy" and info.get("audio") == "encode", f"mkv+ac3 remuxes video and re-encodes audio ({info.get('reason')})")
    hls_flow(base, info, "mkv+ac3")
    hevc = by_name(videos, "Holiday HEVC")
    code, _h, info = request(base, "POST", f"/api/videos/{hevc['id']}/stream", {"caps_direct": CHROME_LINUX, "caps_mse": CHROME_LINUX})
    check(info.get("video") == "encode" and info.get("encoder"), f"hevc transcodes when unsupported (encoder {info.get('encoder')})")
    hls_flow(base, info, "hevc-transcode")
    code, _h, info = request(base, "POST", f"/api/videos/{hevc['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL, "force": "hls"})
    check(info.get("video") == "copy", "hevc remuxes when supported")
    hls_flow(base, info, "hevc-remux")

    print("\n[transcode]")
    mpg = by_name(videos, "Old Recording")
    code, _h, info = request(base, "POST", f"/api/videos/{mpg['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL, "quality": "480"})
    check(info.get("video") == "encode" and info.get("audio") == "encode", f"mpeg2 transcodes ({info.get('reason')})")
    hls_flow(base, info, "mpeg2")
    tenbit = by_name(videos, "Ten Bit Anime")
    code, _h, info = request(base, "POST", f"/api/videos/{tenbit['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL})
    check(info.get("video") == "encode", "10-bit h264 transcodes")
    hls_flow(base, info, "10bit")

    print("\n[seek offset]")
    code, _h, info = request(base, "POST", f"/api/videos/{mpg['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL, "start": 12})
    check(info.get("offset") == 12, "offset honoured")
    hls_flow(base, info, "offset")
    code, _h, info = request(base, "POST", f"/api/videos/{mpg['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL, "start": 999})
    check(23 <= info.get("offset", -1) <= 23.1, "offset clamped to duration - 1")
    request(base, "DELETE", f"/api/streams/{info['sid']}")

    print("\n[thumbnails]")
    code, headers, thumb = request(base, "GET", f"/api/videos/{native['id']}/thumb", raw=True)
    check(code == 200 and thumb[:3] == b"\xff\xd8\xff" and "immutable" in headers.get("cache-control", ""), "thumbnail is jpeg with immutable caching")
    version_before = native["thumb"].rsplit("?", 1)[-1]
    check(version_before.startswith("v=") and version_before.endswith(f"-{int(native['mtime'])}"), f"library lists versioned thumbnail urls ({native['thumb']})")
    thumbs_dir = Path(system["cache_dir"]) / "thumbs"
    local_cache = thumbs_dir.is_dir()
    present = 0
    if local_cache:
        (thumbs_dir / "stale.fail").touch()
        (thumbs_dir / "stale.jpg").write_bytes(b"stale")
        present = len([entry for entry in thumbs_dir.iterdir() if entry.is_file()])
    code, _h, rebuilt = request(base, "POST", "/api/scan", {"thumbs": True})
    check(code == 200 and rebuilt["count"] == len(videos) and rebuilt["thumbs_queued"] == len(videos), f"scan with thumbnail rebuild queues every video ({rebuilt})")
    check(rebuilt["thumbs_cleared"] >= present, f"rebuild clears the whole thumbnail folder ({rebuilt['thumbs_cleared']} removed, {present} present)")
    code, _h, library = request(base, "GET", "/api/library")
    native = by_name(library["videos"], "Native Clip")
    version_after = native["thumb"].rsplit("?", 1)[-1]
    check(version_after == f"v={int(version_before[2:].split('-')[0]) + 1}-{int(native['mtime'])}", f"thumbnail version bumped after rebuild ({native['thumb']})")
    if local_cache:
        deadline = time.time() + 60
        while time.time() < deadline and len(list(thumbs_dir.glob("*.jpg"))) < len(videos):
            time.sleep(0.5)
        check(not (thumbs_dir / "stale.jpg").exists() and not (thumbs_dir / "stale.fail").exists(), "stale thumbnail files removed")
        check(len(list(thumbs_dir.glob("*.jpg"))) >= len(videos), f"every thumbnail regenerated ({len(list(thumbs_dir.glob('*.jpg')))}/{len(videos)})")
    code, _h, thumb = request(base, "GET", f"/api/videos/{native['id']}/thumb", raw=True)
    check(code == 200 and thumb[:3] == b"\xff\xd8\xff", "thumbnail served after rebuild")
    code, _h, plain = request(base, "POST", "/api/scan", {})
    check("thumbs_cleared" not in plain, "plain scan leaves thumbnails alone")
    for _ in range(20):
        code, _h, board = request(base, "GET", f"/api/videos/{native['id']}/storyboard")
        if board["status"] != "pending":
            break
        time.sleep(0.5)
    check(board["status"] == "ready" and board["count"] >= 10, f"storyboard ready with {board.get('count')} frames")
    code, _h, image = request(base, "GET", board["url"], raw=True)
    check(code == 200 and image[:3] == b"\xff\xd8\xff", "storyboard image served")

    print("\n[subtitles]")
    ep2 = by_name(videos, "Great Show S01E02")
    code, _h, tracks = request(base, "GET", f"/api/videos/{ep2['id']}/subtitles")
    by_source = {t["source"]: t["lang"] for t in tracks}
    check(len(tracks) == 2 and by_source.get("Great Show S01E02.es.srt") == "Spanish" and by_source.get("Great Show S01E02.srt") is None, f"two sidecar subtitles discovered: {sorted(by_source)}")
    default_track = next(t for t in tracks if t["default"])
    code, headers, vtt = request(base, "GET", default_track["url"], raw=True)
    check(code == 200 and vtt.startswith(b"WEBVTT") and b"00:00:01.000 --> 00:00:04.000" in vtt and b"{\\an8}" not in vtt and b"<i>italics</i>" in vtt, "srt converted to webvtt")
    check(headers.get("content-type", "").startswith("text/vtt"), "vtt content type")
    srt_bytes = Path(args.srt).read_bytes()
    code, _h, tracks = upload(base, f"/api/videos/{ep2['id']}/subtitles", "Great Show S01E02.de.srt", srt_bytes)
    check(code == 200 and any(t["kind"] == "uploaded" and t["lang"] == "German" for t in tracks), f"uploaded subtitle indexed ({[t['label'] for t in tracks]})")
    uploaded = next(t for t in tracks if t["kind"] == "uploaded")
    code, _h, vtt = request(base, "GET", uploaded["url"], raw=True)
    check(code == 200 and vtt.startswith(b"WEBVTT"), "uploaded subtitle converted to vtt")
    ep3 = by_name(videos, "Great Show S01E03")
    code, _h, tracks = request(base, "GET", f"/api/videos/{ep3['id']}/subtitles")
    check(len(tracks) == 2 and any(t["kind"] == "embedded" and t["lang"] == "English" for t in tracks), f"embedded + sidecar ass tracks listed ({[t['label'] for t in tracks]})")
    embedded = next(t for t in tracks if t["kind"] == "embedded")
    code, _h, vtt = request(base, "GET", embedded["url"], raw=True)
    check(code == 200 and b"Embedded style subtitle" in vtt, "embedded ass extracted to vtt via ffmpeg")
    side_ass = next(t for t in tracks if t["kind"] == "sidecar")
    code, _h, vtt = request(base, "GET", side_ass["url"], raw=True)
    check(code == 200 and b"Embedded style subtitle" in vtt, "sidecar ass converted to vtt")

    print("\n[burn-in]")
    ep1 = by_name(videos, "Great Show S01E01")
    code, _h, tracks = request(base, "GET", f"/api/videos/{ep1['id']}/subtitles")
    burn_id = tracks[0]["id"]
    code, _h, info = request(base, "POST", f"/api/videos/{ep1['id']}/stream", {"caps_direct": FULL, "caps_mse": FULL, "burn": burn_id, "start": 0.5})
    check(info.get("mode") == "hls" and info.get("video") == "encode", "burn-in forces transcode")
    hls_flow(base, info, "burn-in")
    code, _h, info = request(base, "POST", f"/api/videos/{ep1['id']}/stream", {"burn": "nope"})
    check(code == 404, "unknown burn track rejected")

    print("\n[progress & settings]")
    code, _h, _b = request(base, "PUT", f"/api/videos/{native['id']}/progress", {"t": 12.5, "d": 24})
    code, _h, progress = request(base, "GET", f"/api/videos/{native['id']}/progress")
    check(code == 200 and progress["t"] == 12.5, "progress saved")
    code, _h, detail = request(base, "GET", f"/api/videos/{native['id']}")
    check(detail["position"]["t"] == 12.5 and detail["probe"]["video_codec"] == "h264" and "next" in detail, "detail includes position, probe and siblings")
    code, _h, _b = request(base, "DELETE", f"/api/videos/{native['id']}/progress")
    code, _h, progress = request(base, "GET", f"/api/videos/{native['id']}/progress")
    check(progress["t"] == 0, "progress cleared")
    code, _h, settings = request(base, "PUT", "/api/settings", {"quality": "720", "autoplay_next": False})
    check(settings["quality"] == "720" and settings["autoplay_next"] is False, "settings updated")
    code, _h, settings = request(base, "PUT", "/api/settings", {"quality": "original", "autoplay_next": True})
    code, _h, settings = request(base, "PUT", "/api/settings", {"quality": "bogus"})
    check(code == 400, "invalid quality rejected")
    code, _h, deleted = upload(base, f"/api/videos/{ep2['id']}/subtitles", "x.sub", b"garbage")
    code, _h, _b = request(base, "DELETE", f"/api/videos/{ep2['id']}/subtitles/{uploaded['id']}")
    code, _h, tracks = request(base, "GET", f"/api/videos/{ep2['id']}/subtitles")
    check(all(t["id"] != uploaded["id"] for t in tracks), "uploaded subtitle deleted")

    print("\n[folders]")
    code, _h, result = request(base, "POST", "/api/folders", {"path": str(Path("samples/Series").resolve())})
    check(code == 200 and result["count"] == len(videos), f"adding nested folder keeps unique count ({result['count']})")
    code, _h, result = request(base, "POST", "/api/folders", {"path": "/definitely/not/here"})
    check(code == 400, "invalid folder rejected")

    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILURES'}")
    for item in failures:
        print("  - " + item)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
