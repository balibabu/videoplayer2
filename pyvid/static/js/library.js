import { api } from "./api.js";
import { h, clear, svg, fmtTime, fmtSize, qualityLabel, codecLabel, debounce, local, thumbUrl } from "./dom.js";
import { toast, loading, openMenu } from "./ui.js";
import { settings, subscribe, updateLocal, openAddFolder } from "./settings.js";

const SORTS = [
  ["name", "Name"],
  ["date", "Date modified"],
  ["size", "Size"],
  ["duration", "Duration"],
];

export class LibraryView {
  constructor(root) {
    this.root = root;
    this.videos = [];
    this.folders = [];
    this.filter = local.get("library.filter", "") || "";
    this.folder = null;
    this.grid = null;
    this.toolbar = null;
    this.observer = null;
    this.probeQueue = [];
    this.probeActive = 0;
    this.destroyed = false;
    this.unsubscribe = subscribe(() => this.render());
  }

  async load() {
    loading(true);
    try {
      const data = await api.get("/api/library");
      this.videos = data.videos;
      this.folders = data.folders;
    } catch (error) {
      toast(error.message, { type: "error" });
    } finally {
      loading(false);
    }
    this.render();
  }

  render() {
    if (this.destroyed || !this.root.isConnected) return;
    const hasFolders = this.folders.length > 0;
    const body = h("div", { class: "library" });
    if (!hasFolders) {
      body.append(this.emptyState());
      clear(this.root);
      this.root.append(body);
      return;
    }
    this.toolbar = this.makeToolbar();
    body.append(this.toolbar);
    const videos = this.filtered();
    const continuing = this.videos.filter((video) => {
      const position = video.position;
      const duration = video.probe && video.probe.duration;
      return position && position.t > 60 && (!duration || position.t < duration * 0.95);
    });
    if (continuing.length && !this.filter && !this.folder) {
      body.append(h("section", { class: "section" },
        h("div", { class: "section-head" }, h("h2", {}, "Continue watching"), h("span", { class: "count" }, `${continuing.length}`)),
        h("div", { class: "grid" }, continuing.slice(0, 12).map((video) => this.makeCard(video)))));
    }
    if (!videos.length) {
      body.append(h("div", { class: "empty" },
        h("div", { class: "hero" }, svg("search")),
        h("h1", {}, this.filter ? "No matches" : "No videos here yet"),
        h("p", {}, this.filter ? `Nothing matches “${this.filter}”.` : "Add another folder or hit refresh after copying files in."),
        h("div", { class: "row", style: { justifyContent: "center" } },
          this.filter ? h("button", { class: "btn", onclick: () => { this.filter = ""; this.render(); } }, "Clear search") : null,
          h("button", { class: "btn primary", onclick: () => this.refresh(false, { thumbs: true }) }, svg("refresh"), "Refresh"),
          h("button", { class: "btn", onclick: () => openAddFolder({ onDone: () => this.refresh(true) }) }, svg("folderPlus"), "Add folder"))));
    }
    for (const group of this.groups(videos)) {
      const head = h("div", { class: "section-head" },
        h("h2", {}, group.title === "All videos" ? "All videos" : group.title),
        h("span", { class: "count" }, `${group.videos.length}`));
      if (group.videos.length > 1) {
        head.append(h("div", { class: "actions" }, h("button", { class: "btn sm", onclick: () => this.playAll(group.videos) }, svg("play"), "Play all")));
      }
      body.append(h("section", { class: "section" }, head, h("div", { class: "grid" }, group.videos.map((video) => this.makeCard(video)))));
    }
    clear(this.root);
    this.root.append(body);
    this.watchCards();
  }

  async refresh(silent = false, { thumbs = false } = {}) {
    if (!silent) loading(true);
    try {
      const result = await api.post("/api/scan", thumbs ? { thumbs: true } : {});
      const data = await api.get("/api/library");
      this.videos = data.videos;
      this.folders = data.folders;
      if (!silent) {
        const parts = [`${result.count} video${result.count === 1 ? "" : "s"} in library`];
        if (thumbs && result.thumbs_queued) parts.push(`rebuilding ${result.thumbs_queued} thumbnail${result.thumbs_queued === 1 ? "" : "s"}`);
        toast(parts.join(" · "), { type: "ok", duration: thumbs ? 3500 : 2000 });
      }
    } catch (error) {
      toast(error.message, { type: "error" });
    } finally {
      if (!silent) loading(false);
    }
    this.render();
  }

  destroy() {
    this.destroyed = true;
    this.unsubscribe();
    if (this.observer) this.observer.disconnect();
  }

  filtered() {
    const query = this.filter.trim().toLowerCase();
    const localSettings = settings.local;
    let videos = this.videos.filter((video) => {
      if (this.folder && video.root !== this.folder) return false;
      if (!query) return true;
      return [video.title, video.name, video.rel_dir].some((text) => (text || "").toLowerCase().includes(query));
    });
    const direction = localSettings.order === "desc" ? -1 : 1;
    const key = localSettings.sort;
    videos = videos.sort((a, b) => {
      if (key === "date") return (a.mtime - b.mtime) * direction;
      if (key === "size") return (a.size - b.size) * direction;
      if (key === "duration") return ((a.probe && a.probe.duration) || 0) - ((b.probe && b.probe.duration) || 0) || a.name.localeCompare(b.name) * direction;
      return a.name.localeCompare(b.name, undefined, { numeric: true }) * direction;
    });
    return videos;
  }

  groups(videos) {
    if (!settings.local.grouped) return [{ title: "All videos", videos }];
    const rootNames = new Map(this.folders.map((f) => [f.path, f.path.split(/[\\/]/).pop() || f.path]));
    const byFolder = new Map();
    for (const video of videos) {
      const rootName = rootNames.get(video.root) || video.root.split(/[\\/]/).pop();
      const label = video.rel_dir ? (this.folder ? video.rel_dir : `${rootName} / ${video.rel_dir.replace(/[\\/]/g, " / ")}`) : rootName;
      if (!byFolder.has(label)) byFolder.set(label, []);
      byFolder.get(label).push(video);
    }
    if (byFolder.size <= 1) return [{ title: "All videos", videos }];
    return [...byFolder.entries()].map(([title, list]) => ({ title, videos: list }));
  }

  emptyState() {
    const panel = h("div", { class: "panel" },
      h("div", { class: "field" }, h("label", {}, "Folder with your videos"), this.pathInput = h("input", { class: "input", placeholder: "/path/to/your/videos", spellcheck: "false" })),
      h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => this.addFromInput() }, svg("folderPlus"), "Add folder"), h("span", { style: { color: "var(--muted)", fontSize: "13px" } }, "or"), h("button", { class: "btn", onclick: () => openAddFolder({ onDone: () => this.refresh(true) }) }, "More options")),
      h("p", { class: "hint", style: { marginTop: "16px" } }, "Tip: start with ", h("code", {}, "uv run pyvid /path/to/videos"), " to add a folder straight from the terminal."));
    return h("div", { class: "empty" },
      h("div", { class: "hero" }, svg("film")),
      h("h1", {}, "Welcome to pyvid"),
      h("p", {}, "Point it at a folder of videos and play them right here. Thumbnails are generated at the halfway mark of every file, subtitles next to a video are picked up automatically, and anything your browser can't play is converted on the fly."),
      panel);
  }

  async addFromInput() {
    const path = this.pathInput.value.trim();
    if (!path) return;
    try {
      await api.post("/api/folders", { path, recursive: true });
      await this.refresh(true);
    } catch (error) {
      toast(error.message, { type: "error", duration: 6000 });
    }
  }

  playAll(videos) {
    const first = videos[0];
    location.hash = `#/play/${first.id}`;
  }

  makeToolbar() {
    const search = h("input", { class: "input search", type: "search", placeholder: "Search videos", value: this.filter, oninput: debounce(() => { this.filter = search.value; local.set("library.filter", this.filter); this.render(); if (this.toolbar) { const input = this.toolbar.querySelector("input.search"); input.focus(); input.setSelectionRange(input.value.length, input.value.length); } }, 200) });
    const toolbar = h("div", { class: "toolbar" },
      h("div", { class: "search-wrap" }, svg("search"), search),
      this.folders.length > 1 ? h("div", { class: "chips" },
        h("button", { class: "chip" + (this.folder === null ? " active" : ""), onclick: () => { this.folder = null; this.render(); } }, "All folders"),
        this.folders.map((folder) => h("button", { class: "chip" + (this.folder === folder.path ? " active" : ""), title: folder.path, onclick: () => { this.folder = this.folder === folder.path ? null : folder.path; this.render(); } }, basename(folder.path)))) : null,
      h("span", { class: "grow" }),
      h("select", { class: "select", onchange: (event) => updateLocal({ sort: event.target.value }) }, SORTS.map(([value, label]) => h("option", { value, selected: settings.local.sort === value }, label))),
      h("button", { class: "btn icon", title: settings.local.order === "asc" ? "Ascending" : "Descending", onclick: () => updateLocal({ order: settings.local.order === "asc" ? "desc" : "asc" }) }, h("span", {}, settings.local.order === "asc" ? "↑" : "↓")),
      h("button", { class: "btn icon" + (settings.local.grouped ? "" : ""), title: "Group by folder", onclick: () => updateLocal({ grouped: !settings.local.grouped }) }, svg("list")),
      h("button", { class: "btn icon", title: "Refresh — rescan folders and rebuild every thumbnail", onclick: () => this.refresh(false, { thumbs: true }) }, svg("refresh")),
      h("button", { class: "btn", onclick: () => openAddFolder({ onDone: () => this.refresh(true) }) }, svg("folderPlus"), "Add folder"),
    );
    return toolbar;
  }

  makeCard(video) {
    const probe = video.probe;
    const position = video.position;
    const duration = probe && probe.duration ? fmtTime(probe.duration) : "";
    const codec = probe ? codecLabel(probe) : "";
    const quality = qualityLabel(probe);
    const sub = [];
    if (video.episode) sub.push(h("span", { class: "ep" }, video.episode));
    if (video.year) sub.push(h("span", { class: "dot" }, String(video.year)));
    if (quality) sub.push(h("span", { class: "dot" }, quality));
    if (codec) sub.push(h("span", { class: "dot" }, codec));
    sub.push(h("span", { class: "dot" }, fmtSize(video.size)));
    if (video.subtitles) sub.push(h("span", { class: "dot" }, "CC"));
    const thumb = h("div", { class: "card-thumb" },
      h("img", { loading: "lazy", alt: "", src: thumbUrl(video), onerror: (event) => event.target.remove() }),
      quality && codec ? h("span", { class: "badge codec" + (needsConversion(probe) ? " transcode" : "") }, codec) : null,
      h("span", { class: "badge duration" }, duration || (probe ? "" : "…")),
      position && position.t > 0 && (!probe || !probe.duration || position.t < probe.duration * 0.97) ? h("div", { class: "card-progress", title: `Resume from ${fmtTime(position.t)}` }, h("i", { style: { width: `${probe && probe.duration ? Math.min(100, (position.t / probe.duration) * 100) : 5}%` } })) : null,
      h("div", { class: "card-play" }, h("span", {}, svg("play"))),
      position && position.t > 0 ? h("div", { class: "card-menu" }, h("button", { title: "Mark as watched", onclick: (event) => { event.stopPropagation(); api.del(`/api/videos/${video.id}/progress`); video.position = null; this.render(); } }, svg("check"))) : null,
    );
    const card = h("div", { class: "card", tabindex: "0", role: "link", "aria-label": video.title, dataset: { id: video.id }, onclick: () => { location.hash = `#/play/${video.id}`; }, onkeydown: (event) => { if (event.key === "Enter") location.hash = `#/play/${video.id}`; } },
      thumb,
      h("div", { class: "card-body" }, h("div", { class: "card-title", title: video.name }, video.title), h("div", { class: "card-sub" }, sub)),
    );
    card._video = video;
    return card;
  }

  watchCards() {
    if (this.observer) this.observer.disconnect();
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          this.observer.unobserve(entry.target);
          this.queueProbe(entry.target);
        }
      }
    }, { rootMargin: "400px" });
    for (const card of this.root.querySelectorAll(".card")) {
      if (!card._video.probe) this.observer.observe(card);
    }
  }

  queueProbe(card) {
    this.probeQueue.push(card);
    this.pumpProbes();
  }

  async pumpProbes() {
    while (this.probeActive < 3 && this.probeQueue.length) {
      const card = this.probeQueue.shift();
      this.probeActive++;
      api.get(`/api/videos/${card._video.id}/probe`)
        .then((probe) => {
          card._video.probe = probe;
          if (card.isConnected) this.updateCard(card);
        })
        .catch((error) => console.debug("probe failed", error))
        .finally(() => {
          this.probeActive--;
          this.pumpProbes();
        });
    }
  }

  updateCard(card) {
    const fresh = this.makeCard(card._video);
    card.replaceWith(fresh);
  }
}

function basename(path) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

function needsConversion(probe) {
  if (!probe || !probe.video_codec) return false;
  if (probe.video_codec === "h264" && !["yuv420p", "yuvj420p", "nv12"].includes(probe.pix_fmt)) return true;
  return ["hevc", "mpeg2video", "mpeg4", "vc1", "flv1", "wmv3", "msmpeg4v3", "rv40"].includes(probe.video_codec);
}
