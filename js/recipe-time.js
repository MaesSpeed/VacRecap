export const VIDEO_W = 1080;
export const VIDEO_H = 1920;
export const DEFAULT_BITRATE = 8_000_000;

export function outputSize(recipe) {
  return {
    width: recipe?.output?.width || VIDEO_W,
    height: recipe?.output?.height || VIDEO_H,
    fps: recipe?.output?.fps === 25 ? 25 : 30,
  };
}

export function outputBitrate(recipe) {
  const value = Number(recipe?.output?.video_bitrate);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_BITRATE;
}

export function outputFileName(recipe) {
  const name = recipe?.output?.file_name;
  return typeof name === "string" && /^[A-Za-z0-9._-]+\.mp4$/.test(name) ? name : "Recap.mp4";
}

export function recipeDuration(recipe) {
  return (recipe?.scenes || []).reduce((sum, scene) => sum + (Number(scene.duration_s) || 0), 0);
}

export function transitionOf(scene, index) {
  if (!index) return { type: "cut", duration: 0 };
  const raw = scene?.transition_in;
  const type = raw?.type === "cut" ? "cut" : "crossfade";
  if (type === "cut") return { type, duration: 0 };
  const requested = raw?.duration_s == null ? 0.47 : Number(raw.duration_s);
  const duration = Math.min(Number(scene?.duration_s) || 0, 2, Math.max(0, requested || 0));
  return { type, duration };
}

export function buildTimeline(recipe) {
  let cursor = 0;
  const scenes = (recipe?.scenes || []).map((scene, index) => {
    const start = cursor;
    const duration = Number(scene.duration_s) || 0;
    cursor += duration;
    return { scene, index, start, duration, transition: transitionOf(scene, index) };
  });
  return { scenes, duration: cursor };
}

export function locateTime(timeline, time) {
  const scenes = timeline?.scenes || [];
  if (!scenes.length) return null;
  const end = Math.max(0, timeline.duration || 0);
  const t = Math.min(Math.max(0, Number(time) || 0), Math.max(0, end - 1e-4));
  let hit = scenes[0];
  for (const entry of scenes) {
    if (t + 1e-6 >= entry.start) hit = entry;
  }
  return { ...hit, local: t - hit.start, time: t };
}

export function dayChapters(recipe, timeline) {
  const chapters = [];
  for (const day of recipe?.days || []) {
    const first = (timeline?.scenes || []).find((entry) => entry.scene.day === day.day);
    if (!first) continue;
    chapters.push({
      day: day.day,
      label: day.label || `${day.day}. Tag`,
      color: day.color,
      time: first.start,
    });
  }
  return chapters;
}

export function barSegments(recipe, timeline) {
  const total = timeline?.duration || 0;
  const colors = new Map((recipe?.days || []).map((day) => [day.day, day.color]));
  return (timeline?.scenes || []).map((entry) => ({
    start: entry.start,
    duration: entry.duration,
    share: total ? entry.duration / total : 0,
    color: colors.get(entry.scene.day) || "#c5d0dc",
  }));
}

export function easeMix(kind, t) {
  const x = Math.min(1, Math.max(0, t));
  if (kind === "linear") return x;
  if (kind === "ease_out") return 1 - (1 - x) ** 2;
  return x * x * (3 - 2 * x);
}

export function sampleAnim(anim, time) {
  const still = { opacity: 1, dx: 0, dy: 0, scale: 1 };
  if (!anim?.length) return still;
  const frames = [...anim].sort((a, b) => a.t - b.t);
  const value = (frame, key, fallback) => (frame[key] == null ? fallback : frame[key]);
  const pack = (frame, fallback) => ({
    opacity: value(frame, "opacity", fallback?.opacity ?? 1),
    dx: value(frame, "dx", fallback?.dx ?? 0),
    dy: value(frame, "dy", fallback?.dy ?? 0),
    scale: value(frame, "scale", fallback?.scale ?? 1),
  });
  if (time <= frames[0].t) return pack(frames[0], still);
  let prev = pack(frames[0], still);
  for (let i = 1; i < frames.length; i += 1) {
    const nextFrame = frames[i];
    if (time <= nextFrame.t) {
      const span = Math.max(1e-6, nextFrame.t - frames[i - 1].t);
      const mix = easeMix(nextFrame.ease || "ease_in_out", (time - frames[i - 1].t) / span);
      const next = pack(nextFrame, prev);
      return {
        opacity: prev.opacity + (next.opacity - prev.opacity) * mix,
        dx: prev.dx + (next.dx - prev.dx) * mix,
        dy: prev.dy + (next.dy - prev.dy) * mix,
        scale: prev.scale + (next.scale - prev.scale) * mix,
      };
    }
    prev = pack(nextFrame, prev);
  }
  return prev;
}

export function sampleView(kenburns, local, duration) {
  const from = kenburns?.from || {};
  const to = kenburns?.to || {};
  const p = duration > 0 ? Math.min(1, Math.max(0, local / duration)) : 1;
  const mix = (a, b, fallback) => {
    const start = a == null ? fallback : a;
    const end = b == null ? start : b;
    return start + (end - start) * p;
  };
  return { scale: mix(from.scale, to.scale, 1), cx: mix(from.cx, to.cx, 0.5), cy: mix(from.cy, to.cy, 0.5) };
}

export function formatZoneClock(iso, timeZone) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const hour = (parts.find((part) => part.type === "hour")?.value || "").padStart(2, "0");
    const minute = (parts.find((part) => part.type === "minute")?.value || "").padStart(2, "0");
    if (!hour || !minute) return "";
    return `${hour}:${minute}`;
  } catch {
    return "";
  }
}

export function formatChipDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!match) return "";
  return `${match[3]}.${match[2]}.`;
}

export function chipPlan(recipe, scene, slotsById, local) {
  const chip = scene?.date_chip;
  if (!chip) return null;
  const day = (recipe?.days || []).find((entry) => entry.day === chip.day);
  if (!day) return null;
  let time = "";
  if (chip.time_mode === "photo") time = formatZoneClock(slotsById.get(chip.slot)?.takenAt, recipe.timezone);
  else if (chip.time_mode === "place") time = chip.place_time || "";
  let opacity = 1;
  let dx = 0;
  if (chip.intro) {
    const mix = easeMix("ease_out", Math.min(1, Math.max(0, local / 0.6)));
    opacity = mix;
    dx = -34 * (1 - mix);
  }
  return {
    mode: chip.time_mode,
    time,
    intro: Boolean(chip.intro),
    opacity,
    dx,
    color: day.color,
    weekday: String(day.weekday_short || "").slice(0, 2),
    dateLabel: formatChipDate(day.date),
  };
}

export function photoChipText(recipe, slot, layer) {
  if (!layer?.time_chip || !slot?.found) return "";
  return formatZoneClock(slot.takenAt, recipe.timezone);
}

/** Schätzung vor dem Export: Videobitrate × Dauer. */
export function estimateVideoBytes(durationS, bitrate = DEFAULT_BITRATE) {
  return Math.round((Math.max(0, Number(bitrate) || 0) * Math.max(0, Number(durationS) || 0)) / 8);
}

export function formatApproxSize(bytes) {
  const mb = Math.max(0, Number(bytes) || 0) / 1_000_000;
  if (mb >= 100) return `ca. ${Math.round(mb / 10) * 10} MB`;
  return `ca. ${Math.max(1, Math.round(mb))} MB`;
}

/** Tatsächliche Dateigröße, dezimal, mit deutschem Komma. */
export function formatFileSize(bytes) {
  const n = Math.max(0, Math.round(Number(bytes) || 0));
  if (n >= 1_000_000) {
    const mb = n / 1_000_000;
    const text = mb >= 100 ? String(Math.round(mb)) : mb.toFixed(1);
    return `${text.replace(".", ",")} MB`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)} KB`;
  return `${n} B`;
}

export function missingSaveQuestion(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  if (n === 1) return "1 Platz ohne Foto – trotzdem speichern?";
  return `${n} Plätze ohne Foto – trotzdem speichern?`;
}

export function progressLine(sceneNumber, sceneCount, remainMin) {
  return `Szene ${sceneNumber} von ${sceneCount} · noch ca. ${remainMin} Min.`;
}

/** Anfang: 5 Minuten Arbeit je 4 Minuten Video. Danach die gemessene Geschwindigkeit. */
export function remainingExportSeconds(videoSeconds, elapsed, ratio) {
  const rest = 1 - Math.min(1, Math.max(0, ratio));
  if (!(ratio > 0.04) || elapsed < 0.35) return Math.max(0, videoSeconds * (5 / 4) * rest);
  return Math.max(0, (elapsed / ratio) * rest);
}

export function fadeWindows(music, duration) {
  let fadeIn = Math.max(0, Number(music?.fade_in_s ?? 1.5) || 0);
  let fadeOut = Math.max(0, Number(music?.fade_out_s ?? 5) || 0);
  if (duration > 0 && fadeIn + fadeOut > duration) {
    const scale = duration / (fadeIn + fadeOut);
    fadeIn *= scale;
    fadeOut *= scale;
  }
  return { fadeIn, fadeOut, base: 10 ** ((Number(music?.gain_db) || 0) / 20) };
}

export function musicGainAt(music, duration, time) {
  const { fadeIn, fadeOut, base } = fadeWindows(music, duration);
  const t = Math.min(Math.max(0, time), Math.max(0, duration));
  let env = 1;
  if (fadeIn > 0) env = Math.min(env, t / fadeIn);
  if (fadeOut > 0) env = Math.min(env, (duration - t) / fadeOut);
  if (!Number.isFinite(env)) env = 0;
  return Math.max(0, base * Math.max(0, env));
}

export function recipeNeedsAudio(recipe, missingAudio) {
  return Boolean(recipe?.music && typeof recipe.music === "object" && recipe.music.asset && !missingAudio);
}
