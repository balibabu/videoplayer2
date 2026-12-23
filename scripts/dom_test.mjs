import { execSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";

const SANDBOX = process.env.JSDOM_DIR || "/tmp/jsdom-test";
const require = createRequire(SANDBOX + "/package.json");
const { JSDOM, VirtualConsole } = require("jsdom");
const ROOT = "/home/nanobotuser/timeline/12_dec/player/pyvid/static";
const BASE = process.env.BASE || "http://127.0.0.1:8765";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const authHeaders = process.env.PYVID_USERNAME ? { Authorization: "Basic " + Buffer.from(`${process.env.PYVID_USERNAME}:${process.env.PYVID_PASSWORD || ""}`).toString("base64") } : {};
const failures = [];
const check = (condition, message) => {
  console.log(`  ${condition ? "ok  " : "FAIL"} ${message}`);
  if (!condition) failures.push(message);
};

execSync("npx esbuild " + ROOT + "/js/app.js --bundle --format=iife --outfile=" + SANDBOX + "/bundle.js --log-level=warning", { cwd: SANDBOX, stdio: "inherit" });
const bundle = fs.readFileSync(SANDBOX + "/bundle.js", "utf8");
const hls = fs.readFileSync(ROOT + "/hls.min.js", "utf8");

const errors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (error) => {
  if (!/Not implemented/.test(String(error.message))) errors.push("jsdomError: " + error.message + (error.detail ? " " + error.detail : ""));
});
vc.on("error", (...args) => errors.push("console.error: " + args.map(String).join(" ")));
vc.on("debug", (...args) => console.log("      debug: " + args.map((a) => (a && a.stack) || String(a)).join(" ")));

const html = `<!doctype html><html><head></head><body><header id="topbar" class="topbar"></header><main id="view" class="view"></main><div id="toasts" class="toasts" aria-live="polite"></div><div id="modal-root"></div></body></html>`;
const dom = new JSDOM(html, { url: BASE + "/#/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
const { document } = window;
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url, BASE);
  const started = Date.now();
  try {
    return await fetch(url, { ...init, headers: { ...authHeaders, ...(init?.headers || {}) } });
  } finally {
    if (/probe|storyboard|stream/.test(url.pathname) && process.env.FETCH_DEBUG) console.log(`      fetch ${Date.now() - started}ms ${url.pathname}`);
  }
};
window.IntersectionObserver = class { constructor(callback) { this.callback = callback; } observe(target) { this.callback([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} };
window.HTMLMediaElement.prototype.canPlayType = (type) => (/avc1|mp4a\.40|mp4a\.6B/.test(type) ? "probably" : "");
window.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
window.HTMLMediaElement.prototype.pause = function () {};
window.HTMLMediaElement.prototype.load = function () {};
window.HTMLMediaElement.prototype.requestPictureInPicture = function () { return Promise.reject(new Error("no pip")); };
window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));

await sleep(100);
await fetch(BASE + "/api/settings", { method: "PUT", headers: { ...authHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ sidebar: true }) });
window.__pyvidInstances = [];
window.__pyvidDebug = (player) => window.__pyvidInstances.push(player);
window.eval(hls);
window.eval(bundle);
await sleep(600);

const library = await (await fetch(BASE + "/api/library", { headers: authHeaders })).json();
const total = library.videos.length;
console.log(`[library] server has ${total} videos`);
check(document.querySelectorAll(".card").length >= total, `rendered ${document.querySelectorAll(".card").length} cards`);
check(document.querySelectorAll(".card img").length > 0, "thumbnail images present");
check(Boolean(document.querySelector(".toolbar input.search")), "search box rendered");
const bbbCards = [...document.querySelectorAll(".card")].filter((card) => card.textContent.includes("Big Buck Bunny"));
check(bbbCards.length >= 3, `three Big Buck Bunny cards (${bbbCards.length})`);
check(bbbCards.some((card) => card.textContent.includes("2008")), "year parsed into card subtitle");

await sleep(2500);
const durations = [...document.querySelectorAll(".badge.duration")].map((el) => el.textContent);
console.log("      badges:", JSON.stringify(durations));
check(durations.filter((d) => d === "9:56").length >= 3 && !durations.includes("…"), `durations resolved through lazy probing (${durations.filter((d) => d !== "…" && d).length} known)`);
const codecBadges = [...document.querySelectorAll(".badge.codec")].map((el) => el.textContent);
check(codecBadges.includes("H.264") && codecBadges.some((c) => /MPEG-4|THEORA/.test(c)), `codec badges shown (${[...new Set(codecBadges)].join(", ")})`);

const search = document.querySelector("input.search");
search.value = "bunny";
search.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(500);
check(document.querySelectorAll(".card").length === 3, `search narrows to 3 cards (${document.querySelectorAll(".card").length})`);
search.value = "zzzz";
search.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(500);
check(document.body.textContent.includes("No matches"), "empty search state shown");
search.value = "";
search.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(500);

document.querySelector("#topbar button.btn").click();
await sleep(200);
check(Boolean(document.querySelector(".modal .folder-list, .modal .field")), "add-folder dialog opens");
document.querySelector(".modal .icon-btn").click();
await sleep(100);

console.log("[refresh rebuilds thumbnails]");
const cardSrc = () => [...document.querySelectorAll(".card img")].map((img) => img.getAttribute("src")).sort()[0];
const srcBefore = cardSrc();
document.querySelector(".toolbar button[title^='Refresh']").click();
await sleep(2500);
const refreshToast = [...document.querySelectorAll(".toast")].pop();
check(refreshToast && new RegExp(`rebuilding ${total} thumbnail`).test(refreshToast.textContent), `refresh reports the rebuild (${refreshToast && refreshToast.textContent})`);
check(srcBefore !== cardSrc() && /\/thumb\?v=\d+-\d+$/.test(cardSrc()), `thumbnail urls are cache-busted (${cardSrc()})`);

const mp4 = library.videos.find((v) => v.name.endsWith(".mp4") && v.title.includes("Big Buck"));
const ogv = library.videos.find((v) => v.name.endsWith(".ogv"));
const series = library.videos.find((v) => v.name.startsWith("Great Show S01E02"));

console.log("[player direct]");
window.location.hash = `#/play/${mp4.id}`;
await sleep(50);
await sleep(1500);
check(Boolean(document.querySelector(".player video")), "player mounted with video element");
check(document.querySelector(".pbar .title b").textContent.includes("Big Buck Bunny"), `title shown (${document.querySelector(".pbar .title b").textContent})`);
check(document.querySelector(".mode-chip").textContent.includes("Direct play"), `mode chip (${document.querySelector(".mode-chip").textContent})`);
check(document.querySelector(".pbar.bottom .row .time").textContent.includes("9:56"), `duration displayed (${document.querySelector(".pbar.bottom .row .time").textContent})`);
check(document.querySelector("video").getAttribute("src") === `/api/videos/${mp4.id}/file`, "video src points to original file");
check(document.querySelectorAll(".sidebar .item").length >= 3, `sidebar lists folder (${document.querySelectorAll(".sidebar .item").length})`);
const seek = document.querySelector(".seek");
const rect = { left: 0, width: 1000, top: 0 };
seek.querySelector(".track").getBoundingClientRect = () => ({ ...rect, right: 1000 });
seek.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, clientX: 500 }));
window.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, clientX: 500 }));
await sleep(300);
check(Math.abs(document.querySelector("video").currentTime - 298) < 2, `seek by click sets currentTime (${document.querySelector("video").currentTime.toFixed(1)})`);

console.log("[volume boost]");
const player = window.__pyvidInstances[window.__pyvidInstances.length - 1];
const videoEl = document.querySelector("video");
const volumeBox = document.querySelector(".volume");
const press = (key) => document.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
check(document.querySelector(".volume input").max === "2", "volume slider goes to 200%");
press("ArrowUp");
await sleep(30);
check(player.volumeLevel() === 1.05 && videoEl.volume === 1, `arrow up past 100% keeps the element at full volume (level ${player.volumeLevel()})`);
for (let i = 0; i < 40; i++) press("ArrowUp");
check(player.volumeLevel() === 2 && volumeBox.classList.contains("boost") && document.querySelector(".vol-label").textContent === "200%", `clamped at 200% with boost styling (${document.querySelector(".vol-label").textContent})`);
check(JSON.parse(window.localStorage.getItem("pyvid.local")).volume === 2, "boosted level persisted");
const hudEl = document.querySelector(".hud");
check(hudEl && hudEl.classList.contains("show") && hudEl.textContent === "Volume 200%", `volume hud (${hudEl && hudEl.textContent})`);
for (let i = 0; i < 20; i++) press("ArrowDown");
check(player.volumeLevel() === 1 && !volumeBox.classList.contains("boost") && document.querySelector(".vol-label").textContent === "100%", "back to 100% drops boost styling");
player.setVolume(1.5);
player.toggleMute();
check(videoEl.muted === true && videoEl.volume === 1, "muting at 150% keeps the element volume valid");
player.toggleMute();
check(videoEl.muted === false && player.volumeLevel() === 1.5 && videoEl.volume === 1, "unmuting restores the boosted level");
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "m", bubbles: true }));
check(videoEl.muted === true, "M mutes while boosted");
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "m", bubbles: true }));
check(videoEl.muted === false && player.volumeLevel() === 1.5, "M unmutes back to 150%");
const slider = document.querySelector(".volume input");
slider.value = "1.2";
slider.dispatchEvent(new window.Event("input", { bubbles: true }));
check(player.volumeLevel() === 1.2 && slider.value === "1.2", "slider input applies 120%");
player.setVolume(1, { persist: true });

console.log("[focus release]");
const fullscreenBtn = document.querySelector(".pbar.bottom button[aria-label='Fullscreen (F)']");
const clickLike = (el, detail) => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail }));
clickLike(fullscreenBtn, 1);
check(document.activeElement === document.body, `mouse click leaves no focused button (active: ${document.activeElement.tagName})`);
let toggles = 0;
const realToggle = player.togglePlay;
player.togglePlay = () => { toggles += 1; };
press(" ");
check(toggles === 1, `space toggles play after clicking a button (${toggles} toggles)`);
fullscreenBtn.focus();
clickLike(fullscreenBtn, 0);
check(document.activeElement === fullscreenBtn, "keyboard-activated button keeps focus");
fullscreenBtn.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
check(toggles === 1 && document.activeElement === fullscreenBtn, "space on a keyboard-focused button activates it instead");
player.togglePlay = realToggle;
document.activeElement.blur();

document.querySelector(".pbar.top button[aria-label^='Subtitles']").click();
await sleep(100);
check(Boolean(document.querySelector(".menu")) && document.querySelector(".menu").textContent.includes("Off"), "subtitles menu opens");
check(document.querySelector(".menu").textContent.includes("Upload subtitle"), "subtitles menu offers upload");
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(100);
document.querySelector(".pbar.top button[aria-label='Settings']").click();
await sleep(100);
check(document.querySelector(".modal").textContent.includes("Autoplay next"), "settings modal opens from player");
document.querySelector(".modal .icon-btn").click();
await sleep(100);
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "?", bubbles: true }));
await sleep(100);
check(Boolean(document.querySelector(".modal .shortcuts")), "shortcuts modal via ?");
document.querySelector(".modal .icon-btn").click();
await sleep(100);

console.log("[sidebar setting applies live]");
const playerEl = document.querySelector(".player");
const localSettings = () => JSON.parse(window.localStorage.getItem("pyvid.local"));
check(!playerEl.classList.contains("sidebar-closed"), "sidebar open by default");
document.querySelector(".pbar.top button[aria-label='Settings']").click();
await sleep(100);
const sidebarSwitch = [...document.querySelectorAll(".modal .setting")].find((row) => row.textContent.includes("Up next")).querySelector("input");
const flip = async (value) => {
  sidebarSwitch.checked = value;
  sidebarSwitch.dispatchEvent(new window.Event("change", { bubbles: true }));
  await sleep(700);
};
await flip(false);
check(playerEl.classList.contains("sidebar-closed") && localSettings().sidebar === false, "turning the switch off closes the sidebar immediately");
await flip(true);
check(!playerEl.classList.contains("sidebar-closed") && localSettings().sidebar === true, "turning it back on reopens the sidebar");
document.querySelector(".modal .icon-btn").click();
await sleep(100);
document.querySelector(".pbar.top button[aria-label='Toggle sidebar']").click();
await sleep(50);
check(playerEl.classList.contains("sidebar-closed") && localSettings().sidebar === false, "top-bar toggle button remembers its state");
document.querySelector(".pbar.top button[aria-label='Toggle sidebar']").click();
await sleep(50);
check(!playerEl.classList.contains("sidebar-closed"), "top-bar toggle reopens it");
let fullscreenEl = null;
Object.defineProperty(window.document, "fullscreenElement", { configurable: true, get: () => fullscreenEl });
const fullscreenTo = async (el) => {
  fullscreenEl = el;
  document.dispatchEvent(new window.Event("fullscreenchange"));
  await sleep(50);
};
await fullscreenTo(document.documentElement);
check(playerEl.classList.contains("sidebar-closed"), "entering fullscreen closes the sidebar");
check(document.querySelector(".pbar.top button[aria-label='Toggle sidebar']").style.display === "none", "sidebar toggle is hidden in fullscreen");
await fullscreenTo(null);
check(!playerEl.classList.contains("sidebar-closed"), "leaving fullscreen brings the sidebar back");

console.log("[player transcode]");
window.location.hash = `#/play/${ogv.id}`;
await sleep(50);
await sleep(2500);
check(Boolean(document.querySelector(".player")), "second player mounted");
check(document.querySelector(".mode-chip").textContent.includes("Transcoding"), `mode chip (${document.querySelector(".mode-chip").textContent})`);
check(document.querySelector("video").getAttribute("src") === null && document.querySelectorAll(".player").length === 1, "old player torn down, hls attached via MSE path");

console.log("[player with subtitles]");
window.location.hash = `#/play/${series.id}`;
await sleep(50);
await sleep(1500);
check(document.querySelectorAll("video track").length === 2, `two text tracks attached (${document.querySelectorAll("video track").length})`);
document.querySelector(".pbar.top button[aria-label^='Subtitles']").click();
await sleep(100);
const menuText = document.querySelector(".menu").textContent;
check(menuText.includes("Spanish") && menuText.includes("Upload"), "sidecar tracks listed with language");
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(50);
document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "c", bubbles: true }));
await sleep(100);
const subsCtrl = document.querySelector(".pbar.bottom .ctrl[aria-label^='Subtitles']");
console.log("      instances:", window.__pyvidInstances.length, "videos in dom:", document.querySelectorAll("video").length, "tracks:", window.__pyvidInstances.map((p) => `${p.tracks.length}/${p.currentSub}/${p.refs.el.isConnected}`));
check(subsCtrl && subsCtrl.classList.contains("on"), "C key enables a subtitle track");
check(document.querySelector(".toast") !== null, "toast feedback shown");

console.log("[missing video]");
window.location.hash = "#/play/doesnotexist";
await sleep(50);
await sleep(1200);
check(document.querySelector(".notice") && document.querySelector(".notice").textContent.includes("Playback problem"), "missing video shows error notice");

window.location.hash = "#/";
await sleep(50);
await sleep(800);
check(!document.querySelector(".player"), "player removed on return to library");
check(document.querySelectorAll(".card").length >= total, "library restored");

const realErrors = errors.filter((e) => !/Not implemented/.test(e));
check(realErrors.length === 0, `no runtime errors (${realErrors.length})`);
for (const error of realErrors) console.log("    " + error);
console.log(failures.length ? `\n${failures.length} FAILURES` : "\nALL PASSED");
process.exit(failures.length || realErrors.length ? 1 : 0);
