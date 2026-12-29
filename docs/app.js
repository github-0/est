// Entry point of the web app: wires the session, the router, the nav bar and the screens.
// Structure (all plain ES modules, no build step):
//   js/state.js      app state + change notifications
//   js/session.js    sign-in, rooms, live listeners, heartbeat, connection (≈ MainViewModel)
//   js/repo.js       all Firestore access (≈ FirestoreRepository)
//   js/identity.js   rejoin links and codes
//   js/pwa.js        service worker (sw.js), update reloads, the home-screen card
//   js/ui/*          router (tabs/dialogs on history), nav bar, dialogs, shared components
//   js/screens/*     one module per screen: mount(el) → unmount()
import { state, set, on, isReady } from "./js/state.js";
import * as session from "./js/session.js";
import { initRouter, goTab, setView } from "./js/ui/router.js";
import { closeDialogsAbove, t, esc, toast } from "./js/ui/dom.js";
import { initNavBar } from "./js/ui/navbar.js";
import { initRipple } from "./js/ui/ripple.js";
import { confirmPersonalLink } from "./js/ui/rejoin.js";
import * as profile from "./js/screens/profile.js";
import * as points from "./js/screens/points.js";
import * as summary from "./js/screens/summary.js";
import * as aftershow from "./js/screens/aftershow.js";
import * as maintenance from "./js/screens/maintenance.js";
import { initPwa, onStart } from "./js/pwa.js";
import { polyfillCountryFlags } from "./js/flagfont.js";

// Windows doesn't draw flag emoji; this adds a flag-only font there.
polyfillCountryFlags();

// The platform's scrollbar width (0 where scrollbars overlay the page), for narrow windows' column (app.css --sbw).
{
  const box = document.createElement("div");
  box.style.cssText = "position:absolute;top:-100px;width:50px;height:50px;overflow:scroll";
  document.body.append(box);
  document.documentElement.style.setProperty("--sbw", `${box.offsetWidth - box.clientWidth}px`);
  box.remove();
}

const SCREENS = { profile, points, summary, aftershow, maintenance };
const NEEDS_ROOM = new Set(["points", "summary", "aftershow"]);
const screenEl = document.getElementById("screen");
let mounted = null;
let unmount = null;

function showScreen() {
  if (state.phase === "error") {
    unmount?.();
    unmount = mounted = null;
    screenEl.innerHTML = `<p class="status">${esc(t()[state.errorKey])}</p>`;
    return;
  }
  // A tab that needs a room falls back to Settings when the room goes (left, removed, show hidden).
  if (NEEDS_ROOM.has(state.tab) && !isReady()) {
    goTab("profile");
    return;
  }
  if (mounted === state.tab) return;
  const had = mounted !== null;
  unmount?.();
  if (had) fadeOutOld();
  mounted = state.tab;
  screenEl.innerHTML = "";
  screenEl.className = `screen screen-${state.tab}`;
  scrollTo(0, 0);
  // NavHost's default transition: the new screen fades in while the old one fades out, 700 ms each.
  // Started before mounting, so a layer the screen puts outside it (the comment feed) can join in.
  if (had) screenEl.animate([{ opacity: 0 }, { opacity: 1 }], TAB_FADE);
  unmount = SCREENS[state.tab].mount(screenEl);
}

const TAB_FADE = { duration: 700, easing: "cubic-bezier(.4,0,.2,1)" };
// The old screen's nodes (canvases keep their pixels) move to a fixed copy at the same place,
// which fades out above the new screen and is then removed. It loses its ids, so no screen style may use one.
function fadeOutOld() {
  const ghost = document.createElement("div");
  ghost.className = `${screenEl.className} screen-ghost`;
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  // Where the old page's column was and as wide, so it doesn't move or change width when the new page makes the
  // window's scrollbar go or come.
  const { left, width } = screenEl.getBoundingClientRect();
  ghost.style.top = `${-scrollY}px`;
  ghost.style.left = `${left}px`;
  ghost.style.width = `${width}px`;
  ghost.append(...screenEl.childNodes);
  ghost.querySelectorAll("[id]").forEach(e => e.removeAttribute("id"));   // ids belong to the new screen
  screenEl.after(ghost);
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { ...TAB_FADE, fill: "forwards" }).finished.then(() => ghost.remove());
}

initRouter(closeDialogsAbove, profile.leaveToJoin);
initNavBar(document.getElementById("nav"));
initRipple();
// Chrome on Android opens an image menu on a long press, whatever the CSS says.
document.addEventListener("contextmenu", e => { if (e.target.closest("img")) e.preventDefault(); });
on(["tab", "phase", "roomCode", "username", "showId", "shows"], showScreen);
on(["lang"], () => { document.documentElement.lang = state.lang; });
document.documentElement.lang = state.lang;

session.onRemoved(() => {
  goTab("profile");
  toast(t().removed);
});
session.onPersonalLink(confirmPersonalLink);

// A shared room link (?room=CODE) opens the join form with the code filled in.
on(["phase"], () => {
  if (state.phase === "ready" && !state.roomCode && new URLSearchParams(location.search).has("room")) setView("join");
});

if (!state.disclaimerAccepted) profile.showDisclaimer(false);
showScreen();
initPwa();
onStart();
session.start();
