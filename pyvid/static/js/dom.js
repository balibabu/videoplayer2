const PROPS = new Set(["value", "checked", "disabled", "selected", "muted", "volume", "loop", "autoplay", "controls", "preload", "poster", "playsinline"]);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (PROPS.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

const ICONS = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>',
  prev: '<path d="M6 6h2v12H6zm3.5 6L18 6v12z"/>',
  next: '<path d="M16 6h2v12h-2zM6 6l8.5 6L6 18z"/>',
  replay: '<path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/>',
  volumeHigh: '<path d="M3 9v6h4l5 5V4L7 9zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/>',
  volumeLow: '<path d="M3 9v6h4l5 5V4L7 9zm10.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/>',
  volumeMute: '<path d="M16.5 12a4.5 4.5 0 0 0-2.5-4v2.2l2.5 2.5zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6zM4.3 3L3 4.3 7.7 9H3v6h4l5 5v-6.7l4.7 4.7a8.9 8.9 0 0 1-2.7 1.4v2.1a11 11 0 0 0 4.1-2l2 2L17.3 20z"/>',
  subtitles: '<path d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM6 13h5v2H6zm9 4H6v-2h9zm4 0h-3v-2h3zm0-4h-9v-2h9z"/>',
  audio: '<path d="M12 3a9 9 0 0 0-9 9h3a6 6 0 1 1 6 6v3a9 9 0 0 0 0-18zm-1 5v6l4-3zm-2-1.5L4.5 11 9 15.5zm7 0V15.5L19.5 11z"/>',
  settings: '<path d="M19.1 12.9a7.7 7.7 0 0 0 .1-1 7.7 7.7 0 0 0-.1-1l2.1-1.6a.5.5 0 0 0 .1-.7l-2-3.4a.5.5 0 0 0-.6-.2l-2.5 1a7.6 7.6 0 0 0-1.7-1l-.4-2.6a.5.5 0 0 0-.5-.4h-4a.5.5 0 0 0-.5.4l-.4 2.6a7.6 7.6 0 0 0-1.7 1l-2.5-1a.5.5 0 0 0-.6.2l-2 3.4a.5.5 0 0 0 .1.7L4 10a7.7 7.7 0 0 0 0 2l-2.1 1.6a.5.5 0 0 0-.1.7l2 3.4a.5.5 0 0 0 .6.2l2.5-1a7.6 7.6 0 0 0 1.7 1l.4 2.6a.5.5 0 0 0 .5.4h4a.5.5 0 0 0 .5-.4l.4-2.6a7.6 7.6 0 0 0 1.7-1l2.5 1a.5.5 0 0 0 .6-.2l2-3.4a.5.5 0 0 0-.1-.7zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>',
  fullscreen: '<path d="M7 14H5v5h5v-2H7zm-2-4h2V7h3V5H5zm12 7h-3v2h5v-5h-2zM14 5v2h3v3h2V5z"/>',
  exitFullscreen: '<path d="M5 16h3v3h2v-5H5zm3-8H5v2h5V5H8zm6 11h2v-3h3v-2h-5zm2-11V7h-3V5h5v5h-2z"/>',
  pip: '<path d="M19 7h-8v6h8zm2-4H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18z"/>',
  screenshot: '<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM9 3l-1.8 2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3zm3 14a5 5 0 1 1 0-10 5 5 0 0 1 0 10z"/>',
  back: '<path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/>',
  search: '<path d="M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/>',
  refresh: '<path d="M17.6 6.4A8 8 0 1 0 19.7 14h-2.1a6 6 0 1 1-1.4-6.3L13 11h7V4z"/>',
  folderPlus: '<path d="M20 6h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-2 8h-3v3h-2v-3h-3v-2h3V9h2v3h3z"/>',
  close: '<path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/>',
  check: '<path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>',
  flame: '<path d="M13.5.7s.8 3.1.8 5.6c0 2.4-1.6 4.3-4 4.3S8 8.7 8 6.3l.1-.9C5.9 8.4 5 11.6 5 14a7 7 0 0 0 14 0c0-4.7-2.3-8.9-5.5-13.3zM12 20a3 3 0 0 1-3-3c0-2 1.6-3.6 4-5 .4 1.8 2 2.6 2 5a3 3 0 0 1-3 3z"/>',
  upload: '<path d="M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z"/>',
  trash: '<path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/>',
  info: '<path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16z"/>',
  list: '<path d="M3 13h2v-2H3zm0 4h2v-2H3zm0-8h2V7H3zm4 4h14v-2H7zm0 4h14v-2H7zM7 7v2h14V7z"/>',
  film: '<path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/>',
  keyboard: '<path d="M20 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm-9 3h2v2h-2zm0 3h2v2h-2zM8 8h2v2H8zm0 3h2v2H8zm-1 4H5v-2h2zm6 0H9v-2h4zm6 0h-4v-2h2v-1h2zm-2-3h2v2h-2zm0-4h2v2h-2z"/>',
  sidebar: '<path d="M3 5h18v14H3zm10 2H5v10h8z"/>',
  speed: '<path d="M20.4 8.4A10 10 0 0 0 12 4a10 10 0 0 0-8.4 4.4 10 10 0 0 0-1.5 6.3l.3 1.3h19.2l.3-1.3a10 10 0 0 0-1.5-6.3zM12 15a3 3 0 0 1-2.4-4.8l-1.2-3.3 1.7-.7 1.2 3.4a3 3 0 1 1 .7 5.4z"/>',
  library: '<path d="M4 6H2v14a2 2 0 0 0 2 2h14v-2H4zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-1 9h-4v4h-2v-4H9V9h4V5h2v4h4z"/>',
  eye: '<path d="M12 4.5C7 4.5 2.7 7.6 1 12c1.7 4.4 6 7.5 11 7.5s9.3-3.1 11-7.5c-1.7-4.4-6-7.5-11-7.5zM12 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/>',
  clock: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h-2v6l5.2 3.1 1-1.6-4.2-2.5z"/>',
};

export function svg(name) {
  const wrap = document.createElement("span");
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return wrap.firstChild;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export const MAX_VOLUME = 2;

export function thumbUrl(video) {
  return video.thumb || `/api/videos/${video.id}/thumb?v=${Math.floor(video.mtime || 0)}`;
}

export function fmtTime(seconds, forceHours = false) {
  if (seconds === null || seconds === undefined || !isFinite(seconds)) return "--:--";
  seconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const padded = hours > 0 || forceHours;
  const mm = padded ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(secs).padStart(2, "0");
  return padded ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function fmtSize(bytes) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[index]}`;
}

export function fmtSpeed(value) {
  return value ? `${value.toFixed(1)}×` : "";
}

const QUALITY_STEPS = [[2160, "4K"], [1440, "1440p"], [1080, "1080p"], [720, "720p"], [480, "480p"]];

export function qualityLabel(probe) {
  if (!probe || !probe.height) return "";
  for (const [height, label] of QUALITY_STEPS) {
    if (Math.abs(probe.height - height) <= 16) return label;
  }
  return `${probe.height}p`;
}

export function codecLabel(probe) {
  if (!probe || !probe.video_codec) return "";
  const names = { h264: "H.264", hevc: "HEVC", vp9: "VP9", vp8: "VP8", av1: "AV1", mpeg2video: "MPEG-2", mpeg4: "MPEG-4", vc1: "VC-1", flv1: "FLV1", msmpeg4v3: "WMV", wmv3: "WMV", rv40: "RealVideo", theora: "Theora", h264_hi10: "Hi10P" };
  return names[probe.video_codec] || probe.video_codec.toUpperCase();
}

export function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

export function renderCue(text) {
  return escapeHtml(text).replace(/&lt;(\/?)(i|b|u|em|strong)&gt;/g, (_match, close, tag) => `<${close}${tag === "em" ? "i" : tag === "strong" ? "b" : tag}>`);
}

export const local = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem("pyvid." + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("pyvid." + key, JSON.stringify(value));
    } catch {}
  },
};
