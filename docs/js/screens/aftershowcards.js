// The Aftershow's cards (AfterShowScreen.kt), in the pager's order with their accent colours (the
// app's AftershowCard enum). build(el, data, ctx) fills el with the card for the numbers in `data`
// (aftershowstats.js) in its end state and returns { anims, redraw? }: anims replays the card's entry
// animation (see ui/anim.js), redraw() repaints its canvases (resize, new heat fields).
//
// ctx: { s: strings, lang, ui: state kept while the screen is open (map toggle, sort column),
// heat: { room, official } fields, onSpread(spread), info(title, body) }. For the share image
// (aftershowshare.js) also { export: true, scale }: no info buttons, both maps side by side, and the
// canvases drawn at `scale` device pixels per CSS pixel.
// Usernames and other text only ever reach the page through esc().
import { esc, $, $$ } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { Anims, SPRING, springKeyframes, cubicBezier, FAST_OUT_SLOW_IN, CSS_FAST_OUT_SLOW_IN, LINEAR } from "../ui/anim.js";
import { hex, withAlpha, rgba, lerpColor } from "../ui/color.js";
import { drawHeatMap, heatLegendGradient } from "../ui/heatmap.js";
import { HEAT_SPREAD_MIN, HEAT_SPREAD_MAX, heatSpreadKm } from "../heatfield.js";

export const GLOW = {
  purple: "#A855F7", pink: "#EC4899", gold: "#FFD700", silver: "#B8C0CC", teal: "#06B6D4", orange: "#F97316",
  green: "#4ADE80", yellow: "#FDE047", indigo: "#6366F1", rose: "#F43F5E", sky: "#38BDF8",
};
const ON_SURFACE_VAR = "#B8B0D8";
const a = (color, alpha) => rgba(withAlpha(hex(color), alpha));
const fastOutSlowIn = cubicBezier(FAST_OUT_SLOW_IN);

const flagOf = (data, order) => {
  const p = data.orderToParticipant.get(order);
  return p ? countryFlag(p.country) : "🏳️";
};
const countryName = (data, order, ctx) => {
  const p = data.orderToParticipant.get(order);
  return p ? translateCountry(ctx.lang, p.country) : ctx.s.aftershowCountryFallback(order);
};

// InfographicSection: the card shell with its accent bar and title (or coloured title segments).
function shell(el, ctx, { title, segments, accent, info }, body) {
  const parts = segments ?? [[title, accent]];
  el.innerHTML = `
    <section class="as-card" style="--accent:${accent};--accent-border:${a(accent, 0.18)}">
      <div class="as-title"><i class="as-bar"></i>${parts.map(([text, color]) =>
        `<span style="color:${color}">${esc(text)}</span>`).join("")}${info && !ctx.export ? `<button class="as-info" type="button" aria-label="?">?</button>` : ""}</div>
      ${body}
    </section>`;
  if (info && !ctx.export) $(".as-info", el).addEventListener("click", () => ctx.info(...info));
  return $(".as-card", el);
}
const message = text => `<p class="as-msg">${esc(text)}</p>`;

// A bar's fill growing from 0 to its fraction (OverlapBar, CompatibilityRow). The width animates,
// as in the app, so the rounded ends keep their shape.
const growBar = (anims, fill, delay = 0, duration = 600) =>
  anims.add(fill, [{ width: "0%" }, { width: fill.style.width }], { duration, delay, easing: CSS_FAST_OUT_SLOW_IN });
const fadeIn = (anims, el, to, duration, delay) =>
  anims.add(el, [{ opacity: 0 }, { opacity: to }], { duration, delay, easing: CSS_FAST_OUT_SLOW_IN });
const spring = (anims, el, style, params, delay) => {
  const { keyframes, duration } = springKeyframes(style, params);
  anims.add(el, keyframes, { duration, delay, easing: "linear" });
};

// Device-pixel canvas sized to its CSS box; returns the 2D context scaled to CSS pixels, or null.
function fitCanvas(canvas, dpr = devicePixelRatio || 1) {
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (!w || !h) return null;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

// ── Where the points landed ──────────────────────────────────────────────────

function buildMap(el, data, ctx) {
  if (ctx.export) return buildMapSideBySide(el, data, ctx);
  const { s, ui } = ctx;
  const anims = new Anims();
  const hasRoom = data.hasVotes;
  // remember(hasRoom) { !hasRoom }: the room's map first when there are votes.
  if (ui.mapHasRoom !== hasRoom) { ui.mapHasRoom = hasRoom; ui.showEurope = !hasRoom; }
  const option = (key, label, color, enabled) => `
    <button class="map-opt" type="button" data-map="${key}" style="--c:${color};--c-bg:${a(color, 0.16)};--c-border:${a(color, 0.48)}"
      ${enabled ? "" : "disabled"}>${esc(label)}</button>`;
  const card = shell(el, ctx, { title: s.aftershowPointsMap, accent: GLOW.indigo }, `
    <div class="map-toggle">${option("room", s.aftershowMapYourGroup, GLOW.pink, hasRoom)}${option("official", s.aftershowMapOfficial, GLOW.teal, true)}</div>
    <canvas class="heatmap"></canvas>
    <div class="heat-legend"><i style="background:${heatLegendGradient()}"></i><div><span>${esc(s.aftershowMapLessPoints)}</span><span>${esc(s.aftershowMapMorePoints)}</span></div></div>
    <div class="spread-row">
      <span class="spread-label">${esc(s.aftershowMapResolution)}</span>
      <div class="m3-slider" role="slider" tabindex="0" aria-label="${esc(s.aftershowMapResolution)}"
        aria-valuemin="${HEAT_SPREAD_MIN}" aria-valuemax="${HEAT_SPREAD_MAX}">
        <i class="sl-active"></i><i class="sl-inactive"></i><i class="sl-stop"></i><i class="sl-handle"></i>
      </div>
      <span class="spread-km"></span>
    </div>
    ${data.offMapFlags ? `<p class="as-offmap">${esc(s.aftershowMapNotShown(data.offMapFlags))}</p>` : ""}`);
  const canvas = $(".heatmap", card);
  let progress = 1;
  let mix = ui.showEurope ? 1 : 0;
  let mixRaf = 0;
  const redraw = () => drawHeatMap(canvas, [
    { field: ctx.heat.room, alpha: 1 - mix }, { field: ctx.heat.official, alpha: mix }], progress);
  anims.addFn(p => { progress = p; redraw(); }, { duration: 1000 });

  const setToggle = () => $$(".map-opt", card).forEach(b =>
    b.classList.toggle("selected", (b.dataset.map === "official") === ui.showEurope));
  setToggle();
  $$(".map-opt", card).forEach(b => b.addEventListener("click", () => {
    const europe = b.dataset.map === "official";
    if (europe === ui.showEurope) return;
    ui.showEurope = europe;
    setToggle();
    // animateFloatAsState(tween(450)) from wherever the mix is now.
    cancelAnimationFrame(mixRaf);
    const from = mix, to = europe ? 1 : 0, start = performance.now();
    const step = now => {
      const p = Math.min(1, (now - start) / 450);
      mix = from + (to - from) * fastOutSlowIn(p);
      redraw();
      if (p < 1) mixRaf = requestAnimationFrame(step);
    };
    mixRaf = requestAnimationFrame(step);
  }));

  // SpreadSlider: Material 3 slider, 30–110 map units, shown as ~km.
  const slider = $(".m3-slider", card);
  const km = $(".spread-km", card);
  const showSpread = v => {
    slider.style.setProperty("--f", (v - HEAT_SPREAD_MIN) / (HEAT_SPREAD_MAX - HEAT_SPREAD_MIN));
    slider.setAttribute("aria-valuenow", String(Math.round(v)));
    km.textContent = s.aftershowMapSpreadKm(heatSpreadKm(v));
  };
  showSpread(ui.spread);
  const fromPointer = e => {
    const r = slider.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left - 2) / (r.width - 4)));
    return HEAT_SPREAD_MIN + f * (HEAT_SPREAD_MAX - HEAT_SPREAD_MIN);
  };
  const setSpread = v => { ui.spread = v; showSpread(v); ctx.onSpread(v); };
  slider.addEventListener("pointerdown", e => {
    slider.setPointerCapture(e.pointerId);
    slider.classList.add("pressed");
    setSpread(fromPointer(e));
  });
  slider.addEventListener("pointermove", e => { if (slider.hasPointerCapture(e.pointerId)) setSpread(fromPointer(e)); });
  const release = () => slider.classList.remove("pressed");
  slider.addEventListener("pointerup", release);
  slider.addEventListener("pointercancel", release);
  slider.addEventListener("keydown", e => {
    const d = { ArrowLeft: -4, ArrowDown: -4, ArrowRight: 4, ArrowUp: 4 }[e.key];
    if (!d) return;
    e.preventDefault();
    setSpread(Math.min(HEAT_SPREAD_MAX, Math.max(HEAT_SPREAD_MIN, ui.spread + d)));
  });
  return { anims, redraw };
}

// The share image's map card (PointsMapCard with sideBySide): both maps at once, each coloured
// against its own peak; the official one alone when the room hasn't voted.
function buildMapSideBySide(el, data, ctx) {
  const { s } = ctx;
  const panel = (key, label, color) => `<div class="map-panel" data-map="${key}">
    <span class="map-panel-label" style="color:${color}">${esc(label.toUpperCase())}</span><canvas class="heatmap"></canvas></div>`;
  const card = shell(el, ctx, { title: s.aftershowPointsMap, accent: GLOW.indigo }, `
    <div class="map-panels">${data.hasVotes ? panel("room", s.aftershowMapYourGroup, GLOW.pink) : ""}${panel("official", s.aftershowMapOfficial, GLOW.teal)}</div>
    <div class="heat-legend"><i style="background:${heatLegendGradient()}"></i><div><span>${esc(s.aftershowMapLessPoints)}</span><span>${esc(s.aftershowMapMorePoints)}</span></div></div>
    ${data.offMapFlags ? `<p class="as-offmap">${esc(s.aftershowMapNotShown(data.offMapFlags))}</p>` : ""}`);
  const redraw = () => $$(".map-panel", card).forEach(p =>
    drawHeatMap($("canvas", p), [{ field: ctx.heat[p.dataset.map], alpha: 1 }], 1, ctx.scale));
  return { anims: new Anims(), redraw };
}

// ── Who guessed the winners ──────────────────────────────────────────────────

const GUESS_RANK_COLORS = [GLOW.gold, GLOW.purple, GLOW.pink, GLOW.indigo];
const MEDALS = ["🥇", "🥈", "🥉"];

function buildGuesses(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowGuessedWinners, accent: GLOW.purple };
  if (!data.hasVotes) return shell(el, ctx, head, message(s.aftershowNoVotes)), { anims };
  if (!data.guessScores.length) return shell(el, ctx, head, message(s.aftershowNoGuesses)), { anims };
  // An answer key: the official podium heads the three medal columns and each member's pick sits
  // under the medal they gave it.
  const picks = cell => `<div class="g-picks">${[1, 2, 3].map(r => `<div class="g-pick">${cell(r)}</div>`).join("")}</div>`;
  const header = `
    <div class="g-row g-head"><div class="g-lead"></div>
      ${picks(r => {
        const order = data.officialTop3ByRank.get(r);
        return `<span class="g-medal">${MEDALS[r - 1]}</span><span class="g-flag">${order != null ? flagOf(data, order) : "🏳️"}</span>`;
      })}
      <div class="g-score g-unit">${esc(s.aftershowGuessScoreUnit.toUpperCase())}</div></div>
    <hr class="as-div g-head-div">`;
  const scoredCount = data.guessScores.filter(g => g.score > 0).length;
  let scoredRank = 0, lastScore = null;
  const rows = data.guessScores.map((g, i) => {
    // Dense ranking: ties share a rank, e.g. 1, 2, 2, 3 (not 1, 2, 2, 4).
    let rank = null;
    if (g.score > 0) {
      if (g.score !== lastScore) { scoredRank++; lastScore = g.score; }
      rank = scoredRank;
    }
    const color = rank != null ? GUESS_RANK_COLORS[(rank - 1) % GUESS_RANK_COLORS.length] : a(ON_SURFACE_VAR, 0.35);
    const sep = i === scoredCount && scoredCount > 0 ? `<hr class="as-div faint g-split">` : "";
    return `${sep}<div class="g-row g-entry${rank == null ? " zero" : ""}" style="--c:${color};--c-bg:${a(rank != null ? color : ON_SURFACE_VAR, 0.14)};--c-border:${a(rank != null ? color : ON_SURFACE_VAR, 0.55)}">
      <div class="g-lead"><span class="g-badge">${rank ?? "–"}</span><span class="g-name">${esc(g.username)}</span></div>
      ${picks(r => {
        const order = g.picks.get(r);
        if (order == null) return `<span class="g-none">–</span>`;
        const result = data.officialTop3ByRank.get(r) === order ? "exact" : data.officialTop3Orders.has(order) ? "close" : "miss";
        return `<span class="g-cell ${result}">${flagOf(data, order)}</span>`;
      })}
      <div class="g-score"><span class="g-pill">${g.score}</span></div></div>`;
  }).join("");
  const card = shell(el, ctx, head, `${header}<div class="g-rows">${rows}</div>
    <p class="g-explain">${esc(s.aftershowGuessScoringExplainer)}</p>`);
  $$(".g-entry", card).forEach((row, i) => {
    const target = row.classList.contains("zero") ? 0.65 : 1;
    spring(anims, row, x => ({ transform: `translateY(${10 * (1 - x)}px)` }), SPRING.mediumBouncy, i * 70);
    fadeIn(anims, row, target, 220, i * 70);
  });
  return { anims };
}

// ── Most generous voters ─────────────────────────────────────────────────────

// Warm-to-cool ramp: the most generous voter glows gold, the stingiest fades to indigo.
const GENEROUS_COLORS = [GLOW.indigo, GLOW.purple, GLOW.pink, GLOW.orange, GLOW.gold].map(hex);
function generousColor(warmth) {
  const t = Math.min(1, Math.max(0, warmth)) * (GENEROUS_COLORS.length - 1);
  const i = Math.min(Math.trunc(t), GENEROUS_COLORS.length - 2);
  return lerpColor(GENEROUS_COLORS[i], GENEROUS_COLORS[i + 1], t - i);
}

function buildGenerous(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowMostGenerous, accent: GLOW.teal };
  if (!data.hasVotes) return shell(el, ctx, head, message(s.aftershowNoVotes)), { anims };
  const users = data.generousUsers;
  const maxPts = users[0]?.[1] ?? 1;
  // The bottom of the scale never sits above half the top total, so a small gap keeps the bars close.
  const minPts = Math.min(users.at(-1)?.[1] ?? 0, Math.trunc(maxPts / 2));
  const range = maxPts - minPts > 0 ? maxPts - minPts : 1;
  const last = users.length - 1;
  const card = shell(el, ctx, head, `<div class="gen-rows">${users.map(([user, pts], i) => {
    const c = generousColor(last > 0 ? 1 - i / last : 1);
    return `<div class="gen-bar" data-f="${(pts - minPts) / range}"
      style="--c:${rgba(c)};--c40:${rgba(withAlpha(c, 0.4))};--c12:${rgba(withAlpha(c, 0.12))};--c85:${rgba(withAlpha(c, 0.85))};--c08:${rgba(withAlpha(c, 0.08))}">
      <span class="gen-left"><span class="gen-rank">${i + 1}</span><span class="gen-name">${esc(user)}</span></span>
      <span class="gen-pts">${esc(s.aftershowPts(pts))}</span></div>`;
  }).join("")}</div>`);
  // The bar is the row itself, so the points sit at its end. Its width runs from the content width
  // (fraction 0) to the full width (fraction 1); every row reserves the widest name and points label.
  const bars = $$(".gen-bar", card);
  const names = $$(".gen-name", card), labels = $$(".gen-pts", card);
  const endWidth = b => `calc(var(--cw) + (100% - var(--cw)) * ${b.dataset.f})`;
  const measure = () => {
    [...names, ...labels].forEach(n => { n.style.minWidth = ""; });
    const nameW = Math.max(...names.map(n => n.getBoundingClientRect().width));
    const ptsW = Math.max(...labels.map(n => n.getBoundingClientRect().width));
    names.forEach(n => { n.style.minWidth = `${nameW}px`; });
    labels.forEach(n => { n.style.minWidth = `${ptsW}px`; });
    bars.forEach(b => {
      b.style.width = "max-content";
      const content = b.getBoundingClientRect().width;
      b.style.setProperty("--cw", `${content}px`);
      b.style.width = endWidth(b);
    });
  };
  measure();
  bars.forEach((b, i) => anims.add(b, [{ width: "var(--cw)" }, { width: endWidth(b) }],
    { duration: 350, delay: i * 30, easing: CSS_FAST_OUT_SLOW_IN }));
  return { anims, redraw: measure };
}

// ── Shared favourites ────────────────────────────────────────────────────────

function buildShared(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowSharedFeelings, accent: GLOW.pink };
  if (!data.hasVotes) return shell(el, ctx, head, message(s.aftershowNoVotes)), { anims };
  const pill = (stat, label, color) => `<div class="sf-pill" style="--c:${color};--c08:${a(color, 0.08)};--glow:${a(color, 0.6)}">
    <span class="sf-stat">${stat}</span><span class="sf-label">${label}</span></div>`;
  const bar = (fraction, label, color) => `<div class="ov-bar" style="--c:${color};--c12:${a(color, 0.12)};--c85:${a(color, 0.85)}">
    <span class="bar-track"><i class="bar-fill" style="width:${fraction * 100}%"></i></span><span class="ov-label">${label}</span></div>`;
  const card = shell(el, ctx, head, `
    <div class="sf-pills">${pill(`${data.groupOverlap10}/10`, "TOP 10", GLOW.purple)}${pill(`${data.groupOverlap5}/5`, "TOP 5", GLOW.pink)}</div>
    <p class="sf-note">${esc(s.aftershowGroupAgreement)}</p>
    ${data.userOverlaps.length ? `<hr class="as-div sf-div">${data.userOverlaps.map(u => `
      <div class="ov-row"><span class="ov-name">${esc(u.username)}</span>
        <div class="ov-bars">${bar(u.top10 / 10, `${u.top10}/10`, GLOW.purple)}${bar(u.top5 / 5, `${u.top5}/5`, GLOW.pink)}</div></div>`).join("")}` : ""}`);
  $$(".sf-pill", card).forEach((p, i) => {
    spring(anims, p, x => ({ transform: `scale(${0.6 + 0.4 * x})` }), SPRING.lowBouncy, i * 120);
    fadeIn(anims, p, 1, 250, i * 120);
  });
  $$(".bar-fill", card).forEach(f => growBar(anims, f));
  return { anims };
}

// ── Taste twins ──────────────────────────────────────────────────────────────

function buildCompatibility(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowCompatibility, accent: GLOW.rose,
    info: [s.aftershowCompatibilityInfoTitle, s.aftershowCompatibilityInfoBody] };
  const msg = !data.hasVotes ? s.aftershowNoVotes
    : !data.hasOwnVotes ? s.aftershowCompatibilityNoOwnVotes
      : !data.compatibilities.length ? s.aftershowCompatibilityNoOthers : null;
  if (msg) return shell(el, ctx, head, message(msg)), { anims };
  const [best, ...others] = data.compatibilities;
  const rose = hex(GLOW.rose);
  const av = (name, alpha, size, glowing) => `<span class="avatar${glowing ? " glowing" : ""}"
    style="--c:${rgba(withAlpha(rose, alpha))};--c18:${rgba(withAlpha(rose, 0.18))};--size:${size}px">${esc(name)}</span>`;
  const card = shell(el, ctx, head, `
    <div class="cp-hero">
      <div class="cp-pair">${av(data.myUsername ?? "?", 0.45, 48)}${av(best.username, 1, 48, true)}</div>
      <div class="cp-who"><span class="cp-closest">${esc(s.aftershowCompatibilityClosest)}</span><span class="cp-name">${esc(best.username)}</span></div>
      <span class="cp-pct"><span class="ghost">${best.percent}%</span><span class="live">${best.percent}%</span></span>
    </div>
    ${others.length ? `<hr class="as-div cp-div">${others.map(c => {
      const f = c.percent / 100;
      return `<div class="cp-row">${av(c.username, 0.3 + 0.7 * f, 30)}
        <span class="bar-track" style="--c12:${a(GLOW.rose, 0.12)};--c85:${a(GLOW.rose, 0.85)}"><i class="bar-fill" style="width:${c.percent}%"></i></span>
        <span class="cp-row-pct">${c.percent}%</span></div>`;
    }).join("")}` : ""}`);
  const live = $(".cp-pct .live", card);
  anims.addFn(p => { live.textContent = `${Math.round(p * best.percent)}%`; }, { duration: 900 });
  $$(".bar-fill", card).forEach((f, i) => growBar(anims, f, i * 60));
  return { anims };
}

// ── Group consensus ──────────────────────────────────────────────────────────

const SPREAD_DOT = 3, LABEL_H = 11;

function buildConsensus(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowConsensus, accent: GLOW.sky,
    info: [s.aftershowConsensusInfoTitle, s.aftershowConsensusInfoBody] };
  const msg = !data.hasVotes ? s.aftershowNoVotes
    : data.consensusVoterCount < 2 ? s.aftershowConsensusTooFewVoters
      : !data.consensusPicks.length ? s.aftershowConsensusNoOverlap : null;
  if (msg) return shell(el, ctx, head, message(msg)), { anims };
  // Lowest–highest points, or just the points when everyone gave the same.
  const range = ss => ss.points[0] === ss.points.at(-1) ? `${ss.points[0]}` : `${ss.points[0]}–${ss.points.at(-1)}`;
  const counts = ss => {
    const m = new Map();
    for (const p of ss.points) m.set(p, (m.get(p) ?? 0) + 1);
    return m;
  };
  // Every strip has room for the "+n" labels, so all rows have the same height.
  const row = ss => `<div class="cs-row"><span class="cs-flag">${flagOf(data, ss.order)}</span>
      <div class="cs-mid"><span class="cs-name">${esc(countryName(data, ss.order, ctx))}</span>
        <canvas class="cs-strip" style="height:${SPREAD_DOT * 2 + LABEL_H + 4}px"></canvas></div>
      <span class="rank-badge cs-badge">${range(ss)}</span></div>`;
  const sub = text => `<div class="cs-sub"><i></i><span>${esc(text)}</span></div>`;
  const list = items => `<div class="cs-list">${items.map(row).join("")}</div>`;
  const card = shell(el, ctx, head, `${sub(s.aftershowConsensusPick)}${list(data.consensusPicks)}${data.mostDivisive.length
    ? `<hr class="as-div cs-div">${sub(s.aftershowMostDivisive)}${list(data.mostDivisive)}` : ""}`);
  const all = [...data.consensusPicks, ...data.mostDivisive];
  const strips = $$(".cs-strip", card);
  const progress = all.map(() => 1);
  // A 1–12 strip with a dot for each score given; the dots spread out from the song's average. When
  // several members gave a score, "+n" above its dot counts the others.
  const draw = i => {
    const g = fitCanvas(strips[i], ctx.scale);
    if (!g) return;
    const ss = all[i], p = progress[i];
    const w = strips[i].clientWidth, h = strips[i].clientHeight;
    const left = SPREAD_DOT, width = w - 2 * SPREAD_DOT, cy = h - SPREAD_DOT - 2;
    g.lineWidth = 1;
    g.strokeStyle = a(ON_SURFACE_VAR, 0.25);
    g.beginPath(); g.moveTo(left, cy); g.lineTo(left + width, cy); g.stroke();
    g.strokeStyle = a(ON_SURFACE_VAR, 0.35);
    for (const x of [left, left + width]) { g.beginPath(); g.moveTo(x, cy - 3); g.lineTo(x, cy + 3); g.stroke(); }
    const dotAlpha = Math.max(0.3, p);
    g.font = `800 ${9 * remPx() / 16}px Montserrat, system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "bottom";
    for (const [pts, count] of counts(ss)) {
      const value = ss.mean + (pts - ss.mean) * p;
      const x = left + width * ((value - 1) / 11);
      g.fillStyle = a(GLOW.sky, 0.9 * dotAlpha);
      g.beginPath(); g.arc(x, cy, SPREAD_DOT, 0, 2 * Math.PI); g.fill();
      if (count > 1) {
        // Centred over the dot, but kept inside the strip at its ends.
        const label = `+${count - 1}`, half = g.measureText(label).width / 2;
        g.fillStyle = a(GLOW.sky, p);
        g.fillText(label, Math.min(Math.max(x, half), w - half), cy - SPREAD_DOT - 1);
      }
    }
  };
  const redraw = () => all.forEach((_, i) => draw(i));
  const delays = [...data.consensusPicks.map((_, i) => i * 100), ...data.mostDivisive.map((_, i) => i * 100)];
  all.forEach((_, i) => anims.addFn(p => { progress[i] = p; draw(i); }, { duration: 800, delay: delays[i] }));
  return { anims, redraw };
}
const remPx = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

// ── Rank shift ───────────────────────────────────────────────────────────────

const RANK_ROW = 24;
const RANK_HIGHLIGHT_TOP = 10;

function buildRankShift(el, data, ctx) {
  const { s } = ctx;
  const anims = new Anims();
  const head = { title: s.aftershowRankShift, accent: GLOW.gold };
  if (!data.hasVotes) return shell(el, ctx, head, message(s.aftershowNoVotes)), { anims };
  // The group's top 10 is highlighted; the rest are dimmed so the chart stays readable.
  const groupByRank = new Map([...data.userRanks].map(([order, rank]) => [rank, order]));
  const officialByRank = new Map([...data.officialRanks].map(([order, rank]) => [rank, order]));
  const rowCount = Math.max(0, ...groupByRank.keys(), ...officialByRank.keys());
  const highlighted = order => (data.userRanks.get(order) ?? Infinity) <= RANK_HIGHLIGHT_TOP;
  const column = (byRank, leading) => `<div class="rs-col ${leading ? "lead" : "trail"}">${
    Array.from({ length: rowCount }, (_, i) => {
      const order = byRank.get(i + 1);
      if (order == null) return `<div class="rs-cell"></div>`;
      const rank = `<span class="rs-rank">${i + 1}</span>`, flag = `<span class="rs-flag">${flagOf(data, order)}</span>`;
      return `<div class="rs-cell${highlighted(order) ? "" : " dim"}">${leading ? rank + flag : flag + rank}</div>`;
    }).join("")}</div>`;
  const card = shell(el, ctx, head, `
    <div class="rs-head"><span class="rs-group">${esc(s.aftershowColGroup.toUpperCase())}</span><span class="rs-official">${esc(s.aftershowColOfficial.toUpperCase())}</span></div>
    <div class="rs-body" style="height:${RANK_ROW * rowCount}px">${column(groupByRank, true)}<canvas class="rs-lines"></canvas>${column(officialByRank, false)}</div>`);
  const canvas = $(".rs-lines", card);
  const orange = hex(GLOW.orange), green = hex(GLOW.green);
  let progress = 1;
  const redraw = () => {
    const g = fitCanvas(canvas, ctx.scale);
    if (!g) return;
    const w = canvas.clientWidth;
    // Dim lines first, so the highlighted ones are drawn on top.
    const orders = [...data.userRanks.keys()].filter(o => data.officialRanks.has(o))
      .sort((x, y) => Number(highlighted(x)) - Number(highlighted(y)));
    g.lineCap = "round";
    for (const order of orders) {
      const y0 = (data.userRanks.get(order) - 0.5) * RANK_ROW, y1 = (data.officialRanks.get(order) - 0.5) * RANK_ROW;
      const tx = w * progress, ty = y0 + (y1 - y0) * progress;
      if (highlighted(order)) {
        const grad = g.createLinearGradient(0, y0, w, y1);
        grad.addColorStop(0, GLOW.orange);
        grad.addColorStop(1, GLOW.green);
        g.strokeStyle = grad;
        g.lineWidth = 2.5;
        g.beginPath(); g.moveTo(0, y0); g.lineTo(tx, ty); g.stroke();
        g.fillStyle = rgba(orange);
        g.beginPath(); g.arc(0, y0, 2.5, 0, 2 * Math.PI); g.fill();
        g.fillStyle = rgba(withAlpha(green, progress));
        g.beginPath(); g.arc(w, y1, 2.5, 0, 2 * Math.PI); g.fill();
      } else {
        g.strokeStyle = a(ON_SURFACE_VAR, 0.2);
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(0, y0); g.lineTo(tx, ty); g.stroke();
      }
    }
  };
  anims.addFn(p => { progress = p; redraw(); }, { duration: 1100 });
  return { anims, redraw };
}

// ── Official & group results ─────────────────────────────────────────────────

// Hint animation that chases a shine across the header row, left to right, once the card has been
// open a moment, to suggest the columns are tappable.
const SHINE = { columns: 6, delay: 500, total: 2000, stagger: 200, cycle: 1000 };

function buildOfficial(el, data, ctx) {
  const { s, ui } = ctx;
  const anims = new Anims();
  ui.sort ??= { col: "rank", asc: true };
  const card = shell(el, ctx, {
    segments: [[s.aftershowOfficialLabel, GLOW.green], ["&", ON_SURFACE_VAR],
      [s.aftershowOfficialTitleGroup.toUpperCase(), GLOW.orange], [s.aftershowResultsLabel, ON_SURFACE_VAR]],
    accent: GLOW.green,
  }, `<div class="or-head"></div><div class="or-rows"></div>`);
  const headEl = $(".or-head", card), rowsEl = $(".or-rows", card);
  const label = (text, col, color, cls) => `<button type="button" class="or-h ${cls}" data-col="${col}" style="--c:${color};--c55:${a(color, 0.55)}">
    <span class="or-arrow"></span><span class="or-htext">${esc(text)}</span></button>`;
  headEl.innerHTML = `<div class="or-ranks">${label("#", "rank", GLOW.green, "or-rank")}${label("#", "group", GLOW.orange, "or-group")}</div>
    <div class="or-h or-country plain"><span class="or-arrow"></span><span class="or-htext">${esc(s.countryHeader)}</span></div>
    ${label(s.aftershowColJury, "jury", ON_SURFACE_VAR, "or-num")}${label(s.aftershowColPublic, "public", ON_SURFACE_VAR, "or-num")}${label(s.aftershowColTotal, "total", ON_SURFACE_VAR, "or-num")}`;
  const sortBy = col => {
    if (ui.sort.col === col) ui.sort.asc = !ui.sort.asc;
    else ui.sort = { col, asc: col === "rank" || col === "group" };
    renderRows();
  };
  headEl.addEventListener("click", e => {
    const col = e.target.closest("[data-col]")?.dataset.col;
    if (col) sortBy(col);
  });
  rowsEl.addEventListener("click", e => {
    const col = e.target.closest("[data-col]")?.dataset.col;
    if (col) sortBy(col);
  });
  const key = {
    rank: e => e.rank,
    group: e => data.userRanks.get(e.order) ?? Number.MAX_SAFE_INTEGER,
    jury: e => e.juryScore,
    public: e => e.publicScore,
    total: e => e.juryScore + e.publicScore,
  };
  function renderRows() {
    $$(".or-h[data-col]", headEl).forEach(h => {
      const active = h.dataset.col === ui.sort.col;
      h.classList.toggle("active", active);
      $(".or-arrow", h).textContent = active ? (ui.sort.asc ? "▲" : "▼") : "";
    });
    const k = key[ui.sort.col];
    const ordered = [...data.officialEntries].sort((x, y) => k(x) - k(y));
    const sorted = ui.sort.asc ? ordered : ordered.reverse();
    rowsEl.innerHTML = sorted.map(e => {
      const group = data.userRanks.get(e.order);
      const top = e.rank <= 3 ? " top" : "";
      return `<div class="or-row${top}">
        <div class="or-ranks"><span class="or-rank" data-col="rank">${e.rank}</span><span class="or-group" data-col="group">${group ?? "–"}</span></div>
        <span class="or-flag">${flagOf(data, e.order)}</span><span class="or-name">${esc(countryName(data, e.order, ctx))}</span>
        <span class="or-num" data-col="jury">${e.juryScore}</span><span class="or-num" data-col="public">${e.publicScore}</span>
        <span class="or-num total" data-col="total">${e.juryScore + e.publicScore}</span></div>`;
    }).join(`<i class="or-sep"></i>`);
  }
  renderRows();
  $$(".or-row", rowsEl).forEach((row, i) => {
    const delay = Math.min(i * 30, 450);
    spring(anims, row, x => ({ transform: `translateX(${-14 * (1 - x)}px)` }), SPRING.mediumBouncy, delay);
    fadeIn(anims, row, 1, 220, delay);
  });
  // Left to right: rank #, group #, country, jury, public, total.
  const texts = $$(".or-htext", headEl);
  const colors = [GLOW.green, GLOW.orange, ON_SURFACE_VAR, ON_SURFACE_VAR, ON_SURFACE_VAR, ON_SURFACE_VAR].map(hex);
  const white = [255, 255, 255, 1];
  anims.addFn(p => {
    const elapsed = p * SHINE.total;
    texts.forEach((t, i) => {
      const local = elapsed - i * SHINE.stagger;
      const k = p > 0 && p < 1 && local >= 0 && local <= SHINE.cycle ? Math.sin(Math.PI * local / SHINE.cycle) : 0;
      if (k <= 0) { t.style.color = ""; t.style.textShadow = ""; return; }
      const h = t.closest(".or-h");
      const base = h.classList.contains("plain") || h.classList.contains("active") ? colors[i] : withAlpha(colors[i], 0.55);
      t.style.color = rgba(lerpColor(base, white, k * 0.6));
      t.style.textShadow = `0 0 8px rgba(255,255,255,${k.toFixed(3)})`;
    });
  }, { duration: SHINE.total, delay: SHINE.delay, easing: LINEAR });
  return { anims };
}

// icon: the jump strip's glyph (the app's Material icon, path data on a 24-unit grid); title and
// strip: the string keys of the card's title and its shorter name in the strip's bubble.
export const CARDS = [
  { id: "map", accent: GLOW.indigo, build: buildMap, title: "aftershowPointsMap", strip: "aftershowStripPointsMap",
    icon: "M20.5,3l-0.16,0.03L15,5.1L9,3L3.36,4.9c-0.21,0.07,-0.36,0.25,-0.36,0.48V20.5c0,0.28,0.22,0.5,0.5,0.5l0.16,-0.03L9,18.9l6,2.1l5.64,-1.9c0.21,-0.07,0.36,-0.25,0.36,-0.48V3.5c0,-0.28,-0.22,-0.5,-0.5,-0.5ZM15,19l-6,-2.11V5l6,2.11V19Z" },
  { id: "guesses", accent: GLOW.purple, build: buildGuesses, title: "aftershowGuessedWinners", strip: "aftershowStripGuessedWinners",
    icon: "M19.94,9.06C19.5,5.73,16.57,3,13,3C9.47,3,6.57,5.61,6.08,9l-1.93,3.48C3.74,13.14,4.22,14,5,14h1l0,2c0,1.1,0.9,2,2,2h1v3h7l0,-4.68C18.62,15.07,20.35,12.24,19.94,9.06ZM12.5,14c-0.41,0,-0.74,-0.33,-0.74,-0.74c0,-0.41,0.33,-0.73,0.74,-0.73c0.41,0,0.73,0.32,0.73,0.73C13.23,13.67,12.92,14,12.5,14ZM14.26,9.68c-0.44,0.65,-0.86,0.85,-1.09,1.27c-0.09,0.17,-0.13,0.28,-0.13,0.82h-1.06c0,-0.29,-0.04,-0.75,0.18,-1.16c0.28,-0.51,0.83,-0.81,1.14,-1.26c0.33,-0.47,0.15,-1.36,-0.8,-1.36c-0.62,0,-0.92,0.47,-1.05,0.86l-0.96,-0.4C10.76,7.67,11.46,7,12.5,7c0.86,0,1.45,0.39,1.75,0.88C14.51,8.31,14.66,9.1,14.26,9.68Z" },
  { id: "generous", accent: GLOW.teal, build: buildGenerous, title: "aftershowMostGenerous", strip: "aftershowStripMostGenerous",
    icon: "M20,6h-2.18c0.11,-0.31,0.18,-0.65,0.18,-1c0,-1.66,-1.34,-3,-3,-3c-1.05,0,-1.96,0.54,-2.5,1.35l-0.5,0.67l-0.5,-0.68C10.96,2.54,10.05,2,9,2C7.34,2,6,3.34,6,5c0,0.35,0.07,0.69,0.18,1L4,6c-1.11,0,-1.99,0.89,-1.99,2L2,19c0,1.11,0.89,2,2,2h16c1.11,0,2,-0.89,2,-2L22,8c0,-1.11,-0.89,-2,-2,-2ZM15,4c0.55,0,1,0.45,1,1s-0.45,1,-1,1s-1,-0.45,-1,-1s0.45,-1,1,-1ZM9,4c0.55,0,1,0.45,1,1s-0.45,1,-1,1s-1,-0.45,-1,-1s0.45,-1,1,-1ZM20,19L4,19v-2h16v2ZM20,14L4,14L4,8h5.08L7,10.83L8.62,12L11,8.76l1,-1.36l1,1.36L15.38,12L17,10.83L14.92,8L20,8v6Z" },
  { id: "shared", accent: GLOW.pink, build: buildShared, title: "aftershowSharedFeelings", strip: "aftershowSharedFeelings",
    icon: "M12,21.35l-1.45,-1.32C5.4,15.36,2,12.28,2,8.5C2,5.42,4.42,3,7.5,3c1.74,0,3.41,0.81,4.5,2.09C13.09,3.81,14.76,3,16.5,3C19.58,3,22,5.42,22,8.5c0,3.78,-3.4,6.86,-8.55,11.54L12,21.35Z" },
  { id: "compatibility", accent: GLOW.rose, build: buildCompatibility, title: "aftershowCompatibility", strip: "aftershowCompatibility",
    icon: "M16,11c1.66,0,2.99,-1.34,2.99,-3S17.66,5,16,5c-1.66,0,-3,1.34,-3,3s1.34,3,3,3ZM8,11c1.66,0,2.99,-1.34,2.99,-3S9.66,5,8,5C6.34,5,5,6.34,5,8s1.34,3,3,3ZM8,13c-2.33,0,-7,1.17,-7,3.5L1,19h14v-2.5c0,-2.33,-4.67,-3.5,-7,-3.5ZM16,13c-0.29,0,-0.62,0.02,-0.97,0.05c1.16,0.84,1.97,1.97,1.97,3.45L17,19h6v-2.5c0,-2.33,-4.67,-3.5,-7,-3.5Z" },
  { id: "consensus", accent: GLOW.sky, build: buildConsensus, title: "aftershowConsensus", strip: "aftershowConsensus",
    icon: "M13,7.83c0.85,-0.3,1.53,-0.98,1.83,-1.83H18l-3,7c0,1.66,1.57,3,3.5,3s3.5,-1.34,3.5,-3l-3,-7h2V4h-6.17C14.42,2.83,13.31,2,12,2S9.58,2.83,9.17,4L3,4v2h2l-3,7c0,1.66,1.57,3,3.5,3S9,14.66,9,13L6,6h3.17c0.3,0.85,0.98,1.53,1.83,1.83V19H2v2h20v-2h-9V7.83ZM20.37,13h-3.74l1.87,-4.36L20.37,13ZM7.37,13H3.63L5.5,8.64L7.37,13ZM12,6c-0.55,0,-1,-0.45,-1,-1c0,-0.55,0.45,-1,1,-1s1,0.45,1,1C13,5.55,12.55,6,12,6Z" },
  { id: "rankshift", accent: GLOW.gold, build: buildRankShift, title: "aftershowRankShift", strip: "aftershowRankShift",
    icon: "M16,17.01V10h-2v7.01h-3L15,21l4,-3.99h-3ZM9,3L5,6.99h3V14h2V6.99h3L9,3Z" },
  { id: "official", accent: GLOW.green, build: buildOfficial, title: "aftershowOfficialResults", strip: "aftershowStripOfficialResults",
    icon: "M7.5,21H2V9h5.5V21ZM14.75,3h-5.5v18h5.5V3ZM22,11h-5.5v10H22V11Z" },
];

// Kotlin's Random(seed) (XorWowRandom), so the dots and sparkles sit where the app's do.
export function kotlinRandom(seed) {
  let x = seed | 0, y = Math.floor(seed / 2 ** 32) | 0, z = 0, w = 0, v = ~x, addend = (x << 10) ^ (y >>> 4);
  const nextInt = () => {
    let t = x;
    t ^= t >>> 2;
    x = y; y = z; z = w;
    const v0 = v;
    w = v0;
    t = (t ^ (t << 1)) ^ v0 ^ (v0 << 4);
    v = t;
    addend = (addend + 362437) | 0;
    return (t + addend) | 0;
  };
  for (let i = 0; i < 64; i++) nextInt();
  return { nextFloat: () => (nextInt() >>> 8) / (1 << 24) };
}
