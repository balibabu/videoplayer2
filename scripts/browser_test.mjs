import { createRequire } from "node:module";
import fs from "node:fs";

const SANDBOX = process.env.JSDOM_DIR || "/tmp/jsdom-test";
const require = createRequire(SANDBOX + "/package.json");
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8765";
const SHOTS = process.env.SHOTS || "/tmp/pyvid-shots";
const creds = process.env.PYVID_USERNAME ? { username: process.env.PYVID_USERNAME, password: process.env.PYVID_PASSWORD || "" } : undefined;
const api = (path) => fetch(BASE + path, { headers: creds ? { Authorization: "Basic " + Buffer.from(`${creds.username}:${creds.password}`).toString("base64") } : {} });
const putSettings = (body) => fetch(BASE + "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json", ...(creds ? { Authorization: "Basic " + Buffer.from(`${creds.username}:${creds.password}`).toString("base64") } : {}) }, body: JSON.stringify(body) });
fs.mkdirSync(SHOTS, { recursive: true });

const failures = [];
const check = (condition, message) => {
  console.log(`  ${condition ? "ok  " : "FAIL"} ${message}`);
  if (!condition) failures.push(message);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--disable-gpu"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, httpCredentials: creds });
const page = await context.newPage();
await page.addInitScript(() => { window.__pyvidDebug = (player) => { window.__p = player; }; });
const consoleErrors = [];
page.on("pageerror", (error) => consoleErrors.push("pageerror: " + error.message));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push("console.error: " + message.text());
});

const library = await (await api("/api/library")).json();
const byName = (prefix) => library.videos.find((video) => video.name.startsWith(prefix));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const videoState = () => page.evaluate(() => {
  const video = document.querySelector("video");
  if (!video) return null;
  return { t: video.currentTime, w: video.videoWidth, h: video.videoHeight, paused: video.paused, ready: video.readyState, error: video.error && video.error.code };
});

console.log("[library]");
await putSettings({ sidebar: true });
await page.goto(BASE + "/#/");
await page.waitForSelector(".card");
await wait(2500);
const cardCount = await page.locator(".card").count();
check(cardCount >= library.videos.length, `${cardCount} cards for ${library.videos.length} videos`);
const thumbsLoaded = await page.evaluate(() => [...document.querySelectorAll(".card img")].filter((img) => img.complete && img.naturalWidth > 0).length);
check(thumbsLoaded >= 10, `${thumbsLoaded} thumbnails loaded`);
await page.screenshot({ path: SHOTS + "/library.png" });
await page.locator(".card").first().hover();
await wait(400);
await page.screenshot({ path: SHOTS + "/library-hover.png" });

async function openVideo(id) {
  await page.evaluate((id) => { location.hash = "#/play/" + id; }, id);
  await wait(600);
  await page.waitForSelector(".player video", { timeout: 15000 });
}

async function waitForPlayback(timeout = 60000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    const state = await videoState();
    if (state) {
      last = state;
      if (state.t > 2 && state.w > 0 && !state.paused) return state;
    }
    await wait(500);
  }
  return last;
}

console.log("[direct play: Big Buck Bunny mp4]");
await openVideo(byName("Big Buck Bunny (2008).mp4").id);
let state = await waitForPlayback();
check(state && state.t > 2 && state.w === 640, `playing natively (${JSON.stringify(state)})`);
check((await page.locator(".mode-chip").textContent()).includes("Direct play"), "chip says Direct play");
await wait(1500);
const t1 = (await videoState()).t;
check(t1 > state.t, `time advances (${state.t.toFixed(1)} → ${t1.toFixed(1)})`);
await page.mouse.move(700, 500);
await wait(300);
await page.screenshot({ path: SHOTS + "/player-direct.png" });
const seek = page.locator(".seek");
const box = await seek.boundingBox();
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
await wait(400);
const previewVisible = await page.locator(".seek .preview").evaluate((el) => getComputedStyle(el).opacity !== "0" && el.querySelector(".frame").style.backgroundImage.includes("storyboard"));
check(previewVisible, "storyboard preview appears on hover");
await page.screenshot({ path: SHOTS + "/player-preview.png" });
await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
await wait(2500);
state = await videoState();
check(state.t > 290 && state.t < 310, `seek to midpoint works (${state.t.toFixed(1)})`);
await page.keyboard.press("ArrowRight");
await wait(800);
check(Math.abs((await videoState()).t - state.t - 5) < 1.5, "arrow key seeks 5s");

console.log("[volume boost]");
for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowUp");
await wait(200);
const boost = await page.evaluate(() => ({ level: window.__p.volumeLevel(), box: document.querySelector(".volume").className, label: document.querySelector(".vol-label").textContent, elVolume: document.querySelector("video").volume, gain: window.__p.audio && window.__p.audio.gain.gain.value, state: window.__p.audio && window.__p.audio.ctx.state, hud: document.querySelector(".hud").textContent }));
check(boost.level === 2 && boost.elVolume === 1 && boost.box.includes("boost") && boost.label === "200%", `keyboard boost reaches 200% (${JSON.stringify(boost)})`);
check(boost.gain === 2 && boost.state === "running", `gain node applies 2x with the audio context running (${boost.state})`);
check((await videoState()).t > 0 && !(await videoState()).paused, "playback continues through the audio graph");
await page.locator(".volume").hover();
await wait(400);
await page.screenshot({ path: SHOTS + "/player-volume-boost.png" });
await page.evaluate(() => window.__p.setVolume(1, { persist: true }));
const restored = await page.evaluate(() => ({ gain: window.__p.audio.gain.gain.value, box: document.querySelector(".volume").className }));
check(restored.gain === 1 && !restored.box.includes("boost"), `back at 100% the gain is neutral (${JSON.stringify(restored)})`);

console.log("[restored boost waits for a gesture]");
const fresh = await browser.newContext({ viewport: { width: 1280, height: 720 }, httpCredentials: creds });
await fresh.addInitScript(() => {
  try { localStorage.setItem("pyvid.local", JSON.stringify({ volume: 1.5, muted: false })); } catch {}
  let touched = false;
  for (const type of ["pointerdown", "keydown", "touchend", "click"]) window.addEventListener(type, () => { touched = true; }, { capture: true });
  Object.defineProperty(Navigator.prototype, "userActivation", { configurable: true, get: () => ({ hasBeenActive: touched, isActive: touched }) });
  window.__pyvidDebug = (player) => { window.__p = player; };
});
const page2 = await fresh.newPage();
await page2.goto(BASE + "/#/play/" + byName("Native Clip").id);
await page2.waitForSelector(".player video", { timeout: 15000 });
await wait(1500);
const deferred = await page2.evaluate(() => ({ audio: window.__p.audio, level: window.__p.volumeLevel(), elVolume: document.querySelector("video").volume, active: navigator.userActivation.hasBeenActive, label: document.querySelector(".vol-label").textContent, boost: document.querySelector(".volume").classList.contains("boost") }));
check(deferred.audio === null && deferred.level === 1.5 && deferred.elVolume === 1 && deferred.active === false && deferred.label === "150%" && deferred.boost, `saved 150% is restored without an early audio context (${JSON.stringify(deferred)})`);
await page2.keyboard.press("z");
await wait(400);
const engaged = await page2.evaluate(() => ({ gain: window.__p.audio && window.__p.audio.gain.gain.value, state: window.__p.audio && window.__p.audio.ctx.state }));
check(engaged.gain === 1.5 && engaged.state === "running", `first key press engages the 1.5x gain (${JSON.stringify(engaged)})`);
await fresh.close();

console.log("[transcode: Big Buck Bunny ogv]");
await openVideo(byName("Big Buck Bunny (2008).ogv").id);
state = await waitForPlayback(90000);
check(state && state.t > 2 && state.w > 0, `hls.js plays transcoded stream (${JSON.stringify(state)})`);
const chip = await page.locator(".mode-chip").textContent();
check(/Transcoding|Transcoded/.test(chip), `chip shows transcode (${chip.trim()})`);
const hlsSegments = await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => entry.name.endsWith(".m4s")).length);
check(hlsSegments >= 1, `${hlsSegments} fMP4 segments fetched`);
await page.mouse.move(700, 500);
await wait(300);
await page.screenshot({ path: SHOTS + "/player-transcode.png" });
await page.evaluate(() => { location.hash = "#/"; });

console.log("[transcode with resume + seek into untranscoded range: avi]");
await openVideo(byName("Big Buck Bunny (2008) [Cinepack].avi").id);
state = await waitForPlayback(90000);
check(state && state.t > 1 && state.w === 1280, `720p avi transcodes and plays (${JSON.stringify(state)})`);
const seekBox = await page.locator(".seek").boundingBox();
await page.mouse.click(seekBox.x + seekBox.width * 0.9, seekBox.y + seekBox.height / 2);
const parseClock = (text) => {
  const first = text.split("/")[0].trim();
  return first.split(":").reduce((total, part) => total * 60 + Number(part), 0);
};
const start = Date.now();
let resumed = null;
while (Date.now() - start < 60000) {
  const label = await page.locator(".pbar.bottom .row .time").textContent();
  const current = await videoState();
  if (parseClock(label) >= 530 && current && !current.paused && current.w > 0) {
    resumed = { label: label.trim(), t: current.t };
    break;
  }
  await wait(500);
}
check(resumed !== null, `seek to 90% restarts the stream there (${resumed ? resumed.label + " (relative " + resumed.t.toFixed(1) + "s)" : "never"})`);
await page.mouse.move(600, 450);
await wait(300);
await page.screenshot({ path: SHOTS + "/player-transcode-seek.png" });
await page.evaluate(() => { location.hash = "#/"; });

console.log("[subtitles: Great Show S01E02]");
await openVideo(byName("Great Show S01E02").id);
state = await waitForPlayback(60000);
check(state && state.t > 0, "episode playing");
let cueText = "";
const cueStart = Date.now();
while (Date.now() - cueStart < 15000) {
  cueText = await page.locator(".subs-text").textContent().catch(() => "");
  const visible = await page.locator(".subs-text").evaluate((el) => el.style.display !== "none").catch(() => false);
  if (visible && cueText.trim()) break;
  await wait(200);
}
check(cueText.includes("Hello from the sidecar subtitle"), `default subtitle rendered (${JSON.stringify(cueText.trim())})`);
await page.mouse.move(700, 500);
await wait(100);
await page.screenshot({ path: SHOTS + "/player-subtitles.png" });
await page.keyboard.press("c");
await wait(1500);
cueText = await page.locator(".subs-text").textContent().catch(() => "");
check(cueText.includes("Hola desde el archivo"), `C switches to Spanish track (${JSON.stringify(cueText.trim())})`);
await page.locator(".pbar.top button[aria-label^='Subtitles']").click();
await wait(300);
await page.screenshot({ path: SHOTS + "/player-subs-menu.png" });
const menuItems = await page.locator(".menu .mi").count();
check(menuItems >= 4, `subtitle menu lists ${menuItems} entries`);
await page.keyboard.press("Escape");

console.log("[settings & sidebar]");
await page.locator(".pbar.top button[aria-label='Settings']").click();
await wait(300);
await page.screenshot({ path: SHOTS + "/settings.png" });
check(await page.locator(".modal").count() === 1, "settings modal open");
await page.keyboard.press("Escape");
await page.locator(".pbar.top button[aria-label='Settings']").click();
await wait(200);
await page.locator(".modal .icon-btn").click();
const beforeToggle = await page.locator(".sidebar").evaluate((el) => !el.parentElement.classList.contains("sidebar-closed"));
await page.locator(".pbar.top button[aria-label='Toggle sidebar']").click();
await wait(400);
const afterToggle = await page.locator(".sidebar").evaluate((el) => !el.parentElement.classList.contains("sidebar-closed"));
check(beforeToggle !== afterToggle, `sidebar toggles (${beforeToggle} → ${afterToggle})`);
if (afterToggle) {
  await page.locator(".pbar.top button[aria-label='Toggle sidebar']").click();
  await wait(400);
}
const stageWidth = () => page.locator(".stage").evaluate((el) => Math.round(el.getBoundingClientRect().width));
if (!(await page.locator(".player").evaluate((el) => el.classList.contains("sidebar-closed")))) {
  await page.locator(".pbar.top button[aria-label='Toggle sidebar']").click();
  await wait(400);
}
await page.locator(".pbar.top button[aria-label='Settings']").click();
await wait(300);
const sidebarSwitch = page.locator(".modal .setting", { hasText: "Up next" }).locator("input");
await sidebarSwitch.uncheck();
await wait(500);
const closedLive = await page.locator(".player").evaluate((el) => el.classList.contains("sidebar-closed"));
check(closedLive && (await stageWidth()) === 1440, `switch off closes the sidebar live and the stage fills the screen (${await stageWidth()}px)`);
await sidebarSwitch.check();
await wait(500);
const openLive = await page.locator(".player").evaluate((el) => el.classList.contains("sidebar-closed"));
check(!openLive && (await stageWidth()) === 1100, `switch on reopens it (${await stageWidth()}px)`);
await page.locator(".modal .icon-btn").click();
await wait(200);
await page.screenshot({ path: SHOTS + "/player-sidebar.png" });
await page.keyboard.press("f");
await wait(500);
const fullscreen = await page.evaluate(() => Boolean(document.fullscreenElement));
check(fullscreen, "F enters fullscreen");
const fsSidebar = await page.evaluate(() => ({ closed: document.querySelector(".player").classList.contains("sidebar-closed"), toggle: document.querySelector("button[aria-label='Toggle sidebar']").style.display, stage: Math.round(document.querySelector(".stage").getBoundingClientRect().width) }));
check(fsSidebar.closed && fsSidebar.toggle === "none" && fsSidebar.stage === 1440, `sidebar tucks away in fullscreen (${JSON.stringify(fsSidebar)})`);
await page.keyboard.press("f");
await wait(500);
const restoredSidebar = await page.evaluate(() => ({ closed: document.querySelector(".player").classList.contains("sidebar-closed"), toggle: document.querySelector("button[aria-label='Toggle sidebar']").style.display, stage: Math.round(document.querySelector(".stage").getBoundingClientRect().width) }));
check(!restoredSidebar.closed && restoredSidebar.toggle === "" && restoredSidebar.stage === 1100, `sidebar returns after fullscreen (${JSON.stringify(restoredSidebar)})`);
check(await page.evaluate(() => Boolean(document.fullscreenElement)) === false, "F leaves fullscreen");

console.log("[focus release]");
const fsButton = page.locator(".pbar.bottom button[aria-label='Fullscreen (F)']");
await fsButton.click();
await wait(500);
const spaceState = async () => {
  await page.keyboard.press("Space");
  await wait(500);
  return page.evaluate(() => ({ fullscreen: Boolean(document.fullscreenElement), paused: document.querySelector("video").paused, active: document.activeElement.tagName }));
};
let afterSpace = await spaceState();
check(afterSpace.fullscreen && afterSpace.paused && afterSpace.active !== "BUTTON", `space pauses instead of re-clicking the fullscreen button (${JSON.stringify(afterSpace)})`);
afterSpace = await spaceState();
check(afterSpace.fullscreen && !afterSpace.paused, `space resumes without leaving fullscreen (${JSON.stringify(afterSpace)})`);
await fsButton.click();
await wait(500);
check(!(await page.evaluate(() => Boolean(document.fullscreenElement))), "fullscreen button still leaves fullscreen");
await page.locator(".pbar.top button[aria-label='Settings']").click();
await wait(300);
await page.keyboard.press("Escape");
await wait(300);
const pausedBefore = await page.evaluate(() => document.querySelector("video").paused);
await page.keyboard.press("Space");
await wait(500);
const afterSettings = await page.evaluate(() => ({ modal: Boolean(document.querySelector(".modal")), paused: document.querySelector("video").paused }));
check(!afterSettings.modal && afterSettings.paused !== pausedBefore, `space after closing settings toggles play instead of reopening it (${JSON.stringify(afterSettings)})`);
await page.keyboard.press("Space");

console.log("[overlays in fullscreen]");
await page.keyboard.press("f");
await wait(500);
check(await page.evaluate(() => document.fullscreenElement === document.documentElement), "F fullscreens the document root");
const painted = (selector) => page.evaluate((selector) => {
  const el = document.querySelector(selector);
  if (!el) return { missing: true };
  const rect = el.getBoundingClientRect();
  const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return { inside: Boolean(top && el.contains(top)), top: top && String(top.className) };
}, selector);
await page.locator(".pbar.top button[aria-label='Settings']").click();
await wait(400);
let overlay = await painted(".modal");
check(overlay.inside, `settings dialog is painted above the fullscreen player (${JSON.stringify(overlay)})`);
await page.screenshot({ path: SHOTS + "/fullscreen-settings.png" });
await page.locator(".modal .icon-btn").click();
await wait(200);
await page.locator(".pbar.top button[aria-label='Keyboard shortcuts (?)']").click();
await wait(300);
overlay = await painted(".modal .shortcuts");
check(overlay.inside, `shortcuts dialog is painted above the fullscreen player (${JSON.stringify(overlay)})`);
await page.locator(".modal .icon-btn").click();
await wait(200);
await page.locator(".pbar.top button[aria-label^='Subtitles']").click();
await wait(300);
overlay = await painted(".menu");
check(overlay.inside, `menus are painted above the fullscreen player (${JSON.stringify(overlay)})`);
await page.locator(".pbar.top .title").click();
await page.keyboard.press(">");
await wait(300);
overlay = await painted(".toast");
check(overlay.inside, `toasts are painted above the fullscreen player (${JSON.stringify(overlay)})`);
await page.keyboard.press("<");
await page.keyboard.press("f");
await wait(500);
check(await page.evaluate(() => !document.fullscreenElement), "F leaves fullscreen");

console.log("[progress]");
await wait(1000);
const progress = await (await api(`/api/videos/${byName("Big Buck Bunny (2008).mp4").id}/progress`)).json();
check(progress.t > 200, `progress saved after seeking (${progress.t.toFixed(1)}s)`);
const shortProgress = await (await api(`/api/videos/${byName("Great Show S01E02").id}/progress`)).json();
check(shortProgress.t === 0, `short clips under 30s are not bookmarked (${shortProgress.t})`);
await page.evaluate(() => { location.hash = "#/"; });
await wait(1000);
check(await page.locator(".card-progress").count() >= 1, "continue-watching progress bar on card");
await page.screenshot({ path: SHOTS + "/library-continue.png" });

console.log("[refresh rebuilds thumbnails]");
const thumbSrc = () => page.locator(".card img").first().getAttribute("src");
const srcBefore = await thumbSrc();
const toastText = await page.locator(".toolbar button[title^='Refresh']").click().then(() => page.locator(".toast").last().textContent());
await wait(3000);
check(/rebuilding \d+ thumbnails/.test(toastText), `toast reports the rebuild (${toastText})`);
const srcAfter = await thumbSrc();
check(srcBefore !== srcAfter && /thumb\?v=\d+-\d+$/.test(srcAfter), `thumbnail urls bumped (${srcBefore} → ${srcAfter})`);
const regenerated = await page.evaluate(() => [...document.querySelectorAll(".card img")].filter((img) => img.complete && img.naturalWidth > 0).length);
check(regenerated >= 10, `${regenerated} thumbnails regenerated and loaded`);
await page.screenshot({ path: SHOTS + "/library-refreshed.png" });

console.log("[fullscreen teardown]");
await openVideo(byName("Native Clip").id);
await page.keyboard.press("f");
await wait(500);
check(await page.evaluate(() => Boolean(document.fullscreenElement)), "fullscreen before leaving the player");
await page.evaluate(() => { location.hash = "#/"; });
await wait(800);
check(await page.evaluate(() => !document.fullscreenElement), "leaving the player exits fullscreen");

console.log("[sidebar switch is authoritative]");
await putSettings({ sidebar: false });
const stale = await browser.newContext({ viewport: { width: 1440, height: 900 }, httpCredentials: creds });
await stale.addInitScript(() => { localStorage.setItem("pyvid.local", JSON.stringify({ sidebar: true })); });
const page3 = await stale.newPage();
await page3.goto(BASE + "/#/play/" + byName("Native Clip").id);
await page3.waitForSelector(".player video", { timeout: 15000 });
await wait(800);
const staleState = await page3.evaluate(() => ({ closed: document.querySelector(".player").classList.contains("sidebar-closed"), stage: Math.round(document.querySelector(".stage").getBoundingClientRect().width), left: Math.round(document.querySelector(".stage").getBoundingClientRect().left), scrolled: document.querySelector(".player").scrollLeft }));
check(staleState.closed && staleState.stage === 1440 && staleState.left === 0 && staleState.scrolled === 0, `switch off wins over a stale per-browser override and the stage is not panned (${JSON.stringify(staleState)})`);
await stale.close();
await putSettings({ sidebar: true });

const realErrors = consoleErrors.filter((error) => !/favicon|ERR_ABORTED|net::ERR/.test(error));
check(realErrors.length === 0, `no browser console errors (${realErrors.length})`);
for (const error of realErrors) console.log("    " + error);
console.log(failures.length ? `\n${failures.length} FAILURES` : "\nALL PASSED");
console.log("screenshots in " + SHOTS);
await browser.close();
process.exit(failures.length || realErrors.length ? 1 : 0);
