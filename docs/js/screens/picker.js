// The point picker (NumberPickerDialog.kt): the 1–12 chips and, below them, the option rows
// (OptionRow: icon · one line · badge, the whole row is the tap target): "Guess as winner" (final
// only), your own comment, and the others' comments rotating (CommentCarousel.kt). Also the
// comment entry dialog (CommentEntryDialog.kt), which opens on top of the picker.
import { state, on } from "../state.js";
import { t, esc, $, toast, openDialog, ICONS } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { maybeNudge } from "../ui/rejoin.js";
import { failText } from "../ui/components.js";
import { confetti, flyingVote } from "../ui/effects.js";
import { memberColors, parseCommentKey, splitComments, sanitizeComment, COMMENT_MAX_LENGTH } from "../roomdata.js";
import * as session from "../session.js";
import { boardView } from "./points.js";
import { hex, rgba, lerpColor } from "../ui/color.js";

const GUESS_COLLAPSE_MS = 240;
const CAROUSEL_MS = 5000;
const SLIDE_MS = 350;
// The tint matches the Summary podium metals.
const MEDALS = [{ rank: 1, emoji: "🥇", tint: "#FFD60A" }, { rank: 2, emoji: "🥈", tint: "#B8C0D0" }, { rank: 3, emoji: "🥉", tint: "#C0673A" }];

// Same blue → orange ramp as heatColor() in NumberPickerDialog.kt, mixed in Oklab like Compose's lerp().
export const heatColor = points => rgba(lerpColor(hex("#3D68B8"), hex("#FF9100"), (points - 1) / 11));

const shuffled = list => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const center = el => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

// The member's initials in a tinted circle (CommentAvatar). muted = the picker's quieter look.
export const avatar = (name, color, muted = false) =>
  `<span class="cm-avatar${muted ? " muted" : ""}" style="--c:${color}">${esc(name.toUpperCase())}</span>`;

export function openPicker(order) {
  const view = boardView();
  const p = view?.participants.find(x => x.order === order);
  if (!p) return;
  const s = t();
  const me = view.me;
  const current = view.votes[order]?.[me];
  const song = [p.artist, p.song].filter(Boolean).join(" - ");
  const isFinal = state.showId === "final";
  // The others' unread comments on this entry, shown first; opening the picker reads them.
  const unreadIds = new Set(view.unread.map(parseCommentKey).filter(k => Number(k.order) === order).map(k => k.memberId));
  if (unreadIds.size) session.markCommentsRead(order);

  let afterClose = null;
  const cleanups = [];
  const { el, close } = openDialog({
    className: "picker",
    content: `
      <div class="p-title"><span class="flag">${countryFlag(p.country)} </span><span>${esc(translateCountry(state.lang, p.country))}</span></div>
      ${song ? `<div class="p-song" title="${esc(song)}"><svg class="note" viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg><span class="marquee"><span>${esc(song)}</span></span></div>` : ""}
      <div class="chips">
        ${Array.from({ length: 12 }, (_, i) => i + 1).map(v =>
          `<button class="chip${v === current ? " current" : ""}" data-points="${v}" style="background:${heatColor(v)}">${v}</button>`).join("")}
      </div>
      <div class="opt-rows">
        ${isFinal ? `<div class="opt-row guess" role="button" tabindex="0">
          <span class="opt-lead">🏆</span><span class="opt-text muted">${esc(s.guessTheWinner)}</span><span class="opt-trail"></span>
          <span class="guess-tiles">${MEDALS.map(m => `<button class="guess-tile" data-rank="${m.rank}" style="--tint:${m.tint}"></button>`).join("")}</span>
        </div>` : ""}
        <div class="opt-row own-comment" role="button" tabindex="0">
          <span class="opt-lead">💬</span><span class="opt-text muted"></span><span class="opt-trail"></span>
        </div>
        <div class="carousel opt-row-bg" hidden></div>
      </div>`,
    onClose: () => {
      cleanups.forEach(fn => fn());
      afterClose?.();
    },
  });

  // A song line too long for the picker scrolls round, the text repeated after a gap.
  const marquee = $(".p-song .marquee", el);
  if (marquee) {
    const line = marquee.firstElementChild;
    const textW = line.scrollWidth;
    if (textW > marquee.clientWidth + 1) {
      // basicMarquee's defaults: 3 rounds at 60 dp/s, 1.2 s still before each, the copy a third of
      // the box's width behind.
      const gap = marquee.clientWidth / 3;
      line.innerHTML = `${esc(song)}<span style="margin-left:${gap}px">${esc(song)}</span>`;
      const travel = textW + gap, moveMs = travel / 60 * 1000, pauseMs = 1200;
      line.animate([
        { transform: "translateX(0)", offset: 0 },
        { transform: "translateX(0)", offset: pauseMs / (pauseMs + moveMs) },
        { transform: `translateX(${-travel}px)`, offset: 1 },
      ], { duration: pauseMs + moveMs, iterations: 3 });
    }
  }

  // ── Chips ──
  el.querySelectorAll(".chip").forEach(b => b.addEventListener("click", () => {
    const points = Number(b.dataset.points);
    const from = center(b);
    const cell = document.querySelector(`.grid tbody tr[data-order="${order}"] td.c-own`);
    const to = cell && center(cell);
    // The flying number and confetti start as the picker closes, under it while it fades out
    // (like the app's overlays under the dialog window).
    afterClose = () => {
      if (to) flyingVote(points, from, to);
      if (points === 12) confetti();
    };
    close();
    session.submitVote(order, points)
      .then(() => maybeNudge())
      .catch(err => toast(failText(err, t().voteFailed)));
  }));

  // ── Guess as winner ──
  const guessRow = $(".opt-row.guess", el);
  let guessOpen = false;
  let pending = null;     // { rank, saved }: the chosen place, shown until the saved guess comes back
  let pendingTimer = null;
  const ownRank = () => boardView()?.medals[me]?.[order] ?? null;
  const savePending = () => {
    pending.saved = true;
    session.submitGuess(order, pending.rank).catch(err => toast(failText(err, t().saveFailed)));
  };
  const renderGuess = () => {
    if (!guessRow) return;
    const rank = ownRank();
    if (pending?.saved && pending.rank === rank) pending = null;
    const shown = pending ? pending.rank : rank;
    $(".opt-trail", guessRow).textContent = MEDALS.find(m => m.rank === shown)?.emoji ?? "";
    guessRow.classList.toggle("open", guessOpen);
    const picks = state.guesses[me] ?? {};
    const participants = state.shows[state.showId] ?? [];
    guessRow.querySelectorAll(".guess-tile").forEach(tile => {
      const r = Number(tile.dataset.rank);
      const holder = participants.find(x => x.order === picks[r]);
      tile.classList.toggle("this", r === rank);
      tile.innerHTML = `<span>${MEDALS[r - 1].emoji}</span>${holder ? `<span class="tile-flag">${countryFlag(holder.country)}</span>` : `<span class="tile-empty">?</span>`}`;
    });
  };
  if (guessRow) {
    const toggle = () => { guessOpen = !guessOpen; renderGuess(); };
    guessRow.addEventListener("click", toggle);
    guessRow.addEventListener("keydown", e => { if (e.target === guessRow && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(); } });
    guessRow.querySelectorAll(".guess-tile").forEach(tile => tile.addEventListener("click", e => {
      e.stopPropagation();
      if (!guessOpen) return;
      const r = Number(tile.dataset.rank);
      // Saved once the tiles have folded away, so the redraw doesn't cut the animation short.
      pending = { rank: r === ownRank() ? null : r, saved: false };
      guessOpen = false;
      renderGuess();
      clearTimeout(pendingTimer);
      pendingTimer = setTimeout(savePending, GUESS_COLLAPSE_MS);
    }));
    // Closing the picker first saves the pick on the way out.
    cleanups.push(() => { clearTimeout(pendingTimer); if (pending && !pending.saved) savePending(); });
  }

  // ── Own comment ──
  const ownRow = $(".opt-row.own-comment", el);
  const myComment = () => state.comments[order]?.[me] ?? "";
  const renderOwn = () => {
    const text = myComment();
    $(".opt-text", ownRow).textContent = text || t().leaveComment;
    $(".opt-trail", ownRow).innerHTML = text ? ICONS.edit : "";
  };
  const editComment = () => openCommentEntry(order, translateCountry(state.lang, p.country), myComment());
  ownRow.addEventListener("click", editComment);
  ownRow.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); editComment(); } });

  // ── The others' comments ──
  const carousel = commentCarousel($(".carousel", el), order, unreadIds);
  cleanups.push(carousel.stop);

  const refresh = () => {
    if (!boardView()?.participants.some(x => x.order === order)) return close();
    renderGuess();
    renderOwn();
    carousel.update();
  };
  cleanups.push(on(["comments", "guesses", "votes", "votesLoaded", "members", "blindOwn", "blindRoom", "lang"], refresh));
  refresh();
  // Like the app, the top edge stays where it first appeared, so the picker grows and shrinks
  // downwards when the comment row comes or goes.
  if (el.open) el.style.margin = `${el.getBoundingClientRect().top}px auto auto`;
  (el.querySelector(".chip.current") ?? el.querySelector(".chip"))?.focus();
}

// One line of the other members' comments on the entry: shuffled once when the picker opens (unread
// first) and then kept stable, new ones appended; every 5 s the next one slides up from below.
// Comments hidden by blind scoring show a lock instead of the text.
function commentCarousel(box, order, unreadIds) {
  let ids = null;        // display order of member IDs
  let index = 0;
  let shownId = null;
  let timer = null;

  const items = () => {
    const view = boardView();
    if (!view) return {};
    const me = view.me;
    const colors = memberColors(Object.keys(state.members), me);
    const { visible, hidden } = splitComments(view.sv, { [order]: state.comments[order] ?? {} }, me);
    const byId = {};
    for (const [id, text] of Object.entries(visible[order] ?? {})) byId[id] = { id, text, locked: false };
    for (const id of hidden[order] ?? []) byId[id] = { id, text: "", locked: true };
    delete byId[me];
    for (const c of Object.values(byId)) {
      c.name = state.members[c.id] ?? "?";
      c.color = colors[c.id] ?? "#06B6D4";
    }
    return byId;
  };

  const line = c => {
    const el = document.createElement("div");
    el.className = "opt-row carousel-line";
    el.innerHTML = `<span class="opt-lead">${avatar(c.name, c.color, true)}</span>${
      c.locked ? `<span class="opt-text lock">${ICONS.lock}</span>` : `<span class="opt-text">${esc(c.text)}</span>`}`;
    return el;
  };

  const show = (c, animate) => {
    const next = line(c);
    const old = [...box.children];
    box.append(next);
    if (animate && old.length) {
      const opts = { duration: SLIDE_MS, easing: "cubic-bezier(.4,0,.2,1)" };   // tween()'s FastOutSlowIn
      next.animate([{ transform: "translateY(100%)", opacity: 0 }, { transform: "none", opacity: 1 }], opts);
      old.forEach(o => o.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-100%)", opacity: 0 }], opts)
        .finished.then(() => o.remove(), () => o.remove()));
    } else {
      old.forEach(o => o.remove());
    }
    shownId = c.id;
  };

  const update = (advance = false) => {
    const byId = items();
    const present = Object.keys(byId);
    if (ids == null) {
      ids = [...shuffled(present.filter(id => unreadIds.has(id))), ...shuffled(present.filter(id => !unreadIds.has(id)))];
    } else {
      const kept = ids.filter(id => id in byId);
      ids = [...kept, ...shuffled(present.filter(id => !kept.includes(id)))];
    }
    box.hidden = ids.length === 0;
    if (!ids.length) { box.replaceChildren(); shownId = null; stopTimer(); return; }
    if (advance) index = (index + 1) % ids.length;
    const c = byId[ids[index % ids.length]];
    if (c.id !== shownId) show(c, advance);
    else {
      // Same comment, maybe edited or unlocked: redraw it in place.
      box.lastElementChild.replaceWith(line(c));
    }
    if (ids.length >= 2 && !timer) timer = setInterval(() => update(true), CAROUSEL_MS);
    if (ids.length < 2) stopTimer();
  };
  const stopTimer = () => { clearInterval(timer); timer = null; };
  return { update: () => update(false), stop: stopTimer };
}

// Writing or editing your own comment: one line of up to 100 characters (wrapped while editing),
// control and bidi characters stripped as you type. Empty text removes the comment.
function openCommentEntry(order, countryName, initial) {
  const s = t();
  let field;
  const confirm = () => {
    session.submitComment(order, field.value.trim()).catch(err => toast(failText(err, t().saveFailed)));
  };
  const { el, close } = openDialog({
    className: "comment-entry",
    title: `${s.commentDialogTitle} — ${countryName}`,
    content: `
      <textarea class="comment-field" rows="2" enterkeyhint="done" spellcheck="true" autocapitalize="none">${esc(initial)}</textarea>
      <div class="comment-count"></div>`,
    buttons: [{ label: "OK", kind: "text", action: () => confirm() }],
  });
  field = $(".comment-field", el);
  const count = $(".comment-count", el);
  let last = field.value;
  const updateCount = () => {
    count.textContent = `${field.value.length}/${COMMENT_MAX_LENGTH}`;
    count.classList.toggle("near", field.value.length >= COMMENT_MAX_LENGTH - 10);
  };
  field.addEventListener("input", () => {
    const clean = sanitizeComment(field.value);
    if (clean.length > COMMENT_MAX_LENGTH) {
      // Refuse the keystroke rather than cutting the end off (CommentEntryDialog.kt).
      const caret = Math.max(0, field.selectionStart - (field.value.length - last.length));
      field.value = last;
      field.setSelectionRange(caret, caret);
    } else if (clean !== field.value) {
      const caret = Math.max(0, field.selectionStart - (field.value.length - clean.length));
      field.value = clean;
      field.setSelectionRange(caret, caret);
    }
    last = field.value;
    updateCount();
  });
  field.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); confirm(); close(); }
  });
  updateCount();
  // The cursor starts at the end; an empty field takes the focus (and the keyboard) at once.
  field.setSelectionRange(field.value.length, field.value.length);
  if (!initial) setTimeout(() => field.focus(), 50);
}
