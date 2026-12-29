// Summary tab (the app's SummaryScreen.kt): the show's countries by the room's total points, ties
// alphabetical. The top three stand on a podium of slanted metal strips (2 · 1 · 3), the rest
// follow in a list. With blind scoring only songs you've scored count the others' points.
//
// Elements are kept per country and updated in place, so podium places slide (left/width
// transitions) and list rows move to their new place (FLIP) instead of jumping. A total that
// changes flashes; a country that moves between podium and list keeps its flash where it was.
import { state, on } from "../state.js";
import { t, esc, $, ICONS } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { showVotes, visibleVotes, visibleGuesses, summaryRanking, tiedTotals } from "../roomdata.js";
import { MEDAL_DOTS } from "./points.js";
import { criticalSpring } from "../ui/anim.js";

const FLASH_MS = 1000;
const MOVE = criticalSpring(200);   // spring(stiffness = StiffnessLow): podium moves, list placement
const FADE = criticalSpring(400);   // animateItem's default fade in and out (StiffnessMediumLow)
const RANK_TO_SLOT = [1, 0, 2];   // screen positions left to right hold ranks 2, 1, 3
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function mount(el) {
  el.innerHTML = `
    <div class="podium" hidden>
      ${[1, 0, 2].map((rankIndex, slot) => `
        <div class="strip slot-${slot} m${rankIndex + 1}"><span class="strip-rank">${rankIndex + 1}</span><i class="shine"></i></div>`).join("")}
    </div>
    <div class="sum-head" hidden></div>
    <div class="sum-list"></div>`;
  el.style.setProperty("--move", `${MOVE.duration}ms ${MOVE.easing}`);
  el.style.setProperty("--fade", `${FADE.duration}ms ${FADE.easing}`);
  const podium = $(".podium", el);
  const head = $(".sum-head", el);
  const list = $(".sum-list", el);
  const podiumEls = new Map();   // country → podium entry
  const rowEls = new Map();      // country → list row

  // Flashes (rememberFlashStamps): when each country's total last changed. No flashes until a
  // snapshot with votes in it has been shown, so the first load doesn't light everything up.
  const known = new Map();
  const flashAt = new Map();
  let loaded = false;
  let settled = false;           // countries on the podium when it first appears don't play the entrance
  let leader = null;

  const render = () => {
    const participants = state.shows[state.showId] ?? [];
    const me = state.memberId;
    const sv = showVotes(state);
    const votes = visibleVotes(sv, me);
    const showMedals = state.showId === "final";
    const ranked = summaryRanking(participants, votes, showMedals ? visibleGuesses(sv, state.guesses, me) : {});
    const tied = tiedTotals(ranked);
    const now = performance.now();
    const changed = new Set();
    for (const e of ranked) {
      const was = known.get(e.country);
      known.set(e.country, e.total);
      if (loaded && was !== undefined && was !== e.total) { flashAt.set(e.country, now); changed.add(e.country); }
    }
    if (Object.keys(votes).length) loaded = true;

    const showPodium = ranked.length >= 3;
    podium.hidden = !showPodium;
    renderPodium(showPodium ? ranked.slice(0, 3) : [], tied, showMedals, changed);
    head.hidden = !(ranked.length > 3 || !showPodium);
    renderHead(showMedals);
    renderList(showPodium ? ranked.slice(3) : ranked, showPodium ? 4 : 1, showMedals, changed);
    settled = true;

    // A new leader scrolls back to the top (the app's scrollToItem(0)).
    const first = ranked[0]?.country ?? null;
    if (leader !== null && first !== leader) scrollTo(0, 0);
    leader = first;
  };

  // Starts (or resumes, for a country that just moved) a total's flash: a disc fading out.
  const flash = (entryEl, country, restart) => {
    const since = performance.now() - (flashAt.get(country) ?? -Infinity);
    if (since >= FLASH_MS || !(restart || entryEl.dataset.fresh)) return;
    const disc = $(".flash-disc", entryEl);
    disc.getAnimations().forEach(a => a.cancel());
    disc.animate([{ opacity: 1 - since / FLASH_MS }, { opacity: 0 }],
      { duration: FLASH_MS - since, easing: "cubic-bezier(.4,0,.2,1)" });
  };

  const renderPodium = (top3, tied, showMedals, changed) => {
    const keep = new Set(top3.map(e => e.country));
    for (const [country, node] of podiumEls) if (!keep.has(country)) { node.remove(); podiumEls.delete(country); }
    top3.forEach((e, rankIndex) => {
      let node = podiumEls.get(e.country);
      if (!node) {
        node = document.createElement("div");
        node.className = "p-entry";
        node.innerHTML = `
          <div class="p-rankline"><span class="p-tie">${ICONS.link}</span></div>
          <div class="p-mid"><span class="p-flag"></span><span class="p-name"></span>
            <span class="p-total"><i class="flash-disc"></i><span class="num"></span></span></div>
          <div class="p-medals"></div>`;
        node.dataset.fresh = "1";
        podium.append(node);
        podiumEls.set(e.country, node);
        if (settled && !reducedMotion()) {
          node.animate([{ opacity: 0, transform: "translateY(24px)" }, { opacity: 1, transform: "none" }],
            { duration: 450, easing: "cubic-bezier(.4,0,.2,1)" });
        }
      }
      node.className = `p-entry slot-${RANK_TO_SLOT[rankIndex]} m${rankIndex + 1}${rankIndex === 0 ? " winner" : ""}${tied.has(e.total) ? " tied" : ""}`;
      $(".p-flag", node).textContent = countryFlag(e.country);
      $(".p-name", node).textContent = translateCountry(state.lang, e.country).toUpperCase();
      $(".num", node).textContent = e.total;
      $(".p-medals", node).innerHTML = showMedals ? medalDots(e.medals) : "";
      flash(node, e.country, changed.has(e.country));
      delete node.dataset.fresh;
    });
  };

  const renderHead = showMedals => {
    const s = t();
    head.innerHTML = `<span class="s-rank"></span><span class="s-name">${esc(s.countryHeader)}</span>${
      showMedals ? `<span class="s-medals">${esc(s.medalsHeader)}</span>` : ""}<span class="s-total">${esc(s.totalPointsHeader)}</span>`;
  };

  const renderList = (entries, firstRank, showMedals, changed) => {
    const before = new Map([...rowEls].map(([country, row]) => [country, row.offsetTop]));
    const keep = new Set(entries.map(e => e.country));
    const motion = !reducedMotion();
    // A row that leaves (e.g. climbing onto the podium) fades out where it was, above the others.
    for (const [country, row] of rowEls) {
      if (keep.has(country)) continue;
      rowEls.delete(country);
      if (!motion) { row.remove(); continue; }
      row.classList.add("leaving");
      row.style.top = `${row.offsetTop}px`;
      list.append(row);
      row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE.duration, easing: FADE.easing, fill: "forwards" })
        .finished.then(() => row.remove(), () => row.remove());
    }
    entries.forEach((e, i) => {
      let row = rowEls.get(e.country);
      if (!row) {
        row = document.createElement("div");
        row.className = "s-row";
        row.innerHTML = `<span class="s-rank"></span><span class="s-name"></span><span class="s-medals"></span>
          <span class="s-total"><span class="num-wrap"><i class="flash-disc"></i><span class="num"></span></span></span>`;
        row.dataset.fresh = "1";
        rowEls.set(e.country, row);
      }
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null);
      $(".s-rank", row).textContent = firstRank + i;
      $(".s-name", row).textContent = `${countryFlag(e.country)} ${translateCountry(state.lang, e.country)}`;
      const medals = $(".s-medals", row);
      // Like MedalDots: a row without medals draws nothing, not even the 8 dp gap.
      medals.innerHTML = showMedals ? medalDots(e.medals) : "";
      medals.hidden = !medals.innerHTML;
      $(".num", row).textContent = e.total;
    });
    entries.forEach(e => {
      const row = rowEls.get(e.country);
      const was = before.get(e.country);
      if (motion && was !== undefined && was !== row.offsetTop) {
        // Rows are opaque, so moving rows would hide each other where they cross: while it moves a row
        // drops its background (both texts show through) and is lifted above the rows standing still.
        const moving = { zIndex: 1, backgroundColor: "transparent" };
        row.animate([{ transform: `translateY(${was - row.offsetTop}px)`, ...moving }, { transform: "none", ...moving }], MOVE);
      } else if (motion && was === undefined && settled) {
        row.animate([{ opacity: 0 }, { opacity: 1 }], FADE);
      }
      flash(row, e.country, changed.has(e.country));
      delete row.dataset.fresh;
    });
  };

  // Every 2–6 s a light band sweeps across one strip, never the same one twice in a row.
  let shineTimer = 0;
  let lastShine = -1;
  const shine = () => {
    shineTimer = setTimeout(() => {
      let i;
      do i = Math.floor(Math.random() * 3); while (i === lastShine);
      lastShine = i;
      if (!podium.hidden) {
        $(`.slot-${i} .shine`, podium).animate([{ left: "-105px" }, { left: "calc(100% + 45px)" }], { duration: 900, easing: "linear" });
      }
      shine();
    }, 2000 + Math.random() * 4000);
  };
  if (!reducedMotion()) shine();

  const off = on(["votes", "votesLoaded", "guesses", "members", "showId", "shows", "lang", "blindOwn", "blindRoom"], render);
  render();
  return () => { off(); clearTimeout(shineTimer); };
}

// Guess medals as a metal dot plus count per rank, e.g. ● 3 ● 1.
const medalDots = medals => [1, 2, 3].filter(r => medals[r]).map(r =>
  `<span class="m-group"><i class="m-dot" style="background:${MEDAL_DOTS[r]}"></i>${medals[r]}</span>`).join("");
