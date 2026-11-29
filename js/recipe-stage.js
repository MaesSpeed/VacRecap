import { getSignedOriginalUrl } from "./media-signed-url-cache.js";
import { loadChipFonts, paintPhotoLayer, paintScene } from "./recipe-draw.js";
import { loadMediabunny } from "./recipe-mediabunny.js";
import { loadRecipeAssetUrl } from "./recipe-store.js";
import { getSupabase } from "./supabase-client.js";
import {
  buildTimeline,
  chipPlan,
  locateTime,
  outputSize,
  photoChipText,
} from "./recipe-time.js";

const PHOTO_EDGE = 2160;
const PHOTO_CACHE = 8;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]);
}

async function bitmapFromBlob(blob) {
  let bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const edge = Math.max(bitmap.width, bitmap.height);
  if (edge <= PHOTO_EDGE) return bitmap;
  const scale = PHOTO_EDGE / edge;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
  if (typeof bitmap.close === "function") bitmap.close();
  bitmap = await createImageBitmap(canvas);
  return bitmap;
}

async function fetchBlob(url) {
  if (!url) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  return response.blob();
}

class PhotoCache {
  constructor() {
    this.map = new Map();
    this.order = [];
  }

  async get(slot) {
    if (!slot?.found || !slot.mediaId) return null;
    if (this.map.has(slot.mediaId)) {
      this.touch(slot.mediaId);
      return this.map.get(slot.mediaId);
    }
    let bitmap = null;
    try {
      const path = slot.photo?.storagePath;
      const supabase = getSupabase();
      const url = path ? await getSignedOriginalUrl(supabase, path) : null;
      const blob = url ? await fetchBlob(url) : null;
      if (blob) bitmap = await bitmapFromBlob(blob);
    } catch {
      bitmap = null;
    }
    this.map.set(slot.mediaId, bitmap);
    this.touch(slot.mediaId);
    this.evict();
    return bitmap;
  }

  touch(id) {
    this.order = this.order.filter((item) => item !== id);
    this.order.push(id);
  }

  evict() {
    while (this.order.length > PHOTO_CACHE) {
      const id = this.order.shift();
      const bitmap = this.map.get(id);
      this.map.delete(id);
      try {
        bitmap?.close?.();
      } catch {
        /* schon zu */
      }
    }
  }

  close() {
    for (const bitmap of this.map.values()) {
      try {
        bitmap?.close?.();
      } catch {
        /* schon zu */
      }
    }
    this.map.clear();
    this.order = [];
  }
}

class ClipDeck {
  constructor() {
    this.clips = new Map();
    this.mod = null;
  }

  async open(id, blob) {
    if (typeof VideoDecoder === "undefined") {
      await this.openElement(id, blob);
      return;
    }
    try {
      this.mod = this.mod || (await loadMediabunny());
      const input = await withTimeout(
        (async () => {
          const created = new this.mod.Input({ source: new this.mod.BlobSource(blob), formats: this.mod.ALL_FORMATS });
          const track = await created.getPrimaryVideoTrack();
          if (!track) {
            created.dispose();
            return null;
          }
          const duration = await track.computeDuration();
          const sink = new this.mod.VideoSampleSink(track, {
            hardwareAcceleration: "prefer-hardware",
            optimizeForLatency: true,
          });
          return { created, sink, duration, track };
        })(),
        8000
      );
      if (!input) {
        this.clips.set(id, { missing: true });
        return;
      }
      this.clips.set(id, {
        mode: "sink",
        input: input.created,
        sink: input.sink,
        track: input.track,
        duration: input.duration,
        hardware: "no-preference",
      });
    } catch (error) {
      console.warn("Rezept-Clip öffnen", error);
      await this.openElement(id, blob);
    }
  }

  async openElement(id, blob) {
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    try {
      await new Promise((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error("clip"));
      });
      this.clips.set(id, { mode: "element", video, url, duration: Number.isFinite(video.duration) ? video.duration : 0 });
    } catch {
      URL.revokeObjectURL(url);
      this.clips.set(id, { missing: true });
    }
  }

  async resetCursor(clip) {
    try {
      await clip.gen?.return();
    } catch {
      /* Iterator schon zu */
    }
    clip.gen = null;
    try {
      clip.current?.close();
    } catch {
      /* Frame schon zu */
    }
    try {
      clip.next?.close();
    } catch {
      /* Frame schon zu */
    }
    clip.current = null;
    clip.next = null;
  }

  async prime(clip, time) {
    clip.current = await clip.sink.getSample(time);
    const from = (clip.current?.timestamp ?? time) + 0.0001;
    clip.gen = clip.sink.samples(from);
    const upcoming = await clip.gen.next();
    clip.next = upcoming.done ? null : upcoming.value;
  }

  async pull(clip, time) {
    if (clip.current && time + 0.0001 < clip.current.timestamp) await this.resetCursor(clip);
    if (!clip.current) await this.prime(clip, time);
    while (clip.next && time >= clip.next.timestamp - 0.0001) {
      try {
        clip.current?.close();
      } catch {
        /* Frame schon zu */
      }
      clip.current = clip.next;
      const step = await clip.gen.next();
      clip.next = step.done ? null : step.value;
    }
    return clip.current?.clone?.() || null;
  }

  async frame(id, time) {
    const clip = this.clips.get(id);
    if (!clip || clip.missing) return null;
    const duration = clip.duration || 0;
    const clamped = duration > 0 ? Math.min(Math.max(0, time), Math.max(0, duration - 0.001)) : Math.max(0, time);
    if (clip.mode === "element") return this.elementFrame(clip, clamped);
    try {
      return await this.pull(clip, clamped);
    } catch (error) {
      if (clip.hardware === "prefer-software") throw error;
      await this.resetCursor(clip);
      clip.hardware = "prefer-software";
      clip.sink = new this.mod.VideoSampleSink(clip.track, {
        hardwareAcceleration: "prefer-software",
        optimizeForLatency: true,
      });
      return this.pull(clip, clamped);
    }
  }

  async elementFrame(clip, time) {
    const drift = Math.abs((clip.video.currentTime || 0) - time);
    if (drift > 1 / 30) {
      await new Promise((resolve) => {
        const done = () => resolve();
        clip.video.addEventListener("seeked", done, { once: true });
        try {
          clip.video.currentTime = time;
        } catch {
          clip.video.removeEventListener("seeked", done);
          resolve();
        }
      });
    }
    const width = clip.video.videoWidth || 16;
    const height = clip.video.videoHeight || 16;
    return {
      displayWidth: width,
      displayHeight: height,
      draw: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(clip.video, sx, sy, sw, sh, dx, dy, dw, dh),
      close() {},
    };
  }

  async retain(ids) {
    for (const [id, clip] of this.clips) {
      if (ids.has(id) || clip.mode !== "sink") continue;
      if (!clip.gen && !clip.current) continue;
      await this.resetCursor(clip);
    }
  }

  async close() {
    for (const clip of this.clips.values()) {
      try {
        await this.resetCursor(clip);
      } catch {
        /* schon zu */
      }
      try {
        clip.input?.dispose();
      } catch {
        /* schon zu */
      }
      if (clip.url) URL.revokeObjectURL(clip.url);
      if (clip.video) {
        clip.video.removeAttribute("src");
        clip.video.load?.();
      }
    }
    this.clips.clear();
  }
}

export function createRecipeStage(recipe, { tripId, getSlots, missingAudio = false }) {
  const size = outputSize(recipe);
  const timeline = buildTimeline(recipe);
  const photos = new PhotoCache();
  const clips = new ClipDeck();
  const images = new Map();
  let audioBuffer = null;
  let audioBlob = null;
  let closed = false;
  const stage = {
    recipe,
    width: size.width,
    height: size.height,
    fps: size.fps,
    background: recipe?.output?.background || "#eef3f7",
    timeline,
    get audioBuffer() {
      return audioBuffer;
    },
    get audioBlob() {
      return audioBlob;
    },
    slots() {
      const map = new Map();
      for (const slot of getSlots() || []) map.set(slot.slotId, slot);
      return map;
    },
    chipFor(scene, local) {
      return chipPlan(recipe, scene, stage.slots(), local);
    },
    paintImage(ctx, layer) {
      const bitmap = images.get(layer.asset);
      if (!bitmap || !layer.rect) return;
      ctx.drawImage(bitmap, layer.rect.x, layer.rect.y, layer.rect.w, layer.rect.h);
    },
    async paintPhoto(ctx, layer, local, duration) {
      const slot = stage.slots().get(layer.slot);
      const bitmap = await photos.get(slot);
      paintPhotoLayer(
        ctx,
        bitmap,
        layer,
        local,
        duration,
        slot?.placeName || slot?.label || "Foto",
        photoChipText(recipe, slot, layer)
      );
    },
  };

  function coverDraw(ctx, sample, sw, sh, rect) {
    return {
      paintCover() {
        const scale = Math.max(rect.w / sw, rect.h / sh);
        const visW = rect.w / scale;
        const visH = rect.h / scale;
        const sx = Math.min(Math.max(0, sw / 2 - visW / 2), Math.max(0, sw - visW));
        const sy = Math.min(Math.max(0, sh / 2 - visH / 2), Math.max(0, sh - visH));
        if (typeof sample.draw === "function") {
          sample.draw(ctx, sx, sy, Math.min(sw, visW), Math.min(sh, visH), rect.x, rect.y, rect.w, rect.h);
        }
      },
    };
  }

  stage.paintClip = async (ctx, layer, local) => {
    const known = clips.clips.get(layer.asset);
    if (!known || known.missing) return;
    let clipTime = (Number(layer.start_s) || 0) + local;
    const hold = layer.hold_last_frame !== false;
    if (known.duration && clipTime >= known.duration) {
      if (!hold) return;
      clipTime = Math.max(0, known.duration - 0.02);
    }
    const sample = await clips.frame(layer.asset, clipTime);
    if (!sample) {
      console.warn("Rezept-Clip ohne Bild", layer.asset, clipTime, known.mode, known.duration);
      return;
    }
    try {
      const rect = layer.rect || { x: 0, y: 0, w: stage.width, h: stage.height };
      const sw = sample.displayWidth || sample.codedWidth || rect.w;
      const sh = sample.displayHeight || sample.codedHeight || rect.h;
      coverDraw(ctx, sample, sw, sh, rect).paintCover();
    } finally {
      try {
        sample.close?.();
      } catch {
        /* schon zu */
      }
    }
  };

  async function openAssets() {
    await loadChipFonts();
    const jobs = [];
    for (const asset of recipe.assets || []) {
      if (asset.kind === "audio" && missingAudio) continue;
      jobs.push(
        (async () => {
          const url = await loadRecipeAssetUrl(tripId, asset.id);
          const blob = await fetchBlob(url);
          if (!blob || closed) return;
          if (asset.kind === "image") {
            try {
              images.set(asset.id, await createImageBitmap(blob));
            } catch {
              /* Ebene fehlt im Bild, der Rest läuft weiter */
            }
          } else if (asset.kind === "clip") {
            await clips.open(asset.id, blob);
          } else if (asset.kind === "audio" && asset.id === recipe.music?.asset) {
            audioBlob = blob;
          }
        })()
      );
    }
    await Promise.all(jobs);
    if (audioBlob && !closed) {
      try {
        const copy = await audioBlob.arrayBuffer();
        const context = new AudioContext();
        audioBuffer = await context.decodeAudioData(copy.slice(0));
        await context.close();
      } catch (error) {
        console.warn("Rezept-Ton", error);
        audioBuffer = null;
      }
    }
  }

  const ready = openAssets();

  function clipIds(entry) {
    const ids = new Set();
    for (const layer of entry?.scene?.layers || []) {
      if (layer.type === "clip") ids.add(layer.asset);
    }
    return ids;
  }

  let scratch = null;
  function scratchCanvas(width, height) {
    if (!scratch || scratch.width !== width || scratch.height !== height) {
      scratch = document.createElement("canvas");
      scratch.width = width;
      scratch.height = height;
    }
    return scratch;
  }

  async function renderAt(ctx, time, scale = 1) {
    await ready;
    if (closed) return null;
    const hit = locateTime(timeline, time);
    if (!hit) return null;
    const prev = hit.index > 0 ? timeline.scenes[hit.index - 1] : null;
    const fading = prev && hit.transition.type === "crossfade" && hit.transition.duration > 0 && hit.local < hit.transition.duration;
    const needed = clipIds(hit);
    if (fading) for (const id of clipIds(prev)) needed.add(id);
    await clips.retain(needed);
    const pixelW = Math.max(1, Math.round(stage.width * scale));
    const pixelH = Math.max(1, Math.round(stage.height * scale));
    if (ctx.canvas.width !== pixelW) ctx.canvas.width = pixelW;
    if (ctx.canvas.height !== pixelH) ctx.canvas.height = pixelH;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, stage.width, stage.height);
    ctx.globalAlpha = 1;
    let plan = null;
    if (fading) {
      await paintScene(stage, ctx, prev, Math.max(0, prev.duration - 1 / stage.fps));
      const off = scratchCanvas(pixelW, pixelH);
      const offCtx = off.getContext("2d");
      offCtx.setTransform(scale, 0, 0, scale, 0, 0);
      offCtx.clearRect(0, 0, stage.width, stage.height);
      offCtx.globalAlpha = 1;
      plan = await paintScene(stage, offCtx, hit, hit.local);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = hit.local / hit.transition.duration;
      ctx.drawImage(off, 0, 0);
      ctx.restore();
    } else {
      plan = await paintScene(stage, ctx, hit, hit.local);
    }
    ctx.globalAlpha = 1;
    const chips = [];
    for (const layer of hit.scene.layers || []) {
      if (layer.type !== "photo" || !layer.time_chip) continue;
      const text = photoChipText(recipe, stage.slots().get(layer.slot), layer);
      if (text) chips.push(text);
    }
    return {
      sceneId: hit.scene.id,
      sceneIndex: hit.index,
      sceneCount: timeline.scenes.length,
      time: hit.time,
      chipMode: plan?.mode || "",
      chipTime: plan && plan.mode !== "none" ? plan.time || "" : "",
      chipIntro: Boolean(plan?.intro),
      timeChips: chips,
    };
  }

  async function close() {
    closed = true;
    photos.close();
    await clips.close();
    for (const bitmap of images.values()) {
      try {
        bitmap.close?.();
      } catch {
        /* schon zu */
      }
    }
    images.clear();
    audioBuffer = null;
  }

  stage.ready = ready;
  stage.renderAt = renderAt;
  stage.close = close;
  stage.size = size;
  return stage;
}
