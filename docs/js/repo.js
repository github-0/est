// All Firestore access (the web counterpart of the app's FirestoreRepository). Every top-level
// collection goes through col() for the test database. Data model and rules: firestore.rules.
//
// Identity: the browser's Firebase ID (auth uid) is linked to a member ID per room through
// links/{firebaseId} = {memberId}, with the member's rejoin code beside it in linkCodes/{firebaseId}
// = {code} (only this browser reads it; the room creator may read the links); everything a member
// owns is keyed by the member ID.
import {
  initializeApp, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence,
  signInAnonymously, onAuthStateChanged, connectAuthEmulator,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, getDoc, getDocs, onSnapshot, writeBatch, setDoc, updateDoc, deleteDoc, deleteField,
  serverTimestamp, query, where,
} from "./firebase.js";
import { col, emulator } from "./env.js";
import { SHOW_IDS } from "./state.js";

let auth, db;

export function init(config) {
  const app = initializeApp(emulator ? { ...config, projectId: emulator.projectId } : config);
  // getAuth() without its popup/redirect resolver, which would load Google's api.js (blocked by
  // the CSP, and unused: sign-in is anonymous only). Same persistence order as getAuth().
  auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
  });
  // Persistent cache: the last data stays on the device, so the app opens offline and only
  // fetches changes. The multi-tab manager lets several tabs share it.
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  if (emulator) {
    connectAuthEmulator(auth, `http://127.0.0.1:${emulator.auth}`, { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", emulator.firestore);
  }
}

export const onAuth = fn => onAuthStateChanged(auth, fn);
export const signIn = () => signInAnonymously(auth);

const roomRef = code => doc(db, col("rooms"), code);
const sub = (code, ...path) => doc(roomRef(code), ...path);
const firebaseId = () => auth.currentUser.uid;

// ── Codes ────────────────────────────────────────────────────────────────────

// Room codes and rejoin codes share one alphabet without look-alikes (no 0/O, 1/I). 32 characters,
// so a random byte & 31 picks each one evenly.
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randomCode = length => [...crypto.getRandomValues(new Uint8Array(length))]
  .map(b => CODE_ALPHABET[b & 31]).join("");
export const REJOIN_CODE_LENGTH = 16;
export const normalizeRejoinCode = s => s.toUpperCase().replace(/[^A-Z0-9]/g, "")
  .split("").filter(c => CODE_ALPHABET.includes(c)).join("").slice(0, REJOIN_CODE_LENGTH);

// ── Shows and results ────────────────────────────────────────────────────────

// A failed read would otherwise look the same as "no data" (e.g. "Coming soon" on the Aftershow).
const warnFailed = path => e => console.warn(`Reading ${path} failed: ${e.code}`);

// Calls onShows(shows, year) on data changes and onConnection(fromCache) on every snapshot,
// metadata-only ones included (they cost no reads), which drives the offline tag.
export function watchShows(onShows, onConnection) {
  let loaded = false;
  return onSnapshot(collection(db, col("shows")), { includeMetadataChanges: true }, snap => {
    onConnection(snap.metadata.fromCache);
    if (loaded && snap.docChanges().length === 0) return;   // metadata only
    loaded = true;
    const shows = {};
    let year = null;
    snap.forEach(d => {
      const data = d.data();
      shows[d.id] = (data.participants ?? [])
        .map(p => ({ order: p.order ?? 0, country: p.country ?? "", artist: p.artist ?? "", song: p.song ?? "" }))
        .sort((a, b) => a.order - b.order);
      // Only the real show IDs count (admin.py hides shows as e.g. shows/final_test).
      if (SHOW_IDS.includes(d.id) && Number.isInteger(data.year)) year = Math.max(year ?? data.year, data.year);
    });
    onShows(shows, year);
  }, warnFailed(col("shows")));
}

// fn(exists, year): results/final, whose year (an integer, or null) the Aftershow needs too.
export const watchResultsDoc = fn =>
  onSnapshot(doc(db, col("results"), "final"), snap => {
    const year = snap.get("year");
    fn(snap.exists(), Number.isInteger(year) ? year : null);
  }, warnFailed(`${col("results")}/final`));

// The official results: [{order, rank, juryScore, publicScore}] in document order (as the app reads
// them), leaving out entries with a missing number.
export const watchResultEntries = fn =>
  onSnapshot(collection(db, col("results"), "final", "entries"), snap => {
    const entries = [];
    snap.forEach(d => {
      const order = Number.parseInt(d.id, 10);
      const { rank, juryScore, publicScore } = d.data();
      if (!Number.isNaN(order) && [rank, juryScore, publicScore].every(Number.isInteger)) {
        entries.push({ order, rank, juryScore, publicScore });
      }
    });
    fn(entries);
  }, warnFailed(`${col("results")}/final/entries`));

// ── Joining ──────────────────────────────────────────────────────────────────

export async function roomExists(code) {
  return (await getDoc(roomRef(code))).exists();
}

// This browser's link in the room: {memberId, rejoinCode}, or null.
export async function getLink(code) {
  const [link, linkCode] = await Promise.all([
    getDoc(sub(code, "links", firebaseId())), getDoc(sub(code, "linkCodes", firebaseId())),
  ]);
  return link.exists() ? { memberId: link.data().memberId, rejoinCode: linkCode.data()?.code ?? null } : null;
}

// The two writes that link this browser to a member: the link, and the rejoin code beside it.
function addLink(batch, code, memberId, rejoinCode) {
  batch.set(sub(code, "links", firebaseId()), { memberId });
  batch.set(sub(code, "linkCodes", firebaseId()), { code: rejoinCode });
}

// The member's doc ({username, joinedAt}), or null when it doesn't exist (e.g. removed).
export async function getMember(code, memberId) {
  const snap = await getDoc(sub(code, "members", memberId));
  return snap.exists() ? snap.data() : null;
}

// Member ID holding a username in the room, or null.
export async function memberIdForName(code, username) {
  const snap = await getDoc(sub(code, "usernames", username.toLowerCase()));
  return snap.exists() ? snap.data().memberId ?? null : null;
}

// Which room and member a rejoin code belongs to ({room, memberId}), or null. Readable by whoever
// has the code: that's what lets a person rejoin with the code alone.
export async function lookupRejoinCode(rejoinCode) {
  const snap = await getDoc(doc(db, col("rejoin"), rejoinCode));
  return snap.exists() ? snap.data() : null;
}

// The writes that make this browser a new member: member doc, rejoin code and its lookup record,
// link (with its code) and username lock.
function addNewMember(batch, code, username) {
  const memberId = doc(collection(roomRef(code), "members")).id;   // random auto-ID
  const rejoinCode = randomCode(REJOIN_CODE_LENGTH);
  batch.set(sub(code, "members", memberId), { username, joinedAt: serverTimestamp() });
  batch.set(sub(code, "rejoinCodes", memberId), { code: rejoinCode });
  batch.set(doc(db, col("rejoin"), rejoinCode), { room: code, memberId });
  addLink(batch, code, memberId, rejoinCode);
  batch.set(sub(code, "usernames", username.toLowerCase()), { memberId });
  return { memberId, rejoinCode };
}

// Joins as a new member. Throws "taken" when the name is held (or was just taken).
export async function joinAsNewMember(code, username) {
  if (await memberIdForName(code, username)) throw new Error("taken");
  const batch = writeBatch(db);
  const member = addNewMember(batch, code, username);
  try {
    await batch.commit();
  } catch (err) {
    // The lock exists now: someone took the name between the check and the write.
    if (err?.code === "permission-denied" && await memberIdForName(code, username)) throw new Error("taken");
    throw err;
  }
  return member;
}

// Creates a room with this browser as its creator. Returns {code, memberId, rejoinCode}. The creator
// code (the owner's shared password, which no client can read) goes in the room's private doc, where
// the rules compare it. Throws "creatorCode" when the rules refuse a room code nobody has taken.
export async function createRoom(username, creatorCode) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode(6);
    if (await roomExists(code)) continue;
    const batch = writeBatch(db);
    const member = addNewMember(batch, code, username);
    batch.set(roomRef(code), {
      createdAt: serverTimestamp(), lastActivityAt: serverTimestamp(), creatorMemberId: member.memberId,
    });
    batch.set(sub(code, "private", "creator"), { code: creatorCode });
    try {
      await batch.commit();
      return { code, ...member };
    } catch (err) {
      if (err?.code !== "permission-denied") throw err;
      // A room created with the same code in the meantime fails the rules; try another code.
      if (!await roomExists(code)) throw new Error("creatorCode");
    }
  }
  throw new Error("createFailed");
}

// Links this browser to an existing member with its rejoin code. Throws "wrongRejoinCode" when the
// rules refuse it (wrong code or no such member).
export async function linkToMember(code, memberId, rejoinCode) {
  const batch = writeBatch(db);
  addLink(batch, code, memberId, rejoinCode);
  try {
    await batch.commit();
  } catch (err) {
    if (err?.code === "permission-denied") throw new Error("wrongRejoinCode");
    throw err;
  }
}

// Renames the member and moves its username lock. Throws "taken".
export async function renameMember(code, memberId, oldName, newName) {
  if (oldName.toLowerCase() !== newName.toLowerCase() && await memberIdForName(code, newName)) {
    throw new Error("taken");
  }
  const batch = writeBatch(db);
  if (oldName.toLowerCase() !== newName.toLowerCase()) {
    batch.delete(sub(code, "usernames", oldName.toLowerCase()));
    batch.set(sub(code, "usernames", newName.toLowerCase()), { memberId });
  }
  batch.update(sub(code, "members", memberId), { username: newName });
  await batch.commit();
}

// ── Room data ────────────────────────────────────────────────────────────────

// Keeps lastActivityAt fresh for the 90-day purge; written at most once a day. The server's time,
// as the rules require (so the field is always a timestamp).
export function touchRoom(code, lastActivityAt) {
  if (lastActivityAt && Date.now() - lastActivityAt.toMillis() < 24 * 60 * 60 * 1000) return;
  updateDoc(roomRef(code), { lastActivityAt: serverTimestamp() }).catch(() => {});
}

export const getRoom = async code => (await getDoc(roomRef(code))).data() ?? null;

export const watchRoom = (code, fn, onError) =>
  onSnapshot(roomRef(code), snap => fn(snap.data() ?? {}), onError);

// With metadata changes, so the server's answer arrives even when it holds the same members as the cache.
export const watchMembers = (code, fn, onError) =>
  onSnapshot(collection(roomRef(code), "members"), { includeMetadataChanges: true }, snap => {
    const members = {};
    snap.forEach(d => { members[d.id] = d.data().username ?? ""; });
    fn(members, snap.metadata.fromCache);
  }, onError);

// {memberId: lastSeenAt millis}. "estimate" fills in our own pending server timestamp.
export const watchPresence = (code, fn) =>
  onSnapshot(collection(roomRef(code), "presence"), snap => {
    const presence = {};
    snap.forEach(d => {
      const seen = d.get("lastSeenAt", { serverTimestamps: "estimate" });
      if (seen) presence[d.id] = seen.toMillis();
    });
    fn(presence);
  }, () => {});

// Not awaited by callers: a write only completes once the server acknowledges it.
export const sendHeartbeat = (code, memberId) =>
  setDoc(sub(code, "presence", memberId), { lastSeenAt: serverTimestamp() }).catch(() => {});

export const clearPresence = (code, memberId) =>
  deleteDoc(sub(code, "presence", memberId)).catch(() => {});

export const setRoomBlindScoring = (code, enabled) => updateDoc(roomRef(code), { blindScoring: enabled });

// {order: {memberId: points}}, and whether the snapshot came from the local cache only. Metadata
// changes are listened to so that the server confirming cached data (no data change, which isn't
// reported otherwise) still arrives; other metadata-only snapshots are skipped.
export function watchVotes(code, showId, fn, onError) {
  let lastFromCache = null;
  return onSnapshot(collection(roomRef(code), "votes", showId, "entries"), { includeMetadataChanges: true }, snap => {
    if (snap.metadata.fromCache === lastFromCache && snap.docChanges().length === 0) return;
    lastFromCache = snap.metadata.fromCache;
    const votes = {};
    snap.forEach(d => {
      const order = Number.parseInt(d.id, 10);
      if (Number.isNaN(order)) return;
      const entry = {};
      for (const [memberId, points] of Object.entries(d.data())) {
        if (Number.isInteger(points)) entry[memberId] = points;
      }
      votes[order] = entry;
    });
    fn(votes, snap.metadata.fromCache);
  }, onError);
}

// The local snapshot fires straight away, so the table updates before the server confirms.
export const submitVote = (code, showId, order, memberId, points) =>
  setDoc(sub(code, "votes", showId, "entries", String(order)), { [memberId]: points }, { merge: true });

// {order: {memberId: text}}, and whether the snapshot came from the local cache only.
export const watchComments = (code, showId, fn, onError) =>
  onSnapshot(collection(roomRef(code), "comments", showId, "entries"), snap => {
    const comments = {};
    snap.forEach(d => {
      const order = Number.parseInt(d.id, 10);
      if (Number.isNaN(order)) return;
      const entry = {};
      for (const [memberId, text] of Object.entries(d.data())) {
        if (typeof text === "string" && text) entry[memberId] = text;
      }
      if (Object.keys(entry).length) comments[order] = entry;
    });
    fn(comments, snap.metadata.fromCache);
  }, onError);

// Merged into the entry's doc; empty text deletes the member's field (removes the comment).
export const submitComment = (code, showId, order, memberId, text) =>
  setDoc(sub(code, "comments", showId, "entries", String(order)),
    { [memberId]: text ? text : deleteField() }, { merge: true });

// {memberId: {rank: order}}
export const watchGuesses = (code, showId, fn, onError) =>
  onSnapshot(collection(roomRef(code), "guesses", showId, "picks"), snap => {
    const guesses = {};
    snap.forEach(d => {
      const picks = {};
      for (const [rank, order] of Object.entries(d.data())) {
        if (["1", "2", "3"].includes(rank) && Number.isInteger(order)) picks[rank] = order;
      }
      guesses[d.id] = picks;
    });
    fn(guesses);
  }, onError);

// The whole {rank: order} map, without merge, so a removed rank disappears.
export const setGuesses = (code, showId, memberId, picks) =>
  setDoc(sub(code, "guesses", showId, "picks", memberId), picks);

// Room creator only: deletes the member doc, rejoin code, username lock, presence, guesses and the
// links of every browser acting as the member, and strips the member's fields from votes and
// comments (exactly what the rules grant the creator). The links are looked up first, so a link
// made between that lookup and the batch survives (the known gap in firestore.rules).
export async function removeMember(code, memberId, username) {
  const batch = writeBatch(db);
  const links = await getDocs(query(collection(roomRef(code), "links"), where("memberId", "==", memberId)));
  links.forEach(d => batch.delete(d.ref));
  batch.delete(sub(code, "members", memberId));
  batch.delete(sub(code, "rejoinCodes", memberId));
  batch.delete(sub(code, "usernames", username.toLowerCase()));
  batch.delete(sub(code, "presence", memberId));
  for (const showId of SHOW_IDS) {
    for (const kind of ["votes", "comments"]) {
      const entries = await getDocs(collection(roomRef(code), kind, showId, "entries"));
      entries.forEach(d => { if (memberId in d.data()) batch.update(d.ref, { [memberId]: deleteField() }); });
    }
    batch.delete(sub(code, "guesses", showId, "picks", memberId));
  }
  await batch.commit();
}
