import { api, capabilities, hlsSupported, nativeHls } from "./api.js";
import { h, clamp, fmtTime, MAX_VOLUME } from "./dom.js";
import { toast, closeMenu } from "./ui.js";
import { settings, subscribe, updateLocal } from "./settings.js";
import { buildControls, updateControls, renderSidebar, renderTitle, renderCenter } from "./controls.js";
import { setupSubtitles, rebuildTrackElements, selectSubtitle, cycleSubtitle, openSubsMenu } from "./subtitles.js";
import { handleShortcut } from "./shortcuts.js";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export class PlayerView {
  constructor(root, id) {
    this.root = root;
    this.id = id;
    this.detail = null;
    this.siblings = [];
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.preload = "auto";
    this.hls = null;
    this.stream = null;
    this.status = null;
    this.offset = 0;
    this.currentSub = null;
    this.burn = null;
    this.audioIndex = null;
    this.force = null;
    this.board = null;
    this.tracks = [];
    this.trackEls = new Map();
    this.centerState = { kind: "loading" };
    this.cleanup = [];
    this.timers = {};
    this.streamToken = 0;
    this.restarts = 0;
    this.mediaRecovered = 0;
    this.streamDead = false;
    this.pendingSeek = null;
    this.refs = null;
    this.upnextTimer = null;
    this.hudTimer = null;
    this.lastVolume = clamp(settings.local.volume || 0.5, 0, MAX_VOLUME);
    this.audio = null;
    this.boostWarned = false;
    this.video.volume = Math.min(1, this.lastVolume);
    this.video.muted = Boolean(settings.local.muted);
    this.video.playbackRate = settings.local.speed || 1;
    this.unsubscribe = subscribe(() => this.applySettings());
    this.destroyed = false;
    this.onKey = (event) => handleShortcut(this, event);
  }

  async open() {
    document.body.classList.add("mode-player");
    this.refs = buildControls(this);
    this.applyVolume();
    this.syncSidebar();
    try {
      this.detail = await api.get(`/api/videos/${this.id}`);
      if (this.destroyed) return;
    } catch (error) {
      this.detail = { id: this.id, title: "Video unavailable", name: "", probe: {}, subtitles: [], prev: null, next: null };
      renderTitle(this);
      this.centerState = { kind: "error", message: error.message };
      renderCenter(this);
      return;
    }
    renderTitle(this);
    this.bindVideo();
    this.bindActivity();
    document.addEventListener("keydown", this.onKey);
    this.cleanup.push(() => document.removeEventListener("keydown", this.onKey));
    setupSubtitles(this);
    this.loadSiblings();
    this.loadStoryboard();
    const resume = this.resumePosition();
    this.centerState = { kind: "loading", resume: resume > 0 ? resume : null };
    if (resume > 0) setTimeout(() => { if (this.centerState) { this.centerState.resume = null; renderCenter(this); } }, 8000);
    await this.startStream({ start: resume });
  }

  destroy() {
    this.destroyed = true;
    for (const key of Object.keys(this.timers)) this.stopTimer(key);
    clearTimeout(this.hudTimer);
    this.cancelUpNext();
    this.teardownStream(true);
    this.closeAudio();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.unsubscribe();
    for (const fn of this.cleanup) fn();
    closeMenu();
    document.body.classList.remove("mode-player");
    document.title = "pyvid";
  }

  startTimer(name, fn, interval) {
    this.stopTimer(name);
    this.timers[name] = setInterval(fn, interval);
  }

  stopTimer(name) {
    if (this.timers[name]) clearInterval(this.timers[name]);
    delete this.timers[name];
  }

  isPlaying() {
    return !this.video.paused && !this.video.ended && this.video.readyState > 2;
  }

  absTime() {
    return this.offset + (this.video.currentTime || 0);
  }

  duration() {
    const probed = this.detail && this.detail.probe && this.detail.probe.duration;
    if (probed) return probed;
    if (isFinite(this.video.duration)) return this.offset + this.video.duration;
    return 0;
  }

  audioTracks() {
    return (this.detail && this.detail.probe && this.detail.probe.audio_tracks) || [];
  }

  lastFragmentEnd() {
    if (!this.hls || !this.hls.levels || !this.hls.levels.length) return 0;
    const level = this.hls.levels[Math.max(0, this.hls.currentLevel)];
    const fragments = level && level.details && level.details.fragments;
    if (!fragments || !fragments.length) return 0;
    const last = fragments[fragments.length - 1];
    return last.start + last.duration;
  }

  availableEnd() {
    if (!this.stream || this.stream.mode === "direct") return Infinity;
    const seekable = this.video.seekable.length ? this.video.seekable.end(this.video.seekable.length - 1) : Infinity;
    return Math.min(this.lastFragmentEnd() || Infinity, seekable);
  }

  processedEnd() {
    const total = this.duration();
    if (!this.stream || this.stream.mode === "direct") {
      const buffered = this.video.buffered.length ? this.video.buffered.end(this.video.buffered.length - 1) : 0;
      return Math.min(total, this.offset + buffered);
    }
    const generated = this.offset + (this.lastFragmentEnd() || 0);
    return Math.min(total, Math.max(generated, (this.status && this.status.progress) || 0));
  }

  resumePosition() {
    const position = this.detail && this.detail.position;
    const total = this.duration();
    if (!settings.server.resume || !position || position.t < 30) return 0;
    if (total && position.t > total * 0.95) return 0;
    return position.t;
  }

  async startStream({ start = 0, audio = this.audioIndex, burn = this.burn, force = this.force, quality = null } = {}) {
    const token = ++this.streamToken;
    this.teardownStream();
    this.centerState = { kind: "loading", resume: this.centerState.resume };
    renderCenter(this);
    updateControls(this);
    const caps = capabilities();
    let info;
    try {
      info = await api.post(`/api/videos/${this.id}/stream`, { start, audio, burn, force, quality, caps_direct: caps.direct, caps_mse: caps.mse });
    } catch (error) {
      if (this.destroyed) return false;
      this.centerState = { kind: "error", message: error.message };
      renderCenter(this);
      return false;
    }
    if (this.destroyed || token !== this.streamToken) {
      if (info.sid) api.del(`/api/streams/${info.sid}`).catch(() => {});
      return false;
    }
    this.stream = info;
    this.status = null;
    this.offset = info.offset || 0;
    this.audioIndex = audio;
    this.burn = burn;
    this.force = force;
    this.mediaRecovered = 0;
    updateControls(this);
    if (info.mode === "direct") {
      this.pendingSeek = start > 0 ? start : null;
      this.video.src = info.url;
      this.video.type = info.mime || "video/mp4";
      this.video.load();
      return true;
    }
    if (hlsSupported()) {
      const hls = new Hls(this.hlsConfig());
      this.hls = hls;
      hls.on(Hls.Events.ERROR, (_event, data) => this.onHlsError(data));
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (this.hls !== hls) return;
        updateControls(this);
        this.tryPlay();
      });
      hls.on(Hls.Events.LEVEL_LOADED, () => {
        if (this.hls === hls) updateControls(this);
      });
      hls.loadSource(info.url);
      hls.attachMedia(this.video);
    } else if (nativeHls()) {
      this.video.src = info.url;
      this.video.addEventListener("loadedmetadata", () => this.tryPlay(), { once: true });
    } else {
      this.centerState = { kind: "error", message: "This browser cannot play HLS streams (hls.js is unavailable)." };
      renderCenter(this);
      return false;
    }
    this.startStatusPolling();
    return true;
  }

  hlsConfig() {
    const policy = (firstByte, load) => ({
      default: {
        maxTimeToFirstByteMs: firstByte,
        maxLoadTimeMs: load,
        timeoutRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        errorRetry: { maxNumRetry: 40, retryDelayMs: 1000, maxRetryDelayMs: 4000, backoff: "linear" },
      },
    });
    return {
      startPosition: 0,
      liveSyncDurationCount: 1,
      liveMaxLatencyDurationCount: Infinity,
      maxLiveSyncPlaybackRate: 1,
      initialLiveManifestSize: 1,
      enableWorker: true,
      manifestLoadPolicy: policy(45000, 60000),
      playlistLoadPolicy: policy(45000, 60000),
      fragLoadPolicy: policy(50000, 120000),
    };
  }

  startStatusPolling() {
    this.stopTimer("status");
    const poll = async () => {
      if (!this.stream || !this.stream.sid) return;
      try {
        this.status = await api.get(`/api/streams/${this.stream.sid}`);
        this.streamDead = false;
      } catch (error) {
        this.streamDead = true;
      }
      updateControls(this);
    };
    this.startTimer("status", poll, 5000);
    poll();
  }

  onHlsError(data) {
    if (!data.fatal) return;
    const abs = this.absTime();
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.mediaRecovered < 2) {
      this.mediaRecovered++;
      this.hls.recoverMediaError();
      return;
    }
    if (this.stream && this.stream.video === "copy" && this.restarts < 3 && data.type !== Hls.ErrorTypes.NETWORK_ERROR) {
      this.restarts++;
      toast("This browser could not decode the stream; transcoding instead.", { type: "error" });
      this.startStream({ start: abs, force: "transcode" });
      return;
    }
    if (this.restarts < 3) {
      this.restarts++;
      this.startStream({ start: abs });
      return;
    }
    this.centerState = { kind: "error", message: data.details || "The stream stopped unexpectedly." };
    renderCenter(this);
  }

  teardownStream(keepVideo = false) {
    this.stopTimer("status");
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    if (this.stream && this.stream.sid) {
      const sid = this.stream.sid;
      fetch(`/api/streams/${sid}`, { method: "DELETE", keepalive: true }).catch(() => {});
    }
    this.stream = null;
    this.status = null;
    this.streamDead = false;
    if (!keepVideo) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
    }
  }

  tryPlay() {
    if (this.pendingSeek !== null) {
      this.video.currentTime = Math.max(0, this.pendingSeek - this.offset);
      this.pendingSeek = null;
    }
    const attempt = this.video.play();
    if (attempt && attempt.catch) {
      attempt.catch(() => {
        this.centerState = { kind: "paused" };
        renderCenter(this);
      });
    }
  }

  seekTo(abs, { restart = true } = {}) {
    if (!this.stream) return;
    const total = this.duration();
    abs = clamp(abs, 0, total > 0 ? Math.max(0, total - 0.25) : abs);
    this.cancelUpNext();
    if (this.stream.mode === "direct") {
      this.video.currentTime = abs;
      this.saveProgress();
      return;
    }
    const rel = abs - this.offset;
    const end = this.availableEnd();
    if (rel >= -0.5 && (end <= 0 || rel <= end + 0.5)) {
      this.video.currentTime = Math.max(0, rel);
      this.saveProgress();
      return;
    }
    if (!restart) return;
    this.startStream({ start: abs < 10 ? 0 : abs });
  }

  go(delta) {
    this.seekTo(this.absTime() + delta);
  }

  jump(fraction) {
    this.seekTo(this.duration() * fraction);
  }

  togglePlay(force) {
    closeMenu();
    if (this.centerState.kind === "upnext") return;
    if (this.video.ended) this.seekTo(0);
    if (force === true || this.video.paused || this.video.ended) this.tryPlay();
    else this.video.pause();
  }

  volumeLevel() {
    return this.lastVolume;
  }

  setVolume(value, { persist = false, hud = false } = {}) {
    const level = Math.round(clamp(value, 0, MAX_VOLUME) * 100) / 100;
    this.lastVolume = level;
    this.video.muted = false;
    this.applyVolume();
    if (persist || level > 0) updateLocal({ volume: level, muted: this.video.muted });
    if (level > 1 && !this.boostWarned) {
      this.boostWarned = true;
      toast("Volume boosted above 100%; loud passages may distort", { duration: 3000 });
    }
    if (hud) this.showHud(`Volume ${Math.round(level * 100)}%`);
    updateControls(this);
  }

  applyVolume() {
    const level = this.lastVolume;
    const target = Math.min(1, level);
    if (this.video.volume !== target) this.video.volume = target;
    if (level > 1 && this.activationKnown()) this.ensureAudio();
    if (this.audio) {
      this.audio.gain.gain.value = level > 1 ? level : 1;
      this.wakeAudio();
    }
  }

  activationKnown() {
    const activation = navigator.userActivation;
    return !activation || activation.hasBeenActive;
  }

  ensureAudio() {
    if (this.audio) return this.audio;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return null;
    try {
      const ctx = new Context();
      const gain = ctx.createGain();
      ctx.createMediaElementSource(this.video).connect(gain);
      gain.connect(ctx.destination);
      this.audio = { ctx, gain };
    } catch {
      this.audio = null;
    }
    return this.audio;
  }

  wakeAudio() {
    const ctx = this.audio && this.audio.ctx;
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
  }

  closeAudio() {
    if (!this.audio) return;
    this.audio.ctx.close().catch(() => {});
    this.audio = null;
  }

  showHud(text) {
    if (!this.refs) return;
    this.refs.hud.textContent = text;
    this.refs.hud.classList.add("show");
    clearTimeout(this.hudTimer);
    this.hudTimer = setTimeout(() => this.refs && this.refs.hud.classList.remove("show"), 1000);
  }

  toggleMute() {
    if (this.video.muted || this.lastVolume === 0) {
      if (this.lastVolume === 0) this.lastVolume = 0.5;
      this.video.muted = false;
      this.applyVolume();
    } else {
      this.video.muted = true;
    }
    updateLocal({ muted: this.video.muted, volume: this.lastVolume });
    updateControls(this);
  }

  setSpeed(rate) {
    this.video.playbackRate = rate;
    updateLocal({ speed: rate });
    updateControls(this);
  }

  cycleSpeed(direction) {
    const index = SPEEDS.findIndex((rate) => Math.abs(rate - this.video.playbackRate) < 0.01);
    const next = SPEEDS[clamp(index < 0 ? 3 : index + direction, 0, SPEEDS.length - 1)];
    this.setSpeed(next);
    toast(`Speed ${next}×`, { duration: 1200 });
  }

  stepFrame(direction) {
    if (!this.video.paused) this.video.pause();
    const rate = (this.detail && this.detail.probe && this.detail.probe.fps) || 25;
    this.video.currentTime = clamp(this.video.currentTime + direction / rate, 0, this.video.duration || 1e9);
  }

  isFullscreen() {
    return Boolean(this.refs && document.fullscreenElement);
  }

  toggleFullscreen() {
    if (this.isFullscreen()) document.exitFullscreen().catch(() => {});
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }

  togglePip() {
    if (!document.pictureInPictureEnabled) return toast("Picture in picture is not available", { type: "error" });
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else this.video.requestPictureInPicture().catch((error) => toast(error.message, { type: "error" }));
  }

  sidebarWanted() {
    if (!settings.server.sidebar) return false;
    return settings.local.sidebar !== false;
  }

  syncSidebar() {
    if (!this.refs) return;
    this.refs.el.classList.toggle("sidebar-closed", this.isFullscreen() ? true : !this.sidebarWanted());
  }

  toggleSidebar(force) {
    const closed = force === false ? true : force === true ? false : !this.refs.el.classList.contains("sidebar-closed");
    updateLocal({ sidebar: !closed });
  }

  screenshot() {
    const canvas = document.createElement("canvas");
    canvas.width = this.video.videoWidth;
    canvas.height = this.video.videoHeight;
    if (!canvas.width) return toast("No frame to capture yet", { type: "error" });
    canvas.getContext("2d").drawImage(this.video, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return toast("Snapshot failed", { type: "error" });
      const link = document.createElement("a");
      const stamp = fmtTime(this.absTime()).replace(/:/g, "-");
      link.href = URL.createObjectURL(blob);
      link.download = `${(this.detail && this.detail.title) || "snapshot"} ${stamp}.jpg`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      toast("Snapshot saved", { type: "ok", duration: 1500 });
    }, "image/jpeg", 0.92);
  }

  back() {
    location.hash = "#/";
  }

  next() {
    if (this.detail && this.detail.next) location.hash = `#/play/${this.detail.next}`;
    else toast("End of this folder");
  }

  prev() {
    if (this.absTime() > 10) return this.seekTo(0);
    if (this.detail && this.detail.prev) location.hash = `#/play/${this.detail.prev}`;
    else toast("Start of this folder");
  }

  playNext() {
    this.cancelUpNext();
    this.next();
  }

  cancelUpNext() {
    if (this.upnextTimer) {
      clearInterval(this.upnextTimer);
      this.upnextTimer = null;
    }
    if (this.centerState.kind === "upnext") {
      this.centerState = { kind: this.video.ended ? "ended" : "loading" };
      renderCenter(this);
    }
  }

  beginUpNext() {
    const nextVideo = this.siblings.find((video) => video.id === this.detail.next) || (this.detail.next ? { id: this.detail.next, title: "Next video", mtime: Date.now() } : null);
    if (!nextVideo) {
      this.centerState = { kind: "ended" };
      renderCenter(this);
      return;
    }
    let seconds = 5;
    this.centerState = { kind: "upnext", next: nextVideo, seconds };
    renderCenter(this);
    this.upnextTimer = setInterval(() => {
      seconds -= 1;
      if (seconds <= 0) {
        this.playNext();
        return;
      }
      this.centerState.seconds = seconds;
      const label = this.refs.center.querySelector(".upnext .countdown");
      if (label) label.textContent = `Playing in ${seconds}s`;
    }, 1000);
  }

  retry() {
    this.restarts = 0;
    this.force = null;
    this.startStream({ start: this.absTime(), force: null });
  }

  chipState() {
    if (!this.stream) return { kind: "", text: "" };
    if (this.centerState.kind === "error") return { kind: "error", text: "Stream error", title: this.centerState.message };
    if (this.stream.mode === "direct") return { kind: "direct", text: "Direct play", title: this.stream.reason };
    const kind = this.stream.video === "copy" ? "remux" : "transcode";
    const status = this.status;
    const title = [this.stream.reason, this.stream.encoder ? `encoder: ${this.stream.encoder}` : ""].filter(Boolean).join(" · ");
    if (!status || status.state === "running") {
      const total = this.duration();
      const progress = total > 0 && status ? Math.min(100, Math.round(((status.progress || 0) / total) * 100)) : null;
      const speed = status && status.speed ? ` ${status.speed.toFixed(1)}×` : "";
      return { kind, text: `${kind === "remux" ? "Remuxing" : "Transcoding"}${speed}${progress !== null ? ` · ${progress}%` : ""}`, spinner: true, title };
    }
    if (status.state === "error") return { kind: "error", text: "Transcode failed", title: status.error || title };
    return { kind, text: kind === "remux" ? "Remuxed" : "Transcoded", title };
  }

  selectSubtitle(id, silent = false) {
    selectSubtitle(this, id, silent);
  }

  cycleSubtitle() {
    cycleSubtitle(this);
  }

  openSubsMenu(anchor) {
    openSubsMenu(this, anchor);
  }

  rebuildTrackElements() {
    rebuildTrackElements(this);
  }

  async setBurn(trackId) {
    this.burn = this.burn === trackId ? null : trackId;
    toast(this.burn ? "Burning subtitles into the video; the stream is restarting" : "Subtitles no longer burned in", { duration: 2500 });
    await this.startStream({ start: this.absTime(), burn: this.burn });
  }

  async setAudio(index) {
    this.audioIndex = index;
    const track = this.audioTracks()[index];
    if (track) toast(`Audio: ${track.lang && track.lang !== "und" ? track.lang.toUpperCase() : `Track ${index + 1}`}${track.codec ? ` (${track.codec.toUpperCase()})` : ""}`, { duration: 1800 });
    await this.startStream({ start: this.absTime(), audio: index });
  }

  cycleAudio() {
    const tracks = this.audioTracks();
    if (tracks.length < 2) return toast("Only one audio track");
    const index = this.audioIndex === null || this.audioIndex === undefined ? 0 : this.audioIndex;
    this.setAudio((index + 1) % tracks.length);
  }

  openAudioMenu(anchor) {
    const tracks = this.audioTracks();
    const items = tracks.map((track, index) => ({
      label: `${track.lang && track.lang !== "und" ? track.lang.toUpperCase() : `Track ${index + 1}`}${track.title ? ` · ${track.title}` : ""}`,
      hint: [track.codec ? track.codec.toUpperCase() : "", track.channels ? `${track.channels} ch` : ""].filter(Boolean).join(" · "),
      active: (this.audioIndex === null ? 0 : this.audioIndex) === index,
      onClick: () => this.setAudio(index),
    }));
    if (!items.length) items.push({ label: "No audio tracks", disabled: true });
    openMenu(anchor, items);
  }

  openSpeedMenu(anchor) {
    openMenu(anchor, SPEEDS.map((rate) => ({ label: `${rate}×`, active: Math.abs(rate - this.video.playbackRate) < 0.01, onClick: () => this.setSpeed(rate) })));
  }

  bindVideo() {
    const video = this.video;
    const refresh = () => {
      updateControls(this);
      if (video.currentTime > 10) this.restarts = 0;
    };
    video.addEventListener("timeupdate", refresh);
    video.addEventListener("progress", () => updateControls(this));
    video.addEventListener("loadedmetadata", () => {
      updateControls(this);
      if (this.stream && this.stream.mode === "direct") this.tryPlay();
    });
    video.addEventListener("play", () => {
      this.cancelUpNext();
      this.centerState = { kind: "none" };
      renderCenter(this);
      updateControls(this);
      this.wake();
      this.wakeAudio();
    });
    video.addEventListener("pause", () => {
      if (this.centerState.kind !== "upnext" && !video.ended) {
        this.centerState = { kind: "paused" };
        renderCenter(this);
      }
      updateControls(this);
      this.wake();
      this.saveProgress();
    });
    video.addEventListener("waiting", () => {
      if (this.streamDead && this.stream && this.stream.mode === "hls") {
        this.restarts++;
        this.startStream({ start: this.absTime() });
        return;
      }
      if (!video.paused) this.setLoading(true);
    });
    video.addEventListener("playing", () => this.setLoading(false));
    video.addEventListener("seeked", () => this.saveProgress());
    video.addEventListener("ratechange", () => updateControls(this));
    video.addEventListener("volumechange", () => {
      updateLocal({ muted: video.muted, volume: this.lastVolume });
      updateControls(this);
    });
    video.addEventListener("ended", () => {
      this.clearProgress();
      updateControls(this);
      if (settings.server.autoplay_next && this.detail.next) this.beginUpNext();
      else {
        this.centerState = { kind: "ended" };
        renderCenter(this);
      }
    });
    video.addEventListener("error", () => {
      if (!this.stream) return;
      if (this.stream.mode === "direct" && this.restarts < 2) {
        this.restarts++;
        toast("Direct playback failed; converting instead.", { type: "error" });
        this.startStream({ start: this.absTime(), force: "hls" });
        return;
      }
      this.centerState = { kind: "error", message: "The browser reported a media error." };
      renderCenter(this);
    });
    const onFullscreen = () => {
      this.syncSidebar();
      updateControls(this);
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    this.cleanup.push(() => document.removeEventListener("fullscreenchange", onFullscreen));
    this.startTimer("save", () => {
      if (this.isPlaying()) this.saveProgress();
    }, 5000);
    const onPageHide = () => this.saveProgress(true);
    window.addEventListener("pagehide", onPageHide);
    this.cleanup.push(() => window.removeEventListener("pagehide", onPageHide));
  }

  bindActivity() {
    const reset = () => this.wake();
    this.refs.el.addEventListener("mousemove", reset);
    this.refs.el.addEventListener("touchstart", reset, { passive: true });
    const activate = () => {
      if (this.lastVolume > 1 && !this.audio) this.applyVolume();
      this.wakeAudio();
    };
    document.addEventListener("pointerdown", activate);
    document.addEventListener("keydown", activate);
    this.cleanup.push(() => {
      document.removeEventListener("pointerdown", activate);
      document.removeEventListener("keydown", activate);
    });
    const release = (event) => {
      const focused = document.activeElement;
      if (event.detail > 0 && focused && focused !== document.body && this.refs.el.contains(focused)) focused.blur();
    };
    this.refs.el.addEventListener("click", release, true);
    this.wake();
  }

  wake() {
    this.refs.el.classList.remove("idle");
    this.stopTimer("idle");
    if (this.isPlaying()) this.startTimer("idle", () => this.refs.el.classList.add("idle"), 2600);
  }

  setLoading(on) {
    if (!this.refs) return;
    let spinner = this.refs.el.querySelector(".center.loading-spinner");
    if (on) {
      if (spinner) return;
      spinner = h("div", { class: "center loading-spinner", style: { pointerEvents: "none" } }, h("span", { class: "spinner big" }));
      this.refs.el.append(spinner);
    } else if (spinner) spinner.remove();
  }

  async saveProgress(keepalive = false) {
    if (!this.detail || !this.stream) return;
    const abs = this.absTime();
    const total = this.duration();
    if (abs < 30 || (total > 0 && abs > total * 0.97)) return;
    const body = JSON.stringify({ t: abs, d: total });
    try {
      if (keepalive && navigator.sendBeacon) {
        navigator.sendBeacon(`/api/videos/${this.id}/progress`, new Blob([body], { type: "application/json" }));
        return;
      }
      await api.put(`/api/videos/${this.id}/progress`, { t: abs, d: total });
    } catch {}
  }

  async clearProgress() {
    try {
      await api.del(`/api/videos/${this.id}/progress`);
      if (this.detail) this.detail.position = null;
    } catch {}
  }

  async loadSiblings() {
    try {
      const data = await api.get("/api/library");
      if (this.destroyed) return;
      this.siblings = data.videos.filter((video) => video.root === this.detail.root && video.rel_dir === this.detail.rel_dir);
    } catch {
      this.siblings = [];
    }
    renderSidebar(this);
  }

  async loadStoryboard() {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (!this.refs) return;
      try {
        if (this.destroyed) return;
        const board = await api.get(`/api/videos/${this.id}/storyboard`);
        if (this.destroyed) return;
        if (board.status === "ready") {
          this.board = board;
          return;
        }
        if (board.status === "error") return;
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(3000, 300 + attempt * 400)));
    }
  }

  applySettings() {
    if (!this.refs) return;
    this.refs.el.classList.toggle("native-subs", settings.server.subtitle_render !== "custom");
    this.syncSidebar();
    if (this.currentSub) selectSubtitle(this, this.currentSub, true);
    if (settings.local.speed !== this.video.playbackRate) this.video.playbackRate = settings.local.speed;
  }
}
