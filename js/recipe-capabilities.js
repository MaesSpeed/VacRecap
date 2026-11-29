const VIDEO_CODEC = "avc1.640028";
export const PHONE_SHORT_EDGE = 720;

/** Touch-Gerät und kurze Kante: am Handy nur der Hinweis, ein schmales Desktop-Fenster bleibt Export. */
export function isHandheldViewport({ coarse = false, maxTouchPoints = 0, width = 0, height = 0 } = {}) {
  const touch = Boolean(coarse) || Number(maxTouchPoints) > 0;
  const short = Math.min(Number(width) || 0, Number(height) || 0) <= PHONE_SHORT_EDGE;
  return touch && short;
}

export function readHandheldState() {
  return {
    coarse: typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches,
    maxTouchPoints: typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0,
    width: typeof window !== "undefined" ? window.innerWidth : 0,
    height: typeof window !== "undefined" ? window.innerHeight : 0,
  };
}

function canvasOk() {
  try {
    if (typeof OffscreenCanvas !== "undefined") return Boolean(new OffscreenCanvas(8, 8).getContext("2d"));
  } catch {
    /* normaler Canvas reicht */
  }
  try {
    return Boolean(document.createElement("canvas").getContext("2d"));
  } catch {
    return false;
  }
}

async function videoConfig(hardwareAcceleration) {
  if (typeof VideoEncoder === "undefined" || typeof VideoEncoder.isConfigSupported !== "function") return null;
  const config = {
    codec: VIDEO_CODEC,
    width: 1080,
    height: 1920,
    bitrate: 8_000_000,
    framerate: 30,
    hardwareAcceleration,
    latencyMode: "quality",
    avc: { format: "avc" },
  };
  try {
    const result = await VideoEncoder.isConfigSupported(config);
    return result?.supported ? { ...config, ...(result.config || {}) } : null;
  } catch {
    return null;
  }
}

async function findAudio() {
  if (typeof AudioEncoder === "undefined" || typeof AudioEncoder.isConfigSupported !== "function") return null;
  const candidates = [
    { codec: "mp4a.40.2", name: "aac" },
    { codec: "opus", name: "opus" },
  ];
  for (const candidate of candidates) {
    try {
      const result = await AudioEncoder.isConfigSupported({
        codec: candidate.codec,
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 128000,
      });
      if (result?.supported) return candidate;
    } catch {
      /* nächster Codec */
    }
  }
  return null;
}

/**
 * Export nur, wenn der Browser H.264 kodieren kann. Ton bevorzugt AAC.
 * Fehlt der AAC-Encoder (manche Headless-Builds), ist Opus in der MP4 der Fallback.
 */
export async function detectExportSupport({ needsAudio } = {}) {
  if (!canvasOk()) return { ok: false, reason: "canvas" };
  const hardware = await videoConfig("prefer-hardware");
  const software = hardware ? null : await videoConfig("prefer-software");
  const either = hardware || software || (await videoConfig("no-preference"));
  if (!either) return { ok: false, reason: "h264" };
  const audio = needsAudio ? await findAudio() : null;
  if (needsAudio && !audio) return { ok: false, reason: "aac" };
  return {
    ok: true,
    reason: "ok",
    hardwareAcceleration: either.hardwareAcceleration || (hardware ? "prefer-hardware" : "prefer-software"),
    audio,
  };
}
