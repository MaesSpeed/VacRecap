const DB_NAME = "vacrecap-recipe";
const DB_VERSION = 1;

const sessions = new Map();
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      dbPromise = null;
      reject(new Error("idb"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "tripId" });
      if (!db.objectStoreNames.contains("assets")) {
        const store = db.createObjectStore("assets", { keyPath: "key" });
        store.createIndex("byTrip", "tripId", { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error("idb"));
    };
  });
  return dbPromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("idb"));
  });
}

export function choiceStorageKey(tripId, recipeId, version) {
  return `vacrecap-recipe-choice:${tripId}:${recipeId}:${version}`;
}

export function readChoices(tripId, recipeId, version) {
  try {
    const raw = localStorage.getItem(choiceStorageKey(tripId, recipeId, version));
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const choices = {};
    for (const [slotId, choice] of Object.entries(parsed)) {
      if (!choice || typeof choice !== "object" || typeof choice.mediaId !== "string" || !choice.mediaId) continue;
      choices[slotId] = { mediaId: choice.mediaId, takenAt: choice.takenAt ?? null };
    }
    return choices;
  } catch {
    return {};
  }
}

export function writeChoice(tripId, recipeId, version, slotId, choice) {
  const all = readChoices(tripId, recipeId, version);
  all[slotId] = { mediaId: choice.mediaId, takenAt: choice.takenAt ?? null };
  localStorage.setItem(choiceStorageKey(tripId, recipeId, version), JSON.stringify(all));
}

export function clearChoices(tripId, recipeId, version) {
  try {
    localStorage.removeItem(choiceStorageKey(tripId, recipeId, version));
  } catch {
    /* Speicher gesperrt */
  }
}

export function recipeAssetUrl(tripId, assetId) {
  return sessions.get(tripId)?.[assetId] || "";
}

export function revokeRecipeUrls(tripId) {
  const prev = sessions.get(tripId);
  if (!prev) return;
  sessions.delete(tripId);
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const url of Object.values(prev)) {
    if (typeof url === "string" && url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* schon weg */
      }
    }
  }
}

export function rememberRecipeUrls(tripId, urls) {
  revokeRecipeUrls(tripId);
  sessions.set(tripId, { ...(urls || {}) });
}

export async function readRecipeMeta(tripId) {
  if (!tripId) return null;
  const db = await openDb();
  const row = await requestResult(db.transaction("meta").objectStore("meta").get(tripId));
  return row || null;
}

function storedBytes(value) {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return null;
}

/** Alte Einträge können noch ein Blob sein. Neue liegen als ArrayBuffer plus MIME-Typ. */
export function blobFromAssetRow(row) {
  if (!row) return null;
  const mime = row.mime || "";
  const bytes = storedBytes(row.bytes);
  if (bytes) return new Blob([bytes], { type: mime });
  if (typeof Blob !== "undefined" && row.blob instanceof Blob) return row.blob;
  return null;
}

export async function loadRecipeAssetUrl(tripId, assetId) {
  const cached = recipeAssetUrl(tripId, assetId);
  if (cached) return cached;
  const db = await openDb();
  const row = await requestResult(db.transaction("assets").objectStore("assets").get(`${tripId}\u0000${assetId}`));
  const blob = blobFromAssetRow(row);
  if (!blob || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return "";
  const url = URL.createObjectURL(blob);
  const bag = sessions.get(tripId) || {};
  bag[assetId] = url;
  sessions.set(tripId, bag);
  return url;
}

async function assetRecord(tripId, asset) {
  let bytes = storedBytes(asset.bytes);
  if (!bytes && asset.blob && typeof asset.blob.arrayBuffer === "function") {
    bytes = await asset.blob.arrayBuffer();
  }
  return {
    key: `${tripId}\u0000${asset.id}`,
    tripId,
    assetId: asset.id,
    kind: asset.kind,
    path: asset.path,
    mime: asset.mime,
    bytes,
  };
}

export async function saveRecipePackage(tripId, pack) {
  const previous = await readRecipeMeta(tripId).catch(() => null);
  const records = [];
  for (const asset of pack.assets || []) records.push(await assetRecord(tripId, asset));
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["meta", "assets"], "readwrite");
    const assets = tx.objectStore("assets");
    const keysRequest = assets.index("byTrip").getAllKeys(tripId);
    keysRequest.onsuccess = () => {
      for (const key of keysRequest.result || []) assets.delete(key);
      for (const record of records) assets.put(record);
      tx.objectStore("meta").put({
        tripId,
        recipeId: pack.recipe.recipe_id,
        version: pack.recipe.version,
        status: "ready",
        recipe: pack.recipe,
        missingAudio: Boolean(pack.missingAudio),
        savedAt: new Date().toISOString(),
      });
    };
    keysRequest.onerror = () => reject(keysRequest.error || new Error("idb"));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("idb"));
    tx.onabort = () => reject(tx.error || new Error("idb"));
  });
  if (previous && (previous.recipeId !== pack.recipe.recipe_id || previous.version !== pack.recipe.version)) {
    clearChoices(tripId, previous.recipeId, previous.version);
  }
  rememberRecipeUrls(tripId, pack.assetUrls);
}
