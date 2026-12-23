import { openShortcuts } from "./settings.js";
import { closeMenu } from "./ui.js";
import { cycleSubtitle } from "./subtitles.js";

const KEYS = {
  " ": (player) => player.togglePlay(),
  k: (player) => player.togglePlay(),
  j: (player, event) => player.go(event.shiftKey ? -15 : -5),
  ArrowLeft: (player, event) => player.go(event.shiftKey ? -15 : -5),
  l: (player, event) => player.go(event.shiftKey ? 15 : 5),
  ArrowRight: (player, event) => player.go(event.shiftKey ? 15 : 5),
  ArrowUp: (player) => player.setVolume(player.video.muted ? player.volumeLevel() : player.volumeLevel() + 0.05, { persist: true, hud: true }),
  ArrowDown: (player) => player.setVolume(player.volumeLevel() - 0.05, { persist: true, hud: true }),
  m: (player) => player.toggleMute(),
  f: (player) => player.toggleFullscreen(),
  c: (player) => cycleSubtitle(player),
  a: (player) => player.cycleAudio(),
  "<": (player) => player.cycleSpeed(-1),
  _: (player) => player.cycleSpeed(-1),
  ">": (player) => player.cycleSpeed(1),
  "+": (player) => player.cycleSpeed(1),
  ",": (player) => player.stepFrame(-1),
  ".": (player) => player.stepFrame(1),
  n: (player) => player.next(),
  p: (player) => player.prev(),
  x: (player) => player.screenshot(),
};

export function handleShortcut(player, event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  const tag = target && target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (tag === "BUTTON" && event.key === " ") return;
  if (document.getElementById("modal-root").childElementCount > 0) return;
  if (!player.detail) return;
  player.wake();
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === "Escape") {
    if (document.fullscreenElement) player.toggleFullscreen();
    closeMenu();
    return;
  }
  if (key === "?") {
    event.preventDefault();
    openShortcuts();
    return;
  }
  if (/^[0-9]$/.test(event.key)) {
    event.preventDefault();
    player.jump(Number(event.key) / 10);
    return;
  }
  const action = KEYS[key];
  if (!action) return;
  event.preventDefault();
  action(player, event);
}
