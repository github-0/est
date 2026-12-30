// Installable app: the service worker (sw.js), moving to a new version at a quiet moment, and the
// "On your home screen" card (Android Chrome's install prompt, or the iPhone instructions).
//
// iPhone facts this relies on (WebKit blog):
// - Safari's 7-day cap deletes a site's script-writable storage (localStorage, IndexedDB, service
//   worker caches) after seven days of Safari use without a visit; "Web applications added to the
//   home screen are not part of Safari and thus have their own counter of days of use", which their
//   own use resets (https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/).
// - A manifest with display "standalone" makes Add to Home Screen open the site as a web app, and
//   manifest icons are used since iOS 15.4 (apple-touch-icon wins when both are given)
//   (https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
// - Whether a home-screen app shares Safari's storage, and whether it opens at the manifest's
//   start_url or the page's address, no Apple/WebKit document says. So the start address is fixed
//   (manifest start_url "./") and nothing depends on shared storage: a home-screen app that opens
//   with nothing saved goes straight to the rejoin form (link or code), and the instructions tell
//   you to copy your rejoin link first. Android Chrome's installed app shares Chrome's storage.
import { state, set, on, isReady } from "./state.js";
import { store } from "./env.js";
import { t, esc, escLines, toast, openDialog, dialogDepth, ICONS } from "./ui/dom.js";
import { card, cardLabel } from "./ui/components.js";
import { goTab, goView } from "./ui/router.js";
import { personalLink, copyText, iosBrowserTab } from "./identity.js";

const IDLE_MS = 30_000;     // no touch or key for this long counts as a quiet moment
const RESUME_KEY = "est.resumeTab";

const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

let installPrompt = null;   // Chrome's deferred beforeinstallprompt event
let updateReady = false;
let lastInput = Date.now();

export function initPwa() {
  if (!("serviceWorker" in navigator)) return;
  // Local testing keeps the browser on the files as they are on disk; ?sw=1 turns the worker on
  // there (the end-to-end run uses it). On localhost without it, a worker left from such a run goes.
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (local && !new URLSearchParams(location.search).has("sw")) {
    navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.unregister()));
    return;
  }
  navigator.serviceWorker.register("sw.js").catch(() => { /* no offline start, the page still works */ });

  navigator.serviceWorker.addEventListener("message", e => {
    if (e.data?.type !== "updated") return;
    updateReady = true;
    setInterval(reloadIfQuiet, 5000);
    reloadIfQuiet();
  });
  for (const type of ["pointerdown", "keydown", "wheel"]) {
    addEventListener(type, () => { lastInput = Date.now(); }, { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      // Back in the foreground: look for a new version (the worker also looks on every start).
      navigator.serviceWorker.controller?.postMessage({ type: "check" });
      navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {});
    }
    reloadIfQuiet();
  });

  addEventListener("beforeinstallprompt", e => {
    e.preventDefault();   // offered from the card instead of Chrome's own banner
    installPrompt = e;
    set({ installable: true });
  });
  addEventListener("appinstalled", () => {
    installPrompt = null;
    set({ installable: false });
  });
  if (iosBrowserTab) set({ installable: true });
}

// A new version reloads the page only when that interrupts nothing: no dialog, sheet or text field
// open, not on the Aftershow (the pager or story would start over), and the page in the background
// or untouched for IDLE_MS. The tab you were on comes back after the reload.
function reloadIfQuiet() {
  if (!updateReady) return;
  const busy = dialogDepth() > 0 || document.activeElement?.matches("input, textarea")
    || state.tab === "aftershow";
  if (busy) return;
  if (document.visibilityState !== "hidden" && Date.now() - lastInput < IDLE_MS) return;
  try { sessionStorage.setItem(RESUME_KEY, state.tab); } catch { /* starts on Settings */ }
  updateReady = false;
  location.reload();
}

// At start: back to the tab of an update reload, or, in a home-screen app with nothing saved (an
// iPhone one starts with its own empty storage), straight to the rejoin form.
export function onStart() {
  let tab = null;
  try {
    tab = sessionStorage.getItem(RESUME_KEY);
    sessionStorage.removeItem(RESUME_KEY);
  } catch { /* none */ }
  if (tab === "profile") tab = null;
  let rejoin = !tab && standalone && store.get("username") == null;
  const step = () => {
    if (state.phase !== "ready") return;
    if (tab && (isReady() || tab === "maintenance")) {
      goTab(tab);
      tab = null;
    } else if (tab && state.showsLoaded) {
      tab = null;   // the room or show isn't there any more
    }
    // Once no dialog is open (the first-launch disclaimer, a personal link's question): a view
    // pushed under an open dialog would end up in the wrong place in the history.
    if (rejoin && dialogDepth() === 0) {
      rejoin = false;
      if (!state.roomCode) goView("rejoin");
    }
    if (!tab && !rejoin) {
      off();
      removeEventListener("popstate", step);   // dialogs close through history
    }
  };
  const off = on(["phase", "shows", "roomCode"], step);
  addEventListener("popstate", step);
}

// ── "On your home screen" card (Settings, in a room) ─────────────────────────

export function installCard() {
  if (!state.installable || standalone) return "";
  const s = t();
  return card(`
    ${cardLabel(s.installTitle)}
    <p class="card-text">${esc(iosBrowserTab ? s.installIosIntro : s.installIntro)}</p>
    <div class="rejoin-actions">
      <button class="chip-btn" id="install">${ICONS.addToHome}<span>${esc(s.installButton)}</span></button>
    </div>`, { cls: "install-card" });
}

export function bindInstall(root) {
  root.querySelector("#install")?.addEventListener("click", async () => {
    if (installPrompt) {
      const prompt = installPrompt;
      installPrompt = null;
      // Each event's prompt can be shown once; after a dismissal Chrome may fire a new event later.
      set({ installable: false });
      prompt.prompt();
      return;
    }
    iosInstructions();
  });
}

function iosInstructions() {
  const s = t();
  openDialog({
    title: s.installIosTitle,
    content: `<p>${escLines(s.installIosBody)}</p>`,
    buttons: [
      {
        label: s.rejoinCopy, kind: "text", action: async () => {
          await copyText(personalLink(state.rejoinCode));
          toast(s.copied);
          return false;
        },
      },
      { label: s.rejoinBookmarkDone, kind: "text" },
    ],
  });
}
