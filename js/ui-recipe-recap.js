import { fetchUploadedPhotosForTrip, getPlacesForVacation } from "./db.js";
import { ICON_BACK_CHEVRON } from "./icons.js";
import { bindOverlay, closeOverlayHistory } from "./overlay-stack.js";
import {
  dayDate,
  dayGroups,
  photosForPicker,
  resolveSlots,
  sumDuration,
  takenAtOf,
} from "./recipe-assign.js";
import {
  countLabel,
  daySlotCount,
  formatRecipeClock,
  formatRecipeMinutes,
  foundSentence,
  recipeStatsLine,
  recipeSummaryView,
} from "./recipe-format.js";
import { readChoices, readRecipeMeta, writeChoice } from "./recipe-store.js";
import { mountRecipePlayer } from "./ui-recipe-player.js";
import { navigate } from "./router.js";
import { showWarnToast } from "./toast.js";
import { resolveThumbUrlMap } from "./ui-place-list.js";
import { escapeHtml } from "./utils.js";

function safeColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? String(value) : "#1f6db5";
}

function formatClock(ts, timeZone) {
  if (!ts) return "";
  try {
    return new Intl.DateTimeFormat("de-DE", {
      timeZone: timeZone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

function slotTile(slot, thumbs) {
  const taken = slot.takenAt ? ` data-taken-at="${escapeHtml(slot.takenAt)}"` : ` data-taken-at=""`;
  const place = escapeHtml(slot.placeName || slot.label || "Foto");
  if (!slot.found) {
    return `<button type="button" class="recipe-slot recipe-slot--miss" data-testid="recipe-slot" data-slot-id="${escapeHtml(slot.slotId)}" data-found="0" data-media-id="${escapeHtml(slot.mediaId || "")}"${taken} aria-label="Foto wählen"><span class="recipe-slot__miss">Foto fehlt · Foto wählen</span></button>`;
  }
  const thumb = thumbs[slot.mediaId] || thumbs[slot.photo?.id] || "";
  const face = thumb
    ? `<img src="${escapeHtml(thumb)}" alt="" />`
    : `<span class="recipe-slot__ph">${place}</span>`;
  return `<button type="button" class="recipe-slot" data-testid="recipe-slot" data-slot-id="${escapeHtml(slot.slotId)}" data-found="1" data-media-id="${escapeHtml(slot.mediaId || "")}"${taken} aria-label="Tauschen">${face}</button>`;
}

export async function renderRecipeRecap(appEl, vacation, { alive }) {
  let closeSheet = null;
  let releasePlayer = () => {};
  const previousCleanup = appEl._screenCleanup;
  appEl._screenCleanup = () => {
    releasePlayer();
    releasePlayer = () => {};
    if (typeof previousCleanup === "function") previousCleanup();
    if (closeSheet) {
      const close = closeSheet;
      closeSheet = null;
      close();
    }
  };

  const tripId = vacation.id;
  paintShell();
  if (!alive()) return;

  let row = null;
  try {
    row = await readRecipeMeta(tripId);
  } catch {
    row = null;
  }
  if (!alive()) return;
  if (!row || row.status !== "ready" || row.recipe?.trip_id !== tripId) {
    paintMessage(row && row.recipe?.trip_id && row.recipe.trip_id !== tripId
      ? "Dieses Rezept passt nicht zu dieser Reise."
      : "Noch kein Rezept für diese Reise.");
    return;
  }

  const recipe = row.recipe;
  const view = recipeSummaryView(recipe);
  const main = appEl.querySelector('[data-testid="recipe-main"]');
  if (!main) return;
  main.innerHTML = pageHtml(vacation, recipe, view, row.missingAudio);

  let photos = [];
  try {
    const loaded = await fetchUploadedPhotosForTrip(tripId);
    photos = loaded?.media || [];
    if (loaded?.error) showWarnToast("Die Fotos der Reise konnten gerade nicht geladen werden.");
  } catch {
    showWarnToast("Die Fotos der Reise konnten gerade nicht geladen werden.");
  }
  if (!alive()) return;

  const placeNames = new Map();
  try {
    const places = await getPlacesForVacation(tripId);
    for (const place of places || []) placeNames.set(place.id, place.name || place.title || "");
  } catch {
    /* Ortsnamen sind nur Beschriftung */
  }
  if (!alive()) return;

  let thumbs = {};
  try {
    thumbs = (await resolveThumbUrlMap(photos, new Set(photos.map((photo) => photo.id)))) || {};
  } catch {
    thumbs = {};
  }
  if (!alive()) return;

  let choices = readChoices(tripId, recipe.recipe_id, recipe.version);
  let resolved = resolveSlots(recipe, photos, choices);
  let ready = false;
  const total = resolved.length;

  const paintProgress = (shown, done) => {
    const status = appEl.querySelector('[data-testid="recipe-assign-status"]');
    const count = appEl.querySelector('[data-testid="recipe-assign-count"]');
    const hint = appEl.querySelector('[data-testid="recipe-assign-hint"]');
    const bar = appEl.querySelector('[data-testid="recipe-assign-bar"]');
    const host = appEl.querySelector('[data-testid="recipe-assign"]');
    const found = resolved.slice(0, shown).filter((slot) => slot.found).length;
    if (host) host.dataset.state = done ? "done" : "running";
    if (status) status.textContent = done ? foundSentence(found, total) : "Fotos werden zugeordnet …";
    if (count) count.textContent = `${done ? found : shown} / ${total}`;
    if (bar) bar.style.width = `${total ? Math.round(((done ? total : shown) / total) * 100) : 100}%`;
    if (hint) {
      hint.textContent = done
        ? "Zuordnung über die Foto-ID im Rezept. Nichts wurde hochgeladen."
        : "Zuordnung über die Foto-ID im Rezept. Nichts wird hochgeladen.";
    }
  };

  const revealedCount = (slots, shown) => {
    const visible = slots.filter((slot) => resolved.indexOf(slot) < shown);
    return {
      found: visible.filter((slot) => slot.found).length,
      total: slots.length,
      complete: visible.length === slots.length,
    };
  };

  const paintDays = (shown) => {
    const host = appEl.querySelector('[data-testid="recipe-days"]');
    if (!host) return;
    const { groups, orphans } = dayGroups(recipe, resolved);
    const cards = groups.map((group) => dayCard(group.day, group.scenes, group.slots, shown));
    if (orphans.length) {
      cards.push(
        dayCard(
          { day: 0, label: "Ohne Tag", color: "#5b6b7a" },
          [],
          orphans,
          shown
        )
      );
    }
    host.innerHTML = cards.join("");
  };

  const dayCard = (day, scenes, slots, shown) => {
    const color = safeColor(day.color);
    const count = revealedCount(slots, shown);
    const label = day.label || (day.day ? `${day.day}. Tag` : "Ohne Tag");
    const meta = `${countLabel(scenes.length, "Szene", "Szenen")} · ${formatRecipeClock(sumDuration(scenes))}`;
    const counter = !slots.length ? "" : count.complete ? daySlotCount(count.found, count.total) : `${count.found}/${count.total}`;
    const tiles = slots
      .filter((slot) => resolved.indexOf(slot) < shown)
      .map((slot) => slotTile(slot, thumbs))
      .join("");
    return `<article class="settings-card recipe-day" data-testid="recipe-day" data-day="${escapeHtml(String(day.day))}" style="--day:${color}">
      <header class="recipe-day__head">
        <div>
          <strong data-testid="recipe-day-label">${escapeHtml(label)}</strong>
          <span data-testid="recipe-day-meta">${escapeHtml(meta)}</span>
        </div>
        <span class="recipe-day__count" data-testid="recipe-day-count"${counter ? "" : " hidden"}>${escapeHtml(counter)}</span>
      </header>
      <div class="recipe-slots">${tiles}</div>
    </article>`;
  };

  paintProgress(0, total === 0);
  paintDays(0);
  for (let shown = 1; shown <= total; shown += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!alive()) return;
    paintProgress(shown, shown === total);
    paintDays(shown);
  }
  if (total === 0) {
    paintProgress(0, true);
    paintDays(0);
  }
  ready = true;
  try {
    releasePlayer = await mountRecipePlayer(appEl, {
      recipe,
      tripId,
      missingAudio: row.missingAudio,
      getSlots: () => resolved,
      alive,
    });
  } catch {
    appEl.dataset.export = "0";
    appEl.dataset.exportReason = "fehler";
  }
  if (!alive()) return;

  main.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-testid='recipe-slot']");
    if (!button || !ready) return;
    openPicker(button.dataset.slotId);
  });

  function refresh() {
    resolved = resolveSlots(recipe, photos, choices);
    paintProgress(total, true);
    paintDays(total);
  }

  function openPicker(slotId) {
    const slot = resolved.find((entry) => entry.slotId === slotId);
    const raw = (recipe.slots || []).find((entry) => entry.slot_id === slotId);
    if (!slot || !raw) return;
    const overlay = document.getElementById("overlay-root");
    if (!overlay) return;
    if (closeSheet) closeSheet();
    const { same, other } = photosForPicker(photos, dayDate(recipe, slot.day));
    const title = slot.found ? "Tauschen" : "Foto wählen";
    const choice = (photo) => {
      const name = placeNames.get(photo.placeId) || "Foto";
      const clock = formatClock(photo.ts, recipe.timezone);
      const thumb = thumbs[photo.id]
        ? `<img src="${escapeHtml(thumbs[photo.id])}" alt="" />`
        : `<span class="recipe-choice__ph"></span>`;
      const taken = takenAtOf(photo);
      return `<button type="button" class="recipe-choice" data-testid="recipe-choice" data-media-id="${escapeHtml(photo.id)}" data-taken-at="${escapeHtml(taken || "")}">${thumb}<span>${escapeHtml(clock ? `${name} · ${clock}` : name)}</span></button>`;
    };
    const block = (heading, list) =>
      list.length
        ? `<p class="recipe-picker__label">${heading}</p>${list.map(choice).join("")}`
        : "";
    const empty = !same.length && !other.length ? `<p class="recipe-picker__empty">Keine Fotos in dieser Reise.</p>` : "";
    overlay.hidden = false;
    overlay.innerHTML = `<div class="sheet recipe-picker" data-testid="recipe-picker" role="dialog" aria-modal="true" aria-label="${title}">
      <header class="sheet__header"><h2 data-testid="recipe-picker-title">${title}</h2></header>
      <div class="recipe-picker__list">${block("Dieser Tag", same)}${block("Andere Tage", other)}${empty}</div>
      <button type="button" class="btn btn-emaille btn-emaille--ghost btn-emaille--block" data-testid="recipe-picker-close">Schließen</button>
    </div>`;
    const domClose = () => {
      closeSheet = null;
      overlay.hidden = true;
      overlay.innerHTML = "";
    };
    const active = bindOverlay(overlay, domClose);
    closeSheet = () => closeOverlayHistory(active);
    overlay.querySelector('[data-testid="recipe-picker-close"]')?.addEventListener("click", () => {
      if (closeSheet) closeSheet();
    });
    overlay.querySelector(".recipe-picker__list")?.addEventListener("click", (event) => {
      const pick = event.target.closest?.("[data-testid='recipe-choice']");
      if (!pick) return;
      const photo = photos.find((entry) => entry.id === pick.dataset.mediaId);
      if (!photo || photo.type !== "photo" || photo.deletedAt) return;
      writeChoice(tripId, recipe.recipe_id, recipe.version, slot.slotId, {
        mediaId: photo.id,
        takenAt: takenAtOf(photo),
      });
      choices = readChoices(tripId, recipe.recipe_id, recipe.version);
      if (closeSheet) closeSheet();
      if (!alive()) return;
      refresh();
    });
  }

  function paintShell() {
    appEl.className = "screen screen--settings screen--recipe";
    appEl.dataset.testid = "recipe-screen";
    appEl.dataset.vacationId = tripId;
    appEl.innerHTML = `
      <header class="trip-header">
        <button type="button" class="link-btn link-btn--back" data-action="back">${ICON_BACK_CHEVRON}<span>Reise</span></button>
        <h1 class="trip-header__title">Recap-Video</h1>
        <div class="trip-header__actions">
          <button type="button" class="link-btn recipe-save-top" data-testid="recipe-save-top" disabled>Video speichern</button>
          <button type="button" class="link-btn recipe-preview" data-testid="recipe-preview" disabled>▶ Vorschau</button>
        </div>
      </header>
      <main class="settings-main recipe-main" data-testid="recipe-main"></main>
      <div class="recipe-savebar recipe-savebar--desk" data-testid="recipe-savebar">
        <button type="button" class="btn btn-emaille btn-emaille--block" data-testid="recipe-save" disabled>Video speichern</button>
        <p class="recipe-savebar__hint" data-testid="recipe-save-hint"></p>
      </div>
      <p class="recipe-savebar recipe-savebar--phone" data-testid="recipe-save-mobile">Video speichern geht am PC (Chrome/Edge)</p>`;
    appEl.querySelector('[data-action="back"]')?.addEventListener("click", () => {
      navigate({ name: "urlaub-detail", id: tripId });
    });
  }

  function paintMessage(message) {
    const host = appEl.querySelector('[data-testid="recipe-main"]');
    if (!host) return;
    host.innerHTML = `<div class="trip-empty" data-testid="recipe-missing"><p class="trip-empty__title">${escapeHtml(message)}</p></div>`;
  }
}

function pageHtml(vacation, recipe, view, missingAudio) {
  const music = view.music || "ohne Musik";
  const output = `${recipe.output?.width || 1080} × ${recipe.output?.height || 1920}`;
  return `
    <h2 class="recap-trip-title">${escapeHtml(vacation.title || "")}</h2>
    <p class="recap-kicker" data-testid="recipe-kicker">Rezept von Groki · ${escapeHtml(view.dateLabel)}</p>
    <section class="settings-card recipe-facts">
      <div class="settings-item settings-item--stack">
        <strong class="recipe-facts__duration" data-testid="recipe-duration">${escapeHtml(formatRecipeMinutes(view.duration))}</strong>
        <p data-testid="recipe-stats">${escapeHtml(recipeStatsLine(view))}</p>
        <p data-testid="recipe-music">${escapeHtml(music)}</p>
        <p data-testid="recipe-output">Ausgabe ${escapeHtml(output)}</p>
        ${missingAudio ? `<p data-testid="recipe-audio-missing">Musikdatei fehlt. Das Video bleibt ohne Ton.</p>` : ""}
      </div>
    </section>
    <section class="settings-card recipe-assign" data-testid="recipe-assign" data-state="running">
      <div class="settings-item settings-item--stack">
        <p class="recipe-block-label">Zuordnung</p>
        <div class="recipe-assign__row">
          <strong data-testid="recipe-assign-status">Fotos werden zugeordnet …</strong>
          <span data-testid="recipe-assign-count">0 / ${view.slots}</span>
        </div>
        <span class="recap-meter" aria-hidden="true"><span data-testid="recipe-assign-bar" style="width:0%"></span></span>
        <p class="recipe-assign__hint" data-testid="recipe-assign-hint">Zuordnung über die Foto-ID im Rezept. Nichts wird hochgeladen.</p>
      </div>
    </section>
    <div class="recipe-days" data-testid="recipe-days"></div>`;
}
