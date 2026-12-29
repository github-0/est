// Aftershow tab (AfterShowScreen.kt): the cards in a looping horizontal pager over a background of
// drifting dots tinted by the current card's accent. The numbers come from aftershowstats.js, the
// cards from aftershowcards.js, the share images from aftershowshare.js. Before the official
// results are in, a "Coming soon" page with greyed preview cards (AfterShowComingSoon).
//
// The first time a results year is viewed, the cards play as a story: one card at a time with
// Back/Next buttons, no swiping, peeking, jump strip or share buttons. Reaching the last card marks
// the year as seen and the browse layout reveals around it: the pager peeks at its neighbours, the
// Share / Save buttons expand in below the hero, and the card jump strip replaces Back/Next. A long
// press on the Aftershow tab flips the current year between story and browse (toggleStorySeen).
//
// The cards always use the final's votes and guesses, whatever show is selected, and never the
// blind-scoring filter (session.watchAftershow), like the app.
import { state, on, set } from "../state.js";
import { t, esc, $, $$, openDialog, openLayer, escLines, toast, ICONS } from "../ui/dom.js";
import { store } from "../env.js";
import * as session from "../session.js";
import { afterShowData, roomPointsByCountry, officialPointsByCountry } from "../aftershowstats.js";
import { computeHeatField, DEFAULT_HEAT_SPREAD } from "../heatfield.js";
import { CARDS, GLOW, kotlinRandom } from "./aftershowcards.js";
import { renderShareImage } from "./aftershowshare.js";
import { hex, withAlpha, rgba, lerpColor } from "../ui/color.js";
import { cubicBezier, FAST_OUT_SLOW_IN, springKeyframes } from "../ui/anim.js";
import { reducedMotion } from "../ui/effects.js";
import { spinnerSvg } from "../ui/components.js";

const PAGE_GAP = 8;        // pageSpacing
const PAGE_INSET = 16;     // contentPadding (browse mode)
const SLOP = 8;            // touch slop before a horizontal move drags the pager or scrubs the strip
// Below this speed (pages per second, ≈ Compose's 400 dp/s snap threshold) a release snaps to the
// nearest page; above it, one page on in the direction of the fling.
const FLING = 1;
const STEP_MS = 380;       // story steps and jumps: tween(380, FastOutSlowInEasing)
const REVEAL_MS = 700;     // story → browse
const COUNT = CARDS.length;
const ACCENTS = CARDS.map(c => hex(c.accent));
const mod = (n, m) => ((n % m) + m) % m;
const fastOutSlowIn = cubicBezier(FAST_OUT_SLOW_IN);
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  forward: icon("M12,4l-1.41,1.41L16.17,11H4v2h12.17l-5.58,5.59L12,20l8,-8Z"),
  download: icon("M5,20h14v-2H5V20ZM19,9h-4V3H9v6H5l7,7L19,9Z"),
  allCards: icon("M19,13H5c-1.1,0,-2,0.9,-2,2v4c0,1.1,0.9,2,2,2h14c1.1,0,2,-0.9,2,-2v-4C21,13.9,20.1,13,19,13ZM19,3H5C3.9,3,3,3.9,3,5v4c0,1.1,0.9,2,2,2h14c1.1,0,2,-0.9,2,-2V5C21,3.9,20.1,3,19,3Z"),
  summary: icon("M17,3L7,3c-1.1,0,-2,0.9,-2,2v14c0,1.1,0.9,2,2,2h10c1.1,0,2,-0.9,2,-2L19,5c0,-1.1,-0.9,-2,-2,-2ZM17,19L7,19L7,5h10v14Z"),
};

// The pager's page survives tab switches (the app's rememberSaveable pager state), not reloads; so
// does the story version last acted on, so a reset made from the tab while elsewhere restarts the
// story from the first card.
let savedPos = 0;
// Each card's scroll position, kept across tab switches like the pager's (the app's saved state).
const savedScroll = [];
let handledStoryVersion = 0;

// Story seen flags, one per results year, kept in the browser for both databases like the app's
// PrefsStore (not per environment).
const storyKey = year => `aftershowStorySeen.${year}`;
const hasSeenStory = year => store.get(storyKey(year)) === "1";
const setStorySeen = (year, seen = true) => store.set(storyKey(year), seen ? "1" : null);

// Developer shortcut (long press on the Aftershow tab): flips the current results year between story
// and browse mode. Returns the new "seen" state, or null without results.
export function toggleStorySeen() {
  const year = state.resultsYear;
  if (year == null) return null;
  const seen = !hasSeenStory(year);
  setStorySeen(year, seen);
  set({ aftershowStoryVersion: state.aftershowStoryVersion + 1 });
  return seen;
}

// The app's CaptureButton press: a bouncy spring (DampingRatioMediumBouncy, StiffnessHigh) to 95 %
// while the finger is down, back to full size 150 ms after a tap, at once when the press is cancelled.
const PRESS_SPRING = { damping: 0.5, stiffness: 10000 };
function pressSpring(root) {
  const springTo = (btn, target) => {
    const m = getComputedStyle(btn).transform;
    const from = m === "none" ? 1 : new DOMMatrix(m).a;
    const { keyframes, duration } = springKeyframes(x => ({ transform: `scale(${from + (target - from) * x})` }), PRESS_SPRING);
    btn.pressAnim?.cancel();
    btn.pressAnim = btn.animate(keyframes, { duration, fill: "forwards" });
  };
  root.addEventListener("pointerdown", e => {
    const btn = e.target.closest(".cap-btn");
    if (!btn || btn.disabled) return;
    springTo(btn, 0.95);
    const release = up => {
      btn.removeEventListener("pointerup", onUp);
      btn.removeEventListener("pointercancel", onCancel);
      btn.removeEventListener("pointerleave", onCancel);
      if (up) setTimeout(() => springTo(btn, 1), 150);
      else springTo(btn, 1);
    };
    const onUp = () => release(true);
    const onCancel = () => release(false);
    btn.addEventListener("pointerup", onUp);
    btn.addEventListener("pointercancel", onCancel);
    btn.addEventListener("pointerleave", onCancel);
  });
}

export function mount(el) {
  el.innerHTML = `<canvas class="as-bg" aria-hidden="true"></canvas><div class="as-root"></div>`;
  const root = $(".as-root", el);
  pressSpring(root);
  const bg = startBackground($(".as-bg", el));
  let view = null;       // the cards or the coming-soon page, whichever is shown
  let live = { entries: null, votes: null, guesses: null };
  const stopWatching = session.watchAftershow(d => { live = d; render(); });

  function render() {
    const participants = state.shows.final ?? [];
    const loaded = live.entries && live.votes && live.guesses;
    // The app shows its results once the doc's year and at least one entry are in.
    const results = state.resultsYear != null && live.entries?.length ? { year: state.resultsYear, entries: live.entries } : null;
    if (!results) {
      // Still loading results that exist: show nothing yet rather than flash "Coming soon".
      if (state.resultsYear != null && !live.entries) return;
      if (view?.kind !== "soon") { view?.destroy(); view = comingSoon(root, bg); }
      view.render();
      return;
    }
    if (!loaded) return;
    if (view?.kind !== "cards") { view?.destroy(); view = cardsView(root, bg); }
    view.render(results, participants, live.votes, live.guesses);
  }

  const off = on(["lang", "members", "memberId", "shows", "resultsYear"], render);
  const offStory = on(["aftershowStoryVersion"], () => { if (view?.kind === "cards") view.syncStory(false); });
  render();
  return () => {
    off();
    offStory();
    stopWatching();
    view?.destroy();
    bg.stop();
  };
}

// ── Coming soon ──────────────────────────────────────────────────────────────

function comingSoon(root, bg) {
  bg.setTint(() => hex(GLOW.purple), false);
  return {
    kind: "soon",
    render() {
      const s = t();
      const preview = (title, accent, rows) => `
        <section class="as-card" style="--accent:${accent};--accent-border:${rgba(withAlpha(hex(accent), 0.18))}">
          <div class="as-title"><i class="as-bar"></i><span style="color:${accent}">${esc(title)}</span></div>
          ${Array.from({ length: rows }, (_, i) => `<i class="soon-line" style="width:${[85, 70, 55, 75, 60][i % 5]}%"></i>`).join("")}
        </section>`;
      root.innerHTML = `<div class="as-soon">
        <header class="as-hero soon">${lockup(s.aftershowComingSoon)}</header>
        <p class="soon-body">${esc(s.aftershowNotAvailableBody)}</p>
        <div class="soon-cards">
          ${preview(s.aftershowGuessedWinners, GLOW.purple, 4)}
          ${preview(s.aftershowSharedFeelings, GLOW.pink, 3)}
          ${preview(s.aftershowOfficialResults, GLOW.green, 5)}
        </div></div>`;
    },
    destroy() { root.innerHTML = ""; },
  };
}

// The Aftershow word mark (AftershowLockup): white spaced caps over a gradient subtitle with a shine
// sweeping across it every 6 s.
const lockup = subtitle => `<div class="as-lockup"><div class="as-word">AFTERSHOW</div>
  <div class="as-sub"><span>${esc(subtitle)}</span></div></div>`;

// ── The cards ────────────────────────────────────────────────────────────────

function cardsView(root, bg) {
  root.innerHTML = `
    <header class="as-hero"></header>
    <div class="as-share"><div><div class="as-share-row"></div></div></div>
    <div class="as-pager">${CARDS.map((c, i) => `
      <div class="as-page" data-card="${i}"><div class="as-page-in"><div class="as-slot"></div><div class="as-gap"></div></div></div>`).join("")}
    </div>
    <div class="as-bottom">
      <div class="as-strip"><div class="as-strip-row">${CARDS.map((c, i) => {
        const color = hex(c.accent);
        return `<button type="button" class="as-strip-slot" data-card="${i}"><span class="as-glyph"
          style="--c:${c.accent};--c45:${rgba(withAlpha(color, 0.45))};--c18:${rgba(withAlpha(color, 0.18))};--c50:${rgba(withAlpha(color, 0.5))}">${icon(c.icon)}</span></button>`;
      }).join("")}</div><div class="as-strip-bubble" hidden></div></div>
      <div class="as-story-btns">
        <button type="button" class="cap-btn" data-story="back">${ICONS.back}<span></span></button>
        <button type="button" class="cap-btn" data-story="next"><span></span>${ICON.forward}</button>
      </div>
    </div>`;
  const hero = $(".as-hero", root);
  const pager = $(".as-pager", root);
  const pages = $$(".as-page", root);
  const slots = $$(".as-slot", root);
  const shareEl = $(".as-share", root);
  const shareRow = $(".as-share-row", root);
  const bottom = $(".as-bottom", root);
  const strip = $(".as-strip", root);
  const stripSlots = $$(".as-strip-slot", root);
  const bubble = $(".as-strip-bubble", root);
  const ui = { spread: DEFAULT_HEAT_SPREAD, mapHasRoom: null, showEurope: false, sort: null };
  const heat = { room: null, official: null };
  let controllers = [];
  let points = null;          // [room, official] points by country, for recomputing the heat on a spread change
  let heatRaf = 0;
  let data = null;            // the latest afterShowData, for the share images

  // ── Pager: position in pages (fractional while moving); card = mod(round(pos), COUNT).
  let pos = savedPos;
  let current = mod(Math.round(pos), COUNT);
  let played = new Set();
  // While the pager moves by itself: { type: "spring", target, v } (a snap after a drag) or
  // { type: "tween", from, target, start, onEnd } (a story step or a jump).
  let motion = null;
  let raf = 0;
  // A jump's target page: its card counts as the active one at once, and only it plays its entry
  // animation, not the cards passed on the way.
  let jumpTarget = null;
  // Story mode, and the reveal 0 (story) → 1 (browse) that the layout follows.
  let storyYear = null;
  let storyMode = false;
  let reveal = 1;
  let revealRaf = 0;

  const pageWidth = () => pager.clientWidth - 2 * PAGE_INSET * reveal;
  const targetPage = () => motion ? motion.target : Math.round(pos);
  function layout() {
    const step = pageWidth() + PAGE_GAP;
    pages.forEach((p, c) => {
      // The nearest page number showing card c.
      const n = c + COUNT * Math.round((pos - c) / COUNT);
      const offset = n - pos;
      const visible = Math.abs(offset) < 1.5;
      p.style.transform = `translateX(${offset * step}px)`;
      p.style.visibility = visible ? "" : "hidden";
      p.setAttribute("aria-hidden", String(Math.round(offset) !== 0));
    });
    savedPos = pos;
    const now = mod(Math.round(pos), COUNT);
    if (now !== current) {
      current = now;
      if (jumpTarget == null || mod(jumpTarget, COUNT) === now) play(current);
      renderStrip();
    }
  }
  // A card plays its entry animation each time it becomes the current one; once the pager is at
  // rest, the others go back to their starting state (the app's animVersion).
  function play(card) {
    controllers[card]?.anims.play();
    played.add(card);
  }
  function settled() {
    for (const c of played) if (c !== current) { controllers[c]?.anims.reset(); played.delete(c); }
  }

  // The snap: a critically damped spring (the pager's default, StiffnessMediumLow), started with the
  // drag's speed.
  let lastTick = 0;
  function settleTo(target, v = 0) {
    motion = { type: "spring", target, v };
    lastTick = 0;
    if (!raf) raf = requestAnimationFrame(tick);
  }
  // animateScrollToPage with tween(380): a far target is first skipped to within 3 pages of it, so
  // every jump takes the same time.
  function animateTo(target, onEnd) {
    if (Math.abs(target - pos) > 3) {
      pos = target - 3 * Math.sign(target - pos);
      layout();
    }
    motion = { type: "tween", from: pos, target, start: null, onEnd };
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function tick(now) {
    raf = 0;
    const m = motion;
    if (!m) return;
    if (m.type === "tween") {
      m.start ??= now;
      const p = Math.min(1, (now - m.start) / STEP_MS);
      pos = m.from + (m.target - m.from) * fastOutSlowIn(p);
      if (p >= 1) {
        motion = null;
        pos = m.target;
        layout();
        settled();
        m.onEnd?.();
        return;
      }
      layout();
      raf = requestAnimationFrame(tick);
      return;
    }
    const dt = Math.min(0.05, lastTick ? (now - lastTick) / 1000 : 1 / 60);
    lastTick = now;
    const k = 400, c = 2 * Math.sqrt(k);
    for (let i = 0; i < 4; i++) {
      const h = dt / 4;
      const acc = -k * (pos - m.target) - c * m.v;
      m.v += acc * h;
      pos += m.v * h;
    }
    if (Math.abs(pos - m.target) < 0.0005 && Math.abs(m.v) < 0.01) {
      pos = m.target;
      motion = null;
      layout();
      settled();
      return;
    }
    layout();
    raf = requestAnimationFrame(tick);
  }

  // Dragging: horizontal moves page; vertical ones scroll the card (touch-action: pan-y). Off in
  // story mode.
  let drag = null;
  let suppressClick = false;
  pager.addEventListener("pointerdown", e => {
    if (storyMode || e.button > 0 || e.target.closest(".m3-slider")) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: pos, active: false, samples: [] };
  });
  pager.addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(dy)) return;
      drag.active = true;
      drag.x += Math.sign(dx) * SLOP;   // the move past the slop counts, as in Compose
      drag.start = pos;
      motion = null;
      if (jumpTarget != null) { jumpTarget = null; renderStrip(); }
      pager.setPointerCapture(e.pointerId);
      pager.classList.add("dragging");
    }
    const step = pageWidth() + PAGE_GAP;
    pos = drag.start - (e.clientX - drag.x) / step;
    drag.samples.push([e.timeStamp, pos]);
    if (drag.samples.length > 20) drag.samples.shift();
    layout();
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    pager.classList.remove("dragging");
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    // Speed in pages per second over the last 100 ms of moves.
    const [t1, p1] = d.samples.at(-1) ?? [0, pos];
    const [t0, p0] = d.samples.find(([time]) => time >= t1 - 100) ?? [t1, p1];
    const v = t1 > t0 ? (p1 - p0) / ((t1 - t0) / 1000) : 0;
    const from = Math.round(d.start);
    // A fling goes one page on in its direction; otherwise the nearest page, at most one away.
    let target = Math.abs(v) > FLING ? (v > 0 ? Math.floor(pos) + 1 : Math.ceil(pos) - 1) : Math.round(pos);
    target = Math.min(from + 1, Math.max(from - 1, target));
    settleTo(target, v);
  };
  pager.addEventListener("pointerup", endDrag);
  pager.addEventListener("pointercancel", endDrag);
  pager.addEventListener("click", e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);

  // ── Story mode ─────────────────────────────────────────────────────────────

  // remember(r.year, storyVersion) { !seen }: re-read when the year or the developer toggle changes.
  // Entering the story after a toggle, or from a card outside the first round, starts it from the
  // first card.
  function syncStory(initial) {
    const mode = !hasSeenStory(storyYear);
    const version = state.aftershowStoryVersion;
    if (mode && (version !== handledStoryVersion || Math.round(pos) < 0 || Math.round(pos) > COUNT - 1)) {
      motion = null;
      jumpTarget = null;
      pos = 0;
      layout();
      settled();
    }
    handledStoryVersion = version;
    if (mode !== storyMode || initial) setStoryMode(mode, !initial);
  }
  function setStoryMode(mode, animate) {
    storyMode = mode;
    if (!animate) root.classList.add("instant");
    shareEl.classList.toggle("collapsed", mode);
    if (!animate) { void root.offsetHeight; root.classList.remove("instant"); }
    animateReveal(mode ? 0 : 1, animate);
    renderStoryButtons();
    renderStrip();
  }
  function animateReveal(to, animate) {
    cancelAnimationFrame(revealRaf);
    if (!animate || reducedMotion()) { reveal = to; applyReveal(); return; }
    const from = reveal, start = performance.now();
    const frame = now => {
      const p = Math.min(1, (now - start) / REVEAL_MS);
      reveal = from + (to - from) * fastOutSlowIn(p);
      applyReveal();
      if (p < 1) revealRaf = requestAnimationFrame(frame);
    };
    revealRaf = requestAnimationFrame(frame);
  }
  function applyReveal() {
    root.style.setProperty("--reveal", String(reveal));
    bottom.classList.toggle("story", reveal === 0);
    bottom.classList.toggle("browse", reveal === 1);
    layout();
  }
  function storyStep(forward) {
    const target = targetPage() + (forward ? 1 : -1);
    if (target < 0 || target > COUNT - 1) return;
    animateTo(target, () => {
      // Reaching the last card ends the story: the browse layout reveals around it.
      if (target === COUNT - 1 && storyMode) {
        setStorySeen(storyYear);
        setStoryMode(false, true);
      }
      renderStoryButtons();
    });
    renderStoryButtons();
  }
  const [backBtn, nextBtn] = $$(".as-story-btns .cap-btn", root);
  function renderStoryButtons() {
    const s = t();
    $("span", backBtn).textContent = s.aftershowStoryBack;
    $("span", nextBtn).textContent = s.aftershowStoryNext;
    backBtn.disabled = !(storyMode && targetPage() > 0);
    nextBtn.disabled = !storyMode;
  }
  backBtn.addEventListener("click", () => storyStep(false));
  nextBtn.addEventListener("click", () => storyStep(true));

  // ── Card jump strip ────────────────────────────────────────────────────────

  // The pager loops, but a jump moves in the strip's order: from the last card to the first scrolls
  // back past the cards in between, not one step on.
  function jumpToCard(card) {
    const from = targetPage();
    const target = from + card - mod(from, COUNT);
    jumpTarget = target;
    renderStrip();
    animateTo(target, () => { if (jumpTarget === target) { jumpTarget = null; renderStrip(); } });
  }
  function renderStrip() {
    const active = mod(jumpTarget ?? Math.round(pos), COUNT);
    const s = t();
    stripSlots.forEach((b, i) => {
      $(".as-glyph", b).classList.toggle("selected", i === active);
      b.setAttribute("aria-label", s[CARDS[i].title]);
      b.setAttribute("aria-current", String(i === active));
      b.disabled = storyMode;
    });
  }
  // The slots share the strip's width inside 16 px gutters; glyphs fill their slots up to 40 px.
  const slotWidth = () => (strip.clientWidth - 32) / COUNT;
  const sizeStrip = () => strip.style.setProperty("--g", `${Math.min(slotWidth(), 40)}px`);
  const cardAt = x => Math.min(COUNT - 1, Math.max(0, Math.floor((x - strip.getBoundingClientRect().left - 16) / slotWidth())));
  // While pressed, a bubble above the strip names the card under the finger, kept on screen.
  function showBubble(i) {
    const card = CARDS[i];
    const color = hex(card.accent);
    bubble.style.setProperty("--c", card.accent);
    bubble.style.setProperty("--c45", rgba(withAlpha(color, 0.45)));
    bubble.innerHTML = `${icon(card.icon)}<span>${esc(t()[card.strip])}</span>`;
    bubble.hidden = false;
    const centre = 16 + slotWidth() * i + slotWidth() / 2;
    const w = bubble.offsetWidth;
    bubble.style.left = `${Math.max(8, Math.min(strip.clientWidth - w - 8, centre - w / 2))}px`;
  }
  // Tap a glyph to jump to its card, or press and drag along the strip to scrub through the cards.
  let scrub = null;
  strip.addEventListener("pointerdown", e => {
    if (storyMode || e.button > 0) return;
    strip.setPointerCapture(e.pointerId);
    scrub = { id: e.pointerId, x: e.clientX, card: cardAt(e.clientX), scrubbing: false };
    showBubble(scrub.card);
  });
  strip.addEventListener("pointermove", e => {
    if (!scrub || e.pointerId !== scrub.id) return;
    if (!scrub.scrubbing && Math.abs(e.clientX - scrub.x) > SLOP) {
      scrub.scrubbing = true;
      jumpToCard(scrub.card);
    }
    if (scrub.scrubbing) {
      const now = cardAt(e.clientX);
      if (now !== scrub.card) {
        scrub.card = now;
        showBubble(now);
        jumpToCard(now);
      }
    }
  });
  const endScrub = (e, cancelled) => {
    if (!scrub || e.pointerId !== scrub.id) return;
    const sc = scrub;
    scrub = null;
    bubble.hidden = true;
    if (!sc.scrubbing && !cancelled) jumpToCard(sc.card);
  };
  strip.addEventListener("pointerup", e => endScrub(e, false));
  strip.addEventListener("pointercancel", e => endScrub(e, true));
  // Keyboard (Enter / Space on a glyph); pointer taps are handled above.
  strip.addEventListener("click", e => {
    const b = e.target.closest(".as-strip-slot");
    if (b && e.detail === 0 && !storyMode) jumpToCard(Number(b.dataset.card));
  });

  // ── Share / Save ───────────────────────────────────────────────────────────

  let loading = null;          // "share" | "save" while an image is being made
  let closeMenu = null;
  function renderShare() {
    const s = t();
    const button = (action, label, glyph) => `<div><button type="button" class="cap-btn" data-action="${action}" ${loading ? "disabled" : ""}>
      ${loading === action ? spinnerSvg("cap-spin") : glyph}<span>${esc(label)}</span></button></div>`;
    // Share only where the browser can hand an image file to the system share sheet (phones, some
    // desktops); elsewhere it would only download, like Save.
    const canShare = navigator.canShare?.({ files: [new File([""], "x.png", { type: "image/png" })] });
    shareRow.innerHTML = (canShare ? button("share", s.aftershowShare, ICONS.share) : "") + button("save", s.aftershowSave, ICON.download);
  }
  // Each button opens a menu to pick the image format first. A tap outside the menu only closes it
  // (like the app's popup): the tap's click is swallowed, wherever it lands.
  const swallowClick = () => {
    const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); done(); };
    const done = () => { removeEventListener("click", swallow, true); removeEventListener("pointerdown", next, true); };
    const next = () => done();   // the next tap is a new gesture: let it through
    addEventListener("click", swallow, true);
    setTimeout(() => addEventListener("pointerdown", next, true), 0);
  };
  shareRow.addEventListener("click", e => {
    const b = e.target.closest("[data-action]");
    if (!b || loading || closeMenu) return;
    const s = t();
    const menu = document.createElement("div");
    menu.className = "cap-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `<button type="button" role="menuitem" data-format="all">${ICON.allCards}<span>${esc(s.aftershowFormatAllCards)}</span></button>
      <button type="button" role="menuitem" data-format="summary">${ICON.summary}<span>${esc(s.aftershowFormatSummary)}</span></button>`;
    b.parentElement.append(menu);
    // M3 DropdownMenu: grows from 80 % over 120 ms (LinearOutSlowIn) while fading in over 30 ms;
    // fades out over 75 ms.
    menu.animate([{ transform: "scale(.8)" }, { transform: "none" }], { duration: 120, easing: "cubic-bezier(0,0,.2,1)" });
    menu.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 30, easing: "cubic-bezier(.4,0,.2,1)" });
    const outside = ev => { if (!menu.contains(ev.target)) { swallowClick(); close(); } };
    // On the Back stack like a dialog, so Back closes it. It closes through history (asynchronously),
    // so a second close before that has happened is ignored.
    let closing = false;
    const closeLayer = openLayer(() => {
      menu.style.pointerEvents = "none";
      menu.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 75, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" })
        .finished.then(() => menu.remove());
      document.removeEventListener("pointerdown", outside, true);
      closeMenu = null;
    });
    const close = () => { if (!closing) { closing = true; closeLayer(); } };
    closeMenu = close;
    document.addEventListener("pointerdown", outside, true);
    menu.addEventListener("click", ev => {
      const item = ev.target.closest("[data-format]");
      if (!item) return;
      close();
      capture(b.dataset.action, item.dataset.format);
    });
  });
  async function capture(action, format) {
    if (loading || !data) return;
    loading = action;
    renderShare();
    try {
      const blob = await renderShareImage(format, data, { s: t(), lang: state.lang, heat, ui });
      const file = new File([blob], `aftershow_${Date.now()}.png`, { type: "image/png" });
      if (action === "share") await shareFile(file);
      else download(file);
    } catch (e) {
      if (e?.name !== "AbortError") toast(t().aftershowSaveShareFailed);
    } finally {
      loading = null;
      renderShare();
    }
  }

  // Background and header tint: the current card's accent, blended towards the neighbour the pager
  // is moving to.
  const tint = () => {
    const page = Math.round(pos), offset = pos - page;
    const from = ACCENTS[mod(page, COUNT)];
    const to = offset > 0 ? ACCENTS[mod(page + 1, COUNT)] : offset < 0 ? ACCENTS[mod(page - 1, COUNT)] : from;
    return lerpColor(from, to, Math.min(1, Math.abs(offset)));
  };
  bg.setTint(tint, true, () => pos);
  bg.onFrame(color => {
    hero.style.setProperty("--top", rgba(withAlpha(lerpColor(hex("#1E0A3E"), color, 0.22), 0.5)));
  });

  // Heat fields: recomputed for new points or a new spread, at most once per frame while the slider
  // is dragged (≈ 5 ms each on a desktop; the app runs it off the main thread).
  function computeHeat() {
    heat.room = computeHeatField(points[0], ui.spread);
    heat.official = computeHeatField(points[1], ui.spread);
  }
  const onSpread = () => {
    if (heatRaf) return;
    heatRaf = requestAnimationFrame(() => {
      heatRaf = 0;
      computeHeat();
      controllers[0]?.redraw?.();
    });
  };
  const info = (title, body) => openDialog({ title, content: `<p>${escLines(body)}</p>`, buttons: [{ label: t().aftershowInfoClose }] });

  const resize = new ResizeObserver(() => {
    layout();
    sizeStrip();
    controllers.forEach(c => c.redraw?.());
  });
  resize.observe(pager);
  document.fonts?.ready.then(() => controllers.forEach(c => c.redraw?.()));

  return {
    kind: "cards",
    syncStory,
    render(results, participants, votes, guesses) {
      const s = t();
      hero.innerHTML = lockup(`${s.aftershowResultsLabel} · ${results.year}`);
      data = afterShowData(results, participants, votes, guesses, state.members, state.memberId);
      points = [roomPointsByCountry(results, participants, votes), officialPointsByCountry(results, participants)];
      computeHeat();
      const ctx = { s, lang: state.lang, ui, heat, onSpread, info };
      const first = controllers.length === 0;
      controllers.forEach(c => c.anims.stop());
      controllers = CARDS.map((card, i) => card.build(slots[i], data, ctx));
      if (results.year !== storyYear) {
        storyYear = results.year;
        syncStory(first);
      }
      layout();
      sizeStrip();
      renderShare();
      renderStoryButtons();
      renderStrip();
      // New data shows at once on the current card (no replay); the others wait in their starting
      // state. The first time, the current card plays its entry.
      controllers.forEach((c, i) => {
        c.redraw?.();
        if (i !== current) c.anims.reset();
        else if (!first) c.anims.final();
      });
      played = new Set([current]);
      if (first) {
        pages.forEach((p, i) => {
          p.scrollTop = savedScroll[i] ?? 0;
          p.addEventListener("scroll", () => { savedScroll[i] = p.scrollTop; }, { passive: true });
        });
        play(current);
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(heatRaf);
      cancelAnimationFrame(revealRaf);
      closeMenu?.();
      controllers.forEach(c => c.anims.stop());
      resize.disconnect();
      root.innerHTML = "";
    },
  };
}

// Web Share with the image file (the button is shown only where the browser can share files). A
// share must follow a tap closely: when the browser refuses it because making the image took too
// long (NotAllowedError), a dialog offers it again on a new tap.
async function shareFile(file) {
  try {
    await navigator.share({ files: [file] });
  } catch (e) {
    if (e?.name !== "NotAllowedError") throw e;
    openDialog({
      title: t().aftershowShareReady,
      buttons: [{ label: t().aftershowShare, kind: "primary", action: () => { navigator.share({ files: [file] }).catch(() => {}); } }],
    });
  }
}

// Save: the browser's download (on Android to Downloads, on iPhone to Files).
function download(file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// ── Background: 80 drifting dots ─────────────────────────────────────────────

const DOTS = (() => {
  const rng = kotlinRandom(42);
  const twoPi = 2 * Math.PI;
  return Array.from({ length: 80 }, () => {
    const d = {};
    d.bx = rng.nextFloat(); d.by = rng.nextFloat();
    d.r = rng.nextFloat() * 3.2 + 1.2;
    d.baseA = rng.nextFloat() * 0.20 + 0.07;
    d.phX = rng.nextFloat() * twoPi; d.phY = rng.nextFloat() * twoPi; d.phA = rng.nextFloat() * twoPi;
    d.spX = 0.38 + rng.nextFloat() * 0.34; d.spY = 0.29 + rng.nextFloat() * 0.31; d.spA = 0.55 + rng.nextFloat() * 0.60;
    d.dx = rng.nextFloat() * 0.022 + 0.008; d.dy = rng.nextFloat() * 0.022 + 0.008;
    // Parallax: bigger (nearer) dots move further per card.
    d.depth = 0.08 + (d.r - 1.2) / 3.2 * 0.30;
    return d;
  });
})();

// The dots drift slowly and pulse; with parallax they pan with the pager like a camera moving through
// space. Sizes are in device pixels, as in the app's Canvas. Runs only while the page is visible.
function startBackground(canvas) {
  let tintFn = () => hex(GLOW.purple);
  let parallax = false;
  let pagerPos = () => 0;
  let frameFn = () => {};
  let time = 0, prev = 0, raf = 0;
  const frame = now => {
    raf = requestAnimationFrame(frame);
    if (prev && !reducedMotion()) time += (now - prev) * 8e-4;   // the app's 8e-10 per nanosecond
    prev = now;
    const dpr = devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, w, h);
    const color = tintFn();
    frameFn(color);
    const [r, gr, b] = color;
    const pos = pagerPos();
    const margin = 8 * dpr, wrapWidth = w + 2 * margin;
    for (const d of DOTS) {
      const panX = parallax ? mod(d.bx - pos * d.depth, 1) * wrapWidth - margin : d.bx * w;
      const x = panX + Math.sin(time * d.spX + d.phX) * d.dx * w;
      const y = (d.by + Math.cos(time * d.spY + d.phY) * d.dy) * h;
      const pulse = (1 + Math.sin(time * d.spA + d.phA)) * 0.5;
      const alpha = Math.min(1, Math.max(0, d.baseA * (0.35 + 0.65 * pulse)));
      g.fillStyle = `rgba(${Math.round(r)},${Math.round(gr)},${Math.round(b)},${alpha})`;
      g.beginPath();
      g.arc(x, y, d.r, 0, 2 * Math.PI);
      g.fill();
    }
  };
  raf = requestAnimationFrame(frame);
  return {
    setTint(fn, withParallax, posFn = () => 0) { tintFn = fn; parallax = withParallax; pagerPos = posFn; frameFn = () => {}; },
    onFrame(fn) { frameFn = fn; },
    stop() { cancelAnimationFrame(raf); },
  };
}
