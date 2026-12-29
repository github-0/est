// The app's state, in one object, with change notifications. Modules read `state` directly and
// change it only through set(), which tells every listener registered for the changed keys.
import { store, envStore } from "./env.js";

export const SHOW_IDS = ["semi1", "semi2", "final"];

export const state = {
  lang: store.get("lang") ?? (navigator.language?.toLowerCase().startsWith("fi") ? "fi" : "en"),
  phase: "connecting",      // connecting | ready | error
  errorKey: null,
  disclaimerAccepted: store.get("disclaimerAccepted") === "1",

  // Navigation (see ui/router.js)
  tab: "profile",           // profile | points | summary | aftershow | maintenance
  view: "selection",        // Profile without a room: selection | create | join | rejoin

  // Identity: this browser's Firebase ID, and the member it acts as in the current room
  firebaseId: null,
  memberId: null,
  rejoinCode: null,         // the member's rejoin code (from this browser's link code doc)

  // Room
  roomCode: null,
  username: null,
  members: {},              // memberId → username
  membersLoaded: false,
  presence: {},             // memberId → lastSeenAt millis
  creatorMemberId: null,
  blindRoom: null,          // the room creator's blind scoring switch; null until the room doc arrives
  blindOwn: store.get("blindScoring") === "1",

  // Shows and scores
  shows: {},                // showId → participants sorted by order
  showsLoaded: false,
  year: null,               // highest year of the semi1/semi2/final show docs
  showId: envStore.get("showId"),
  votes: {},                // order → { memberId → points }
  votesLoaded: false,
  votesSynced: false,       // a votes snapshot has come from the server (the first may be an empty cache)
  comments: {},            // order → { memberId → text } (raw: blind scoring is applied by roomdata.js)
  commentsLoaded: false,
  guesses: {},              // memberId → { rank → order } (raw)
  commentRead: {},          // "order:memberId" → fingerprint of the text read (session.js, remembered per show)
  commentSeenAt: {},        // "order:memberId" → when this page saw it arrive (millis), for the feed's Latest tab
  resultsAvailable: false,  // results/final exists (enables the Aftershow highlight)
  resultsYear: null,        // its year; the Aftershow shows the cards once it and the entries are in
  aftershowStoryVersion: 0, // bumped by the Aftershow tab's long press (story reset / skip)

  // Home screen (js/pwa.js): the "On your home screen" card can be offered
  installable: false,

  // Connection
  offline: false,
  serverConnected: null,    // null until the first shows snapshot
};

const listeners = new Set();

export function set(patch) {
  const changed = Object.keys(patch).filter(k => state[k] !== patch[k]);
  if (changed.length === 0) return;
  for (const k of changed) state[k] = patch[k];
  for (const l of [...listeners]) {
    if (listeners.has(l) && (l.keys === null || changed.some(k => l.keys.includes(k)))) l.fn(changed);
  }
}

// Calls fn whenever one of `keys` changes (all keys when null). Returns the unsubscribe function.
export function on(keys, fn) {
  const l = { keys, fn };
  listeners.add(l);
  return () => listeners.delete(l);
}

// Points, Summary and Aftershow need a room, a name and a show (NavGraph.kt's isReady).
export const isReady = () => state.roomCode != null && state.username != null && state.showId != null
  && (state.shows[state.showId]?.length ?? 0) > 0;
