export function formatRecipeClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function formatRecipeMinutes(seconds) {
  return `${formatRecipeClock(seconds)} min`;
}

export function countLabel(n, one, many) {
  const value = Math.max(0, Math.round(Number(n) || 0));
  return `${value} ${value === 1 ? one : many}`;
}

export function formatRecipeDate(iso, timeZone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const options = { day: "2-digit", month: "2-digit", year: "numeric" };
  try {
    return new Intl.DateTimeFormat("de-DE", { ...options, timeZone: timeZone || "UTC" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("de-DE", options).format(date);
  }
}

export function recipeMusicTitle(recipe) {
  const fromMusic = recipe?.music && typeof recipe.music === "object" ? String(recipe.music.title || "").trim() : "";
  if (fromMusic) return fromMusic;
  const fromSummary = recipe?.summary?.music_title;
  if (typeof fromSummary === "string" && fromSummary.trim()) return fromSummary.trim();
  return "";
}

export function recipeSummaryView(recipe) {
  const summary = recipe?.summary || {};
  const duration =
    summary.duration_s != null
      ? Number(summary.duration_s)
      : (recipe?.scenes || []).reduce((sum, scene) => sum + (Number(scene.duration_s) || 0), 0);
  const days = summary.days != null ? summary.days : recipe?.days?.length || 0;
  const scenes = summary.scenes != null ? summary.scenes : recipe?.scenes?.length || 0;
  const slots = summary.photo_slots != null ? summary.photo_slots : recipe?.slots?.length || 0;
  return {
    duration,
    days,
    scenes,
    slots,
    music: recipeMusicTitle(recipe),
    dateLabel: formatRecipeDate(recipe?.created_at, recipe?.timezone),
  };
}

export function recipeStatsLine(view) {
  return [
    countLabel(view.days, "Tag", "Tage"),
    countLabel(view.scenes, "Szene", "Szenen"),
    countLabel(view.slots, "Foto-Platz", "Foto-Plätze"),
  ].join(" · ");
}

export function foundSentence(found, total) {
  if (!total) return "Keine Foto-Plätze";
  if (found === total) return total === 1 ? "Alle 1 Foto gefunden" : `Alle ${total} Fotos gefunden`;
  return `${found} von ${total} gefunden`;
}

export function daySlotCount(found, total) {
  if (!total) return "";
  if (found === total) return `✓ ${total}`;
  return `${found}/${total}`;
}
