from __future__ import annotations

import re
from pathlib import Path
from typing import Iterator

from starlette.requests import Request
from starlette.responses import Response, StreamingResponse

CHUNK = 1 << 20
RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def parse_range(header: str | None, size: int) -> tuple[int, int] | str | None:
    if not header:
        return None
    match = RANGE_RE.match(header.strip())
    if not match:
        return "invalid"
    start_text, end_text = match.groups()
    if not start_text and not end_text:
        return "invalid"
    if not start_text:
        length = int(end_text)
        if length == 0:
            return "invalid"
        start = max(0, size - length)
        end = size - 1
    else:
        start = int(start_text)
        end = min(int(end_text), size - 1) if end_text else size - 1
    if start >= size or start > end:
        return "invalid"
    return start, end


def iter_file(path: Path, start: int, length: int) -> Iterator[bytes]:
    with open(path, "rb") as handle:
        handle.seek(start)
        remaining = length
        while remaining > 0:
            chunk = handle.read(min(CHUNK, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def file_response(path: Path, media_type: str, request: Request | None = None, cache_control: str = "no-cache") -> Response:
    size = path.stat().st_size
    range_header = request.headers.get("range") if request is not None else None
    parsed = parse_range(range_header, size)
    base_headers = {"Accept-Ranges": "bytes", "Cache-Control": cache_control}
    if parsed == "invalid":
        return Response(status_code=416, headers={**base_headers, "Content-Range": f"bytes */{size}"})
    head = request is not None and request.method == "HEAD"
    if parsed is None:
        headers = {**base_headers, "Content-Length": str(size)}
        if head:
            return Response(status_code=200, media_type=media_type, headers=headers)
        return StreamingResponse(iter_file(path, 0, size), media_type=media_type, headers=headers)
    start, end = parsed
    length = end - start + 1
    headers = {**base_headers, "Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(length)}
    if head:
        return Response(status_code=206, media_type=media_type, headers=headers)
    return StreamingResponse(iter_file(path, start, length), status_code=206, media_type=media_type, headers=headers)
