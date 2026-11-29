import { RECIPE_MSG, readRecipeZip, revokeAssetUrls } from "./recipe-zip.js";
import { saveRecipePackage } from "./recipe-store.js";

export async function ingestRecipeFile(file, tripId) {
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    return { ok: false, code: "not-recipe", message: RECIPE_MSG.notRecipe };
  }
  const result = await readRecipeZip(buffer, tripId);
  buffer = null;
  if (!result.ok) {
    revokeAssetUrls(result.assetUrls);
    return result;
  }
  try {
    await saveRecipePackage(tripId, result);
  } catch {
    revokeAssetUrls(result.assetUrls);
    return { ok: false, code: "store", message: RECIPE_MSG.store };
  }
  return { ok: true, missingAudio: result.missingAudio };
}
