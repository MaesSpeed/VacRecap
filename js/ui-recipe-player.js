import { openConfirmDialog } from "./ui-confirm.js";
import { detectExportSupport, isHandheldViewport, readHandheldState } from "./recipe-capabilities.js";
import { exportRecipe, removeExportFile } from "./recipe-export.js";
import { createRecipeStage } from "./recipe-stage.js";
import { formatRecipeClock, formatRecipeMinutes } from "./recipe-format.js";
import {
  barSegments,
  dayChapters,
  estimateVideoBytes,
  formatApproxSize,
  formatFileSize,
  missingSaveQuestion,
  musicGainAt,
  outputBitrate,
  outputFileName,
  outputSize,
  progressLine,
  recipeDuration,
  recipeNeedsAudio,
  remainingExportSeconds,
} from "./recipe-time.js";
import { escapeHtml } from "./utils.js";

export const EXPORT_HINT = "Video speichern geht in Chrome oder Edge am PC";

function triggerDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  return url;
}

class PreviewMusic {
  constructor(buffer, music, duration, context) {
    this.buffer = buffer;
    this.music = music;
    this.duration = duration;
    this.ctx = context || new AudioContext();
    this.source = null;
    this.gain = null;
    this.anchor = 0;
  }

  async resume() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  play(at) {
    this.stop();
    this.source = this.ctx.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.loop = Boolean(this.music?.loop);
    this.gain = this.ctx.createGain();
    this.gain.gain.value = musicGainAt(this.music, this.duration, at);
    this.source.connect(this.gain).connect(this.ctx.destination);
    const offset = Math.max(0, Number(this.music?.start_offset_s) || 0) + Math.max(0, at);
    const length = this.buffer.duration || 0;
    const startAt = this.source.loop && length ? offset % length : Math.min(offset, length);
    try {
      this.source.start(0, startAt);
    } catch {
      this.source = null;
      return;
    }
    this.anchor = this.ctx.currentTime - at;
  }

  mediaTime() {
    return this.ctx.currentTime - this.anchor;
  }

  sync(at) {
    if (!this.source) {
      this.play(at);
      return;
    }
    if (Math.abs(this.mediaTime() - at) > 1 / 30) this.play(at);
    else if (this.gain) this.gain.gain.value = musicGainAt(this.music, this.duration, at);
  }

  stop() {
    try {
      this.source?.stop();
    } catch {
      /* schon gestoppt */
    }
    this.source = null;
  }

  close() {
    this.stop();
    this.ctx.close().catch(() => {});
  }
}

function applyReadout(canvas, readout, clock, duration) {
  if (!canvas || !readout) return;
  canvas.dataset.sceneId = readout.sceneId;
  canvas.dataset.sceneIndex = String(readout.sceneIndex);
  canvas.dataset.chipMode = readout.chipMode;
  canvas.dataset.chipTime = readout.chipTime;
  canvas.dataset.chipIntro = readout.chipIntro ? "1" : "0";
  canvas.dataset.timeChips = readout.timeChips.join(",");
  if (clock) clock.textContent = `${formatRecipeClock(readout.time)} / ${formatRecipeClock(duration)}`;
}

export async function mountRecipePlayer(appEl, { recipe, tripId, missingAudio, getSlots, alive }) {
  const needsAudio = recipeNeedsAudio(recipe, missingAudio);
  const support = await detectExportSupport({ needsAudio });
  if (!alive()) return () => {};
  const previewButton = appEl.querySelector("[data-testid='recipe-preview']");
  if (previewButton) previewButton.disabled = false;
  const hint = appEl.querySelector("[data-testid='recipe-save-hint']");
  const duration = recipeDuration(recipe);
  const estimateLabel = formatApproxSize(estimateVideoBytes(duration, outputBitrate(recipe)));
  const sizeInfo = outputSize(recipe);
  if (hint && support.ok) hint.textContent = `${estimateLabel} · ${sizeInfo.width} × ${sizeInfo.height} · ${sizeInfo.fps} fps`;
  const phone = appEl.querySelector("[data-testid='recipe-save-mobile']");
  if (phone) phone.textContent = EXPORT_HINT;

  let stage = null;
  let music = null;
  let preview = null;
  let busy = false;
  let closed = false;
  let downloadUrl = "";

  function exportOffered() {
    return support.ok && !isHandheldViewport(readHandheldState());
  }

  function paintOffer() {
    const phone = isHandheldViewport(readHandheldState());
    const offer = support.ok && !phone;
    appEl.dataset.export = offer ? "1" : "0";
    appEl.dataset.exportReason = phone ? "phone" : support.reason || "";
    appEl.querySelectorAll("[data-testid='recipe-save'], [data-testid='recipe-save-top']").forEach((button) => {
      button.disabled = !offer;
    });
  }

  paintOffer();
  const onViewport = () => paintOffer();
  window.addEventListener("resize", onViewport);
  const coarseQuery = window.matchMedia?.("(pointer: coarse)");
  coarseQuery?.addEventListener?.("change", onViewport);

  async function ensureStage() {
    if (stage) {
      await stage.ready;
      return stage;
    }
    stage = createRecipeStage(recipe, { tripId, getSlots, missingAudio });
    await stage.ready;
    return stage;
  }

  function onClick(event) {
    const previewHit = event.target.closest?.("[data-testid='recipe-preview']");
    const saveHit = event.target.closest?.("[data-testid='recipe-save'], [data-testid='recipe-save-top']");
    if (previewHit && !previewHit.disabled) {
      event.preventDefault();
      openPreview();
    } else if (saveHit && !saveHit.disabled) {
      event.preventDefault();
      beginExport();
    }
  }
  appEl.addEventListener("click", onClick);

  async function openPreview() {
    if (preview || closed) return;
    const overlay = document.getElementById("overlay-root");
    if (!overlay) return;
    const audioCtx = typeof AudioContext === "undefined" ? null : new AudioContext();
    audioCtx?.resume().catch(() => {});
    const current = await ensureStage();
    if (closed || !alive()) {
      audioCtx?.close().catch(() => {});
      return;
    }
    if (!music && current.audioBuffer && audioCtx) music = new PreviewMusic(current.audioBuffer, recipe.music, current.timeline.duration, audioCtx);
    else audioCtx?.close().catch(() => {});
    const chapters = dayChapters(recipe, current.timeline);
    const segments = barSegments(recipe, current.timeline)
      .map((segment) => `<span style="width:${(segment.share * 100).toFixed(3)}%;background:${escapeHtml(segment.color)}"></span>`)
      .join("");
    const chapterButtons = chapters
      .map(
        (chapter) =>
          `<button type="button" data-testid="recipe-chapter" data-time="${chapter.time}">${escapeHtml(chapter.label)}</button>`
      )
      .join("");
    const save = exportOffered()
      ? `<button type="button" class="btn btn-emaille btn-emaille--block" data-testid="recipe-save-preview">Video speichern</button>`
      : `<p class="recipe-savebar__hint" data-testid="recipe-save-preview-hint">${escapeHtml(EXPORT_HINT)}</p>`;
    overlay.hidden = false;
    overlay.innerHTML = `<div class="sheet recipe-preview-sheet" data-testid="recipe-preview-sheet" role="dialog" aria-modal="true" aria-label="Vorschau">
      <div class="recipe-stage-wrap"><canvas data-testid="recipe-stage"></canvas></div>
      <div class="recipe-preview-tools">
        <button type="button" class="btn btn-emaille" data-testid="recipe-play" data-state="playing">Pause</button>
        <p data-testid="recipe-clock">0:00 / ${escapeHtml(formatRecipeClock(current.timeline.duration))}</p>
      </div>
      <div class="recipe-scrub" data-testid="recipe-scrub">
        <div class="recipe-scrub__bar" aria-hidden="true">${segments}</div>
        <input type="range" min="0" max="${current.timeline.duration}" step="${1 / current.size.fps}" value="0" aria-label="Position" />
      </div>
      <div class="recipe-chapters" data-testid="recipe-chapters">${chapterButtons}</div>
      ${save}
      <button type="button" class="btn btn-emaille btn-emaille--ghost btn-emaille--block" data-testid="recipe-preview-close">Schließen</button>
    </div>`;
    const sheet = overlay.querySelector("[data-testid='recipe-preview-sheet']");
    const canvas = sheet.querySelector("canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    const clock = sheet.querySelector("[data-testid='recipe-clock']");
    const range = sheet.querySelector("input[type='range']");
    const play = sheet.querySelector("[data-testid='recipe-play']");
    let time = 0;
    let playing = true;
    let frame = 0;
    let last = performance.now();
    let inflight = null;
    const session = { close: closePreview };
    preview = session;

    const paint = async (at) => {
      const readout = await current.renderAt(ctx, at, 0.5);
      applyReadout(canvas, readout, clock, current.timeline.duration);
      if (range && document.activeElement !== range) range.value = String(at);
    };

    const stopMusic = () => music?.stop();
    const loop = (now) => {
      if (!playing || preview !== session) return;
      if (inflight) {
        frame = requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      time = Math.min(current.timeline.duration, time + dt);
      inflight = paint(time)
        .then(() => {
          if (playing && music) music.sync(time);
        })
        .finally(() => {
          inflight = null;
        });
      if (time >= current.timeline.duration) {
        playing = false;
        play.dataset.state = "paused";
        play.textContent = "Play";
        stopMusic();
        return;
      }
      frame = requestAnimationFrame(loop);
    };

    const pause = () => {
      playing = false;
      cancelAnimationFrame(frame);
      play.dataset.state = "paused";
      play.textContent = "Play";
      stopMusic();
    };
    const resume = async () => {
      if (time >= current.timeline.duration) time = 0;
      playing = true;
      play.dataset.state = "playing";
      play.textContent = "Pause";
      last = performance.now();
      await music?.resume();
      if (music) music.play(time);
      frame = requestAnimationFrame(loop);
    };

    await music?.resume();
    await paint(0);
    if (music) music.play(0);
    frame = requestAnimationFrame(loop);

    play.addEventListener("click", () => {
      if (playing) pause();
      else resume();
    });
    range.addEventListener("input", async () => {
      pause();
      time = Number(range.value) || 0;
      await paint(time);
    });
    sheet.querySelector("[data-testid='recipe-chapters']")?.addEventListener("click", async (event) => {
      const button = event.target.closest?.("[data-testid='recipe-chapter']");
      if (!button) return;
      pause();
      time = Number(button.dataset.time) || 0;
      if (range) range.value = String(time);
      await paint(time);
    });
    sheet.querySelector("[data-testid='recipe-save-preview']")?.addEventListener("click", () => {
      beginExport();
    });
    sheet.querySelector("[data-testid='recipe-preview-close']")?.addEventListener("click", () => closePreview());

    function closePreview() {
      if (preview !== session) return;
      pause();
      preview = null;
      overlay.hidden = true;
      overlay.innerHTML = "";
    }
  }

  function closePreviewIfOpen() {
    preview?.close();
  }

  async function beginExport() {
    if (busy || closed || !exportOffered()) return;
    const slots = getSlots() || [];
    const missing = slots.filter((slot) => !slot.found).length;
    if (missing) {
      const agreed = await openConfirmDialog({
        title: "Video speichern",
        message: missingSaveQuestion(missing),
        confirmLabel: "Trotzdem speichern",
        cancelLabel: "Nein",
        danger: false,
        testId: "recipe-save-confirm",
      });
      if (!agreed || closed) return;
    }
    busy = true;
    closePreviewIfOpen();
    const current = await ensureStage();
    if (closed) {
      busy = false;
      return;
    }
    const layer = document.createElement("div");
    layer.className = "recipe-export-layer";
    layer.innerHTML = `<div class="recipe-export" data-testid="recipe-export" role="dialog" aria-modal="true" aria-label="Video wird erstellt">
      <h2>Video wird in deinem Browser <span class="recipe-export__keep" data-testid="recipe-export-keep">erstellt …</span></h2>
      <p data-testid="recipe-export-meta">${escapeHtml(recipe.title || "")} · ${escapeHtml(formatRecipeMinutes(duration))} · ${sizeInfo.width} × ${sizeInfo.height} · MP4</p>
      <span class="recap-meter" aria-hidden="true"><span data-testid="recipe-export-bar"></span></span>
      <p data-testid="recipe-export-progress">${escapeHtml(progressLine(1, current.timeline.scenes.length, Math.round(remainingExportSeconds(duration, 0, 0) / 60)))}</p>
      <p data-testid="recipe-export-percent">0 %</p>
      <p class="recipe-export__privacy" data-testid="recipe-export-privacy">Deine Fotos verlassen dein Konto nicht – das Video entsteht hier auf deinem PC.</p>
      <button type="button" class="btn btn-emaille btn-emaille--ghost btn-emaille--block" data-testid="recipe-export-cancel">Abbrechen</button>
    </div>`;
    document.body.appendChild(layer);
    const abort = new AbortController();
    layer.querySelector("[data-testid='recipe-export-cancel']")?.addEventListener("click", () => abort.abort());
    const progress = layer.querySelector("[data-testid='recipe-export-progress']");
    const percent = layer.querySelector("[data-testid='recipe-export-percent']");
    const bar = layer.querySelector("[data-testid='recipe-export-bar']");
    try {
      const result = await exportRecipe(current, {
        signal: abort.signal,
        missingAudio,
        onProgress(update) {
          const remainMin = Math.round(remainingExportSeconds(duration, update.elapsed, update.ratio) / 60);
          if (progress) progress.textContent = progressLine(update.sceneNumber, update.sceneCount, remainMin);
          if (percent) percent.textContent = `${Math.round(update.ratio * 100)} %`;
          if (bar) bar.style.width = `${Math.round(update.ratio * 100)}%`;
        },
      });
      layer.remove();
      if (result.ok && result.blob) {
        downloadUrl = triggerDownload(result.blob, outputFileName(recipe));
        showDone(result.storage, result.blob.size);
      } else if (!result.cancelled) {
        showExportError(result.reason);
      }
    } catch {
      layer.remove();
      showExportError("encode");
    } finally {
      busy = false;
    }
  }

  async function releaseExportFile() {
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      downloadUrl = "";
    }
    await removeExportFile();
  }

  function showDone(storage, bytes) {
    const layer = document.createElement("div");
    layer.className = "recipe-export-layer";
    const actual = formatFileSize(bytes);
    layer.innerHTML = `<div class="recipe-done" data-testid="recipe-done" data-storage="${escapeHtml(storage || "")}" role="dialog" aria-modal="true" aria-label="Fertig">
      <h2>Fertig</h2>
      <p data-testid="recipe-done-file">${escapeHtml(outputFileName(recipe))}</p>
      <p data-testid="recipe-done-meta">${escapeHtml(formatRecipeMinutes(duration))} · ${sizeInfo.width} × ${sizeInfo.height} · ${sizeInfo.fps} fps · ${escapeHtml(actual)}</p>
      <p>Es liegt in deinem Download-Ordner.</p>
      <button type="button" class="btn btn-emaille btn-emaille--block" data-testid="recipe-done-ok">Fertig</button>
    </div>`;
    document.body.appendChild(layer);
    layer.querySelector("[data-testid='recipe-done-ok']")?.addEventListener("click", () => {
      layer.remove();
      void releaseExportFile();
    });
  }

  function showExportError(reason) {
    const text = reason === "audio-decode" ? "Die Musikdatei ließ sich nicht lesen." : EXPORT_HINT;
    const layer = document.createElement("div");
    layer.className = "recipe-export-layer";
    layer.innerHTML = `<div class="recipe-done" data-testid="recipe-export-error" role="dialog" aria-modal="true">
      <h2>Video speichern</h2>
      <p>${escapeHtml(text)}</p>
      <button type="button" class="btn btn-emaille btn-emaille--block" data-testid="recipe-export-error-ok">Schließen</button>
    </div>`;
    document.body.appendChild(layer);
    layer.querySelector("button")?.addEventListener("click", () => layer.remove());
  }

  return () => {
    closed = true;
    closePreviewIfOpen();
    window.removeEventListener("resize", onViewport);
    coarseQuery?.removeEventListener?.("change", onViewport);
    appEl.removeEventListener("click", onClick);
    music?.close();
    const closing = stage;
    stage = null;
    closing?.close();
    void releaseExportFile();
  };
}
