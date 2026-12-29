// Entry animations that replay, as the app's Aftershow cards do each time a card becomes the current
// one (its animVersion): reset() puts every tracked element in its starting state (the app's even
// animVersion), play() runs the animations from there, final() shows the end state. Element
// animations use the Web Animations API; canvas drawings and counters are functions of the progress.
import { reducedMotion } from "./effects.js";

// Compose's FastOutSlowInEasing, the default easing of tween().
export const FAST_OUT_SLOW_IN = [0.4, 0, 0.2, 1];
export const CSS_FAST_OUT_SLOW_IN = "cubic-bezier(.4,0,.2,1)";

// Compose's spring constants (Spring.DampingRatio*, Spring.Stiffness*).
export const SPRING = {
  mediumBouncy: { damping: 0.5, stiffness: 1500 },     // DampingRatioMediumBouncy, StiffnessMedium
  lowBouncy: { damping: 0.75, stiffness: 400 },        // DampingRatioLowBouncy, StiffnessMediumLow
};

// Progress 0 → 1 of a spring released from rest (mass 1), sampled into keyframes.
// style(x) gives the keyframe for progress x (which overshoots past 1 on bouncy springs).
export function springKeyframes(style, { damping, stiffness }) {
  const w = Math.sqrt(stiffness);
  const wd = w * Math.sqrt(1 - damping * damping);
  const k = damping * w / wd;
  const duration = Math.log((1 + k) / 0.002) / (damping * w) * 1000;
  const n = Math.ceil(duration / 16);
  const keyframes = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n * duration / 1000;
    const x = i === n ? 1 : 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + k * Math.sin(wd * t));
    keyframes.push({ ...style(x), offset: i / n });
  }
  return { keyframes, duration: Math.round(duration) };
}

// A critically damped spring released from rest (Compose's default dampingRatio 1, e.g.
// spring(stiffness = StiffnessLow)) as a CSS linear() easing, with its duration in ms.
export function criticalSpring(stiffness) {
  const w = Math.sqrt(stiffness);
  const at = t => 1 - (1 + w * t) * Math.exp(-w * t);
  let duration = 0;
  while (at(duration) < 0.998) duration += 0.001;
  const n = Math.ceil(duration * 1000 / 16);
  const points = Array.from({ length: n + 1 }, (_, i) => (i === n ? 1 : at(i / n * duration)).toFixed(4));
  return { easing: `linear(${points.join(",")})`, duration: Math.round(duration * 1000) };
}

// The cubic-bezier(x1, y1, x2, y2) easing as a function of time 0..1.
export function cubicBezier([x1, y1, x2, y2]) {
  const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 30; i++) {
      t = (lo + hi) / 2;
      if (at(x1, x2, t) < x) lo = t; else hi = t;
    }
    return at(y1, y2, t);
  };
}
const fastOutSlowIn = cubicBezier(FAST_OUT_SLOW_IN);
export const LINEAR = x => x;

export class Anims {
  items = [];
  running = [];
  raf = 0;

  // Element animation: Web Animations keyframes and timing (duration, delay, easing).
  add(el, keyframes, timing) {
    this.items.push({ el, keyframes, timing });
  }

  // fn(progress) with the eased progress; timing {duration, delay = 0, easing = fastOutSlowIn}.
  addFn(fn, timing) {
    this.items.push({ fn, timing: { delay: 0, easing: fastOutSlowIn, ...timing } });
  }

  stop() {
    this.running.forEach(a => a.cancel());
    this.running = [];
    cancelAnimationFrame(this.raf);
  }

  reset() {
    this.stop();
    for (const it of this.items) {
      if (it.fn) { it.fn(0); continue; }
      const a = it.el.animate(it.keyframes, { ...it.timing, fill: "both" });
      a.pause();
      a.currentTime = 0;
      this.running.push(a);
    }
  }

  final() {
    this.stop();
    for (const it of this.items) if (it.fn) it.fn(1);
  }

  play() {
    if (reducedMotion()) return this.final();
    this.stop();
    const fns = this.items.filter(it => it.fn);
    for (const it of this.items) {
      if (!it.fn) this.running.push(it.el.animate(it.keyframes, { ...it.timing, fill: "backwards" }));
    }
    fns.forEach(it => it.fn(0));
    if (!fns.length) return;
    const start = performance.now();
    const frame = now => {
      let busy = false;
      for (const { fn, timing } of fns) {
        const p = Math.min(1, Math.max(0, (now - start - timing.delay) / timing.duration));
        fn(timing.easing(p));
        if (p < 1) busy = true;
      }
      if (busy) this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }
}
