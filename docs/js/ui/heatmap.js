// The Aftershow's heat map of Europe on a canvas (PointsHeatMap.kt): land, the heat drawn faint over
// the sea and full over land, the coastline, then the Australia window over whatever lies beneath it.
// Drawn in device pixels, so the coastline is one pixel wide like the app's.
import { MAP_WIDTH, MAP_HEIGHT, INSET_RECT, LAND_PATH, INSET_LAND_PATH } from "../mapdata.js";
import { GRID_W, GRID_H, CELL } from "../heatfield.js";
import { hex, withAlpha, rgba, lerpColor } from "./color.js";

const SEA = "#12102A";
const LAND = "#211B3D";
const COASTLINE = rgba(withAlpha(hex("#B8B0D8"), 0.22));
const INSET_FRAME = rgba(withAlpha(hex("#B8B0D8"), 0.40));
// Heat over the sea is drawn fainter than over land, but not hidden, so coastal and island entrants
// (Israel, Malta, Cyprus) keep their glow.
const SEA_HEAT_ALPHA = 0.45;

// App glow palette, cold → hot. Stops are spread evenly through the middle so mid-table countries
// don't all come out the same purple.
export const HEAT_RAMP_STOPS = [
  [0.00, "#28205A"], [0.15, "#6366F1"], [0.32, "#A855F7"], [0.50, "#EC4899"],
  [0.70, "#F97316"], [0.88, "#FFD700"], [1.00, "#FFF7D6"],
];

function rampColor(t) {
  const c = Math.min(1, Math.max(0, t));
  for (let i = 1; i < HEAT_RAMP_STOPS.length; i++) {
    const [t1, c1] = HEAT_RAMP_STOPS[i];
    if (c <= t1) {
      const [t0, c0] = HEAT_RAMP_STOPS[i - 1];
      return lerpColor(hex(c0), hex(c1), (c - t0) / (t1 - t0));
    }
  }
  return hex(HEAT_RAMP_STOPS.at(-1)[1]);
}

// Heat value (0..255) → RGBA; low values fade out so cold areas show the land beneath.
const LUT = Array.from({ length: 256 }, (_, i) => {
  const t = i / 255;
  const [r, g, b] = rampColor(t);
  return [r, g, b, Math.min(1, t ** 0.8 * 1.15) * 255].map(Math.round);
});

let paths = null;
const getPaths = () => paths ??= {
  land: new Path2D(LAND_PATH),
  inset: new Path2D(INSET_LAND_PATH),
  frame: (() => {
    const p = new Path2D();
    const [l, t, r, b] = INSET_RECT;
    p.roundRect(l, t, r - l, b - t, 8);
    return p;
  })(),
};
// Everything but the path, for clipping to the sea (canvas has no difference clip).
const outside = path => {
  const p = new Path2D();
  p.rect(-200, -200, MAP_WIDTH + 400, MAP_HEIGHT + 400);
  p.addPath(path);
  return p;
};
let seaClips = null;

// One raster per field and quantised progress (the entry animation re-rasterises ~30 times, not
// every frame), as a GRID_W × GRID_H canvas scaled up when drawn.
const rasters = new WeakMap();
function raster(field, step) {
  let byStep = rasters.get(field);
  if (!byStep) rasters.set(field, byStep = new Map());
  let c = byStep.get(step);
  if (!c) {
    c = document.createElement("canvas");
    c.width = GRID_W;
    c.height = GRID_H;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(GRID_W, GRID_H);
    for (let i = 0; i < field.length; i++) {
      const lut = LUT[Math.min(255, Math.max(0, Math.trunc(field[i] * step * 255)))];
      img.data.set(lut, i * 4);
    }
    ctx.putImageData(img, 0, 0);
    byStep.set(step, c);
  }
  return c;
}

/**
 * Draws the map into `canvas` (sized from its CSS width). layers: [{field, alpha}] blended on top of
 * each other (the room ↔ official crossfade); field null = nothing. progress 0 → 1 scales the heat
 * for the entry animation. dpr: canvas pixels per CSS pixel (the share images draw at their own).
 */
export function drawHeatMap(canvas, layers, progress, dpr = devicePixelRatio || 1) {
  const w = Math.round(canvas.clientWidth * dpr);
  if (!w) return;
  const h = Math.round(w * MAP_HEIGHT / MAP_WIDTH);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d");
  const { land, inset, frame } = getPaths();
  seaClips ??= { land: outside(land), inset: outside(inset) };
  const step = Math.round(Math.min(1, Math.max(0, progress)) * 30) / 30;
  const images = layers.map(l => l.field && l.alpha > 0 ? { img: raster(l.field, step), alpha: l.alpha } : null).filter(Boolean);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = SEA;
  ctx.fillRect(0, 0, w, h);
  const k = w / MAP_WIDTH;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  const drawHeat = alphaScale => {
    for (const { img, alpha } of images) {
      ctx.globalAlpha = alphaScale * alpha;
      ctx.drawImage(img, 0, 0, GRID_W * CELL, GRID_H * CELL);
    }
    ctx.globalAlpha = 1;
  };
  const drawLandWithHeat = (path, seaClip) => {
    ctx.fillStyle = LAND;
    ctx.fill(path, "evenodd");
    ctx.save();
    ctx.clip(seaClip, "evenodd");
    drawHeat(SEA_HEAT_ALPHA);
    ctx.restore();
    ctx.save();
    ctx.clip(path, "evenodd");
    drawHeat(1);
    ctx.restore();
    ctx.strokeStyle = COASTLINE;
    ctx.lineWidth = 1 / k;
    ctx.stroke(path);
  };

  drawLandWithHeat(land, seaClips.land);
  // Australia window, drawn over whatever of Europe lies beneath it.
  ctx.save();
  ctx.clip(frame);
  ctx.fillStyle = SEA;
  ctx.fill(frame);
  drawLandWithHeat(inset, seaClips.inset);
  ctx.restore();
  ctx.strokeStyle = INSET_FRAME;
  ctx.lineWidth = 1.5 / k;
  ctx.stroke(frame);
}

// The legend's ramp: the coldest stop faded, as in HeatLegend.
export const heatLegendGradient = () => `linear-gradient(90deg,${HEAT_RAMP_STOPS.map(([t, c]) =>
  `${t < 0.05 ? rgba(withAlpha(hex(c), 0.35)) : c} ${t * 100}%`).join(",")})`;
