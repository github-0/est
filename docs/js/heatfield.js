// The Aftershow map's heat field: point density over the map, normalised to 0..1 against the top-scoring
// country's own total (computeHeatField() in the app's ui/components/PointsHeatMap.kt). No DOM access,
// so the node tests can check it against the app's cell-by-cell formula.
import { MAP_WIDTH, MAP_HEIGHT, INSET_RECT, isInInset } from "./mapdata.js";
import { mapCentre } from "../i18n.js";

// Heat grid resolution in map units per cell.
export const CELL = 4;
export const GRID_W = Math.trunc(MAP_WIDTH / CELL);    // 250
export const GRID_H = Math.ceil(MAP_HEIGHT / CELL);    // 229

// Gaussian spread (σ) of one country's points, in map units (1 unit ≈ 3.8 km).
export const DEFAULT_HEAT_SPREAD = 55;
export const HEAT_SPREAD_MIN = 30;
export const HEAT_SPREAD_MAX = 110;

// The grid cells whose centres lie in the inset window: columns [x0, x1), rows [y0, y1).
const cellsIn = (n, inside) => {
  const hits = [...Array(n).keys()].filter(i => inside(i * CELL + CELL / 2));
  return [hits[0], hits.at(-1) + 1];
};
const [ix0, ix1] = cellsIn(GRID_W, x => isInInset(x, INSET_RECT[1]));
const [iy0, iy1] = cellsIn(GRID_H, y => isInInset(INSET_RECT[0], y));
export const INSET_CELLS = { x0: ix0, x1: ix1, y0: iy0, y1: iy1 };

// Spread in km, rounded to 10 km, for display.
export const heatSpreadKm = spread => Math.round(spread * 3.8 / 10) * 10;

// pointsByCountry: Map or [[country, points]]. Returns a Float32Array of GRID_W × GRID_H values
// (row by row), or null when no country on the map has points.
export function computeHeatField(pointsByCountry, spread = DEFAULT_HEAT_SPREAD) {
  const sources = [];
  for (const [country, pts] of pointsByCountry) {
    const c = mapCentre(country);
    if (c && pts > 0) sources.push({ x: c[0], y: c[1], points: pts });
  }
  if (sources.length === 0) return null;
  const top = sources.reduce((a, b) => (b.points > a.points ? b : a)).points;
  const inset = sources.filter(s => isInInset(s.x, s.y));
  const main = sources.filter(s => !isInInset(s.x, s.y));

  // Each country glows by its own points; where glows overlap the stronger one wins (a smooth max,
  // p = 4) instead of adding up. Summing would make clusters of small neighbouring countries (the
  // Balkans) look hotter than isolated high scorers.
  //
  // The glow is a Gaussian, exp(-(dx² + dy²) / 2σ²) = exp(-dx² / 2σ²) · exp(-dy² / 2σ²), so each source
  // gets one factor per grid column and one per row (≈ 480 exp() calls instead of 57,000; the app
  // computes it cell by cell). The fourth power is taken up front: v⁴ = (w·fx·fy)⁴ = w⁴·fx⁴·fy⁴.
  const twoS2 = 2 * spread * spread;
  const factors = s => {
    const w = s.points / top;
    const fx = new Float64Array(GRID_W);
    const fy = new Float64Array(GRID_H);
    for (let gx = 0; gx < GRID_W; gx++) { const dx = gx * CELL + CELL / 2 - s.x; fx[gx] = Math.exp(-4 * dx * dx / twoS2); }
    for (let gy = 0; gy < GRID_H; gy++) { const dy = gy * CELL + CELL / 2 - s.y; fy[gy] = w ** 4 * Math.exp(-4 * dy * dy / twoS2); }
    return { fx, fy };
  };
  // Sums the sources' v⁴ over columns [x0, x1) of row gy.
  const sum4 = new Float64Array(GRID_W * GRID_H);
  const add = ({ fx, fy }, gy, x0, x1) => {
    const row = gy * GRID_W;
    const f = fy[gy];
    for (let gx = x0; gx < x1; gx++) sum4[row + gx] += fx[gx] * f;
  };
  // Cells in the inset take only the inset's sources, the rest only the others.
  for (const f of main.map(factors)) {
    for (let gy = 0; gy < GRID_H; gy++) {
      if (gy >= INSET_CELLS.y0 && gy < INSET_CELLS.y1) {
        add(f, gy, 0, INSET_CELLS.x0);
        add(f, gy, INSET_CELLS.x1, GRID_W);
      } else {
        add(f, gy, 0, GRID_W);
      }
    }
  }
  for (const f of inset.map(factors)) {
    for (let gy = INSET_CELLS.y0; gy < INSET_CELLS.y1; gy++) add(f, gy, INSET_CELLS.x0, INSET_CELLS.x1);
  }
  const values = new Float32Array(GRID_W * GRID_H);
  for (let i = 0; i < values.length; i++) values[i] = Math.min(1, Math.sqrt(Math.sqrt(sum4[i])));
  return values;
}
