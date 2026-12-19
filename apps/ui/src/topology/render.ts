// Canvas drawing for the specimen field: membranes scatter light at their rims, nuclei carry the language stain.
import type { Live, Shown } from "./anim";
import type { Nucleus } from "./layout";
import { along, PARTICLE_LIFE_MS, TINT, type Particle } from "./particles";

export const STAIN_HEX: Record<string, string> = { python: "#58c4ff", java: "#ff6fa3", jvm: "#ff6fa3", node: "#b9f26b", nodejs: "#b9f26b", javascript: "#b9f26b" };
export const stainHex = (lang?: string) => STAIN_HEX[(lang || "").toLowerCase()] || "#cfe3ee";
const LIGHT = "207,227,238";
const FACE = 'Bahnschrift, "DIN Alternate", "Barlow", "Roboto Condensed", system-ui, sans-serif';

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const seedOf = (id: string) => { let h = 7; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 997; return h; };

// A living outline: a circle with two slow ripples, phase-shifted per cell so neighbours never move in step.
function membranePath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, id: string, now: number, still: boolean) {
  const s = seedOf(id);
  ctx.beginPath();
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const k = still ? 1 : 1 + 0.018 * Math.sin(3 * a + now * 0.0011 + s) + 0.011 * Math.sin(5 * a - now * 0.0007 + s * 2);
    const px = x + r * k * Math.cos(a), py = y + r * k * Math.sin(a);
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath();
}

function drawMembrane(ctx: CanvasRenderingContext2D, c: Shown, now: number, still: boolean, lit: boolean) {
  const tint = c.kind === "replica" ? stainHex(c.nuclei[0]?.language) : "#cfe3ee";
  ctx.save();
  ctx.globalAlpha = c.alpha;
  membranePath(ctx, c.x, c.y, c.r, c.id, now, still);
  // Dark-field: the body is nearly black, the light gathers toward the rim.
  const g = ctx.createRadialGradient(c.x - c.r * 0.25, c.y - c.r * 0.3, c.r * 0.1, c.x, c.y, c.r);
  g.addColorStop(0, rgba(tint, 0.05));
  g.addColorStop(0.78, rgba(tint, 0.035));
  g.addColorStop(1, rgba(tint, lit ? 0.2 : 0.13));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowColor = rgba(tint, 0.55);
  ctx.shadowBlur = lit ? 26 : 16;
  ctx.lineWidth = c.kind === "worker" ? 1.6 : 1.2;
  ctx.strokeStyle = rgba(tint, lit ? 0.75 : 0.45);
  ctx.stroke();
  ctx.restore();
}

export function drawNucleus(ctx: CanvasRenderingContext2D, n: Nucleus, alpha: number, scale = 1, label = true) {
  const hex = stainHex(n.language);
  const r = (n.module === "checkout" ? 13 : 11 + n.heat * 7) * scale;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = rgba(hex, 0.9);
  ctx.shadowBlur = 10 + n.heat * 26;
  const g = ctx.createRadialGradient(n.x - r * 0.35, n.y - r * 0.35, r * 0.1, n.x, n.y, r);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(0.3, hex);
  g.addColorStop(1, rgba(hex, 0.25 + n.heat * 0.4));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
  ctx.fill();
  if (label) {
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(${LIGHT},${0.85 * alpha})`;
    ctx.font = `500 12px ${FACE}`;
    ctx.textAlign = "center";
    ctx.fillText(n.module, n.x, n.y + r + 14);
  }
  ctx.restore();
}

// Mitosis pinches a bridge closed as the daughter moves out; fusion opens one as it is absorbed.
function drawBridge(ctx: CanvasRenderingContext2D, t: Live) {
  if (!t.a || !t.b || t.kind === "spawn" || t.kind === "die") return;
  const p = Math.min(1, t.progress);
  const w = (t.kind === "mitosis" ? 1 - p : p) * Math.min(t.a.r, t.b.r) * 0.9;
  if (w < 0.5) return;
  const hex = stainHex(t.b.kind === "replica" ? t.b.nuclei[0]?.language : t.a.nuclei[0]?.language);
  const dx = t.b.x - t.a.x, dy = t.b.y - t.a.y, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const pinch = 0.35 + 0.65 * (t.kind === "mitosis" ? 1 - p : p);
  const mx = (t.a.x + t.b.x) / 2, my = (t.a.y + t.b.y) / 2;
  ctx.save();
  ctx.globalAlpha = 0.85 * Math.sin(Math.PI * Math.min(1, p * 1.1 + 0.05));
  ctx.beginPath();
  ctx.moveTo(t.a.x + nx * w, t.a.y + ny * w);
  ctx.quadraticCurveTo(mx + nx * w * pinch, my + ny * w * pinch, t.b.x + nx * w, t.b.y + ny * w);
  ctx.lineTo(t.b.x - nx * w, t.b.y - ny * w);
  ctx.quadraticCurveTo(mx - nx * w * pinch, my - ny * w * pinch, t.a.x - nx * w, t.a.y - ny * w);
  ctx.closePath();
  ctx.fillStyle = rgba(hex, 0.08);
  ctx.fill();
  ctx.shadowColor = rgba(hex, 0.6);
  ctx.shadowBlur = 18;
  ctx.strokeStyle = rgba(hex, 0.55);
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, ps: Particle[], now: number) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const p of ps) {
    const t = (now - p.born) / PARTICLE_LIFE_MS;
    if (t < 0 || t > 1) continue;
    const { x, y } = along(p, t);
    ctx.globalAlpha = Math.sin(Math.PI * t) * 0.9;
    ctx.fillStyle = TINT[p.tint];
    ctx.beginPath();
    ctx.arc(x, y, p.tint === "red" ? 2.4 : 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawLabel(ctx: CanvasRenderingContext2D, c: Shown) {
  ctx.save();
  ctx.globalAlpha = c.alpha * 0.8;
  ctx.fillStyle = `rgba(${LIGHT},0.55)`;
  ctx.font = `400 11px ${FACE}`;
  ctx.textAlign = "center";
  const text = c.kind === "worker" ? `worker · pid ${c.id}` : `:${c.port ?? "?"}`;
  ctx.fillText(text, c.x, c.y - c.r - 8);
  ctx.restore();
}

export type Scene = {
  cells: Shown[]; transitions: Live[]; particles: Particle[];
  hoverId?: string; drag?: { nucleus: Nucleus; x: number; y: number; ox: number; oy: number; valid: boolean };
  still: boolean;
};

export function drawScene(ctx: CanvasRenderingContext2D, s: Scene, now: number) {
  for (const t of s.transitions) drawBridge(ctx, t);
  for (const c of s.cells) drawMembrane(ctx, c, now, s.still, c.id === s.hoverId);
  drawParticles(ctx, s.particles, now);
  for (const c of s.cells) {
    drawLabel(ctx, c);
    for (const n of c.nuclei) {
      const dragged = s.drag && s.drag.nucleus.module === n.module && Math.abs(s.drag.ox - n.x) < 0.5 && Math.abs(s.drag.oy - n.y) < 0.5;
      drawNucleus(ctx, n, c.alpha * (dragged ? 0.25 : 1));
    }
  }
  if (s.drag) {
    const { nucleus, x, y, ox, oy, valid } = s.drag;
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = valid ? rgba(stainHex(nucleus.language), 0.7) : `rgba(${LIGHT},0.3)`;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.restore();
    drawNucleus(ctx, { ...nucleus, x, y }, 1, 1.15);
  }
}
