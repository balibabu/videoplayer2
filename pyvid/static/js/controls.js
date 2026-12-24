import { api } from "./api.js";
import { h, svg, clamp, fmtTime, qualityLabel, codecLabel, thumbUrl, MAX_VOLUME } from "./dom.js";
import { openMenu, toast } from "./ui.js";
import { settings, openSettings, openShortcuts } from "./settings.js";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function ctrl(iconName, label, onClick, extraClass = "") {
  return h("button", { class: `ctrl ${extraClass}`, "aria-label": label, onclick: onClick }, svg(iconName), h("span", { class: "hint" }, label));
}

function replaceIcon(button, name) {
  const current = button.querySelector("svg");
  if (current) current.replaceWith(svg(name));
}

export function buildControls(player) {
  const video = player.video;
  const subsText = h("div", { class: "subs-text", style: { display: "none" } });
  const center = h("div", { class: "center" });
  const modeChip = h("span", { class: "mode-chip direct", style: { display: "none" } });
  const sidebarList = h("div", { class: "list" });
  const sidebar = h("aside", { class: "sidebar" }, h("div", { class: "head" }, h("div", {}, h("h3", {}, "Up next"), h("small", {}, "This folder")), h("button", { class: "icon-btn", "aria-label": "Close sidebar", onclick: () => player.toggleSidebar(false) }, svg("close"))), sidebarList);

  const back = h("button", { class: "icon-btn", "aria-label": "Back to library", title: "Back (Esc)", onclick: () => player.back() }, svg("back"));
  const titleText = h("b", {}, "Loading…");
  const titleMeta = h("small", {});
  const sidebarToggle = h("button", { class: "icon-btn", "aria-label": "Toggle sidebar", title: "Up next", onclick: () => player.toggleSidebar() }, svg("sidebar"));
  const subsBtn = h("button", { class: "icon-btn", "aria-label": "Subtitles (C)", title: "Subtitles (C)", onclick: (event) => player.openSubsMenu(event.currentTarget) }, svg("subtitles"));
  const audioBtn = h("button", { class: "icon-btn", "aria-label": "Audio track (A)", title: "Audio track (A)", style: { display: "none" }, onclick: (event) => player.openAudioMenu(event.currentTarget) }, svg("audio"));
  const shortcutsBtn = h("button", { class: "icon-btn", "aria-label": "Keyboard shortcuts (?)", title: "Keyboard shortcuts (?)", onclick: () => openShortcuts() }, svg("keyboard"));
  const settingsBtn = h("button", { class: "icon-btn", "aria-label": "Settings", title: "Settings", onclick: () => openSettings() }, svg("settings"));
  const top = h("div", { class: "pbar top" }, back, h("div", { class: "title" }, titleText, titleMeta), h("div", { class: "ctrls" }, modeChip, sidebarToggle, audioBtn, subsBtn, shortcutsBtn, settingsBtn));

  const buffered = h("div", { class: "buffered" });
  const pending = h("div", { class: "pending", style: { display: "none" } });
  const played = h("div", { class: "played" });
  const handle = h("div", { class: "handle" });
  const track = h("div", { class: "track" }, buffered, pending, played, handle);
  const previewFrame = h("div", { class: "frame" });
  const previewTime = h("span", { class: "ptime" }, "0:00");
  const preview = h("div", { class: "preview" }, previewFrame, previewTime);
  const seek = h("div", { class: "seek", role: "slider", "aria-label": "Seek", tabindex: "0" }, preview, track);

  const playBtn = ctrl("play", "Play (Space)", () => player.togglePlay());
  const prevBtn = ctrl("prev", "Previous (P)", () => player.prev());
  const nextBtn = ctrl("next", "Next (N)", () => player.next());
  const volumeIcon = h("button", { class: "ctrl small", "aria-label": "Mute (M)", title: "Mute (M)", onclick: () => player.toggleMute() }, svg("volumeHigh"), h("span", { class: "hint" }, "Mute (M)"));
  const volumeSlider = h("input", { type: "range", min: "0", max: String(MAX_VOLUME), step: "0.05", value: String(player.volumeLevel()), "aria-label": "Volume", oninput: () => player.setVolume(Number(volumeSlider.value)), onchange: () => player.setVolume(Number(volumeSlider.value), { persist: true }) });
  const volumeLabel = h("span", { class: "vol-label", "aria-hidden": "true" }, `${Math.round(player.volumeLevel() * 100)}%`);
  const volume = h("div", { class: "volume" }, volumeIcon, volumeSlider, volumeLabel);
  const timeNow = h("span", {}, "0:00");
  const timeTotal = h("span", {}, "0:00");
  const time = h("div", { class: "time" }, timeNow, " / ", timeTotal);
  const speedBtn = h("button", { class: "ctrl small", "aria-label": "Playback speed", title: "Speed (< >)", onclick: (event) => player.openSpeedMenu(event.currentTarget) }, h("span", {}, `${settings.local.speed}×`), h("span", { class: "hint" }, "Speed (< >)"));
  const subsCtrl = ctrl("subtitles", "Subtitles (C)", (event) => player.openSubsMenu(event.currentTarget), "optional");
  const pipBtn = ctrl("pip", "Picture in picture", () => player.togglePip(), "optional");
  const shotBtn = ctrl("screenshot", "Save snapshot (X)", () => player.screenshot(), "optional");
  const fsBtn = ctrl("fullscreen", "Fullscreen (F)", () => player.toggleFullscreen());
  const bottom = h("div", { class: "pbar bottom" }, seek, h("div", { class: "row", style: { flexWrap: "nowrap" } }, playBtn, prevBtn, nextBtn, volume, time, h("span", { class: "grow" }), speedBtn, subsCtrl, bottomAudioCtrl(player), pipBtn, shotBtn, fsBtn));

  const shield = h("div", { class: "stage-shield", onclick: (event) => { if (event.target === shield) player.togglePlay(); }, ondblclick: (event) => { if (event.target === shield) player.toggleFullscreen(); } });
  const hud = h("div", { class: "hud", "aria-live": "polite" });
  const stage = h("div", { class: "stage" }, video, h("div", { class: "subs-layer" }, subsText), shield, center, hud, top, bottom);
  const el = h("div", { class: "player" }, stage, sidebar);
  player.root.append(el);
  bindSeek(player, seek, { buffered, pending, played, handle, preview, previewFrame, previewTime });
  return { el, subsText, center, hud, modeChip, sidebar, sidebarList, titleText, titleMeta, audioBtn, subsBtn, sidebarToggle, playBtn, prevBtn, nextBtn, volumeIcon, volumeSlider, volumeLabel, volume, timeNow, timeTotal, speedBtn, subsCtrl, fsBtn, seek: { el: seek, buffered, pending, played, handle, preview, previewFrame, previewTime } };
}

function bottomAudioCtrl(player) {
  const button = ctrl("audio", "Audio track (A)", (event) => player.openAudioMenu(event.currentTarget), "optional");
  button.classList.add("audio-ctrl");
  return button;
}

function bindSeek(player, seek, parts) {
  let dragging = false;
  const fraction = (event) => {
    const rect = parts.handle.parentElement.getBoundingClientRect();
    return clamp(((event.clientX ?? (event.touches && event.touches[0].clientX)) - rect.left) / rect.width, 0, 1);
  };
  const duration = () => player.duration();
  const previewAt = (frac) => {
    const total = duration();
    const seconds = frac * total;
    parts.preview.style.left = `${frac * 100}%`;
    parts.previewTime.textContent = fmtTime(seconds);
    const board = player.board;
    if (board && board.url && total > 0) {
      const index = clamp(Math.floor(seconds / board.interval), 0, board.count - 1);
      parts.previewFrame.classList.add("img");
      parts.previewFrame.style.backgroundImage = `url(${board.url})`;
      parts.previewFrame.style.backgroundSize = `${board.cols * board.width}px ${board.rows * board.height}px`;
      parts.previewFrame.style.backgroundPosition = `-${(index % board.cols) * board.width}px -${Math.floor(index / board.cols) * board.height}px`;
    }
  };
  const onMove = (event) => {
    if (event.touches && event.cancelable) event.preventDefault();
    const frac = fraction(event);
    previewAt(frac);
    if (dragging) {
      parts.played.style.width = `${frac * 100}%`;
      parts.handle.style.left = `${frac * 100}%`;
    }
  };
  const onDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    dragging = true;
    seek.classList.add("dragging");
    onMove(event);
  };
  const onUp = (event) => {
    if (!dragging) return;
    dragging = false;
    seek.classList.remove("dragging");
    const frac = fraction(event);
    player.seekTo(frac * duration());
  };
  seek.addEventListener("mousedown", onDown);
  seek.addEventListener("touchstart", onDown, { passive: false });
  seek.addEventListener("mousemove", onMove);
  seek.addEventListener("touchmove", onMove, { passive: false });
  window.addEventListener("mouseup", onUp);
  window.addEventListener("touchend", onUp);
  seek.addEventListener("mouseleave", () => { if (!dragging) { parts.preview.style.opacity = "0"; } });
  seek.addEventListener("mouseenter", () => { parts.preview.style.opacity = ""; });
  seek.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      player.go(event.key === "ArrowLeft" ? -5 : 5);
    }
  });
  player.cleanup.push(() => {
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("touchend", onUp);
  });
}

export function updateControls(player) {
  const refs = player.refs;
  if (!refs || !player.detail) return;
  const abs = player.absTime();
  const total = player.duration();
  const frac = total > 0 ? clamp(abs / total, 0, 1) : 0;
  refs.timeNow.textContent = fmtTime(abs);
  refs.timeTotal.textContent = total > 0 ? fmtTime(total) : "--:--";
  if (!refs.seek.el?.classList?.contains("dragging")) {
    refs.seek.played.style.width = `${frac * 100}%`;
    refs.seek.handle.style.left = `${frac * 100}%`;
  }
  const processed = player.processedEnd();
  const processedFrac = total > 0 ? clamp(processed / total, 0, 1) : 0;
  refs.seek.buffered.style.width = `${processedFrac * 100}%`;
  const limited = player.stream && player.stream.mode === "hls" && total > 0 && processed < total - 2;
  refs.seek.pending.style.display = limited ? "" : "none";
  refs.seek.pending.style.width = `${(1 - processedFrac) * 100}%`;
  refs.playBtn.setAttribute("aria-label", player.isPlaying() ? "Pause" : "Play");
  replaceIcon(refs.playBtn, player.isPlaying() ? "pause" : "play");
  const level = player.volumeLevel();
  const muted = player.video.muted || level === 0;
  const boosted = level > 1 && !muted;
  replaceIcon(refs.volumeIcon, muted ? "volumeMute" : level < 0.5 ? "volumeLow" : "volumeHigh");
  refs.volumeIcon.setAttribute("aria-label", muted ? "Unmute (M)" : "Mute (M)");
  refs.volumeIcon.title = muted ? "Unmute (M)" : `Mute (M) · ${Math.round(level * 100)}%`;
  refs.volume.classList.toggle("boost", boosted);
  refs.volumeSlider.value = String(level);
  refs.volumeSlider.title = `Volume ${Math.round(level * 100)}% (↑ ↓)`;
  refs.volumeLabel.textContent = `${Math.round(level * 100)}%`;
  if (!refs.speedBtn.contains(document.activeElement)) refs.speedBtn.firstChild.textContent = `${player.video.playbackRate}×`;
  refs.subsCtrl.classList.toggle("on", Boolean(player.currentSub) || Boolean(player.burn));
  refs.subsBtn.classList.toggle("on", Boolean(player.currentSub) || Boolean(player.burn));
  refs.audioBtn.style.display = player.audioTracks().length > 1 ? "" : "none";
  for (const button of refs.el.querySelectorAll(".audio-ctrl")) button.style.display = player.audioTracks().length > 1 ? "" : "none";
  refs.prevBtn.disabled = !player.detail.prev;
  refs.nextBtn.disabled = !player.detail.next;
  replaceIcon(refs.fsBtn, player.isFullscreen() ? "exitFullscreen" : "fullscreen");
  refs.sidebarToggle.style.display = player.isFullscreen() || !settings.server.sidebar ? "none" : "";
  const chip = player.chipState();
  refs.modeChip.className = `mode-chip ${chip.kind}`;
  refs.modeChip.style.display = chip.text ? "" : "none";
  refs.modeChip.innerHTML = "";
  if (chip.spinner) refs.modeChip.append(h("span", { class: "spinner" }));
  refs.modeChip.append(chip.text);
  if (chip.title) refs.modeChip.title = chip.title;
}

export function renderSidebar(player) {
  const refs = player.refs;
  const items = player.siblings;
  const current = Math.max(0, items.findIndex((video) => video.id === player.id));
  refs.sidebarList.innerHTML = "";
  items.forEach((video, index) => {
    const duration = video.probe && video.probe.duration ? fmtTime(video.probe.duration) : "";
    refs.sidebarList.append(h("div", { class: "item" + (video.id === player.id ? " current" : ""), onclick: () => { location.hash = `#/play/${video.id}`; } },
      h("span", { class: "num" }, String(index + 1)),
      h("img", { loading: "lazy", alt: "", src: thumbUrl(video) }),
      h("div", { class: "meta" }, h("b", {}, video.episode || video.title), h("small", {}, video.episode ? video.title : (video.probe ? qualityLabel(video.probe) : ""), video.probe && video.probe.duration ? ` · ${duration}` : ""))));
  });
  const active = refs.sidebarList.children[current];
  if (active && active.scrollIntoView) setTimeout(() => active.scrollIntoView({ block: "nearest" }), 50);
}

export function renderTitle(player) {
  const refs = player.refs;
  const detail = player.detail;
  refs.titleText.textContent = detail.episode ? `${detail.title} ${detail.episode}` : detail.title;
  refs.titleText.title = detail.name;
  const probe = detail.probe || {};
  const parts = [];
  if (detail.year) parts.push(String(detail.year));
  if (probe.width) parts.push(`${probe.width}×${probe.height}`);
  if (probe.video_codec) parts.push(codecLabel(probe));
  if (probe.audio_codec) parts.push(probe.audio_codec.toUpperCase());
  if (probe.audio_channels) parts.push(`${probe.audio_channels} ch`);
  if (detail.subtitles && detail.subtitles.length) parts.push(`${detail.subtitles.length} subtitle${detail.subtitles.length > 1 ? "s" : ""}`);
  refs.titleMeta.innerHTML = "";
  refs.titleMeta.append(...parts.map((part) => h("span", {}, part)));
  document.title = `${detail.title} – pyvid`;
}

export function renderCenter(player) {
  const refs = player.refs;
  const state = player.centerState;
  refs.center.innerHTML = "";
  refs.el.classList.toggle("no-video", state.kind === "error");
  if (state.kind === "loading") {
    refs.center.append(h("button", { class: "big-btn", "aria-label": "Loading", disabled: true }, h("span", { class: "spinner" })));
  } else if (state.kind === "paused") {
    refs.center.append(h("button", { class: "big-btn play", "aria-label": "Play", onclick: () => player.togglePlay() }, svg("play")));
  } else if (state.kind === "ended") {
    refs.center.append(h("button", { class: "big-btn", "aria-label": "Replay", title: "Replay", onclick: () => { player.seekTo(0); player.togglePlay(true); } }, svg("replay")));
  } else if (state.kind === "error") {
    refs.center.append(h("div", { class: "notice" }, h("h3", {}, "Playback problem"), h("p", {}, state.message || "The video could not be played."), h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => player.retry() }, svg("refresh"), "Try again"), h("button", { class: "btn", onclick: () => player.back() }, "Back to library"))));
  } else if (state.kind === "upnext") {
    const next = state.next;
    refs.center.append(h("div", { class: "upnext" },
      next ? h("img", { src: thumbUrl(next), alt: "" }) : null,
      h("div", { class: "text" }, h("small", {}, "Up next"), h("b", {}, next ? (next.episode || next.title) : "Nothing else in this folder"), h("div", { class: "row" }, h("button", { class: "btn primary sm", onclick: () => player.playNext() }, "Play now"), h("button", { class: "btn sm", onclick: () => player.cancelUpNext() }, "Cancel"), state.seconds ? h("span", { class: "countdown", style: { color: "var(--muted)", fontSize: "13px" } }, `Playing in ${state.seconds}s`) : null))));
  }
  const resume = state.resume && !player.video.ended ? h("div", { class: "resume" }, svg("clock"), `Resumed from ${fmtTime(state.resume)}`, h("button", { class: "btn sm", onclick: () => { state.resume = null; player.seekTo(0); renderCenter(player); } }, "Start over")) : null;
  if (resume) refs.center.append(resume);
}
