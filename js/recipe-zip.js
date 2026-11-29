import { validateRecipe } from "./recipe-validate.js";

export const RECIPE_MSG = {
  notRecipe: "Das ist keine Rezept-Datei.",
  wrongTrip: "Dieses Rezept passt nicht zu dieser Reise.",
  broken: "Das Rezept ist unvollständig oder beschädigt.",
  store: "Das Rezept konnte nicht auf diesem Gerät gespeichert werden.",
};

const ASSET_PATH = /^(clips|layers|audio)\/[A-Za-z0-9._-]+$/;

function notRecipe() {
  return { ok: false, code: "not-recipe", message: RECIPE_MSG.notRecipe };
}

function broken() {
  return { ok: false, code: "broken", message: RECIPE_MSG.broken };
}

function wrongTrip() {
  return { ok: false, code: "wrong-trip", message: RECIPE_MSG.wrongTrip };
}

export function normalizeZipName(name) {
  if (typeof name !== "string") return "";
  let text = name.replace(/\\/g, "/");
  if (text.startsWith("./")) text = text.slice(2);
  if (!text || text.startsWith("/") || text.endsWith("/") || text.includes("\0")) return "";
  const parts = text.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return "";
  return text;
}

function defaultMime(kind) {
  if (kind === "clip") return "video/mp4";
  if (kind === "audio") return "audio/mp4";
  return "image/png";
}

function objectUrl(blob) {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") return URL.createObjectURL(blob);
  return "";
}

export function revokeAssetUrls(urls) {
  if (!urls || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const url of Object.values(urls)) {
    if (typeof url === "string" && url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* schon weg */
      }
    }
  }
}

function uniqueIds(items, key) {
  const seen = new Set();
  for (const item of items) {
    const id = item?.[key];
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

/** Dateien und Verweise. Fehlende Musik ist erlaubt, fehlende Clips und Ebenen nicht. */
export function auditRecipeFiles(recipe, paths) {
  if (!uniqueIds(recipe.assets || [], "id")) return { ok: false };
  if (!uniqueIds(recipe.slots || [], "slot_id")) return { ok: false };
  if (!uniqueIds(recipe.scenes || [], "id")) return { ok: false };
  const assets = new Map((recipe.assets || []).map((asset) => [asset.id, asset]));
  const slots = new Set((recipe.slots || []).map((slot) => slot.slot_id));
  for (const scene of recipe.scenes || []) {
    for (const layer of scene.layers || []) {
      if (layer.type === "clip" || layer.type === "image") {
        const asset = assets.get(layer.asset);
        if (!asset || asset.kind !== layer.type || !paths.has(asset.path)) return { ok: false };
      } else if (layer.type === "photo" && !slots.has(layer.slot)) {
        return { ok: false };
      }
    }
    if (scene.date_chip?.slot && !slots.has(scene.date_chip.slot)) return { ok: false };
  }
  for (const asset of recipe.assets || []) {
    if (asset.kind === "audio") continue;
    if (!paths.has(asset.path)) return { ok: false };
  }
  let missingAudio = false;
  if (recipe.music && typeof recipe.music === "object") {
    const asset = assets.get(recipe.music.asset);
    if (!asset || asset.kind !== "audio") return { ok: false };
    if (!paths.has(asset.path)) missingAudio = true;
  }
  return { ok: true, missingAudio };
}

function finishZip(entries, tripId) {
  const files = new Map();
  for (const [raw, bytes] of Object.entries(entries || {})) {
    const name = normalizeZipName(raw);
    if (!name || (name !== "recipe.json" && !ASSET_PATH.test(name))) continue;
    if (files.has(name)) return broken();
    files.set(name, bytes);
  }
  const rawJson = files.get("recipe.json");
  if (!rawJson) return broken();
  files.delete("recipe.json");
  let recipe;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(rawJson);
    recipe = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return broken();
  }
  if (!validateRecipe(recipe).ok) return broken();
  if (recipe.trip_id !== tripId) return wrongTrip();
  const audit = auditRecipeFiles(recipe, new Set(files.keys()));
  if (!audit.ok) return broken();
  const assetUrls = {};
  const assets = [];
  try {
    for (const asset of recipe.assets) {
      const bytes = files.get(asset.path);
      files.delete(asset.path);
      if (!bytes) continue;
      const mime = asset.mime || defaultMime(asset.kind);
      const blob = new Blob([bytes], { type: mime });
      assetUrls[asset.id] = objectUrl(blob);
      assets.push({ id: asset.id, kind: asset.kind, path: asset.path, mime, blob });
    }
  } catch {
    revokeAssetUrls(assetUrls);
    return broken();
  }
  files.clear();
  return { ok: true, recipe, assets, assetUrls, missingAudio: Boolean(audit.missingAudio) };
}

function wantedZipName(name) {
  const normalized = normalizeZipName(name);
  return normalized === "recipe.json" || ASSET_PATH.test(normalized);
}

export async function readRecipeZip(data, tripId) {
  let unzipArchive;
  try {
    ({ unzip: unzipArchive } = await import("../vendor/fflate/fflate.mjs"));
  } catch {
    return notRecipe();
  }
  return new Promise((resolve) => {
    let bytes;
    try {
      bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    } catch {
      resolve(notRecipe());
      return;
    }
    try {
      unzipArchive(
        bytes,
        {
          filter(file) {
            return wantedZipName(file.name);
          },
        },
        (err, entries) => {
          if (err || !entries) {
            resolve(notRecipe());
            return;
          }
          try {
            resolve(finishZip(entries, tripId));
          } catch {
            resolve(broken());
          }
        }
      );
    } catch {
      resolve(notRecipe());
    }
  });
}
