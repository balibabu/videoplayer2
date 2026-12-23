import { api } from "./api.js";
import { h, clear, svg } from "./dom.js";
import { loadSettings, settings, openSettings, openAddFolder, openShortcuts } from "./settings.js";
import { LibraryView } from "./library.js";
import { PlayerView } from "./player.js";
import { toast } from "./ui.js";

let current = null;
let systemWatcher = null;

function parseHash() {
  const hash = location.hash.replace(/^#\/?/, "");
  const [route, arg] = hash.split("/");
  return { route: route || "", arg: arg ? decodeURIComponent(arg) : null };
}

function teardown() {
  if (!current) return;
  if (current.destroy) current.destroy();
  current = null;
}

function renderTopbar(route) {
  const bar = document.getElementById("topbar");
  if (route === "play") {
    clear(bar);
    return;
  }
  const brand = h("div", { class: "brand" }, h("img", { src: "/static/img/favicon.svg", alt: "" }), h("a", { href: "#/", onclick: (event) => { event.preventDefault(); location.hash = "#/"; } }, "pyvid"));
  const add = h("button", { class: "btn", onclick: () => openAddFolder({ onDone: () => current && current.refresh(true) }) }, svg("folderPlus"), "Add folder");
  const shortcuts = h("button", { class: "icon-btn", title: "Keyboard shortcuts", "aria-label": "Keyboard shortcuts", onclick: () => openShortcuts() }, svg("keyboard"));
  const settingsBtn = h("button", { class: "icon-btn", title: "Settings", "aria-label": "Settings", onclick: () => openSettings() }, svg("settings"));
  clear(bar);
  bar.append(brand, h("span", { class: "spacer" }), add, shortcuts, settingsBtn);
}

async function route() {
  const { route, arg } = parseHash();
  document.body.classList.toggle("mode-player", route === "play");
  renderTopbar(route);
  const view = document.getElementById("view");
  teardown();
  clear(view);
  if (route === "play" && arg) {
    const player = new PlayerView(view, arg);
    current = player;
    if (window.__pyvidDebug) window.__pyvidDebug(player);
    await player.open();
    return;
  }
  const library = new LibraryView(view);
  current = library;
  await library.load();
}

function watchSystem() {
  if (systemWatcher) clearInterval(systemWatcher);
  systemWatcher = setInterval(async () => {
    try {
      settings.system = await api.get("/api/system");
    } catch {}
  }, 30000);
}

async function boot() {
  await loadSettings();
  const health = await api.get("/api/health").catch(() => null);
  if (!health) {
    document.getElementById("view").append(h("div", { class: "empty" }, h("h1", {}, "pyvid server is not responding"), h("p", {}, "Start it again with ", h("code", {}, "uv run pyvid"))));
    return;
  }
  await route();
  window.addEventListener("hashchange", route);
  watchSystem();
}

boot();
