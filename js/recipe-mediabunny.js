let pending = null;

/** Mediabunny erst laden, wenn Vorschau oder Export einen Clip oder die MP4 braucht. */
export function loadMediabunny() {
  if (!pending) pending = import("../vendor/mediabunny/mediabunny.mjs");
  return pending;
}
