// Decorative animations: confetti on a 12 (ConfettiOverlay.kt), the drifting sparkle on the Profile
// banner (SparkleOverlay.kt) and the number that flies from the picker chip to your cell
// (FlyingVoteOverlay in PointsScreen.kt). Sizes are in device pixels, like the app's Canvas
// drawing, so they look the same on the same phone.
import { cubicBezier } from "./anim.js";

// Small seeded generator (mulberry32): each confetti piece gets the same shape every time, as the
// app's Random(seed) does.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A full-screen canvas at device resolution, above everything and click-through.
function overlayCanvas(cls) {
  const canvas = document.createElement("canvas");
  canvas.className = `fx-canvas ${cls}`;
  document.body.append(canvas);
  return canvas;
}

function fitCanvas(canvas) {
  const dpr = devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return { w, h };
}

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// ── Confetti ─────────────────────────────────────────────────────────────────

const CONFETTI_COLORS = ["#E91E63", "#9C27B0", "#3F51B5", "#03A9F4", "#4CAF50", "#FFEB3B", "#FF5722", "#FF9800"];
const CONFETTI = Array.from({ length: 45 }, (_, i) => {
  const r = rng(i + 1);
  const width = 13 + r() * 15;
  return {
    startX: r(), startY: -(r() * 0.5), speedY: 0.5 + r() * 0.6, speedX: (r() - 0.5) * 0.2,
    rotation: r() * 360, rotationSpeed: (r() - 0.5) * 720, width, height: width * 0.4,
    color: CONFETTI_COLORS[Math.floor(r() * CONFETTI_COLORS.length)],
  };
});
const CONFETTI_MS = 1600;

let confettiCanvas = null;
export function confetti() {
  if (reducedMotion()) return;
  confettiCanvas?.remove();
  const canvas = confettiCanvas = overlayCanvas("confetti");
  const ctx = canvas.getContext("2d");
  const start = performance.now();
  const frame = now => {
    if (canvas !== confettiCanvas) return;
    const p = Math.min(1, (now - start) / CONFETTI_MS);
    const { w, h } = fitCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = p > 0.75 ? Math.max(0, (1 - p) / 0.25) : 1;
    for (const c of CONFETTI) {
      ctx.save();
      ctx.translate((c.startX + c.speedX * p) * w, (c.startY + c.speedY * p) * h);
      ctx.rotate((c.rotation + c.rotationSpeed * p) * Math.PI / 180);
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.width / 2, -c.height / 2, c.width, c.height);
      ctx.restore();
    }
    if (p < 1) requestAnimationFrame(frame);
    else { canvas.remove(); confettiCanvas = null; }
  };
  requestAnimationFrame(frame);
}

// ── Flying vote ──────────────────────────────────────────────────────────────

// The given points fly from one screen point to another (centres, in CSS pixels) in 600 ms,
// shrinking from 1.4× and fading out over the last 30 %.
export function flyingVote(points, from, to) {
  if (reducedMotion()) return;
  const el = document.createElement("div");
  el.className = "flying-vote";
  el.textContent = String(points);
  document.body.append(el);
  const at = (x, y, s) => `translate(${x}px,${y}px) translate(-50%,-50%) scale(${s})`;
  el.animate([
    { transform: at(from.x, from.y, 1.4), opacity: 1 },
    { transform: at(from.x + (to.x - from.x) * 0.7, from.y + (to.y - from.y) * 0.7, 1.12), opacity: 1, offset: 0.7 },
    { transform: at(to.x, to.y, 1), opacity: 0 },
  ], { duration: 600, easing: "cubic-bezier(.4,0,.2,1)" }).finished.then(() => el.remove(), () => el.remove());
}

// ── Sparkle ──────────────────────────────────────────────────────────────────

const SPARKLE_COLORS = ["#FFD700", "#FFFFFF", "#EC4899", "#A855F7"];
const FADE_MS = 1400;
// Made on first use: anim.js imports this module, so its exports aren't ready while this one loads.
let fosiFn = null;
const fosi = x => (fosiFn ??= cubicBezier([0.4, 0, 0.2, 1]))(x);
const between = (a, b) => a + Math.random() * (b - a);

// Ten soft dots drift over the element, fade in and out at random places and now and then flash
// rays. Returns the function that stops it.
export function sparkle(host) {
  if (reducedMotion()) return () => {};
  const canvas = document.createElement("canvas");
  canvas.className = "fx-sparkle";
  host.append(canvas);
  const ctx = canvas.getContext("2d");
  const r = rng(42);
  const now0 = performance.now();
  const particles = Array.from({ length: 10 }, () => {
    const p = {
      phaseX: r() * 2 * Math.PI, phaseY: r() * 2 * Math.PI,
      ampX: r() * 0.025 + 0.01, ampY: r() * 0.025 + 0.01,
      radius: r() * 4 + 2, color: SPARKLE_COLORS[Math.floor(r() * SPARKLE_COLORS.length)],
      steps: [], anchor: { x: 0, y: 0 },
    };
    // Start at a random point of the cycle so the field is alive at once (as the app does).
    const startAlpha = [0, Math.random(), 1, 1 - Math.random()][Math.floor(Math.random() * 4)];
    p.anchor = { x: between(0.1, 0.9), y: between(0.1, 0.9) };
    let t = now0;
    if (startAlpha > 0) {
      const visible = startAlpha === 1 ? between(500, 4000) : 0;
      p.steps.push({ from: startAlpha, to: startAlpha, start: t, end: t + visible });
      t += visible;
      p.steps.push({ from: startAlpha, to: 0, start: t, end: t + FADE_MS * startAlpha });
      t += FADE_MS * startAlpha + between(300, 1500);
    }
    p.next = t;
    return p;
  });

  // Queues one fade-in → visible (with a flash) → fade-out → pause cycle at a new place.
  const cycle = (p, t) => {
    const anchor = { x: between(0.1, 0.9), y: between(0.1, 0.9) };
    const visible = between(2000, 5000);
    const flashAt = between(400, Math.max(401, visible - 600));
    p.steps = [
      { from: 0, to: 1, start: t, end: t + FADE_MS, anchor },
      { from: 1, to: 1, start: t + FADE_MS, end: t + FADE_MS + visible, flash: t + FADE_MS + flashAt },
      { from: 1, to: 0, start: t + FADE_MS + visible, end: t + 2 * FADE_MS + visible },
    ];
    p.next = t + 2 * FADE_MS + visible + between(300, 1500);
  };

  let running = true;
  const frame = now => {
    if (!running) return;
    const { w, h } = fitCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const time = ((now - now0) % 12000) / 12000 * 2 * Math.PI;
    for (const p of particles) {
      if (now >= p.next) cycle(p, p.next < now - 10000 ? now : p.next);   // after a hidden tab, start afresh
      let base = 0;
      let flash = 0;
      for (const s of p.steps) {
        if (s.anchor && now >= s.start) p.anchor = s.anchor;
        // tween()'s default FastOutSlowIn for the fades and the flash.
        if (now >= s.start && now < s.end) base = s.from + (s.to - s.from) * fosi((now - s.start) / (s.end - s.start));
        if (s.flash != null && now >= s.flash) {
          const d = now - s.flash;
          flash = d < 120 ? fosi(d / 120) : d < 520 ? 1 - fosi((d - 120) / 400) : 0;
        }
      }
      if (base < 0.01 && flash < 0.01) continue;
      const cx = (p.anchor.x + Math.sin(time + p.phaseX) * p.ampX) * w;
      const cy = (p.anchor.y + Math.cos(time + p.phaseY) * p.ampY) * h;
      ctx.globalAlpha = base * 0.3 + flash * 0.4;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(cx, cy, p.radius, 0, 2 * Math.PI);
      ctx.fill();
      if (flash > 0.01) {
        const ray = p.radius * 5 * flash;
        const diag = ray * 0.55;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = flash;
        ctx.beginPath();
        ctx.moveTo(cx - ray, cy); ctx.lineTo(cx + ray, cy);
        ctx.moveTo(cx, cy - ray); ctx.lineTo(cx, cy + ray);
        ctx.stroke();
        ctx.globalAlpha = flash * 0.6;
        ctx.beginPath();
        ctx.moveTo(cx - diag, cy - diag); ctx.lineTo(cx + diag, cy + diag);
        ctx.moveTo(cx - diag, cy + diag); ctx.lineTo(cx + diag, cy - diag);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return () => { running = false; canvas.remove(); };
}
