const MIME_TYPES = {
  h264: ['video/mp4; codecs="avc1.64001f"', 'video/mp4; codecs="avc1.42E01E"'],
  hevc: ['video/mp4; codecs="hvc1.1.6.L93.B0"', 'video/mp4; codecs="hev1.1.6.L93.B0"'],
  vp8: ['video/webm; codecs="vp8"', 'video/mp4; codecs="vp08.00.10.08"'],
  vp9: ['video/mp4; codecs="vp09.00.10.08"', 'video/webm; codecs="vp9"'],
  av1: ['video/mp4; codecs="av01.0.05M.08"', 'video/webm; codecs="av01.0.05M.08"'],
  aac: ['audio/mp4; codecs="mp4a.40.2"'],
  mp3: ['audio/mp4; codecs="mp4a.6B"', 'audio/mpeg'],
  opus: ['audio/mp4; codecs="opus"', 'audio/webm; codecs="opus"'],
  vorbis: ['audio/webm; codecs="vorbis"', 'audio/mp4; codecs="vorbis"'],
  flac: ['audio/mp4; codecs="flac"'],
  ac3: ['audio/mp4; codecs="ac-3"', 'audio/mp4; codecs="ec-3"'],
};

async function request(method, path, body) {
  const options = { method, headers: {}, keepalive: true };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const type = response.headers.get("content-type") || "";
  const payload = type.includes("json") ? await response.json() : await response.text();
  if (!response.ok) {
    const detail = typeof payload === "object" && payload !== null ? payload.detail : payload;
    throw new Error(typeof detail === "string" ? detail : `${response.status} ${response.statusText}`);
  }
  return payload;
}

export const api = {
  get: (path) => request("GET", path),
  post: (path, body = {}) => request("POST", path, body),
  put: (path, body = {}) => request("PUT", path, body),
  del: (path, body = {}) => request("DELETE", path, body),
  async upload(path, file) {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(path, { method: "POST", body: form });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || "Upload failed");
    return payload;
  },
};

function supports(types, probe) {
  return types.some((type) => probe(type) !== "");
}

export function capabilities() {
  const video = document.createElement("video");
  const mse = window.MediaSource && typeof MediaSource.isTypeSupported === "function" ? (type) => (MediaSource.isTypeSupported(type) ? "probably" : "") : () => "";
  const canPlay = (type) => video.canPlayType(type);
  const direct = {};
  const stream = {};
  for (const [key, types] of Object.entries(MIME_TYPES)) {
    direct[key] = supports(types, canPlay);
    const mp4Types = types.filter((type) => type.startsWith("video/mp4") || type.startsWith("audio/mp4"));
    stream[key] = supports(mp4Types, mse) || supports(mp4Types, canPlay);
  }
  return { direct, mse: stream };
}

export function hlsSupported() {
  return Boolean(window.Hls && window.Hls.isSupported && window.Hls.isSupported());
}

export function nativeHls() {
  const video = document.createElement("video");
  return video.canPlayType("application/vnd.apple.mpegurl") !== "";
}
