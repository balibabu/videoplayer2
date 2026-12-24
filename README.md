# pyvid

A self-hosted video library that plays in your browser. Point it at a folder, open the URL it prints, and watch — on your laptop or anything else on your network.

```
uv run pyvid /path/to/your/videos
```

```
  pyvid 0.1.0

  Open http://127.0.0.1:8000  (Ctrl+C to stop)
```

Or set it up once in a `.env` file (`cp .env.example .env`) with your folder, port, host and an optional username and password, then just run `uv run pyvid`. See [Configuration](#configuration-env).

## Features

**Playback that just works.** Every file is probed and matched against what *your* browser can actually decode:

| Situation | What pyvid does |
| --- | --- |
| MP4 / WebM the browser plays natively | Streams the original file with HTTP range requests — zero conversion |
| MKV, AVI, TS, FLV… with H.264/AAC inside | **Remuxes** the stream to fMP4 on the fly (no re-encoding, near-instant) |
| HEVC, MPEG-2, MPEG-4, Theora, 10-bit H.264, AC3/DTS audio… | **Transcodes** to H.264/AAC with ffmpeg, using NVENC / VideoToolbox / QSV / AMF when available |
| Subtitles your browser can't render (PGS and other bitmap tracks) | Burns them into the picture |

Transcoded streams are delivered as HLS via [hls.js](https://github.com/video-dev/hls.js) (vendored, no CDN). Seeking into a part that has not been converted yet simply restarts the conversion at that point.

**Library**
- Grid of thumbnails taken from the **50 % mark** of every video, cached in a per-file cache folder; **Refresh** rescans the folders and regenerates every thumbnail
- Hover the timeline for a **storyboard preview** of what is at that moment (generated in the background)
- Search, sort by name / date / size / duration, folder filters, grouping by folder, "Play all"
- "Continue watching" with resume positions (saved server-side, so they follow you across browsers)
- Episode and year detection (`Show.S02E03.1080p.mkv` → `Great Show · S02E03`)

**Subtitles**
- Sidecar files are picked up automatically: `Movie.srt`, `Movie.en.srt`, `Movie.English.srt`, or anything in `subtitles/`, `subs/` next to the video
- Embedded text tracks (SRT/ASS/SSA/MovText) are extracted and converted to WebVTT
- Upload an `.srt`, `.vtt`, `.ass`, `.ssa`, `.sub` or `.smi` file from the player; uploaded copies live in the cache, your media folder is never modified
- Preferred languages, custom subtitle style (size, background) or your browser's native rendering
- Burn any track into the video for files whose subtitles cannot be shown as text

**Player**
- Keyboard shortcuts, double-click fullscreen, picture-in-picture, playback speed, frame stepping, snapshot
- "Up next" sidebar with the rest of the folder (off by default; enable it in Settings — it tucks away while fullscreen) and autoplay with countdown
- Audio track selection, volume and speed remembered
- **Volume boost up to 200 %** like VLC: anything above 100 % is amplified through the Web Audio API, with the speaker icon and slider turning amber while boosted
- Auto-hiding controls, mobile-friendly touch seeking

## Requirements

- [uv](https://docs.astral.sh/uv/) (Python 3.10+ is fetched automatically if missing)
- Nothing else: ffmpeg binaries are bundled through `imageio-ffmpeg`, probing and thumbnails use PyAV, `hls.js` is vendored

If a system `ffmpeg` is on your `PATH` it is preferred; set `PYVID_FFMPEG=/path/to/ffmpeg` to force one.

## Usage

```
uv run pyvid [folder ...] [options]
```

| Option | Description |
| --- | --- |
| `folder` | One or more folders to add to the library (scanned recursively); defaults to `PYVID_FOLDERS` from the env file |
| `--env-file` | Settings file to load, default `.env` in the current directory |
| `--host` | Bind address, default `127.0.0.1`. Use `0.0.0.0` to share on your LAN |
| `--port` | Preferred port, default `8000`; the next free one is used if busy |
| `--browser` / `--no-browser` | Open the browser automatically (default) or not |
| `--recursive` / `--no-recursive` | Scan folders added at startup recursively (default) or only their top level |
| `--cache-dir` | Where thumbnails, storyboards, uploaded subtitles, settings and resume positions live |
| `--log-level` | uvicorn log level |

Run `uv run pyvid` with no arguments to start with an empty library and add folders from the web interface (a native folder picker is offered when your Python build includes tkinter; otherwise type or paste a path).

The default cache location is `~/.cache/pyvid` (Linux), `~/Library/Caches/pyvid` (macOS) or `%LOCALAPPDATA%\pyvid` (Windows). Delete it to rebuild everything.

### Configuration (`.env`)

```
cp .env.example .env
```

Every option has a matching environment variable, so the whole setup can live in a `.env` file next to where you run `pyvid`:

| Variable | Default | Description |
| --- | --- | --- |
| `PYVID_FOLDERS` | *(empty)* | Folders added at startup, scanned recursively. Several are separated by `:` (`;` on Windows) |
| `PYVID_HOST` | `127.0.0.1` | Bind address; `0.0.0.0` to share on your network |
| `PYVID_PORT` | `8000` | Preferred port; the next free one is used if busy |
| `PYVID_USERNAME` | *(empty)* | Basic auth username. Auth is enabled only when both username and password are set |
| `PYVID_PASSWORD` | *(empty)* | Basic auth password |
| `PYVID_CACHE_DIR` | platform default | Cache location |
| `PYVID_LOG_LEVEL` | `warning` | uvicorn log level |
| `PYVID_NO_BROWSER` | `false` | `true` to skip opening the browser |
| `PYVID_NO_RECURSIVE` | `false` | `true` to scan only the top level of `PYVID_FOLDERS` |
| `PYVID_FFMPEG` | *(auto)* | Use a specific ffmpeg binary instead of the bundled one |

Precedence is **command-line flags > environment variables > `.env` > defaults**, so `uv run pyvid --port 9000` overrides the file and `PYVID_PORT=9000 uv run pyvid` overrides it too. Use `--env-file PATH` to load a different file. Invalid values are reported at startup with the variable name (`Configuration error: PYVID_PORT must be a whole number, got 'eight'`).

**Basic auth** protects the whole site — pages, API, thumbnails, HLS segments and subtitle files all return `401` until the browser has the credentials, which it asks for once per session and then sends with every request. Username and password must be set together; starting with only one of them is a configuration error. Credentials travel unencrypted with HTTP Basic auth, so only use it on a network you trust. pyvid prints a warning when it is bound to `0.0.0.0` without a password.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` / `K` | Play / pause |
| `J` / `←`, `L` / `→` | Seek 5 s (hold `Shift` for 15 s) |
| `↑` / `↓` | Volume in 5 % steps, up to 200 % |
| `M` | Mute |
| `F` | Fullscreen |
| `C` | Cycle subtitles |
| `A` | Cycle audio tracks |
| `<` / `>` | Playback speed |
| `0`–`9` | Jump to 0–90 % |
| `,` / `.` | Step one frame while paused |
| `N` / `P` | Next / previous video |
| `X` | Save a snapshot of the current frame |
| `?` | Show this list |

## How it decides what to do

1. The browser reports which codecs it can play (`canPlayType`) and which it can feed to Media Source Extensions.
2. The server probes the file with PyAV: container, codecs, pixel format, bit depth, audio tracks, subtitle tracks.
3. If container, video codec, pixel format and audio codec are all natively playable the file is streamed as-is. Otherwise the video stream is copied when possible (remux) and only re-encoded when the browser cannot decode it; audio is likewise copied or converted to AAC. The chosen mode is shown in the player ("Direct play", "Remuxing", "Transcoding").

Settings let you cap the transcode resolution (source, 1080p, 720p, 480p), toggle hardware encoding, or force transcoding.

## Development

```
uv sync
uv run python scripts/make_samples.py samples         # synthetic clips for every play path
bash scripts/fetch_big_buck_bunny.sh samples          # real film: MP4, OGV and Cinepack AVI
uv run pyvid samples --no-browser --port 8765
uv run python scripts/smoke_test.py                   # API-level checks
uv run python scripts/env_test.py                     # .env loading, precedence, basic auth (starts its own servers)
node scripts/dom_test.mjs                             # UI smoke test in jsdom (needs `npm i jsdom esbuild` in $JSDOM_DIR)
node scripts/browser_test.mjs                         # real playback in headless Chromium (needs playwright)
```

The three server-based suites read `PYVID_USERNAME` / `PYVID_PASSWORD` from their environment and send them as basic auth, so they can be run against a password-protected server.

Big Buck Bunny is © Blender Foundation, licensed under Creative Commons Attribution 3.0.

## Credits

- [hls.js](https://github.com/video-dev/hls.js) — Apache License 2.0, vendored at `pyvid/static/hls.min.js`
- [PyAV](https://pyav.org), [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg), [FastAPI](https://fastapi.tiangolo.com), [uvicorn](https://www.uvicorn.org), [python-dotenv](https://github.com/theskumar/python-dotenv)
