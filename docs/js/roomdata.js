// The pure logic behind the room's data (blind scoring, comment diffs and unread comments, guess
// picks), ported from the app's viewmodel/RoomData.kt. No DOM or Firestore access, so
// tests/web/roomdata.test.mjs can check it with `node --test`. `me` is the member ID (null before
// joining).
//
// Shapes: votes {order: {memberId: points}}, comments {order: {memberId: text}},
// guesses {memberId: {rank: order}}. Object keys are strings, so orders and ranks compare as strings.

// All votes for the selected show, and whether blind scoring applies to them (ShowVotes).
// loaded = false while the votes or the room's switch are still on their way: then everything of
// the others' counts as hidden, without locks, so nothing flashes up.
export function showVotes({ votes, votesLoaded, blindOwn, blindRoom }) {
  if (!votesLoaded || blindRoom === null) return { votes: {}, blind: true, loaded: false };
  return { votes, blind: blindOwn || blindRoom === true, loaded: true };
}

// Blind scoring: another member's points, comment and guess on a song are shown only once you've
// scored it yourself.
export const isVisible = (sv, order, memberId, me) =>
  !sv.blind || memberId === me || (me != null && me in (sv.votes[order] ?? {}));

export const visibleVotes = (sv, me) =>
  sv.blind ? Object.fromEntries(Object.entries(sv.votes).filter(([, byId]) => me != null && me in byId)) : sv.votes;

// Members who have scored a song whose points are hidden from you (drawn as a lock): {order: Set}.
export const hiddenVoters = (sv, me) =>
  !sv.blind ? {} : Object.fromEntries(Object.entries(sv.votes)
    .filter(([, byId]) => me == null || !(me in byId))
    .map(([order, byId]) => [order, new Set(Object.keys(byId))]));

// Top-3 guesses without the others' picks of songs you haven't scored.
export const visibleGuesses = (sv, guesses, me) =>
  Object.fromEntries(Object.entries(guesses).map(([memberId, picks]) =>
    [memberId, Object.fromEntries(Object.entries(picks).filter(([, order]) => isVisible(sv, order, memberId, me)))]));

// The show's comments split for blind scoring: the ones you may read ({order: {memberId: text}}),
// and who wrote the hidden ones ({order: Set}). No locks until the votes have loaded.
export function splitComments(sv, comments, me) {
  const visible = {};
  const hidden = {};
  for (const [order, byId] of Object.entries(comments)) {
    const shown = Object.entries(byId).filter(([id]) => isVisible(sv, order, id, me));
    if (shown.length) visible[order] = Object.fromEntries(shown);
    const locked = Object.keys(byId).filter(id => !isVisible(sv, order, id, me));
    if (sv.loaded && locked.length) hidden[order] = new Set(locked);
  }
  return { visible, hidden };
}

// One comment snapshot compared with the previous one for the same room/show. prev = null for the
// first snapshot after a room/show change (a baseline: nothing in it counts as new).
// Keys are "order:memberId" (commentKey()).
export function diffComments(prev, current) {
  if (prev == null) return { baseline: true, changed: [], removed: [] };
  const changed = [];
  for (const [order, byId] of Object.entries(current)) {
    for (const [id, text] of Object.entries(byId)) {
      if (prev[order]?.[id] !== text) changed.push(commentKey(order, id));
    }
  }
  const removed = [];
  for (const [order, byId] of Object.entries(prev)) {
    for (const id of Object.keys(byId)) {
      if (!(id in (current[order] ?? {}))) removed.push(commentKey(order, id));
    }
  }
  return { baseline: false, changed, removed };
}

export const commentKey = (order, memberId) => `${order}:${memberId}`;
export const parseCommentKey = key => {
  const i = key.indexOf(":");
  return { order: key.slice(0, i), memberId: key.slice(i + 1) };
};

// ── Unread comments (web: remembered in the browser, see session.js) ──────────
// `read` maps a comment key to a fingerprint of the text that was read, so an edited comment is
// unread again. A comment is unread when it's someone else's and its text isn't the one read.

export function textFingerprint(text) {
  let h = 0x811c9dc5;   // FNV-1a, 32 bits
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// Every comment marked read: the baseline the first time a show is opened in this browser.
export function allRead(comments) {
  const read = {};
  for (const [order, byId] of Object.entries(comments)) {
    for (const [id, text] of Object.entries(byId)) read[commentKey(order, id)] = textFingerprint(text);
  }
  return read;
}

// Unread comment keys, hidden ones included (they stay unread until you've scored the song).
export function unreadKeys(comments, read, me) {
  const keys = [];
  for (const [order, byId] of Object.entries(comments)) {
    for (const [id, text] of Object.entries(byId)) {
      const key = commentKey(order, id);
      if (id !== me && read[key] !== textFingerprint(text)) keys.push(key);
    }
  }
  return keys;
}

// The unread ones you can read (blind scoring hides the rest, which aren't counted).
export const visibleUnread = (sv, comments, read, me) =>
  unreadKeys(comments, read, me).filter(key => {
    const { order, memberId } = parseCommentKey(key);
    return isVisible(sv, order, memberId, me);
  });

// `read` after reading the visible comments on one entry (order) or, with order = null, all of them.
// Entries for comments that no longer exist are dropped.
export function markRead(sv, comments, read, me, order = null) {
  const next = {};
  for (const [o, byId] of Object.entries(comments)) {
    for (const [id, text] of Object.entries(byId)) {
      const key = commentKey(o, id);
      const reading = (order == null || String(order) === o) && isVisible(sv, o, id, me);
      if (reading) next[key] = textFingerprint(text);
      else if (key in read) next[key] = read[key];
    }
  }
  return next;
}

// ── Guesses ──────────────────────────────────────────────────────────────────

// A member's top-3 picks ({rank: order}) after giving participantOrder the rank (null = no rank).
// A country holds at most one rank and a rank at most one country: drop this country from wherever
// it was, then (re)place it, overwriting the rank's previous occupant.
export function updatedGuessPicks(current, participantOrder, rank) {
  const next = Object.fromEntries(Object.entries(current).filter(([, order]) => Number(order) !== Number(participantOrder)));
  if (rank != null) next[String(rank)] = Number(participantOrder);
  return next;
}

// ── Summary (SummaryScreen.kt) ───────────────────────────────────────────────

// The show's countries by the room's total points (highest first, ties by English name as the app
// compares them), each with its guess medals {rank: how many members picked it there}.
// Pass the votes and guesses with blind scoring already applied (visibleVotes, visibleGuesses).
export function summaryRanking(participants, votes, guesses) {
  const medals = {};
  for (const picks of Object.values(guesses)) {
    for (const [rank, order] of Object.entries(picks)) {
      const m = medals[order] ??= {};
      m[rank] = (m[rank] ?? 0) + 1;
    }
  }
  return participants
    .map(p => ({
      order: p.order, country: p.country,
      total: Object.values(votes[p.order] ?? {}).reduce((a, b) => a + b, 0),
      medals: medals[p.order] ?? {},
    }))
    .sort((a, b) => b.total - a.total || (a.country < b.country ? -1 : a.country > b.country ? 1 : 0));
}

// Totals shared by two or more countries (0 points isn't a tie).
export function tiedTotals(ranked) {
  const count = new Map();
  ranked.forEach(e => count.set(e.total, (count.get(e.total) ?? 0) + 1));
  return new Set([...count].filter(([total, n]) => total > 0 && n > 1).map(([total]) => total));
}

// ── Comments ─────────────────────────────────────────────────────────────────

// Names in the app's order: Kotlin's sortedBy on strings compares UTF-16 code units, like JS's < (not
// localeCompare): capitals before lowercase, Å Ä Ö after Z.
export const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const COMMENT_MAX_LENGTH = 100;

// Strips C0 control characters (newlines and tabs included, which would break the single-line
// display) and bidi controls (which could visually reverse or spoof the text), as
// sanitizeComment() in CommentEntryDialog.kt. A convenience: the rules enforce length and no
// newlines themselves.
export const sanitizeComment = input => input.replace(/[\u0000-\u001F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");

// ── Member colours (memberColors() in CommentCarousel.kt) ─────────────────────

const OWN_ACCENT = "#9666FF";
const MEMBER_PALETTE = ["#06B6D4", "#F472B6", "#FBBF24", "#4ADE80", "#F87171", "#60A5FA", "#FB923C", "#A3E635", "#E879F9", "#94A3B8"];

// A colour per member so comments are easy to tell apart: others sorted by member ID take the
// palette in turn (golden-angle hues past its end); you are always purple.
export function memberColors(memberIds, me) {
  const colors = {};
  memberIds.filter(id => id !== me).sort().forEach((id, i) => {
    colors[id] = MEMBER_PALETTE[i] ?? `hsl(${(i * 137.508) % 360} 84% 69%)`   // the app's hsv(h, 0.55, 0.95);
  });
  if (me != null) colors[me] = OWN_ACCENT;
  return colors;
}
