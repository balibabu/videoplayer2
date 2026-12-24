import { api } from "./api.js";
import { h, local, svg } from "./dom.js";
import { showModal, switchControl, selectControl, toast } from "./ui.js";

const SERVER_DEFAULTS = {
  autoplay_next: true,
  resume: true,
  quality: "original",
  prefer_hw: true,
  subtitle_langs: ["en"],
  subtitle_size: "normal",
  subtitle_render: "custom",
  sidebar: false,
};

const LOCAL_DEFAULTS = {
  volume: 1,
  muted: false,
  speed: 1,
  sort: "name",
  order: "asc",
  grouped: true,
};

const SUB_SCALES = { small: 0.8, normal: 1, large: 1.25, huge: 1.55 };

export const settings = {
  server: { ...SERVER_DEFAULTS },
  local: { ...LOCAL_DEFAULTS, ...local.get("local", {}) },
  system: null,
  listeners: new Set(),
};

export async function loadSettings() {
  const [server, system] = await Promise.all([api.get("/api/settings").catch(() => ({})), api.get("/api/system").catch(() => null)]);
  settings.server = { ...SERVER_DEFAULTS, ...server };
  settings.system = system;
  applySubtitleScale();
}

export async function updateServer(values) {
  Object.assign(settings.server, values);
  notify();
  try {
    settings.server = { ...SERVER_DEFAULTS, ...(await api.put("/api/settings", values)) };
  } catch (error) {
    toast(error.message, { type: "error" });
  }
  notify();
}

export function updateLocal(values) {
  Object.assign(settings.local, values);
  local.set("local", { ...settings.local });
  notify();
}

export function subscribe(listener) {
  settings.listeners.add(listener);
  return () => settings.listeners.delete(listener);
}

function notify() {
  applySubtitleScale();
  for (const listener of settings.listeners) listener(settings);
}

function applySubtitleScale() {
  document.documentElement.style.setProperty("--sub-scale", String(SUB_SCALES[settings.server.subtitle_size] || 1));
}

export function preferredSubtitle(tracks) {
  if (!tracks || !tracks.length) return null;
  const playable = tracks.filter((t) => !t.bitmap);
  if (!playable.length) return null;
  const forced = playable.find((t) => t.default);
  const langs = (settings.server.subtitle_langs || []).map((code) => code.trim().toLowerCase()).filter(Boolean);
  const byLang = langs.map((code) => playable.find((t) => (t.srclang || "").toLowerCase() === code || (t.lang || "").toLowerCase() === code)).find(Boolean);
  return forced || byLang || null;
}

const SHORTCUTS = [
  ["Space / K", "Play / pause"],
  ["J / ←", "Back 5 seconds"],
  ["L / →", "Forward 5 seconds"],
  ["↑ / ↓", "Volume (up to 200%)"],
  ["M", "Mute"],
  ["F", "Fullscreen"],
  ["C", "Cycle subtitles"],
  ["A", "Cycle audio tracks"],
  ["< / >", "Playback speed"],
  ["0 – 9", "Jump to 0–90 %"],
  [", / .", "Step one frame (paused)"],
  ["N / P", "Next / previous video"],
  ["X", "Save snapshot"],
  ["?", "Keyboard shortcuts"],
];

export function shortcutsList() {
  return h("div", { class: "shortcuts" }, SHORTCUTS.map(([key, action]) => h("div", {}, h("span", {}, action), h("kbd", {}, key))));
}

export function openShortcuts() {
  showModal({ title: "Keyboard shortcuts", wide: true, body: shortcutsList() });
}

export function openSettings() {
  const server = settings.server;
  const info = settings.system || {};
  const langs = h("div", { class: "field" }, h("label", {}, "Preferred subtitle languages"), h("input", { class: "input", value: (server.subtitle_langs || []).join(", "), placeholder: "en, es, de", onchange: (event) => updateServer({ subtitle_langs: event.target.value.split(",").map((code) => code.trim().toLowerCase()).filter(Boolean) }) }), h("div", { class: "hint" }, "Comma-separated language codes. Tracks are picked automatically when available."));
  const body = h("div", {},
    h("div", { class: "settings-group" }, h("h3", {}, "Playback"),
      switchControl("Autoplay next video", server.autoplay_next, (value) => updateServer({ autoplay_next: value }), "Start the next file in the folder when a video ends"),
      switchControl("Resume where you left off", server.resume, (value) => updateServer({ resume: value }), "Saved per video, even across browsers"),
      selectControl("Transcode quality", server.quality, [["original", "Source resolution"], ["1080", "1080p"], ["720", "720p"], ["480", "480p"]], (value) => updateServer({ quality: value }), "Only used when a video must be converted"),
      switchControl("Hardware encoding", server.prefer_hw, (value) => updateServer({ prefer_hw: value }), info.hw_encoder ? `Using ${info.hw_encoder} when available` : "No hardware encoder detected; software x264 is used"),
      switchControl("Show “Up next” sidebar", server.sidebar, (value) => { updateLocal({ sidebar: value }); updateServer({ sidebar: value }); }),
    ),
    h("div", { class: "settings-group" }, h("h3", {}, "Subtitles"),
      langs,
      selectControl("Subtitle size", server.subtitle_size, [["small", "Small"], ["normal", "Normal"], ["large", "Large"], ["huge", "Huge"]], (value) => updateServer({ subtitle_size: value })),
      switchControl("Custom subtitle style", server.subtitle_render === "custom", (value) => updateServer({ subtitle_render: value ? "custom" : "native" }), "Off uses the browser's built-in rendering"),
    ),
    h("div", { class: "settings-group" }, h("h3", {}, "Library"),
      switchControl("Group by folder", settings.local.grouped, (value) => updateLocal({ grouped: value })),
    ),
  );
  if (info.version) {
    body.append(h("div", { class: "settings-group" }, h("h3", {}, "System"), h("div", { class: "sysinfo" },
      h("span", {}, "pyvid"), h("b", {}, info.version),
      h("span", {}, "ffmpeg"), h("b", {}, info.ffmpeg ? (info.ffmpeg_version || "available") : "not found — transcoding and thumbnails are limited"),
      h("span", {}, "Hardware encoder"), h("b", {}, info.hw_encoder || "none (software)"),
      h("span", {}, "Subtitle burn-in"), h("b", {}, info.subtitle_burn ? "available" : "unavailable"),
      h("span", {}, "Cache"), h("b", {}, info.cache_dir || ""),
    )));
  }
  const footer = h("button", { class: "btn primary", onclick: () => modal.close() }, "Done");
  const modal = showModal({ title: "Settings", body, footer, wide: true });
}

export function folderRows(folders, onRemove) {
  return h("div", { class: "folder-list" }, folders.map((folder) => h("div", { class: "folder-item" }, svg("folderPlus"), h("span", { class: "path" }, folder.path), h("small", {}, folder.recursive ? "recursive" : "top level"), h("button", { class: "icon-btn sm", title: "Remove", onclick: () => onRemove(folder) }, svg("close")))));
}

export async function removeFolder(folder, onDone) {
  try {
    const result = await api.del("/api/folders", { path: folder.path });
    if (onDone) onDone(result);
  } catch (error) {
    toast(error.message, { type: "error" });
  }
}

export function openAddFolder(options = {}) {
  const { onDone = null, showList = true } = options;
  let folders = (settings.system && settings.system.folders) || [];
  const pathInput = h("input", { class: "input", placeholder: "/path/to/your/videos", spellcheck: "false" });
  const recursiveInput = h("input", { type: "checkbox", checked: true });
  const list = h("div", {});
  const renderList = () => {
    list.innerHTML = "";
    if (showList && folders.length) list.append(h("div", { class: "field", style: { marginTop: "18px" } }, h("label", {}, "Your folders"), folderRows(folders, async (folder) => {
      await removeFolder(folder, (result) => { folders = result.folders; renderList(); if (onDone) onDone(result); });
    })));
  };
  renderList();
  const browse = h("button", { class: "btn", onclick: async () => {
    browse.disabled = true;
    try {
      const result = await api.post("/api/folders/pick");
      if (result.path) pathInput.value = result.path;
    } catch (error) {
      toast(error.message, { type: "error" });
    } finally {
      browse.disabled = false;
    }
  } }, "Browse…");
  if (!settings.system || !settings.system.has_tk) browse.style.display = "none";
  const add = h("button", { class: "btn primary", onclick: async () => {
    const path = pathInput.value.trim();
    if (!path) return;
    add.disabled = true;
    try {
      const result = await api.post("/api/folders", { path, recursive: recursiveInput.checked });
      settings.system && (settings.system.folders = result.folders);
      toast(result.added ? `Added ${result.added} videos` : "Folder added", { type: "ok" });
      if (onDone) onDone(result);
      modal.close();
    } catch (error) {
      toast(error.message, { type: "error", duration: 6000 });
    } finally {
      add.disabled = false;
    }
  } }, "Add folder");
  pathInput.classList.add("grow");
  const body = h("div", {},
    h("div", { class: "field" }, h("label", {}, "Folder path"), h("div", { class: "row" }, pathInput),
      h("div", { class: "hint" }, "Scanned recursively. Hidden folders are skipped. You can also pass a folder on the command line: ", h("code", {}, "uv run pyvid /path/to/videos"))),
    h("div", { class: "row" }, h("label", { class: "switch" }, recursiveInput, h("span")), h("span", { style: { color: "var(--muted)", fontSize: "13px" } }, "Include subfolders"), h("span", { class: "grow" }), browse),
    list,
  );
  const footer = h("button", { class: "btn", onclick: () => modal.close() }, "Cancel");
  const modal = showModal({ title: "Add a folder", body, footer: [footer, add] });
  pathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") add.click();
  });
  setTimeout(() => pathInput.focus(), 30);
}
