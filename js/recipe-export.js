import { detectExportSupport } from "./recipe-capabilities.js";
import { loadMediabunny } from "./recipe-mediabunny.js";
import { fadeWindows, locateTime, outputBitrate, recipeNeedsAudio } from "./recipe-time.js";

export const OPFS_NAME = "vacrecap-export.mp4";
const AUDIO_RATE = 48000;

async function renderMusic(buffer, music, duration) {
  const length = Math.max(1, Math.ceil(duration * AUDIO_RATE));
  const offline = new OfflineAudioContext(2, length, AUDIO_RATE);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.loop = Boolean(music?.loop);
  const gain = offline.createGain();
  const { fadeIn, fadeOut, base } = fadeWindows(music, duration);
  gain.gain.setValueAtTime(fadeIn > 0 ? 0 : base, 0);
  if (fadeIn > 0) gain.gain.linearRampToValueAtTime(base, fadeIn);
  const fadeStart = Math.max(fadeIn, duration - fadeOut);
  if (fadeStart > fadeIn + 0.001) gain.gain.setValueAtTime(base, fadeStart);
  if (fadeOut > 0 && duration > fadeStart + 0.001) gain.gain.linearRampToValueAtTime(0, duration);
  source.connect(gain).connect(offline.destination);
  const offset = Math.max(0, Number(music?.start_offset_s) || 0);
  const startAt = source.loop || offset < buffer.duration ? offset : buffer.duration;
  source.start(0, startAt);
  return offline.startRendering();
}

async function openTarget(mod) {
  try {
    if (!navigator.storage?.getDirectory) throw new Error("opfs");
    const root = await navigator.storage.getDirectory();
    try {
      await root.removeEntry(OPFS_NAME);
    } catch {
      /* noch keine Exportdatei */
    }
    const handle = await root.getFileHandle(OPFS_NAME, { create: true });
    const writable = await handle.createWritable();
    const target = new mod.StreamTarget(
      new WritableStream({
        write(chunk) {
          return writable.write({ type: "write", position: chunk.position, data: chunk.data });
        },
        close() {
          return writable.close();
        },
        abort(reason) {
          return writable.abort(reason);
        },
      }),
      { chunked: true, chunkSize: 8 * 1024 * 1024 }
    );
    return { target, handle, storage: "opfs" };
  } catch {
    return { target: new mod.BufferTarget(), handle: null, storage: "memory" };
  }
}

export async function removeExportFile() {
  if (!navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_NAME);
  } catch {
    /* Datei ist schon weg */
  }
}

async function dropHandle(handle) {
  if (!handle) return;
  await removeExportFile();
}

/**
 * MP4 direkt im Browser. Große Dateien schreibt Mediabunny nach OPFS (fastStart aus,
 * moov am Ende), der Download nimmt die Datei von dort. Fehlt OPFS, bleibt die MP4
 * als Blob im Speicher. Die Bitrate wird dabei nicht gesenkt.
 * Ton: AAC, sonst Opus in der MP4.
 */
export async function exportRecipe(stage, { signal, onProgress, missingAudio = false } = {}) {
  const expectsAudio = recipeNeedsAudio(stage.recipe, missingAudio);
  if (expectsAudio && !stage.audioBuffer) {
    return { ok: false, reason: "audio-decode" };
  }
  const support = await detectExportSupport({ needsAudio: expectsAudio });
  if (!support.ok) return { ok: false, reason: support.reason };
  const mod = await loadMediabunny();
  const { width, height, fps } = stage.size;
  const duration = stage.timeline.duration;
  const frameCount = Math.max(1, Math.round(duration * fps));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  const opened = await openTarget(mod);
  const output = new mod.Output({
    format: new mod.Mp4OutputFormat({ fastStart: opened.storage === "memory" ? "in-memory" : false }),
    target: opened.target,
  });
  const video = new mod.CanvasSource(canvas, {
    codec: "avc",
    quality: new mod.Quality({ bitrate: outputBitrate(stage.recipe), bitrateMode: "constant" }),
    keyFrameInterval: 2,
    hardwareAcceleration: support.hardwareAcceleration || "prefer-hardware",
    fullCodecString: "avc1.640028",
    latencyMode: "quality",
  });
  output.addVideoTrack(video);
  let audioSource = null;
  if (expectsAudio) {
    const audioConfig = {
      codec: support.audio.name,
      quality: new mod.Quality({ bitrate: 128000, bitrateMode: "constant" }),
    };
    if (support.audio.name === "aac") audioConfig.fullCodecString = "mp4a.40.2";
    audioSource = new mod.AudioBufferSource(audioConfig);
    output.addAudioTrack(audioSource);
  }

  const fail = async (result) => {
    try {
      await output.cancel();
    } catch {
      /* Abbruch räumt den Encoder selbst */
    }
    await dropHandle(opened.handle);
    return result;
  };

  try {
    await output.start();
    if (signal?.aborted) return fail({ ok: false, cancelled: true });
    if (audioSource) await audioSource.add(await renderMusic(stage.audioBuffer, stage.recipe.music, duration));
    const started = performance.now();
    for (let index = 0; index < frameCount; index += 1) {
      if (signal?.aborted) return fail({ ok: false, cancelled: true });
      const time = Math.min(index / fps, Math.max(0, duration - 1e-4));
      await stage.renderAt(ctx, time, 1);
      await video.add(time, 1 / fps);
      if (onProgress && (index % 2 === 0 || index === frameCount - 1)) {
        const ratio = (index + 1) / frameCount;
        const hit = locateTime(stage.timeline, time);
        onProgress({
          sceneNumber: (hit?.index ?? 0) + 1,
          sceneCount: stage.timeline.scenes.length,
          ratio,
          elapsed: (performance.now() - started) / 1000,
        });
      }
    }
    if (signal?.aborted) return fail({ ok: false, cancelled: true });
    await output.finalize();
    const blob = opened.handle
      ? await opened.handle.getFile()
      : new Blob([opened.target.buffer], { type: "video/mp4" });
    return { ok: true, blob, storage: opened.storage, frameCount, fps, duration };
  } catch (error) {
    return fail({ ok: false, reason: "encode", error });
  }
}
