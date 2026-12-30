// Startup, sign-in and the room session: entering and leaving rooms, the room's live listeners,
// the presence heartbeat and the connection status. The web counterpart of MainViewModel.
import * as repo from "./repo.js";
import { store, envStore, testMode, openedLink } from "./env.js";
import { state, set, on, SHOW_IDS } from "./state.js";
import { firebaseConfig } from "../firebase-config.js";
import { parsePersonalLink, clearHash } from "./identity.js";
import { setView } from "./ui/router.js";
import {
  showVotes, diffComments, allRead, unreadKeys, markRead, parseCommentKey, updatedGuessPicks,
} from "./roomdata.js";

// Every heartbeat reaches each presence listener in the room, and was most of a show night's reads
// at 3 min; hence the slower beat, and the listener only on Settings (watchPresence below).
const HEARTBEAT_MS = 10 * 60 * 1000;
export const ONLINE_MS = 12 * 60 * 1000;     // a member counts as online if their heartbeat is newer than this
const OFFLINE_GRACE_MS = 10 * 1000;   // same as the app

let roomUnsubs = [];
let showUnsubs = [];       // the selected show's votes, comments and guesses
let readKey = null;        // where the selected show's read comments are remembered
let heartbeatTimer = null;
let offlineTimer = null;
let removedHandler = () => {};
// A personal link this page was opened with. The rejoin code leaves the address bar at once, before any
// dialog or tab adds a history entry that would copy the address.
let pendingLink = parsePersonalLink("#" + openedLink);
if (pendingLink) clearHash();
// A personal link opened in a tab that already shows the app changes only the "#…" part, which
// doesn't load the page again: reload, so it's handled as on a fresh start. The link leaves the
// address before the reload and reaches it through sessionStorage: a reload of the address with
// the link left its history entry holding the code in Chromium.
addEventListener("hashchange", () => {
  const link = parsePersonalLink(location.hash);
  if (!link) return;
  clearHash();
  try { sessionStorage.setItem("est.openedLink", link.hash); } catch { /* the link is lost; the page still reloads */ }
  location.reload();
});
let linkHandler = null;

// Hooks for the UI: what to do when the creator removes us, and how to confirm a personal link.
export function onRemoved(fn) { removedHandler = fn; }
export function onPersonalLink(fn) { linkHandler = fn; }

// ── Startup ──────────────────────────────────────────────────────────────────

export function start() {
  if (!firebaseConfig.apiKey) return set({ phase: "error", errorKey: "configMissing" });
  addEventListener("online", updateConnection);
  addEventListener("offline", updateConnection);
  updateConnection();
  repo.init(firebaseConfig);

  let showsWatched = false;
  // Anonymous auth persists in the browser, so a returning visitor keeps the same Firebase ID and
  // with it the links to their members.
  repo.onAuth(async user => {
    if (!user) {
      // Also covers the account being deleted mid-session: drop the room and sign in afresh.
      if (state.firebaseId) exitRoom();
      set({ firebaseId: null });
      signInWithRetry();
      return;
    }
    if (state.firebaseId === user.uid) return;
    if (state.firebaseId) exitRoom();
    set({ firebaseId: user.uid });
    if (!showsWatched) {
      showsWatched = true;
      repo.watchShows(onShows, fromCache => { set({ serverConnected: !fromCache }); updateConnection(); });
      repo.watchResultsDoc((available, year) => set({ resultsAvailable: available, resultsYear: year }));
    }
    await restoreRoom();
    set({ phase: "ready" });
    if (pendingLink) {
      const link = pendingLink;
      pendingLink = null;
      openPersonalLink(link);
    }
  });
}

// The first sign-in needs the network. Like the app, a failure shows the UI anyway (offline) and
// tries again every 5 s.
function signInWithRetry() {
  repo.signIn().catch(() => {
    set({ phase: "ready" });
    setTimeout(signInWithRetry, 5000);
  });
}

function onShows(shows, year) {
  set({ shows, year, showsLoaded: true });
  // A selected show that has no participants (e.g. hidden by admin.py) is dropped, like the app.
  if (state.showId && !(shows[state.showId]?.length > 0)) selectShow(null);
}

// The "Offline" tag appears once the connection has been lost for OFFLINE_GRACE_MS: the browser
// reports no network, or the shows listener hasn't confirmed a server connection (also before
// sign-in completes). The grace period covers the cache-only snapshots at startup too.
function updateConnection() {
  if (navigator.onLine && state.serverConnected) {
    clearTimeout(offlineTimer);
    offlineTimer = null;
    set({ offline: false });
  } else if (!state.offline && !offlineTimer) {
    offlineTimer = setTimeout(() => { offlineTimer = null; set({ offline: true }); }, OFFLINE_GRACE_MS);
  }
}

// Re-enters the saved room if this browser is still linked to a member that exists there.
async function restoreRoom() {
  const code = envStore.get("roomCode");
  if (!code) return;
  try {
    const link = await repo.getLink(code);
    const member = link && await repo.getMember(code, link.memberId);
    if (member) {
      const room = await repo.getRoom(code);
      enterRoom(code, link.memberId, member.username, link.rejoinCode, room?.lastActivityAt ?? null, true);
      return;
    }
    // No longer a member there: forget it and start on the room choice, like the app.
    envStore.set("roomCode", null);
    return;
  } catch { /* offline or no access: the join form, to try again */ }
  setView("join");
}

// ── Joining, creating, rejoining ─────────────────────────────────────────────

// Throws "notFound" or "taken" (then the UI offers rejoining with a code).
export async function joinRoom(code, username) {
  if (!(await repo.roomExists(code))) throw new Error("notFound");
  // Already a member here from this browser (e.g. after leaving): come back, renamed if needed.
  const link = await repo.getLink(code);
  const member = link && await repo.getMember(code, link.memberId);
  if (member) {
    if (member.username !== username) await repo.renameMember(code, link.memberId, member.username, username);
    enterRoom(code, link.memberId, username, link.rejoinCode, null);
    return;
  }
  const { memberId, rejoinCode } = await repo.joinAsNewMember(code, username);
  enterRoom(code, memberId, username, rejoinCode, null);
}

export async function createRoom(username, creatorCode) {
  const { code, memberId, rejoinCode } = await repo.createRoom(username, creatorCode);
  enterRoom(code, memberId, username, rejoinCode, null);
}

// With the rejoin code alone (typed, or from a personal link): its lookup record names the room
// and member. Throws "wrongRejoinCode" when there's no such code, or the member has been removed
// (the rules then refuse the link).
export async function rejoinWithCode(rejoinCode) {
  const found = await repo.lookupRejoinCode(rejoinCode);
  if (!found) throw new Error("wrongRejoinCode");
  if (state.roomCode) leaveRoom();
  await repo.linkToMember(found.room, found.memberId, rejoinCode);
  const member = await repo.getMember(found.room, found.memberId);
  if (!member) throw new Error("wrongRejoinCode");
  enterRoom(found.room, found.memberId, member.username, rejoinCode, null);
}

// A personal link opened in this page: enter straight away if this browser already is that
// member, otherwise let the UI ask "Rejoin room …?" (with the room the rejoin code belongs to), or
// say the code doesn't work (null).
async function openPersonalLink(link) {
  let found = null;
  try {
    found = await repo.lookupRejoinCode(link.rejoinCode);
    if (found && state.roomCode === found.room && state.memberId === found.memberId) return;
    const current = found && await repo.getLink(found.room);
    if (current?.memberId === found.memberId) {
      const member = await repo.getMember(found.room, found.memberId);
      if (member) {
        if (state.roomCode) exitRoom();
        enterRoom(found.room, found.memberId, member.username, current.rejoinCode, null, true);
        return;
      }
    }
  } catch { /* fall through to asking */ }
  linkHandler?.(found ? { ...link, code: found.room } : null);
}

export async function rename(newName) {
  await repo.renameMember(state.roomCode, state.memberId, state.username, newName);
  set({ username: newName });
  store.set("username", newName);
}

export const removeMember = (memberId, username) => repo.removeMember(state.roomCode, memberId, username);

export const setRoomBlindScoring = enabled => repo.setRoomBlindScoring(state.roomCode, enabled);

export function setBlindOwn(enabled) {
  store.set("blindScoring", enabled ? "1" : null);
  set({ blindOwn: enabled });
}

// ── The room session ─────────────────────────────────────────────────────────

// `cached`: the browser has been in the room before (a saved room restored, a personal link it already is), so the
// cache holds its members and may show them offline. After a join the cache holds only our own member doc: the
// members wait for the server, so the others' pills don't pop in beside ours a moment later.
function enterRoom(code, memberId, username, rejoinCode, lastActivityAt, cached = false) {
  // Restore the saved show only when coming back to the room it was picked in.
  const sameRoom = envStore.get("lastRoom") === code;
  envStore.set("roomCode", code);
  envStore.set("lastRoom", code);
  store.set("username", username);
  if (!sameRoom) envStore.set("showId", null);
  set({
    roomCode: code, memberId, username, rejoinCode,
    members: {}, membersLoaded: false, presence: {}, creatorMemberId: null, blindRoom: null,
  });
  repo.touchRoom(code, lastActivityAt);

  roomUnsubs = [
    repo.watchMembers(code, (members, fromCache) => {
      // Our member doc is gone on the server: the creator removed us.
      if (!fromCache && !(memberId in members)) return removed();
      if (fromCache && !cached && !state.membersLoaded) return;
      set({ members, membersLoaded: true, username: members[memberId] ?? state.username });
    }, onRoomError),
    repo.watchRoom(code, room => set({
      creatorMemberId: room.creatorMemberId ?? null,
      blindRoom: room.blindScoring === true,
    }), () => {}),
  ];
  syncPresence();
  startHeartbeat();
  selectShow(sameRoom ? envStore.get("showId") : null, true);
}

// Being removed by the room creator revokes read access, so listeners fail with permission-denied.
function onRoomError(err) {
  if (err?.code === "permission-denied") removed();
}

function removed() {
  if (!state.roomCode) return;
  exitRoom();
  set({ view: "join" });
  removedHandler();
}

export function leaveRoom() {
  if (state.roomCode && state.memberId) repo.clearPresence(state.roomCode, state.memberId);
  exitRoom();
  set({ view: "join" });
}

function exitRoom() {
  roomUnsubs.forEach(unsub => unsub());
  roomUnsubs = [];
  stopShowData();
  stopHeartbeat();
  envStore.set("roomCode", null);
  set({
    roomCode: null, memberId: null, username: null, rejoinCode: null, members: {}, membersLoaded: false,
    presence: {}, creatorMemberId: null, blindRoom: null, ...EMPTY_SHOW_DATA,
  });
  syncPresence();
}

// ── Presence listener: only while Settings (the members card) is on screen ──
// The times stay in state while it's off; isOnline() compares them with the clock, so an old time
// shows its member away, and the listener's first snapshots replace them when it starts again.

let presenceUnsub = null;
let presenceWanted = false;

export function watchPresence(want) {
  presenceWanted = want;
  syncPresence();
}

function syncPresence() {
  const want = presenceWanted && state.roomCode != null && document.visibilityState === "visible";
  if (want && !presenceUnsub) presenceUnsub = repo.watchPresence(state.roomCode, presence => set({ presence }));
  if (!want && presenceUnsub) { presenceUnsub(); presenceUnsub = null; }
}

// ── Presence heartbeat (only while the page is visible, like the app in the foreground) ──

function startHeartbeat() {
  stopHeartbeat();
  if (document.visibilityState !== "visible" || !state.roomCode) return;
  repo.sendHeartbeat(state.roomCode, state.memberId);
  heartbeatTimer = setInterval(() => repo.sendHeartbeat(state.roomCode, state.memberId), HEARTBEAT_MS);
}

function stopHeartbeat() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

document.addEventListener("visibilitychange", () => {
  if (!state.roomCode) return;
  syncPresence();
  if (document.visibilityState === "visible") startHeartbeat();
  else stopHeartbeat();
});

// Online state goes stale without any snapshot arriving: a tick every 30 s re-renders it.
export const onlineTick = { listeners: new Set() };
setInterval(() => onlineTick.listeners.forEach(fn => fn()), 30 * 1000);   // PRESENCE_RECHECK_MS

export const isOnline = memberId =>
  memberId === state.memberId || Date.now() - (state.presence[memberId] ?? 0) < ONLINE_MS;

// ── Shows and votes ──────────────────────────────────────────────────────────

export function selectShow(showId, force = false) {
  if (!force && state.showId === showId) return;
  envStore.set("showId", showId);
  set({ showId });
  watchShowData();
}

const EMPTY_SHOW_DATA = {
  votes: {}, votesLoaded: false, votesSynced: false, comments: {}, commentsLoaded: false, guesses: {}, commentRead: {}, commentSeenAt: {},
};

function stopShowData() {
  showUnsubs.forEach(unsub => unsub());
  showUnsubs = [];
  readKey = null;
}

// Votes, comments and guesses of the selected show.
//
// Unread comments (the flag badges and the feed's NEW tags) are remembered in this browser per room,
// member and show, unlike the app, which keeps them in memory only: phone browsers often reload a
// tab in the background, and comments written while you were away should still show as new. The
// first time a show is opened here, everything already there counts as read (the app's baseline),
// until a snapshot from the server confirms it (the first one may come from an empty cache).
function watchShowData() {
  stopShowData();
  set(EMPTY_SHOW_DATA);
  const { roomCode, showId, memberId } = state;
  if (!roomCode || !showId || !SHOW_IDS.includes(showId)) return;
  readKey = `commentsRead:${testMode ? "test:" : ""}${roomCode}:${memberId}:${showId}`;
  const key = readKey;
  let saved = null;
  try { saved = JSON.parse(store.get(key)); } catch { /* none or unreadable: start afresh */ }
  let baseline = saved == null;
  let previous = null;
  showUnsubs = [
    repo.watchVotes(roomCode, showId, (votes, fromCache) =>
      set({ votes, votesLoaded: true, votesSynced: state.votesSynced || !fromCache }), onRoomError),
    repo.watchGuesses(roomCode, showId, guesses => set({ guesses }), onRoomError),
    repo.watchComments(roomCode, showId, (comments, fromCache) => {
      // The saved state at first, then whatever markCommentsRead() has made of it.
      let read = previous == null ? saved ?? {} : state.commentRead;
      if (baseline) {
        read = allRead(comments);
        if (!fromCache) baseline = false;
      } else if (!fromCache) {
        // Forget comments that are gone (only from server snapshots: a cached one may be stale).
        read = Object.fromEntries(Object.entries(read).filter(([k]) => {
          const { order, memberId: id } = parseCommentKey(k);
          return comments[order]?.[id] != null;
        }));
      }
      // When each comment was seen arriving (for the feed's Latest tab). On the first snapshot only
      // the unread ones have arrived since the last visit; the rest are left out, as in the app.
      const diff = diffComments(previous, comments);
      previous = comments;
      const now = Date.now();
      let seenAt;
      if (diff.baseline) {
        seenAt = Object.fromEntries(unreadKeys(comments, read, memberId).map(k => [k, now]));
      } else {
        seenAt = { ...state.commentSeenAt };
        diff.removed.forEach(k => delete seenAt[k]);
        diff.changed.forEach(k => { seenAt[k] = now; });
      }
      saveRead(key, read);
      set({ comments, commentsLoaded: true, commentRead: read, commentSeenAt: seenAt });
    }, onRoomError),
  ];
}

function saveRead(key, read) {
  if (key === readKey) store.set(key, JSON.stringify(read));
}

// Opening an entry's picker reads its comments (order), the open feed reads all (order = null).
// Comments hidden by blind scoring stay unread.
export function markCommentsRead(order = null) {
  if (!readKey) return;
  const read = markRead(showVotes(state), state.comments, state.commentRead, state.memberId, order);
  saveRead(readKey, read);
  set({ commentRead: read });
}

// Empty text removes the comment.
export function submitComment(order, text) {
  const { roomCode, showId, memberId } = state;
  if (!roomCode || !showId || !memberId) return Promise.reject(new Error("notReady"));
  if (!text && state.comments[order]?.[memberId] == null) return Promise.resolve();
  return repo.submitComment(roomCode, showId, order, memberId, text);
}

// Gives the song (participant order) a place in your top 3, or none (rank = null).
export function submitGuess(order, rank) {
  const { roomCode, showId, memberId } = state;
  if (!roomCode || !showId || !memberId) return Promise.reject(new Error("notReady"));
  const current = state.guesses[memberId] ?? {};
  const picks = updatedGuessPicks(current, order, rank);
  if (JSON.stringify(picks) === JSON.stringify(current)) return Promise.resolve();
  return repo.setGuesses(roomCode, showId, memberId, picks);
}

// Resolves when the write is acknowledged by the server; the local snapshot updates at once.
export function submitVote(order, points) {
  const { roomCode, showId, memberId } = state;
  if (!roomCode || !showId || !memberId) return Promise.reject(new Error("notReady"));
  return repo.submitVote(roomCode, showId, order, memberId, points);
}

// ── Aftershow ────────────────────────────────────────────────────────────────

// While the Aftershow tab is open: the official results' entries and the final's votes and guesses
// (always the final's, whatever show is selected, and never filtered by blind scoring, like the
// app's finalVotes / finalGuesses). fn({entries, votes, guesses}) on every change; each is null until
// its first snapshot. When the final is the selected show these are the same queries as the show's
// own listeners, which the SDK shares. Returns the function that stops watching.
export function watchAftershow(fn) {
  const data = { entries: null, votes: null, guesses: null };
  const update = patch => { Object.assign(data, patch); fn({ ...data }); };
  const code = state.roomCode;
  const unsubs = [
    repo.watchResultEntries(entries => update({ entries })),
    repo.watchVotes(code, "final", votes => update({ votes }), onRoomError),
    repo.watchGuesses(code, "final", guesses => update({ guesses }), onRoomError),
  ];
  return () => unsubs.forEach(unsub => unsub());
}

// Saved language for the whole app.
on(["lang"], () => store.set("lang", state.lang));
