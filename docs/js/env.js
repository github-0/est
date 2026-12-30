// Local storage, the test-database switch and the emulator hook.

// localStorage can be unavailable (private mode, blocked site data); the page works without it.
export const store = {
  get(key) { try { return localStorage.getItem("est." + key); } catch { return null; } },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem("est." + key);
      else localStorage.setItem("est." + key, value);
    } catch { /* not persisted */ }
  },
};

// Hidden test-database switch (Maintenance screen, reached with five quick taps on the banner):
// every top-level collection gets the "test_" prefix. The room, last room and show are remembered
// per environment; username, language and the other prefs are shared.
// A personal link opened in this page names its database ("t=1": test, none: production) and
// switches to it before anything is read. A link pasted into the rejoin form reloads into it.
// openedLink: the "#…" part of a personal link this page was opened with: from the address, or
// handed over by a reload (session.js), which takes it out of the address before reloading.
function takeOpenedLink() {
  if (location.hash) return location.hash.slice(1);
  try {
    const hash = sessionStorage.getItem("est.openedLink") ?? "";
    sessionStorage.removeItem("est.openedLink");
    return hash;
  } catch { return ""; }
}
export const openedLink = takeOpenedLink();
const linkParams = new URLSearchParams(openedLink);
if (linkParams.has("c")) store.set("testMode", linkParams.get("t") === "1" ? "1" : null);
export const testMode = store.get("testMode") === "1";
const ENV_KEYS = new Set(["roomCode", "lastRoom", "showId"]);
export const envStore = {
  get: key => store.get(ENV_KEYS.has(key) && testMode ? "test_" + key : key),
  set: (key, value) => store.set(ENV_KEYS.has(key) && testMode ? "test_" + key : key, value),
};
export const col = name => (testMode ? "test_" : "") + name;

// For automated tests: on localhost, ?emulator=<firestorePort>,<authPort> talks to local Firebase
// emulators (project "demo-est") instead of the real project. Never active on the published site.
const emulatorParam = new URLSearchParams(location.search).get("emulator");
export const emulator = emulatorParam && ["localhost", "127.0.0.1"].includes(location.hostname)
  ? (([firestore, auth]) => ({ firestore: Number(firestore), auth: Number(auth), projectId: "demo-est",
      param: emulatorParam }))(emulatorParam.split(","))
  : null;
