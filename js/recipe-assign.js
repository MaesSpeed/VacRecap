export function indexTripPhotos(photos) {
  const map = new Map();
  for (const photo of photos || []) {
    if (!photo || photo.type !== "photo" || photo.deletedAt) continue;
    map.set(photo.id, photo);
  }
  return map;
}

export function takenAtOf(photo) {
  if (!photo?.hasOwnTime || !photo.ts) return null;
  const date = new Date(photo.ts);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function effectiveSlot(slot, choice, photosById) {
  const chosenId = choice?.mediaId || slot.media_id;
  const photo = photosById.get(chosenId) || null;
  const takenAt = choice ? choice.takenAt ?? null : photo ? takenAtOf(photo) ?? slot.taken_at ?? null : slot.taken_at ?? null;
  return {
    slotId: slot.slot_id,
    day: slot.day,
    placeName: slot.place_name || "",
    label: slot.label || "",
    mediaId: chosenId,
    takenAt,
    found: Boolean(photo),
    photo,
  };
}

export function resolveSlots(recipe, photos, choices) {
  const photosById = indexTripPhotos(photos);
  return (recipe?.slots || []).map((slot) => effectiveSlot(slot, choices?.[slot.slot_id], photosById));
}

export function dayDate(recipe, dayNumber) {
  const day = (recipe?.days || []).find((entry) => entry.day === dayNumber);
  return day?.date || "";
}

export function photosForPicker(photos, dayIso) {
  const list = (photos || []).filter((photo) => photo && photo.type === "photo" && !photo.deletedAt);
  const same = [];
  const other = [];
  for (const photo of list) {
    if (dayIso && photo.day === dayIso) same.push(photo);
    else other.push(photo);
  }
  const byTime = (a, b) => (a.ts || 0) - (b.ts || 0) || String(a.id).localeCompare(String(b.id));
  same.sort(byTime);
  other.sort(byTime);
  return { same, other };
}

export function dayGroups(recipe, resolved) {
  const known = new Set((recipe?.days || []).map((day) => day.day));
  const groups = (recipe?.days || []).map((day) => ({
    day,
    scenes: (recipe.scenes || []).filter((scene) => scene.day === day.day),
    slots: resolved.filter((slot) => slot.day === day.day),
  }));
  const orphans = resolved.filter((slot) => !known.has(slot.day));
  return { groups, orphans };
}

export function sumDuration(scenes) {
  return (scenes || []).reduce((sum, scene) => sum + (Number(scene.duration_s) || 0), 0);
}
