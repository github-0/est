// Voting tab (the app's PointsScreen.kt): participants in running order with every member's points,
// unread-comment badges and guess medals; the point picker with its option rows (picker.js); the
// comment feed sheet (feed.js); the flying vote and confetti.
//
// The board is redrawn as a whole on every change; everything that animates for longer (picker,
// sheet, overlays) lives outside it, and score flashes resume where they were (flashAt).
import { state, on } from "../state.js";
import { t, esc, $, ICONS } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { showVotes, visibleVotes, hiddenVoters, visibleGuesses, visibleUnread, parseCommentKey, byCodePoint } from "../roomdata.js";
import { openPicker } from "./picker.js";
import { mountFeed } from "./feed.js";

const FLASH_MS = 1000;

export function mount(el) {
  // What each other member's cell showed ("lock", "—" or the points), to flash changes. Null until
  // the first snapshot from the server or with something in it, so the first load doesn't flash
  // (an empty cache snapshot can come first) but the first score after it does.
  let known = null;
  const flashAt = new Map();   // "order:memberId" → when its flash started
  el.innerHTML = `<div class="board-host"></div>`;
  const host = $(".board-host", el);
  const feed = mountFeed(el);
  // A page wider than the window (from 600 px, points.css): the board fits the window and scrolls inside.
  // The page would be the board (table plus margins and border, at least 600 px) plus, from 640 px, html's
  // scrollbar-wide left margin (app.css); it's compared with the window less a scrollbar either way, so the
  // switch can't flip back and forth when the page's scrollbar goes with it.
  const fit = () => {
    const table = host.querySelector("table.grid");
    const sbw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sbw")) || 0;
    const page = table && Math.max(table.offsetWidth + BOARD_INSET, 600) + (innerWidth >= 640 ? sbw : 0);
    el.classList.toggle("too-wide", !!table && page > innerWidth - sbw);
  };
  const render = () => {
    const view = boardView();
    if (view) trackFlashes(view);
    renderBoard(host, view, flashAt, fit);
    feed.update(view);
  };
  const trackFlashes = view => {
    if (!view.sv.loaded) return;
    const shown = new Map();
    for (const p of view.participants) {
      for (const [id] of view.members) {
        if (id === view.me) continue;
        const key = `${p.order}:${id}`;
        shown.set(key, view.hidden[p.order]?.has(id) ? "lock" : String(view.votes[p.order]?.[id] ?? "—"));
      }
    }
    if (known) {
      const now = performance.now();
      // A visible score changing or a lock appearing on an empty cell flashes; a lock turning into
      // the score (you scored the song) or a score turning into a lock doesn't.
      for (const [key, now_] of shown) {
        const was = known.get(key);
        if (was === undefined || was === "lock") continue;
        if (now_ === "lock" ? was === "—" : now_ !== was) flashAt.set(key, now);
      }
    }
    if (known || state.votesSynced || [...shown.values()].some(v => v !== "—")) known = shown;
  };
  // Where the page is, when the page scrolls rather than the table (desktop widths).
  const onScroll = () => {
    const wrap = host.querySelector(".table-wrap");
    if (wrap && pageScrolls(wrap)) savedScroll = { left: scrollX, top: scrollY };
  };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", fit);
  const offs = [
    () => removeEventListener("scroll", onScroll),
    () => removeEventListener("resize", fit),
    on(["votes", "votesLoaded", "comments", "guesses", "commentRead", "commentSeenAt", "members", "showId", "shows",
      "lang", "blindOwn", "blindRoom"], render),
  ];
  render();
  return () => { offs.forEach(off => off()); feed.unmount(); };
}

// Own member first, then the rest alphabetically (the app's column order).
function sortedMembers() {
  return Object.entries(state.members)
    .sort(([a, an], [b, bn]) => (a === state.memberId ? -1 : b === state.memberId ? 1 : byCodePoint(an, bn)));
}

// Everything the board, picker and feed show, with blind scoring applied (MainViewModel's flows).
export function boardView() {
  const participants = state.shows[state.showId] ?? [];
  if (!state.showId || participants.length === 0) return null;
  const me = state.memberId;
  const sv = showVotes(state);
  const guesses = visibleGuesses(sv, state.guesses, me);
  // memberId → {order → rank}
  const medals = Object.fromEntries(Object.entries(guesses).map(([id, picks]) =>
    [id, Object.fromEntries(Object.entries(picks).map(([rank, order]) => [order, Number(rank)]))]));
  const unread = visibleUnread(sv, state.comments, state.commentRead, me);
  const unreadByOrder = {};
  unread.forEach(k => { const { order } = parseCommentKey(k); unreadByOrder[order] = (unreadByOrder[order] ?? 0) + 1; });
  return {
    participants, me, sv, members: sortedMembers(),
    votes: visibleVotes(sv, me), hidden: hiddenVoters(sv, me), guesses, medals, unread, unreadByOrder,
  };
}

export const MEDAL_DOTS = ["", "linear-gradient(#FFF4A3,#FFD60A)", "linear-gradient(#F4F6FA,#B8C0D0)", "linear-gradient(#F0A27A,#C0673A)"];
const medalDot = rank => rank >= 1 && rank <= 3 ? `<i class="medal-dot" style="background:${MEDAL_DOTS[rank]}"></i>` : "";

let savedScroll = { left: 0, top: 0 };
const pageScrolls = wrap => getComputedStyle(wrap).overflowY === "visible";
// The board's side margins and border in a wide window (points.css): 2 × 12 + 2 × 1 px.
const BOARD_INSET = 26;

// fit() sets the scroll mode for the new table's width before the scroll position is put back.
function renderBoard(host, view, flashAt, fit) {
  const s = t();
  if (!view) {
    host.innerHTML = `<p class="status">${esc(state.showsLoaded && !Object.values(state.shows).some(p => p.length) ? s.noShows : s.pickShow)}</p>`;
    fit();
    return;
  }
  const { participants, me, members, votes, hidden, medals, unreadByOrder } = view;
  const scored = participants.filter(p => votes[p.order]?.[me] != null).length;
  const unscoredShare = 100 - (scored / participants.length) * 100;
  // The list scrolls inside the board (banner and header stay, like the app's LazyColumn); its
  // position survives redraws and, like NavGraph's saveState, leaving the tab. From 600 px the page
  // scrolls instead (points.css): the window keeps its place through redraws, and mount() saves it.
  const oldWrap = host.querySelector(".table-wrap");
  if (oldWrap && !pageScrolls(oldWrap)) savedScroll = { left: oldWrap.scrollLeft, top: oldWrap.scrollTop };
  // Where the progress line is now (mid-slide included), so the new one slides on from there.
  const oldLine = host.querySelector(".progress i");
  const fromClip = oldLine && getComputedStyle(oldLine).clipPath;
  const now = performance.now();

  const head = members.map(([id, name]) =>
    `<th class="${id === me ? "c-own own" : ""}">${esc(name.toUpperCase())}</th>`).join("");
  const rows = participants.map(p => {
    const cells = members.map(([id]) => {
      const own = id === me;
      const locked = !own && hidden[p.order]?.has(id);
      const pts = votes[p.order]?.[id];
      const since = now - (flashAt.get(`${p.order}:${id}`) ?? -Infinity);
      // A flash that's still running resumes where it was (negative delay) after a redraw.
      const flash = !own && since < FLASH_MS ? ` style="--flash-delay:${-Math.round(since)}ms"` : "";
      const cls = [own ? "c-own own" : "", locked ? "locked" : pts == null ? "empty" : "", flash ? "flash" : ""]
        .filter(Boolean).join(" ");
      const content = locked ? ICONS.lock : `<span class="v">${pts ?? "—"}</span>`;
      return `<td class="${cls}"${flash}><span class="cell">${medalDot(medals[id]?.[p.order])}${content}</span></td>`;
    }).join("");
    const name = translateCountry(state.lang, p.country);
    const unread = unreadByOrder[p.order] ?? 0;
    return `<tr data-order="${p.order}" tabindex="0">
      <td class="c-rank">${p.order}</td>
      <td class="c-country" title="${esc(name)}"><span class="flag-wrap"><span class="flag">${countryFlag(p.country)}</span>${
        unread ? `<span class="unread-badge">${unread}</span>` : ""}</span><span class="cname">${esc(name)}</span></td>
      ${cells}</tr>`;
  }).join("");

  host.innerHTML = `
    <div class="board">
      <div class="voting-banner">
        <div class="row">${esc(s.votingOn)} <span class="grad">${esc(s.showTitle[state.showId])}</span></div>
        <div class="progress"><i style="clip-path:inset(0 ${unscoredShare}% 0 0)"></i></div>
      </div>
      <div class="table-wrap">
        <table class="grid" style="--n:${members.length}">
          <colgroup><col class="col-rank"><col class="col-country">${members.map(() => `<col class="col-score">`).join("")}</colgroup>
          <thead><tr><th class="c-rank c-hash" colspan="2">#</th>${head}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
  fit();
  const wrap = $(".table-wrap", host);
  // Listened to in both modes: a resize can switch a wide window to the board scrolling itself.
  wrap.addEventListener("scroll", () => { savedScroll = { left: wrap.scrollLeft, top: wrap.scrollTop }; }, { passive: true });
  if (!pageScrolls(wrap)) {
    wrap.scrollLeft = savedScroll.left;
    wrap.scrollTop = savedScroll.top;
  } else if (!oldWrap) {
    scrollTo(savedScroll.left, savedScroll.top);
  }
  const line = $(".progress i", host);
  const toClip = getComputedStyle(line).clipPath;
  if (fromClip && fromClip !== toClip) line.animate([{ clipPath: fromClip }, { clipPath: toClip }], { duration: 500, easing: "cubic-bezier(.4,0,.2,1)" });   // the app's tween(500)
  host.querySelectorAll("tbody tr").forEach(tr => {
    const order = Number(tr.dataset.order);
    tr.addEventListener("click", () => openPicker(order));
    tr.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(order); } });
  });
}
