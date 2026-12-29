// Tabs, Profile's sub-views and dialogs on the browser history, so the back button behaves like
// Android's back: it closes a dialog, returns from a Profile form to the room choice, returns from
// a tab to Settings (the start tab, like NavGraph's popUpTo), from Maintenance to Settings, and on
// Settings in a room leaves the room for the join form (UsernameShowScreen's BackHandler).
// The address never changes for navigation: the "#" part is reserved for rejoin links.
// Entries: `above` marks one pushed on top of another; `room` one made while in a room. Entering a
// room pushes an entry, so Back from Settings lands on one without `room` and leaves the room.
import { state, set, on } from "../state.js";

let dialogDepth = 0;
let closeDialogsAbove = () => {};
let leaveRoom = () => {};

const entry = () => ({ est: true, tab: state.tab, view: state.view, dlg: dialogDepth, room: state.roomCode != null });
const push = () => history.pushState({ ...entry(), above: true }, "");
const replace = () => history.replaceState({ ...entry(), above: history.state?.above ?? false }, "");

export function initRouter(closeDialogs, onLeaveRoom) {
  closeDialogsAbove = closeDialogs;
  leaveRoom = onLeaveRoom;
  history.replaceState({ est: true, tab: "profile", view: state.view, dlg: 0, room: false }, "");
  addEventListener("popstate", e => {
    const s = e.state?.est ? e.state : { tab: "profile", view: state.view, dlg: 0, room: false };
    const closesDialog = dialogDepth > (s.dlg ?? 0);
    closeDialogsAbove(s.dlg ?? 0);
    // A back step that only closes a dialog leaves the screen as it is: the app may have moved on
    // while the dialog was open (e.g. a room link switching to the join form).
    if (closesDialog) {
      if (dialogDepth === 0 && pendingView) {
        viewEntry(pendingView);
        pendingView = null;
      }
      if (dialogDepth === 0 && pendingRoom) {
        pendingRoom = false;
        if (state.roomCode && !history.state?.room) push();
      }
      return;
    }
    set({ tab: s.tab, view: s.view ?? state.view });
    if (state.roomCode && !s.room) leaveRoom();
  });
  // Entering a room (one check after the state settles: switching rooms clears it first). With a
  // dialog open (e.g. "Rejoin room …?"), the entry waits until it has closed: pushed on top, it
  // would be what the dialog's own back step removes.
  let queued = false;
  on(["roomCode"], () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!state.roomCode || history.state?.room) return;
      if (dialogDepth > 0) pendingRoom = true;
      else push();
    });
  });
}
let pendingRoom = false;

// Switch tab. Settings is the bottom of the stack: other tabs replace each other above it.
export function goTab(tab) {
  if (tab === state.tab) return;
  // A layer still open (the comment feed; modal dialogs cover the nav bar) closes first through its
  // history entries, so the tab's entry lands in the right place; then the tab switches, like the app.
  if (dialogDepth > 0) {
    addEventListener("popstate", () => goTab(tab), { once: true });
    history.go(-dialogDepth);
    return;
  }
  if (tab === "profile") {
    // Back to the entry below (Settings); popstate sets the tab.
    if (history.state?.est && history.state.tab !== "profile") history.back();
    else set({ tab });
    return;
  }
  const fromProfile = state.tab === "profile";
  set({ tab });
  if (fromProfile) push();
  else replace();
}

// Profile sub-view (create / join / rejoin forms push an entry; back returns to the choice).
export function goView(view) {
  if (view === state.view) return;
  set({ view });
  if (view === "selection") replace();
  else push();
}

// The form's "← Back": the same step as the Back button.
export function backFromView() {
  if (history.state?.above) history.back();
  else setView("selection");
}

// A view change that doesn't come from the user stepping forward (a room link, after leaving, a
// saved room that's gone). A form always gets the room choice below it, so Back returns there.
// With a dialog open (e.g. the disclaimer at start), the history is fixed once it has closed.
export function setView(view) {
  set({ view });
  if (dialogDepth > 0) pendingView = view;
  else viewEntry(view);
}

let pendingView = null;
function viewEntry(view) {
  if (view !== "selection" && !history.state?.above) {
    history.replaceState({ ...entry(), view: "selection", above: false }, "");
    push();
  } else replace();
}

export function pushDialog() {
  dialogDepth++;
  push();
}

export function popDialog() {
  dialogDepth = Math.max(0, dialogDepth - 1);
}
