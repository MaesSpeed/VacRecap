import { sampleAnim, sampleView } from "./recipe-time.js";

const NAVY = "#0B2A4A";

function roundPath(ctx, rect, radius) {
  const r = Math.max(0, Math.min(radius || 0, rect.w / 2, rect.h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, r);
    return;
  }
  ctx.moveTo(rect.x + r, rect.y);
  ctx.arcTo(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + rect.h, r);
  ctx.arcTo(rect.x + rect.w, rect.y + rect.h, rect.x, rect.y + rect.h, r);
  ctx.arcTo(rect.x, rect.y + rect.h, rect.x, rect.y, r);
  ctx.arcTo(rect.x, rect.y, rect.x + rect.w, rect.y, r);
  ctx.closePath();
}

function coverSource(sw, sh, rect, view) {
  const scale = Math.max(rect.w / sw, rect.h / sh) * (view.scale || 1);
  const visW = rect.w / scale;
  const visH = rect.h / scale;
  let sx = (view.cx ?? 0.5) * sw - visW / 2;
  let sy = (view.cy ?? 0.5) * sh - visH / 2;
  sx = Math.min(Math.max(0, sx), Math.max(0, sw - visW));
  sy = Math.min(Math.max(0, sy), Math.max(0, sh - visH));
  return { sx, sy, sw: Math.min(sw, visW), sh: Math.min(sh, visH) };
}

function drawImageCover(ctx, source, sw, sh, rect, view, radius) {
  if (!source || !sw || !sh) return;
  const src = coverSource(sw, sh, rect, view);
  ctx.save();
  if (radius > 0) {
    roundPath(ctx, rect, radius);
    ctx.clip();
  }
  if (typeof source.draw === "function") {
    source.draw(ctx, src.sx, src.sy, src.sw, src.sh, rect.x, rect.y, rect.w, rect.h);
  } else {
    ctx.drawImage(source, src.sx, src.sy, src.sw, src.sh, rect.x, rect.y, rect.w, rect.h);
  }
  ctx.restore();
}

export function drawPlaceholder(ctx, rect, name) {
  ctx.save();
  const gradient = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
  gradient.addColorStop(0, "#d5dee8");
  gradient.addColorStop(1, "#eef3f7");
  ctx.fillStyle = gradient;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  const size = Math.max(28, Math.min(rect.w, rect.h) * 0.18);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2 - size * 0.35;
  ctx.strokeStyle = "#5b6b7a";
  ctx.fillStyle = "#5b6b7a";
  ctx.lineWidth = Math.max(2, size * 0.08);
  roundPath(ctx, { x: cx - size * 0.7, y: cy - size * 0.42, w: size * 1.4, h: size * 0.95 }, size * 0.16);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy + size * 0.05, size * 0.24, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = `800 ${Math.max(16, Math.round(size * 0.42))}px "Nunito Sans", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const label = String(name || "Foto").slice(0, 42);
  ctx.fillText(label, cx, cy + size * 0.85, rect.w - 24);
  ctx.restore();
}

function drawPolaroid(ctx, rect) {
  const card = { x: rect.x - 24, y: rect.y - 24, w: rect.w + 48, h: rect.h + 24 + 96 };
  ctx.save();
  ctx.shadowColor = "rgba(11, 42, 74, 0.28)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(card.x, card.y, card.w, card.h);
  ctx.restore();
}

export function drawTimeChip(ctx, rect, text) {
  if (!text) return;
  ctx.save();
  ctx.font = '700 28px "Nunito Sans", sans-serif';
  const width = Math.min(rect.w - 24, ctx.measureText(text).width + 20);
  const height = 44;
  const box = { x: rect.x + 16, y: rect.y + rect.h - 16 - height, w: width, h: height };
  roundPath(ctx, box, 8);
  ctx.fillStyle = "rgba(11, 42, 74, 0.72)";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, box.x + 10, box.y + height / 2);
  ctx.restore();
}

function drawStub(ctx, x, y, color, weekday, dateLabel) {
  roundPath(ctx, { x, y, w: 190, h: 120 }, 22);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, 190, 120);
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.font = '900 54px "Nunito Sans", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(weekday || "", x + 95, y + 66);
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.font = '700 28px "Nunito Sans", sans-serif';
  ctx.fillText(dateLabel || "", x + 95, y + 101);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 16]);
  ctx.beginPath();
  ctx.moveTo(x + 190, y + 16);
  ctx.lineTo(x + 190, y + 104);
  ctx.stroke();
  ctx.restore();
}

export function drawDateChip(ctx, plan) {
  if (!plan) return;
  const x = 40 + (plan.dx || 0);
  const y = 110;
  ctx.save();
  ctx.globalAlpha *= plan.opacity == null ? 1 : plan.opacity;
  if (plan.mode === "none") {
    ctx.translate(40, 110);
    ctx.scale(0.58, 0.58);
    drawStub(ctx, 0, 0, plan.color, plan.weekday, plan.dateLabel);
    ctx.restore();
    return;
  }
  ctx.font = '900 76px "Nunito Sans", sans-serif';
  const time = plan.time || "––:––";
  const timeWidth = ctx.measureText(time).width;
  ctx.font = '700 30px "Nunito Sans", sans-serif';
  const uhrWidth = ctx.measureText("UHR").width;
  const width = 190 + 34 + timeWidth + 12 + uhrWidth + 30;
  ctx.shadowColor = "rgba(11, 42, 74, 0.314)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 10;
  roundPath(ctx, { x, y, w: width, h: 120 }, 22);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.shadowColor = "transparent";
  drawStub(ctx, x, y, plan.color, plan.weekday, plan.dateLabel);
  ctx.beginPath();
  roundPath(ctx, { x, y, w: width, h: 120 }, 22);
  ctx.strokeStyle = plan.color;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = NAVY;
  ctx.font = '900 76px "Nunito Sans", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const timeX = x + 190 + 34;
  ctx.fillText(time, timeX, y + 82);
  ctx.fillStyle = "#5B6B7A";
  ctx.font = '700 30px "Nunito Sans", sans-serif';
  ctx.fillText("UHR", timeX + timeWidth + 12, y + 82);
  ctx.restore();
}

export async function paintScene(stage, ctx, entry, local) {
  const scene = entry.scene;
  ctx.save();
  ctx.fillStyle = stage.background;
  ctx.fillRect(0, 0, stage.width, stage.height);
  for (const layer of scene.layers || []) {
    const anim = sampleAnim(layer.anim, local);
    const rect = layer.rect || null;
    ctx.save();
    ctx.globalAlpha *= anim.opacity;
    const cx = rect ? rect.x + rect.w / 2 : stage.width / 2;
    const cy = rect ? rect.y + rect.h / 2 : stage.height / 2;
    ctx.translate(cx + anim.dx, cy + anim.dy);
    ctx.scale(anim.scale || 1, anim.scale || 1);
    ctx.translate(-cx, -cy);
    try {
      if (layer.type === "color") {
        ctx.fillStyle = layer.color;
        ctx.fillRect(0, 0, stage.width, stage.height);
      } else if (layer.type === "clip") {
        await stage.paintClip(ctx, layer, local);
      } else if (layer.type === "image") {
        stage.paintImage(ctx, layer);
      } else if (layer.type === "photo") {
        await stage.paintPhoto(ctx, layer, local, entry.duration);
      }
    } catch (error) {
      console.warn("Rezept-Ebene", layer.type, error);
    }
    ctx.restore();
  }
  const plan = stage.chipFor(scene, local);
  drawDateChip(ctx, plan);
  ctx.restore();
  return plan;
}

export function paintPhotoLayer(ctx, bitmap, layer, local, duration, placeName, timeText) {
  const rect = layer.rect;
  ctx.save();
  if (layer.rotation_deg) {
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((layer.rotation_deg * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  if (layer.frame === "polaroid") drawPolaroid(ctx, rect);
  if (bitmap) {
    drawImageCover(ctx, bitmap, bitmap.width, bitmap.height, rect, sampleView(layer.kenburns, local, duration), layer.radius || 0);
  } else {
    ctx.save();
    if (layer.radius) {
      roundPath(ctx, rect, layer.radius);
      ctx.clip();
    }
    drawPlaceholder(ctx, rect, placeName);
    ctx.restore();
  }
  if (timeText) drawTimeChip(ctx, rect, timeText);
  ctx.restore();
}

export async function loadChipFonts() {
  if (!document.fonts?.load) return;
  await Promise.all(
    ['900 76px "Nunito Sans"', '700 30px "Nunito Sans"', '900 54px "Nunito Sans"', '700 28px "Nunito Sans"'].map((font) =>
      document.fonts.load(font).catch(() => null)
    )
  );
}
