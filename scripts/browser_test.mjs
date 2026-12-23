import { createRequire } from "node:module";
import fs from "node:fs";

const SANDBOX = process.env.JSDOM_DIR || "/tmp/jsdom-test";
const require = createRequire(SANDBOX + "/package.json");
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8765";
const SHOTS = process.env.SHOTS || "/tmp/pyvid-shots";
const creds = process.env.PYVID_USERNAME ? { username: process.env.PYVID_USERNAME, password: process.env.PYVID_PASSWORD || "" } : undefined;
const api = (path) => fetch(BASE + path, { headers: creds ? { Authorization: "Basic " + Buffer.from(`${creds.username}:${creds.password}`).toString("base64") } : {} });
fs.mkdirSync(SHOTS, { recursive: true });

const failures = [];
const check = (condition, message) => {
  console.log(`  ${condition ? "ok  " : "FAIL"} ${message}`);
  if (!condition) failures.push(message);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--disable-gpu"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, httpCredentials: creds });
const page = await context.newPage();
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
await page.screenshot({ path: SHOTS + "/player-sidebar.png" });
await page.keyboard.press("f");
await wait(500);
const fullscreen = await page.evaluate(() => Boolean(document.fullscreenElement));
check(fullscreen, "F enters fullscreen");
await page.keyboard.press("f");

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

const realErrors = consoleErrors.filter((error) => !/favicon|ERR_ABORTED|net::ERR/.test(error));
check(realErrors.length === 0, `no browser console errors (${realErrors.length})`);
for (const error of realErrors) console.log("    " + error);
console.log(failures.length ? `\n${failures.length} FAILURES` : "\nALL PASSED");
console.log("screenshots in " + SHOTS);
await browser.close();
process.exit(failures.length || realErrors.length ? 1 : 0);
