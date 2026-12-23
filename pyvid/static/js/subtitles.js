import { api } from "./api.js";
import { h, renderCue } from "./dom.js";
import { toast, openMenu, confirmDialog } from "./ui.js";
import { settings, preferredSubtitle } from "./settings.js";
import { updateControls } from "./controls.js";

export function setupSubtitles(player) {
  player.tracks = (player.detail.subtitles || []).filter((track) => !track.bitmap);
  for (const track of player.tracks) {
    const element = h("track", { kind: "subtitles", label: track.label, srclang: track.srclang || "", src: track.url, default: false });
    element.dataset.id = track.id;
    player.video.append(element);
    if (element.track) player.trackEls.set(track.id, element.track);
  }
  const preferred = preferredSubtitle(player.tracks);
  selectSubtitle(player, preferred ? preferred.id : null, true);
}

export function rebuildTrackElements(player) {
  for (const element of Array.from(player.video.querySelectorAll("track"))) element.remove();
  player.trackEls.clear();
  const keep = player.currentSub;
  setupSubtitles(player);
  if (keep && player.tracks.some((track) => track.id === keep)) selectSubtitle(player, keep, true);
}

export function selectSubtitle(player, id, silent = false) {
  player.currentSub = id;
  const native = settings.server.subtitle_render !== "custom";
  player.refs.el.classList.toggle("native-subs", native);
  for (const [trackId, textTrack] of player.trackEls) {
    if (!textTrack) continue;
    const active = trackId === id;
    textTrack.mode = active ? (native ? "showing" : "hidden") : "disabled";
    if (active && !native) {
      if (!textTrack.pyvidBound) {
        textTrack.pyvidBound = true;
        textTrack.addEventListener("cuechange", () => renderCues(player, textTrack));
      }
      renderCues(player, textTrack);
    }
  }
  if (!id) player.refs.subsText.style.display = "none";
  if (!silent) {
    const track = (player.detail.subtitles || []).find((item) => item.id === id);
    toast(track ? `Subtitles: ${track.label}` : "Subtitles off", { duration: 1500 });
  }
  updateControls(player);
}

export function renderCues(player, textTrack) {
  if (textTrack !== player.trackEls.get(player.currentSub)) return;
  const cues = textTrack.activeCues;
  const lines = cues ? Array.from(cues).map((cue) => cue.text) : [];
  if (!lines.length) {
    player.refs.subsText.style.display = "none";
    return;
  }
  player.refs.subsText.innerHTML = lines.map(renderCue).join("\n");
  player.refs.subsText.style.display = "";
}

export function cycleSubtitle(player) {
  const list = player.tracks;
  if (!list.length) return toast("No subtitles available");
  const index = list.findIndex((track) => track.id === player.currentSub);
  const nextTrack = index < 0 ? list[0] : index + 1 >= list.length ? null : list[index + 1];
  selectSubtitle(player, nextTrack ? nextTrack.id : null, true);
  toast(nextTrack ? `Subtitles: ${nextTrack.label}` : "Subtitles off", { duration: 1500 });
}

export function openSubsMenu(player, anchor) {
  const tracks = (player.detail && player.detail.subtitles) || [];
  const items = [{ label: "Off", active: !player.currentSub, onClick: () => selectSubtitle(player, null) }];
  for (const track of tracks) {
    const side = [{ icon: "flame", title: player.burn === track.id ? "Stop burning into video" : "Burn into video (re-encodes)", on: player.burn === track.id, onClick: () => player.setBurn(track.id) }];
    if (track.kind === "uploaded") side.push({ icon: "trash", title: "Delete", onClick: () => deleteSubtitle(player, track) });
    items.push({
      label: `${track.flag ? `${track.flag} ` : ""}${track.label}`,
      hint: track.bitmap ? "bitmap · burn-in only" : track.kind === "embedded" ? "embedded" : "",
      active: player.currentSub === track.id,
      disabled: track.bitmap,
      side,
      onClick: () => selectSubtitle(player, track.id),
    });
  }
  items.push({ sep: true });
  items.push({ label: "Upload subtitle file…", icon: "upload", onClick: () => pickSubtitleFile(player) });
  if (tracks.some((track) => track.kind === "sidecar")) items.push({ label: "Reload from disk", icon: "refresh", onClick: () => refreshSubtitles(player) });
  openMenu(anchor, items);
}

export function pickSubtitleFile(player) {
  const input = h("input", { type: "file", accept: ".srt,.vtt,.ass,.ssa,.sub,.smi", style: { display: "none" } });
  input.addEventListener("change", () => {
    if (input.files && input.files[0]) uploadSubtitle(player, input.files[0]);
    input.remove();
  });
  document.body.append(input);
  input.click();
}

export async function uploadSubtitle(player, file) {
  try {
    player.detail.subtitles = await api.upload(`/api/videos/${player.id}/subtitles`, file);
    rebuildTrackElements(player);
    const uploaded = player.detail.subtitles.find((track) => track.kind === "uploaded" && track.source === file.name);
    if (uploaded) selectSubtitle(player, uploaded.id, true);
    toast(`Added subtitle “${file.name}”`, { type: "ok" });
  } catch (error) {
    toast(error.message, { type: "error", duration: 6000 });
  }
}

export async function deleteSubtitle(player, track) {
  const ok = await confirmDialog("Remove subtitle", `Delete “${track.source}”? Sidecar files on disk are never touched; only uploaded copies are removed.`, "Delete", true);
  if (!ok) return;
  try {
    player.detail.subtitles = await api.del(`/api/videos/${player.id}/subtitles/${track.id}`);
    rebuildTrackElements(player);
  } catch (error) {
    toast(error.message, { type: "error" });
  }
}

export async function refreshSubtitles(player) {
  try {
    player.detail.subtitles = await api.get(`/api/videos/${player.id}/subtitles`);
    rebuildTrackElements(player);
    toast("Subtitles reloaded", { type: "ok", duration: 1500 });
  } catch (error) {
    toast(error.message, { type: "error" });
  }
}
