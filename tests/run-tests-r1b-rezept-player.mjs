import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, webkit } from "playwright";
import { strToU8, zipSync } from "../vendor/fflate/fflate.mjs";
import { daySlotCount } from "../js/recipe-format.js";
import { isHandheldViewport } from "../js/recipe-capabilities.js";
import { EXPORT_KEEP_MS } from "../js/recipe-export.js";
import { validateRecipe } from "../js/recipe-validate.js";
import {
  buildTimeline,
  chipPlan,
  estimateVideoBytes,
  formatApproxSize,
  formatFileSize,
  formatZoneClock,
  locateTime,
  missingSaveQuestion,
  musicGainAt,
  progressLine,
} from "../js/recipe-time.js";
import {
  USER,
  createMockSupabaseState,
  installSupabaseMocks,
  startServer,
} from "./run-tests-12b-recap-video.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fix = path.join(__dirname, "fixtures/rezept-r1b");
const shots = process.env.SCREENSHOT_DIR || path.join(tmpdir(), "vacrecap-r1b");
const RECIPE_TRIP = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function loadRecipe() {
  return JSON.parse(readFileSync(path.join(fix, "recipe.json"), "utf8"));
}

function bundle(recipe) {
  return {
    "recipe.json": strToU8(JSON.stringify(recipe)),
    "layers/rahmen.png": readFileSync(path.join(fix, "layers/rahmen.png")),
    "clips/karte.mp4": readFileSync(path.join(fix, "clips/karte.mp4")),
    "audio/ton.m4a": readFileSync(path.join(fix, "audio/ton.m4a")),
  };
}

function near(pixel, check, label) {
  assert(check(pixel), `${label} ${pixel.join(",")}`);
}

async function runUnit() {
  const recipe = loadRecipe();
  const valid = validateRecipe(recipe);
  assert(valid.ok, `Fixture ${valid.path} ${valid.reason}`);
  const timeline = buildTimeline(recipe);
  assert(Math.abs(timeline.duration - 9) < 1e-6, `Dauer ${timeline.duration}`);
  assert(timeline.scenes.length === 5, "fünf Szenen");
  assert(locateTime(timeline, 0.4).scene.id === "s-clip", "Clip");
  assert(locateTime(timeline, 2.7).scene.id === "s-foto", "Foto");
  assert(locateTime(timeline, 3.75).scene.id === "s-fade", "Überblendung");
  assert(formatZoneClock("2026-11-11T06:21:00Z", "Europe/Berlin") === "07:21", "Berlin 07:21");
  assert(formatZoneClock("2026-11-11T08:26:00Z", "Europe/Berlin") === "09:26", "Berlin 09:26");
  assert(formatApproxSize(estimateVideoBytes(539, 8_000_000)) === "ca. 540 MB", formatApproxSize(estimateVideoBytes(539)));
  assert(formatApproxSize(estimateVideoBytes(9, 8_000_000)) === "ca. 9 MB", "Testgröße");
  assert(formatFileSize(1_025_509) === "1,0 MB", formatFileSize(1_025_509));
  assert(formatFileSize(867_000) === "867 KB", formatFileSize(867_000));
  assert(isHandheldViewport({ coarse: true, width: 390, height: 844 }) === true, "Handy grob");
  assert(isHandheldViewport({ coarse: true, width: 412, height: 839 }) === true, "Pixel");
  assert(isHandheldViewport({ coarse: false, maxTouchPoints: 10, width: 1366, height: 650 }) === false, "Touch-Laptop");
  assert(isHandheldViewport({ coarse: false, maxTouchPoints: 0, width: 390, height: 844 }) === false, "schmales Fenster");
  assert(isHandheldViewport({ coarse: true, width: 1280, height: 800 }) === false, "grob aber breit");
  assert(EXPORT_KEEP_MS >= 5 * 60 * 1000, `Haltezeit ${EXPORT_KEEP_MS}`);
  assert(daySlotCount(0, 0) === "", "kein Haken bei 0");
  assert(daySlotCount(2, 2) === "✓ 2", daySlotCount(2, 2));
  assert(missingSaveQuestion(1) === "1 Platz ohne Foto – trotzdem speichern?", missingSaveQuestion(1));
  assert(missingSaveQuestion(3).startsWith("3 Plätze"), missingSaveQuestion(3));
  assert(progressLine(2, 5, 1) === "Szene 2 von 5 · noch ca. 1 Min.", progressLine(2, 5, 1));
  assert(musicGainAt(recipe.music, 9, 0) === 0, "Fade-in beginnt bei 0");
  assert(musicGainAt(recipe.music, 9, 9) === 0, "Fade-out endet bei 0");
  assert(musicGainAt(recipe.music, 9, 4) > 0.9, "Mitte laut");
  const slots = new Map([
    ["p01", { takenAt: "2026-11-11T06:21:00Z", found: true }],
    ["p02", { takenAt: "2026-11-11T08:26:00Z", found: true }],
  ]);
  const intro = chipPlan(recipe, recipe.scenes[1], slots, 0.1);
  const later = chipPlan(recipe, recipe.scenes[2], slots, 0.2);
  const collage = chipPlan(recipe, recipe.scenes[3], slots, 0.2);
  assert(intro.intro && intro.time === "07:21" && intro.opacity < 1, "Intro fliegt ein");
  assert(!later.intro && later.time === "09:26" && later.opacity === 1, "danach steht der Chip");
  assert(collage.mode === "none" && collage.time === "", "Collage ohne große Uhr");
  const firstOfDay = new Map();
  for (const scene of recipe.scenes) {
    if (scene.day == null || firstOfDay.has(scene.day)) continue;
    firstOfDay.set(scene.day, scene);
  }
  for (const scene of recipe.scenes) {
    if (!scene.date_chip) continue;
    const expected = firstOfDay.get(scene.day)?.id === scene.id;
    assert(Boolean(scene.date_chip.intro) === expected, `${scene.id} intro`);
  }
  console.log("R1b Unit-Tests grün");
}

function mediaRow(id, day, taken) {
  return {
    id,
    trip_id: RECIPE_TRIP,
    waypoint_id: null,
    day,
    taken_at: taken,
    kind: "photo",
    storage_path: `orig/${id}.jpg`,
    thumb_path: `${id}.jpg`,
    mime: "image/jpeg",
    upload_status: "uploaded",
    deleted_at: null,
    created_at: taken,
    updated_at: taken,
    created_by: USER,
  };
}

function seed(state) {
  state.trips.push({
    id: RECIPE_TRIP,
    title: "Testreise",
    start_date: "2020-01-01",
    end_date: "2020-01-03",
    created_at: "2020-01-01T00:00:00.000Z",
    updated_at: "2020-01-03T00:00:00.000Z",
    created_by: USER,
    companions: [],
    companion_tags: [],
    cover_media_id: null,
    cover_preset: "stadt",
    deleted_at: null,
  });
  state.media.push(mediaRow(A1, "2026-11-11", "2026-11-11T06:21:00.000Z"));
  state.media.push(mediaRow(A2, "2026-11-11", "2026-11-11T08:26:00.000Z"));
}

function colorStorage(state) {
  const blue = readFileSync(path.join(fix, "photos/blau.jpg"));
  const yellow = readFileSync(path.join(fix, "photos/gelb.jpg"));
  const original = state.handleStorage;
  state.handleStorage = (url, method, body) => {
    if (url.pathname.includes("/object/sign/") && method === "POST" && !url.pathname.includes("/object/sign/mock")) {
      const result = original(url, method, body);
      const objectPath = decodeURIComponent(url.pathname.split("/object/sign/").pop() || "");
      const token = encodeURIComponent(objectPath);
      if (result?.json?.signedURL) result.json.signedURL = `/object/sign/mock?token=${token}`;
      if (Array.isArray(result?.json)) {
        for (const item of result.json) {
          if (item?.path) item.signedURL = `/object/sign/mock?token=${encodeURIComponent(item.path)}`;
        }
      }
      return result;
    }
    if (url.pathname.includes("/object/sign/mock") && method === "GET") {
      const token = decodeURIComponent(url.searchParams.get("token") || "");
      return { status: 200, raw: token.includes(A2) ? yellow : blue, contentType: "image/jpeg" };
    }
    return original(url, method, body);
  };
}

async function login(page, baseUrl) {
  await page.goto(baseUrl);
  await page.waitForSelector('[data-testid="login-screen"]');
  await page.evaluate(async () => {
    const { setRememberLocationOnOpen } = await import("./js/settings-store.js");
    await setRememberLocationOnOpen(false);
  });
  await page.fill('input[name="email"]', "test@example.com");
  await page.click('form[data-step="email"] button[type="submit"]');
  await page.waitForSelector('form[data-step="otp"]');
  await page.fill('input[name="otp"]', "123456");
  await page.click('form[data-step="otp"] button[type="submit"]');
  await page.waitForSelector(".screen--urlaube");
}

async function openAndLoad(page, zipPath) {
  await page.locator(`[data-vacation-id="${RECIPE_TRIP}"]`).click();
  await page.waitForSelector('[data-testid="trip-content"]');
  await page.locator('[data-day="2020-01-03"]').click();
  await page.waitForSelector("[data-page='current'] [data-testid='recipe-file']", { state: "attached" });
  await page.locator("[data-page='current'] [data-testid='recipe-file']").setInputFiles(zipPath);
  await page.waitForSelector('[data-testid="recipe-screen"]');
  await page.waitForSelector('[data-testid="recipe-assign"][data-state="done"]');
  await page.waitForSelector('[data-testid="recipe-screen"][data-export]');
}

async function seekPreview(page, time) {
  await page.locator("[data-testid='recipe-scrub'] input").evaluate((el, value) => {
    el.value = String(value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, time);
  await page.waitForFunction(
    (expected) => document.querySelector("[data-testid='recipe-stage']")?.dataset.sceneId === expected,
    sceneIdAt(time)
  );
}

function sceneIdAt(time) {
  return locateTime(buildTimeline(loadRecipe()), time).scene.id;
}

async function stageData(page) {
  return page.locator("[data-testid='recipe-stage']").evaluate((el) => ({ ...el.dataset }));
}

async function inspectMp4(page, file) {
  const b64 = readFileSync(file).toString("base64");
  return page.evaluate(async (encoded) => {
    const binary = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    const blob = new Blob([binary], { type: "video/mp4" });
    const { Input, BlobSource, ALL_FORMATS, VideoSampleSink } = await import("./vendor/mediabunny/mediabunny.mjs");
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    const stats = await video.computePacketStats(400);
    const sink = new VideoSampleSink(video);
    const canvas = document.createElement("canvas");
    canvas.width = video.displayWidth;
    canvas.height = video.displayHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    async function pixel(time, x, y) {
      const frame = await sink.getSample(time);
      frame.draw(ctx, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(x, y, 1, 1).data;
      frame.close();
      return [data[0], data[1], data[2]];
    }
    const clip = await pixel(0.4, 540, 960);
    const photo = await pixel(2.7, 540, 880);
    const chip = await pixel(2.7, 70, 125);
    const fade = await pixel(3.75, 540, 880);
    input.dispose();
    return {
      duration,
      width: video.displayWidth,
      height: video.displayHeight,
      frames: stats.packetCount,
      fps: stats.averagePacketRate,
      bitrate: stats.averageBitrate,
      audio: Boolean(audio),
      clip,
      photo,
      chip,
      fade,
    };
  }, b64);
}

async function runChromium(baseUrl, zipPath) {
  mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: baseUrl, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const state = createMockSupabaseState();
  seed(state);
  colorStorage(state);
  await installSupabaseMocks(page, state);
  const pageErrors = [];
  const writes = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("request", (req) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method())) return;
    writes.push({ method: req.method(), url: req.url() });
  });
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  try {
    await login(page, baseUrl);
    const build = await page.evaluate(async () => (await import("./js/app-version.js")).APP_BUILD_VERSION);
    assert(Number(build) === 74, `Build ${build}`);
    await openAndLoad(page, zipPath);
    const status = await page.locator('[data-testid="recipe-assign-status"]').innerText();
    assert(status.includes("2 von 3 gefunden"), status);
    const emptyDay = page.locator('[data-testid="recipe-day"][data-day="3"] [data-testid="recipe-day-count"]');
    assert((await emptyDay.getAttribute("hidden")) !== null, "Ruhetag zeigt eine Zahl");
    assert(!(await emptyDay.innerText()).includes("✓"), await emptyDay.innerText());
    assert((await page.locator('[data-testid="recipe-screen"]').getAttribute("data-export")) === "1", "Export fehlt in Chromium");

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.screenshot({ path: path.join(shots, "r1b-recap-1920.png"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });

    const mark = writes.length;
    await page.locator('[data-testid="recipe-preview"]').click();
    await page.waitForSelector("[data-testid='recipe-stage'][data-scene-id]");
    await page.screenshot({ path: path.join(shots, "r1b-vorschau-1280.png") });
    await page.locator("[data-testid='recipe-play']").click();
    await page.waitForFunction(() => document.querySelector("[data-testid='recipe-play']")?.dataset.state === "paused");
    assert((await page.locator("[data-testid='recipe-play']").innerText()) === "Play", "Pause");
    await page.locator("[data-testid='recipe-play']").click();
    await page.waitForFunction(() => document.querySelector("[data-testid='recipe-play']")?.dataset.state === "playing");
    await page.locator("[data-testid='recipe-play']").click();

    await seekPreview(page, 0.4);
    assert((await stageData(page)).sceneId === "s-clip", "Leiste zeigt den Clip");
    await page.locator("[data-testid='recipe-chapter']").nth(1).click();
    await page.waitForFunction(() => document.querySelector("[data-testid='recipe-stage']")?.dataset.sceneId === "s-collage");
    let data = await stageData(page);
    assert(data.chipMode === "none" && !data.chipTime, `Collage-Chip ${JSON.stringify(data)}`);
    assert(data.timeChips === "09:26", `kleine Chips ${data.timeChips}`);
    await seekPreview(page, 1.7);
    data = await stageData(page);
    assert(data.sceneId === "s-foto" && data.chipTime === "07:21" && data.chipIntro === "1", JSON.stringify(data));
    await seekPreview(page, 4.2);
    data = await stageData(page);
    assert(data.sceneId === "s-fade" && data.chipTime === "09:26" && data.chipIntro === "0", JSON.stringify(data));
    await page.locator("[data-testid='recipe-preview-close']").click();
    await page.waitForSelector("[data-testid='recipe-preview-sheet']", { state: "detached" });

    await page.locator('[data-testid="recipe-save"]').click();
    await page.waitForSelector('[data-testid="recipe-save-confirm"]');
    const question = await page.locator('[data-testid="recipe-save-confirm"]').innerText();
    assert(question.includes("1 Platz ohne Foto"), question);
    await page.locator('[data-testid="recipe-save-confirm"] [data-action="cancel"]').click();
    await page.waitForSelector('[data-testid="recipe-save-confirm"]', { state: "detached" });
    assert((await page.locator('[data-testid="recipe-export"]').count()) === 0, "Speichern lief trotz Nein");

    await page.locator('[data-testid="recipe-save"]').click();
    await page.locator('[data-testid="recipe-save-confirm"] [data-action="confirm"]').click();
    await page.waitForSelector('[data-testid="recipe-export-progress"]');
    const progress = await page.locator('[data-testid="recipe-export-progress"]').innerText();
    assert(progress.includes("Szene") && progress.includes("von 5"), progress);
    assert((await page.locator('[data-testid="recipe-export-privacy"]').innerText()).includes("Dein"), "Hinweis");
    assert(!(await page.locator('[data-testid="recipe-export"]').innerText()).toLowerCase().includes("zeitraffer"), "Zeitraffer");
    const ellipsisStays = await page.locator("[data-testid='recipe-export-keep']").evaluate((el) => {
      const heading = el.parentElement;
      const previous = heading.style.width;
      heading.style.width = "140px";
      const lines = el.getClientRects().length;
      heading.style.width = previous;
      return lines === 1 && el.textContent.includes("…");
    });
    assert(ellipsisStays, "Auslassung bricht um");
    await page.screenshot({ path: path.join(shots, "r1b-export-1280.png") });
    await page.locator('[data-testid="recipe-export-cancel"]').click();
    await page.waitForSelector('[data-testid="recipe-export"]', { state: "detached" });
    assert(downloads.length === 0, "Abbruch hat eine Datei geladen");
    assert((await page.locator('[data-testid="recipe-done"]').count()) === 0, "Fertig nach Abbruch");

    page.setDefaultTimeout(180_000);
    const downloadPromise = page.waitForEvent("download");
    await page.locator('[data-testid="recipe-save-top"]').click();
    await page.locator('[data-testid="recipe-save-confirm"] [data-action="confirm"]').click();
    const download = await downloadPromise;
    assert(download.suggestedFilename() === "Testreise-Recap.mp4", download.suggestedFilename());
    const mp4Path = path.join(shots, "r1b-beispiel.mp4");
    await download.saveAs(mp4Path);
    await page.waitForSelector('[data-testid="recipe-done"]');
    const stillThere = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("vacrecap-export.mp4");
      const file = await handle.getFile();
      return file.size > 1000;
    });
    assert(stillThere, "Exportdatei fehlt vor Fertig");
    const done = await page.locator('[data-testid="recipe-done"]').innerText();
    const sizeText = formatFileSize(statSync(mp4Path).size);
    assert(done.includes("Testreise-Recap.mp4"), done);
    assert(done.includes("1080 × 1920") && done.includes("30 fps") && done.includes(sizeText), `${done} / ${sizeText}`);
    assert(!done.includes("ca. 9 MB"), done);
    assert(done.includes("Es liegt in deinem Download-Ordner."), done);
    await page.screenshot({ path: path.join(shots, "r1b-fertig-1280.png") });
    await page.locator('[data-testid="recipe-done-ok"]').click();
    await page.waitForSelector('[data-testid="recipe-done"]', { state: "detached" });
    const kept = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("vacrecap-export.mp4");
      const file = await handle.getFile();
      return file.size > 1000;
    });
    assert(kept, "OPFS-Datei wurde bei Fertig gelöscht");

    await saveLargeDownload(page);

    const movie = await inspectMp4(page, mp4Path);
    assert(movie.width === 1080 && movie.height === 1920, `${movie.width}x${movie.height}`);
    assert(Math.abs(movie.duration - 9) <= 1 / 30 + 0.02, `Dauer ${movie.duration}`);
    assert(Math.abs(movie.fps - 30) < 0.6, `fps ${movie.fps}`);
    assert(Math.abs(movie.frames - 270) <= 2, `Frames ${movie.frames}`);
    assert(movie.audio, "Tonspur fehlt");
    assert(movie.bitrate > 50_000, `Bitrate ${movie.bitrate}`);
    near(movie.clip, ([r, g, b]) => r > 150 && g < 120 && b < 120, "Clip");
    near(movie.photo, ([r, g, b]) => b > 160 && b > r + 40 && r < 120, "Foto");
    near(movie.chip, ([r, g, b]) => b > 120 && g > 70 && r < 90, "Datums-Chip");
    near(movie.fade, ([r, g, b]) => r > 70 && g > 70 && b > 70 && r < 220 && b < 230, "Überblendung");

    await page.locator('[data-slot-id="p01"]').click();
    await page.waitForSelector('[data-testid="recipe-picker"]');
    await page.waitForFunction(() => !document.querySelector(".sheet--input-blocked"));
    await page.locator(`[data-testid="recipe-choice"][data-media-id="${A2}"]`).click();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-slot-id="p01"]`)?.dataset.mediaId === id,
      A2
    );
    await page.locator('[data-testid="recipe-preview"]').click();
    await page.waitForSelector("[data-testid='recipe-stage'][data-scene-id]");
    await page.locator("[data-testid='recipe-play']").click();
    await seekPreview(page, 2.7);
    data = await stageData(page);
    assert(data.chipTime === "09:26", `neue Zeit ${data.chipTime}`);
    await page.locator("[data-testid='recipe-preview-close']").click();

    const legacy = await page.evaluate(async (tripId) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("vacrecap-recipe");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const key = `${tripId}\u0000rahmen`;
      const row = await new Promise((resolve, reject) => {
        const request = db.transaction("assets").objectStore("assets").get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (!(row?.bytes instanceof ArrayBuffer) || row.bytes.byteLength < 10) return { ok: false, reason: "bytes" };
      const blob = new Blob([row.bytes], { type: row.mime || "image/png" });
      const next = { ...row, blob };
      delete next.bytes;
      await new Promise((resolve, reject) => {
        const tx = db.transaction("assets", "readwrite");
        tx.objectStore("assets").put(next);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      const { revokeRecipeUrls, loadRecipeAssetUrl } = await import("./js/recipe-store.js");
      revokeRecipeUrls(tripId);
      const url = await loadRecipeAssetUrl(tripId, "rahmen");
      const response = await fetch(url);
      return { ok: response.ok && (await response.blob()).size > 10 };
    }, RECIPE_TRIP);
    assert(legacy.ok, `altes Blob ${JSON.stringify(legacy)}`);

    const leaked = writes.slice(mark).filter((entry) => !entry.url.includes("/object/sign/"));
    assert(leaked.length === 0, `Schreibzugriff ${JSON.stringify(leaked)}`);
    const errors = pageErrors.filter((entry) => !/access control checks/i.test(entry));
    assert(errors.length === 0, errors.join(" | "));
    console.log(`Playwright R1b Chromium OK (Speicher ${await page.locator('[data-testid="recipe-screen"]').count() ? "bereit" : "?"})`);
  } finally {
    await browser.close();
  }
}

async function runWebKit(baseUrl, zipPath) {
  const browser = await webkit.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: baseUrl });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const state = createMockSupabaseState();
  seed(state);
  colorStorage(state);
  await installSupabaseMocks(page, state);
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  try {
    await login(page, baseUrl);
    await openAndLoad(page, zipPath);
    const screen = page.locator('[data-testid="recipe-screen"]');
    const before = await screen.getAttribute("data-export");
    const reason = await screen.getAttribute("data-export-reason");
    assert(reason !== "phone", "WebKit-Desktop gilt als Handy");
    await page.setViewportSize({ width: 390, height: 844 });
    const after = await screen.getAttribute("data-export");
    assert(after === before, `schmales Fenster ändert den Export (${before} → ${after})`);
    if (after === "1") {
      assert(await page.locator('[data-testid="recipe-save"]').isVisible(), "Speichern am WebKit-Desktop");
      assert(!(await page.locator('[data-testid="recipe-save-mobile"]').isVisible()), "Hinweis trotz Export");
    } else {
      assert(reason === "h264" || reason === "aac", `WebKit-Grund ${reason}`);
      assert(await page.locator('[data-testid="recipe-save-mobile"]').isVisible(), "Hinweis ohne Encoder");
    }
    const recipeUrl = page.url();
    await page.reload();
    await page.waitForSelector('[data-testid="recipe-screen"], [data-testid="login-screen"], .screen--urlaube');
    if (await page.locator('[data-testid="login-screen"]').count()) {
      await login(page, recipeUrl.split("#")[0]);
      await page.goto(recipeUrl);
    } else if (await page.locator(".screen--urlaube").count()) {
      await page.locator(`[data-vacation-id="${RECIPE_TRIP}"]`).click();
      await page.waitForSelector('[data-testid="trip-content"]');
      await page.locator('[data-day="2020-01-03"]').click();
      await page.locator("[data-page='current'] [data-testid='recipe-create']").click();
    }
    await page.waitForSelector('[data-testid="recipe-screen"]');
    const stored = await page.evaluate(async (tripId) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("vacrecap-recipe");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const row = await new Promise((resolve, reject) => {
        const request = db.transaction("assets").objectStore("assets").get(`${tripId}\u0000rahmen`);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const { revokeRecipeUrls, loadRecipeAssetUrl } = await import("./js/recipe-store.js");
      revokeRecipeUrls(tripId);
      const url = await loadRecipeAssetUrl(tripId, "rahmen");
      const response = url ? await fetch(url) : null;
      return {
        bytes: row?.bytes instanceof ArrayBuffer,
        length: row?.bytes?.byteLength || 0,
        blob: typeof Blob !== "undefined" && row?.blob instanceof Blob,
        loaded: Boolean(response?.ok),
      };
    }, RECIPE_TRIP);
    assert(stored.bytes && stored.length > 10 && !stored.blob && stored.loaded, JSON.stringify(stored));
    const errors = pageErrors.filter((entry) => !/access control checks/i.test(entry));
    assert(errors.length === 0, errors.join(" | "));
    console.log("Playwright R1b WebKit-Desktop OK");
  } finally {
    await browser.close();
  }
}

async function runTouchLaptop(baseUrl, zipPath) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 650 }, baseURL: baseUrl });
  await context.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const text = String(query);
      if (text.includes("pointer") && text.includes("coarse")) {
        return {
          matches: false,
          media: text,
          onchange: null,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
          dispatchEvent() {
            return false;
          },
        };
      }
      return original(query);
    };
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 10 });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const state = createMockSupabaseState();
  seed(state);
  colorStorage(state);
  await installSupabaseMocks(page, state);
  try {
    await login(page, baseUrl);
    await openAndLoad(page, zipPath);
    const probe = await page.evaluate(() => ({
      coarse: window.matchMedia("(pointer: coarse)").matches,
      points: navigator.maxTouchPoints || 0,
      short: Math.min(window.innerWidth, window.innerHeight),
    }));
    assert(probe.coarse === false && probe.points > 0 && probe.short === 650, JSON.stringify(probe));
    assert((await page.locator('[data-testid="recipe-screen"]').getAttribute("data-export")) === "1", "Touch-Laptop verliert den Export");
    assert((await page.locator('[data-testid="recipe-screen"]').getAttribute("data-export-reason")) !== "phone", "Touch-Laptop gilt als Handy");
    assert(await page.locator('[data-testid="recipe-save"]').isVisible(), "Speichern am Touch-Laptop");
    console.log("Playwright R1b Touch-Laptop OK");
  } finally {
    await browser.close();
  }
}

async function saveLargeDownload(page) {
  const total = 200 * 1024 * 1024;
  const downloadPromise = page.waitForEvent("download", { timeout: 120_000 });
  await page.evaluate(async (bytes) => {
    const header = new Uint8Array(await (await fetch("/tests/fixtures/rezept-r1b/clips/karte.mp4")).arrayBuffer());
    const { OPFS_NAME, handOffDownload } = await import("./js/recipe-export.js");
    const { showExportDoneCard } = await import("./js/ui-recipe-player.js");
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(OPFS_NAME, { create: true });
    const writable = await handle.createWritable();
    await writable.write(header);
    const chunk = new Uint8Array(1024 * 1024);
    let left = bytes - header.length;
    while (left > 0) {
      const slice = left >= chunk.byteLength ? chunk : chunk.subarray(0, left);
      await writable.write(slice);
      left -= slice.byteLength;
    }
    await writable.close();
    const file = await handle.getFile();
    if (file.size !== bytes) throw new Error(`OPFS ${file.size}`);
    handOffDownload(file, "gross.mp4");
    showExportDoneCard({ fileName: "gross.mp4", detail: "groß" });
  }, total);
  await page.locator('[data-testid="recipe-done-ok"]').click();
  const download = await downloadPromise;
  const target = path.join(tmpdir(), "r1b-gross.mp4");
  await download.saveAs(target);
  const size = statSync(target).size;
  assert(size === total, `Download ${size} statt ${total}`);
  const probe = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "default=nw=1:nk=1", target], {
    encoding: "utf8",
  });
  assert(/mp4|mov/.test(probe), probe.trim());
  console.log(`Großer Download ${size} Bytes, ffprobe ${probe.trim()}`);
}

async function runPhone(kind, deviceName, baseUrl, zipPath) {
  const browserType = kind === "webkit" ? webkit : chromium;
  const browser = await browserType.launch({ headless: true });
  const context = await browser.newContext({ ...devices[deviceName], baseURL: baseUrl });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const state = createMockSupabaseState();
  seed(state);
  colorStorage(state);
  await installSupabaseMocks(page, state);
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  try {
    await login(page, baseUrl);
    await openAndLoad(page, zipPath);
    const touch = await page.evaluate(() => ({
      coarse: window.matchMedia("(pointer: coarse)").matches,
      points: navigator.maxTouchPoints || 0,
      short: Math.min(window.innerWidth, window.innerHeight),
    }));
    assert(touch.coarse, `${deviceName} ohne groben Zeiger`);
    assert(touch.points > 0 || touch.coarse, `${deviceName} ohne Touch ${JSON.stringify(touch)}`);
    assert(touch.short <= 720, `${deviceName} Kante ${touch.short}`);
    assert((await page.locator('[data-testid="recipe-screen"]').getAttribute("data-export")) === "0", `${deviceName} bietet Export`);
    assert((await page.locator('[data-testid="recipe-screen"]').getAttribute("data-export-reason")) === "phone", `${deviceName} Grund`);
    assert(await page.locator('[data-testid="recipe-save-mobile"]').isVisible(), `${deviceName} Hinweis fehlt`);
    assert(!(await page.locator('[data-testid="recipe-save"]').isVisible()), `${deviceName} Speichern sichtbar`);
    assert((await page.locator('[data-testid="recipe-save-mobile"]').innerText()).includes("Chrome oder Edge"), deviceName);
    if (kind === "webkit") await page.screenshot({ path: path.join(shots, "r1b-hinweis-390.png") });
    await page.locator('[data-testid="recipe-preview"]').click();
    await page.waitForSelector("[data-testid='recipe-preview-sheet']");
    await page.locator("[data-testid='recipe-play']").click();
    assert((await page.locator("[data-testid='recipe-save-preview']").count()) === 0, `${deviceName} Speichern in der Vorschau`);
    assert((await page.locator("[data-testid='recipe-export']").count()) === 0, `${deviceName} Exportfenster`);
    await page.locator("[data-testid='recipe-preview-close']").click();
    const errors = pageErrors.filter((entry) => !/access control checks/i.test(entry));
    assert(errors.length === 0, errors.join(" | "));
    console.log(`Playwright R1b ${deviceName} OK`);
  } finally {
    await browser.close();
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  await runUnit();
  const zipPath = path.join(tmpdir(), "rezept-r1b.zip");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(zipPath, zipSync(bundle(loadRecipe())));
  const { server, baseUrl } = await startServer();
  try {
    await runChromium(baseUrl, zipPath);
    await runWebKit(baseUrl, zipPath);
    await runPhone("webkit", "iPhone 13", baseUrl, zipPath);
    await runPhone("chromium", "Pixel 7", baseUrl, zipPath);
    await runTouchLaptop(baseUrl, zipPath);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
