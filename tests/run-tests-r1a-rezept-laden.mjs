import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { strToU8, zipSync } from "../vendor/fflate/fflate.mjs";
import { photosForPicker, resolveSlots } from "../js/recipe-assign.js";
import { formatRecipeMinutes, foundSentence } from "../js/recipe-format.js";
import { recipeSchema } from "../js/recipe-schema.js";
import { RECIPE_MSG, auditRecipeFiles, readRecipeZip } from "../js/recipe-zip.js";
import { validateRecipe } from "../js/recipe-validate.js";
import {
  TRIP,
  USER,
  createMockSupabaseState,
  installSupabaseMocks,
  startServer,
} from "./run-tests-12b-recap-video.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fix = path.join(__dirname, "fixtures/rezept-r1");
const shots = process.env.SCREENSHOT_DIR || path.join(tmpdir(), "vacrecap-r1a");
const RECIPE_TRIP = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const A3 = "00000000-0000-4000-8000-0000000000a3";
const FOREIGN = "00000000-0000-4000-8000-0000000000b1";
const VIDEO = "00000000-0000-4000-8000-0000000000c1";

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function loadRecipe() {
  return JSON.parse(readFileSync(path.join(fix, "recipe.json"), "utf8"));
}

function bundle(recipeText, { audio = true, clip = true } = {}) {
  const files = {
    "recipe.json": strToU8(recipeText),
    "layers/cover.png": readFileSync(path.join(fix, "layers/cover.png")),
    "layers/note.png": readFileSync(path.join(fix, "layers/note.png")),
  };
  if (clip) files["clips/tag.mp4"] = readFileSync(path.join(fix, "clips/tag.mp4"));
  if (audio) files["audio/ton.m4a"] = readFileSync(path.join(fix, "audio/ton.m4a"));
  return files;
}

function writeZip(name, files) {
  const out = path.join(tmpdir(), name);
  writeFileSync(out, zipSync(files));
  return out;
}

async function runUnit() {
  const schemaFile = JSON.parse(readFileSync(path.join(__dirname, "../schemas/recipe-v1.json"), "utf8"));
  assert(JSON.stringify(schemaFile) === JSON.stringify(recipeSchema), "Schema-Datei und Modul weichen ab");
  const recipe = loadRecipe();
  const valid = validateRecipe(recipe);
  assert(valid.ok, `Fixture ungültig ${valid.path} ${valid.reason}`);
  assert(formatRecipeMinutes(539) === "8:59 min", formatRecipeMinutes(539));
  assert(formatRecipeMinutes(recipe.summary.duration_s) === "0:25 min", formatRecipeMinutes(25));
  const extra = structuredClone(recipe);
  extra.fremd = true;
  assert(!validateRecipe(extra).ok, "Zusatzfeld");
  const version = structuredClone(recipe);
  version.format_version = 2;
  assert(!validateRecipe(version).ok, "format_version");
  const zero = structuredClone(recipe);
  zero.scenes[0].duration_s = 0;
  assert(!validateRecipe(zero).ok, "Dauer 0");
  const rich = structuredClone(recipe);
  rich.scenes[2].date_chip = { day: 1, time_mode: "place", place_time: "07:26", intro: false };
  rich.scenes[4].layers.push({
    type: "photo",
    slot: "p01",
    rect: { x: 10, y: 10, w: 200, h: 240 },
    frame: "polaroid",
    rotation_deg: -6,
  });
  const richResult = validateRecipe(rich);
  assert(richResult.ok, `place/polaroid ${richResult.path} ${richResult.reason}`);
  const badTime = structuredClone(recipe);
  badTime.scenes[2].date_chip = { day: 1, time_mode: "place", place_time: "7:26" };
  assert(!validateRecipe(badTime).ok, "Uhrzeit");
  assert(readFileSync(path.join(fix, "clips/tag.mp4")).length < 300 * 1024, "Clip zu groß");

  const paths = new Set(["layers/cover.png", "layers/note.png", "clips/tag.mp4", "audio/ton.m4a"]);
  assert(auditRecipeFiles(recipe, paths).ok === true, "Audit");
  assert(auditRecipeFiles(recipe, new Set([...paths].filter((item) => item !== "audio/ton.m4a"))).missingAudio === true, "ohne Ton");
  const dup = structuredClone(recipe);
  dup.assets.push({ ...dup.assets[0] });
  assert(auditRecipeFiles(dup, paths).ok === false, "doppelte Id");

  const good = await readRecipeZip(zipSync(bundle(JSON.stringify(recipe))), RECIPE_TRIP);
  assert(good.ok && good.missingAudio === false, `ZIP ${good.message || ""}`);
  const quiet = await readRecipeZip(zipSync(bundle(JSON.stringify(recipe), { audio: false })), RECIPE_TRIP);
  assert(quiet.ok && quiet.missingAudio === true, `ohne Audio ${quiet.message || ""}`);
  const noClip = await readRecipeZip(zipSync(bundle(JSON.stringify(recipe), { clip: false })), RECIPE_TRIP);
  assert(!noClip.ok && noClip.message === RECIPE_MSG.broken, noClip.message);
  const noJson = await readRecipeZip(zipSync({ "layers/cover.png": readFileSync(path.join(fix, "layers/cover.png")) }), RECIPE_TRIP);
  assert(!noJson.ok && noJson.message === RECIPE_MSG.broken, noJson.message);
  const garbage = await readRecipeZip(new Uint8Array([1, 2, 3, 4, 5, 6, 7]), RECIPE_TRIP);
  assert(!garbage.ok && garbage.message === RECIPE_MSG.notRecipe, garbage.message);
  const wrong = structuredClone(recipe);
  wrong.trip_id = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const wrongZip = await readRecipeZip(zipSync(bundle(JSON.stringify(wrong))), RECIPE_TRIP);
  assert(!wrongZip.ok && wrongZip.message === RECIPE_MSG.wrongTrip, wrongZip.message);
  const schemaBad = structuredClone(recipe);
  schemaBad.unbekannt = 1;
  const schemaZip = await readRecipeZip(zipSync(bundle(JSON.stringify(schemaBad))), RECIPE_TRIP);
  assert(!schemaZip.ok && schemaZip.message === RECIPE_MSG.broken, schemaZip.message);

  const photos = [
    { id: A1, type: "photo", day: "2026-11-11", ts: Date.parse("2026-11-11T06:21:00.000Z"), hasOwnTime: true },
    { id: A2, type: "photo", day: "2026-11-11", ts: Date.parse("2026-11-11T08:26:00.000Z"), hasOwnTime: true },
    { id: A3, type: "photo", day: "2026-11-12", ts: Date.parse("2026-11-12T14:00:00.000Z"), hasOwnTime: true },
    { id: VIDEO, type: "video", day: "2026-11-12", ts: 1 },
    { id: "gone", type: "photo", day: "2026-11-12", ts: 1, deletedAt: "x" },
  ];
  const resolved = resolveSlots(recipe, photos, {});
  assert(resolved.filter((slot) => slot.found).length === 3, "Zuordnung");
  assert(resolved.find((slot) => slot.slotId === "p04").found === false, "fehlender Platz");
  const picked = photosForPicker(photos, "2026-11-12");
  assert(picked.same.map((photo) => photo.id).join() === A3, "gleicher Tag");
  assert(picked.other.map((photo) => photo.id).join() === `${A1},${A2}`, "andere Tage");
  const swapped = resolveSlots(recipe, photos, { p04: { mediaId: A1, takenAt: "2026-11-11T06:21:00.000Z" } });
  const slot = swapped.find((entry) => entry.slotId === "p04");
  assert(slot.found && slot.mediaId === A1 && slot.takenAt === "2026-11-11T06:21:00.000Z", "Tausch");
  assert(foundSentence(3, 4) === "3 von 4 gefunden", foundSentence(3, 4));
  console.log("R1a Unit-Tests grün");
}

function mediaRow(id, tripId, day, taken, kind = "photo", deletedAt = null) {
  return {
    id,
    trip_id: tripId,
    waypoint_id: null,
    day,
    taken_at: taken,
    kind,
    storage_path: `orig/${id}.jpg`,
    thumb_path: kind === "photo" ? `${id}.jpg` : null,
    mime: kind === "photo" ? "image/jpeg" : "video/mp4",
    upload_status: "uploaded",
    deleted_at: deletedAt,
    created_at: taken,
    updated_at: taken,
    created_by: USER,
  };
}

function seedRecipeTrip(state) {
  state.trips.push({
    id: RECIPE_TRIP,
    title: "Testreise",
    start_date: "2020-01-01",
    end_date: "2020-01-02",
    created_at: "2020-01-01T00:00:00.000Z",
    updated_at: "2020-01-02T00:00:00.000Z",
    created_by: USER,
    companions: [],
    companion_tags: [],
    cover_media_id: null,
    cover_preset: "stadt",
    deleted_at: null,
  });
  state.media.push(mediaRow(A1, RECIPE_TRIP, "2026-11-11", "2026-11-11T06:21:00.000Z"));
  state.media.push(mediaRow(A2, RECIPE_TRIP, "2026-11-11", "2026-11-11T08:26:00.000Z"));
  state.media.push(mediaRow(A3, RECIPE_TRIP, "2026-11-12", "2026-11-12T14:00:00.000Z"));
  state.media.push(mediaRow(VIDEO, RECIPE_TRIP, "2026-11-12", "2026-11-12T15:00:00.000Z", "video"));
  state.media.push(mediaRow("gone-photo", RECIPE_TRIP, "2026-11-12", "2026-11-12T16:00:00.000Z", "photo", "2026-11-13T00:00:00.000Z"));
  state.media.push(mediaRow(FOREIGN, TRIP, "2025-06-16", "2025-06-16T09:00:00.000Z"));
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

async function openRecipeTrip(page) {
  await page.locator(`[data-vacation-id="${RECIPE_TRIP}"]`).click();
  await page.waitForSelector('[data-testid="trip-content"]');
  await page.locator('[data-day="2020-01-02"]').click();
  await page.waitForSelector("[data-page='current'] [data-testid='recipe-load'], [data-page='current'] [data-testid='recipe-ready']");
}

async function expectStatus(page, message) {
  await page.waitForFunction((expected) => {
    const el = document.querySelector("[data-page='current'] [data-testid='recipe-status']");
    return Boolean(el && !el.hidden && el.textContent.includes(expected));
  }, message);
}

async function screenWidth(page) {
  return page.locator('[data-testid="recipe-screen"]').evaluate((el) => Math.round(el.getBoundingClientRect().width));
}

async function runBrowser(baseUrl) {
  mkdirSync(shots, { recursive: true });
  const recipe = loadRecipe();
  const zips = {
    good: writeZip("rezept-gut.zip", bundle(JSON.stringify(recipe))),
    quiet: writeZip("rezept-ohne-ton.zip", bundle(JSON.stringify(recipe), { audio: false })),
    bad: writeZip("rezept-kaputt.bin", { "liesmich.txt": strToU8("kein zip") }),
    noJson: writeZip("rezept-ohne-json.zip", { "layers/cover.png": readFileSync(path.join(fix, "layers/cover.png")) }),
    noClip: writeZip("rezept-ohne-clip.zip", bundle(JSON.stringify(recipe), { clip: false })),
    schema: writeZip("rezept-schema.zip", bundle(JSON.stringify({ ...recipe, fremd: true }))),
    wrong: writeZip(
      "rezept-fremd.zip",
      bundle(JSON.stringify({ ...recipe, trip_id: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" }))
    ),
    garbage: path.join(tmpdir(), "rezept-muell.bin"),
  };
  writeFileSync(zips.garbage, Buffer.from("das ist keine rezept datei"));

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: baseUrl,
    permissions: ["geolocation"],
  });
  await context.setGeolocation({ latitude: 45.88, longitude: 10.84 });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const state = createMockSupabaseState();
  seedRecipeTrip(state);
  await installSupabaseMocks(page, state);
  const pageErrors = [];
  const writes = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("request", (req) => {
    const method = req.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    writes.push({ method, url: req.url() });
  });
  try {
    await login(page, baseUrl);
    const build = await page.evaluate(async () => (await import("./js/app-version.js")).APP_BUILD_VERSION);
    assert(Number(build) === 74, `Build ${build}`);
    await openRecipeTrip(page);
    assert((await page.locator("[data-page='current'] [data-testid='recipe-ready']").count()) === 0, "Rezept schon da");
    const help = await page.locator("[data-page='current'] [data-testid='recipe-empty']").innerText();
    assert(help.includes("Rezept laden"), help);
    assert(help.includes("*.vacrecap-rezept.zip"), help);
    await page.locator("[data-testid='recipe-load']").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "r1a-banner-390.png") });

    await page.setViewportSize({ width: 1280, height: 900 });
    const fileInput = () => page.locator("[data-page='current'] [data-testid='recipe-file']");
    await fileInput().setInputFiles(zips.garbage);
    await expectStatus(page, RECIPE_MSG.notRecipe);
    await fileInput().setInputFiles(zips.bad);
    await expectStatus(page, RECIPE_MSG.broken);
    await fileInput().setInputFiles(zips.noJson);
    await expectStatus(page, RECIPE_MSG.broken);
    await fileInput().setInputFiles(zips.schema);
    await expectStatus(page, RECIPE_MSG.broken);
    await fileInput().setInputFiles(zips.noClip);
    await expectStatus(page, RECIPE_MSG.broken);
    await fileInput().setInputFiles(zips.wrong);
    await expectStatus(page, RECIPE_MSG.wrongTrip);
    assert((await page.locator("[data-testid='recipe-ready']").count()) === 0, "Fehler hat gespeichert");
    await page.reload();
    await page.waitForSelector("[data-testid='trip-content'], [data-testid='login-screen']");
    if (await page.locator("[data-testid='login-screen']").count()) {
      await login(page, page.url().split("#")[0]);
      await openRecipeTrip(page);
    } else {
      await page.locator('[data-day="2020-01-02"]').click();
      await page.waitForSelector("[data-page='current'] [data-testid='recipe-load']");
    }
    assert((await page.locator("[data-page='current'] [data-testid='recipe-ready']").count()) === 0, "Zwischenstand nach Neuladen");

    const mark = writes.length;
    const mediaBefore = state.media.length;
    const recapsBefore = state.recaps.length;
    await fileInput().setInputFiles(zips.good);
    await page.waitForSelector('[data-testid="recipe-screen"]');
    await page.waitForSelector('[data-testid="recipe-assign"][data-state="done"]');
    await page.waitForSelector('[data-testid="recipe-screen"][data-export]');
    const status = await page.locator('[data-testid="recipe-assign-status"]').innerText();
    const duration = await page.locator('[data-testid="recipe-duration"]').innerText();
    const stats = await page.locator('[data-testid="recipe-stats"]').innerText();
    const music = await page.locator('[data-testid="recipe-music"]').innerText();
    const output = await page.locator('[data-testid="recipe-output"]').innerText();
    const kicker = await page.locator('[data-testid="recipe-kicker"]').innerText();
    const hint = await page.locator('[data-testid="recipe-assign-hint"]').innerText();
    assert(status.includes("3 von 4 gefunden"), status);
    assert(duration.includes("0:25 min"), duration);
    assert(stats.includes("2 Tage") && stats.includes("5 Szenen") && stats.includes("4 Foto-Plätze"), stats);
    assert(music.includes("Testton"), music);
    assert(output.includes("1080") && output.includes("1920"), output);
    assert(kicker.includes("Rezept von Groki"), kicker);
    assert(hint.includes("Nichts wurde hochgeladen"), hint);
    assert((await page.locator('[data-testid="recipe-audio-missing"]').count()) === 0, "Ton fehlt trotz Datei");
    const day1 = page.locator('[data-testid="recipe-day"][data-day="1"]');
    const day2 = page.locator('[data-testid="recipe-day"][data-day="2"]');
    assert((await day1.locator('[data-testid="recipe-day-label"]').innerText()).includes("Anreise"), "Tag 1");
    assert((await day1.locator('[data-testid="recipe-day-count"]').innerText()).includes("✓ 2"), await day1.innerText());
    assert((await day2.locator('[data-testid="recipe-day-count"]').innerText()).includes("1/2"), await day2.innerText());
    const missing = page.locator('[data-testid="recipe-slot"][data-slot-id="p04"]');
    assert((await missing.innerText()).includes("Foto wählen"), await missing.innerText());
    assert((await missing.getAttribute("data-found")) === "0", "Platz gilt als gefunden");
    const leaked = writes.slice(mark).filter((entry) => !entry.url.includes("/object/sign/"));
    assert(leaked.length === 0, `Schreibzugriff ${JSON.stringify(leaked)}`);
    assert(state.media.length === mediaBefore, "Medienzeilen verändert");
    assert(state.recaps.length === recapsBefore, "Recap-Entwurf geschrieben");

    await missing.click();
    await page.waitForSelector('[data-testid="recipe-picker-title"]');
    await page.waitForFunction(() => !document.querySelector(".sheet--input-blocked"));
    assert((await page.locator('[data-testid="recipe-picker-title"]').innerText()) === "Foto wählen", "Auswahl-Titel");
    const ids = await page.locator('[data-testid="recipe-choice"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.mediaId));
    assert(ids[0] === A3, `Reihenfolge ${ids.join(",")}`);
    assert(ids.includes(A1) && ids.includes(A2), ids.join(","));
    assert(!ids.includes(FOREIGN), "fremdes Foto");
    assert(!ids.includes(VIDEO), "Video in der Auswahl");
    await page.locator(`[data-testid="recipe-choice"][data-media-id="${A1}"]`).click();
    await page.waitForSelector('[data-testid="recipe-slot"][data-slot-id="p04"][data-found="1"]');
    const taken = await page.locator('[data-slot-id="p04"]').getAttribute("data-taken-at");
    const mediaId = await page.locator('[data-slot-id="p04"]').getAttribute("data-media-id");
    assert(mediaId === A1, mediaId);
    assert(String(taken).startsWith("2026-11-11T06:21:00"), taken);
    assert((await page.locator('[data-testid="recipe-assign-status"]').innerText()).includes("Alle 4 Fotos gefunden"), "nach Tausch");
    assert((await page.locator('[data-testid="recipe-day"][data-day="2"] [data-testid="recipe-day-count"]').innerText()).includes("✓ 2"), "Tag 2 vollständig");

    await page.locator('[data-slot-id="p01"]').click();
    await page.waitForSelector('[data-testid="recipe-picker-title"]');
    await page.waitForFunction(() => !document.querySelector(".sheet--input-blocked"));
    assert((await page.locator('[data-testid="recipe-picker-title"]').innerText()) === "Tauschen", "Tauschen");
    await page.locator('[data-testid="recipe-picker-close"]').click();
    await page.waitForSelector('[data-testid="recipe-picker"]', { state: "detached" });

    const recipeUrl = page.url();
    await page.reload();
    await page.waitForSelector('[data-testid="recipe-screen"], [data-testid="login-screen"]');
    if (await page.locator('[data-testid="login-screen"]').count()) {
      await login(page, recipeUrl.split("#")[0]);
      await page.goto(recipeUrl);
    }
    await page.waitForSelector('[data-testid="recipe-slot"][data-slot-id="p04"][data-found="1"]');
    assert((await page.locator('[data-slot-id="p04"]').getAttribute("data-media-id")) === A1, "Wahl nach Neuladen");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-testid="recipe-days"]').scrollIntoViewIfNeeded();
    assert(await page.locator('[data-testid="recipe-save"]').isVisible(), "Speichern folgt der Fähigkeit");
    assert(!(await page.locator('[data-testid="recipe-save-mobile"]').isVisible()), "Hinweis trotz WebCodecs");
    assert((await screenWidth(page)) <= 480, `schmal ${await screenWidth(page)}`);
    await page.screenshot({ path: path.join(shots, "r1a-recap-390.png") });

    await page.setViewportSize({ width: 1280, height: 900 });
    assert(await page.locator('[data-testid="recipe-save"]').isVisible(), "Speichern fehlt");
    assert(await page.locator('[data-testid="recipe-save"]').isEnabled(), "Speichern bleibt aus");
    assert(await page.locator('[data-testid="recipe-preview"]').isEnabled(), "Vorschau bleibt aus");
    const saveHint = await page.locator('[data-testid="recipe-save-hint"]').innerText();
    assert(!saveHint.includes("kommt als Nächstes") && saveHint.includes("1080"), saveHint);
    const wide = await screenWidth(page);
    assert(wide > 1000 && wide <= 1280, `1280 Breite ${wide}`);
    await page.screenshot({ path: path.join(shots, "r1a-recap-1280.png"), fullPage: true });

    await page.setViewportSize({ width: 1920, height: 1080 });
    const full = await screenWidth(page);
    assert(full >= 1600 && full <= 1640, `1920 Breite ${full}`);
    await page.screenshot({ path: path.join(shots, "r1a-recap-1920.png"), fullPage: true });
    await page.locator('[data-testid="recipe-preview"]').click();
    await page.waitForSelector('[data-testid="recipe-preview-sheet"]');
    await page.locator('[data-testid="recipe-preview-close"]').click();
    await page.waitForSelector('[data-testid="recipe-preview-sheet"]', { state: "detached" });
    assert((await page.locator('[data-testid="recap-slideshow"]').count()) === 0, "alter Entwurf");

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('[data-action="back"]').click();
    await page.waitForSelector('[data-testid="trip-content"]');
    await page.locator('[data-day="2020-01-02"]').click();
    await page.waitForSelector("[data-page='current'] [data-testid='recipe-ready']");
    const ready = await page.locator("[data-page='current'] [data-testid='recipe-ready']").innerText();
    assert(ready.includes("Rezept von Groki · bereit"), ready);
    assert(ready.includes("0:25 min") && ready.includes("Testton") && ready.includes("Recap-Video erstellen"), ready);
    await page.screenshot({ path: path.join(shots, "r1a-bereit-1280.png") });
    await fileInput().setInputFiles(zips.garbage);
    await expectStatus(page, RECIPE_MSG.notRecipe);
    assert((await page.locator("[data-page='current'] [data-testid='recipe-ready']").count()) === 1, "gültiges Rezept verworfen");

    const quietMark = state.recaps.length;
    await fileInput().setInputFiles(zips.quiet);
    await page.waitForSelector('[data-testid="recipe-audio-missing"]');
    assert((await page.locator('[data-testid="recipe-audio-missing"]').innerText()).includes("ohne Ton"), "Hinweis ohne Ton");
    assert(state.recaps.length === quietMark, "ohne Ton schreibt einen Entwurf");
    await page.locator('[data-action="back"]').click();
    await page.waitForSelector('[data-testid="trip-content"]');
    await page.locator('[data-action="back"]').click();
    await page.waitForSelector(".screen--urlaube");
    await page.locator(`[data-vacation-id="${TRIP}"]`).click();
    await page.waitForSelector('[data-testid="trip-content"]');
    await page.locator('[data-day="2025-06-20"]').click();
    await page.locator('[data-testid="recap-create"]').click();
    await page.waitForSelector('[data-testid="recap-storyboard"]');
    assert((await page.locator('[data-testid="recap-kicker"]').innerText()).includes("Entwurf"), "alter Entwurf");

    const errors = pageErrors.filter((entry) => !/access control checks/i.test(entry));
    assert(errors.length === 0, errors.join(" | "));
    console.log("Playwright R1a Rezept laden OK (Build 74)");
  } finally {
    await browser.close();
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  await runUnit();
  const { server, baseUrl } = await startServer();
  try {
    await runBrowser(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
