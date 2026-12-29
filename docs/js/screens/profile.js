// Settings tab (the app's UsernameShowScreen.kt): create, join or rejoin a room; once in a room,
// the room code, members, show selection, blind scoring and your rejoin link.
import { state, set, on, SHOW_IDS } from "../state.js";
import { store, envStore, testMode } from "../env.js";
import { t, esc, escLines, $, toast, openDialog, ICONS, morph } from "../ui/dom.js";
import { card, cardLabel, field, switchRow, gradientButton, outlineButton, errorText, failText, spinner, spinnerSvg } from "../ui/components.js";
import { goView, goTab, setView, backFromView } from "../ui/router.js";
import { rejoinCard, bindRejoinActions } from "../ui/rejoin.js";
import { installCard, bindInstall } from "../pwa.js";
import { inviteLink, shareOrCopy, parseRejoinInput, inAppBrowser } from "../identity.js";
import * as session from "../session.js";
import { sparkle } from "../ui/effects.js";
import { byCodePoint } from "../roomdata.js";
import { criticalSpring, CSS_FAST_OUT_SLOW_IN } from "../ui/anim.js";

const normalizeUsername = s => s.toUpperCase().replace(/[^A-Z0-9ÄÖÅ]/g, "").slice(0, 2);
const normalizeCode = s => s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
// The creator code: the owner's shared password for making rooms (admin.py makes and rotates it).
const CREATOR_LENGTH = 8;
const normalizeCreator = s => s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, CREATOR_LENGTH);
// The main pointer is a mouse or trackpad: no on-screen keyboard to hide, so a full field moves the
// cursor on instead of dropping it. Asked each time (a tablet can gain or lose a trackpad).
const keyboardFirst = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

// Form state survives re-renders (language switch, a failed attempt).
const form = {
  username: store.get("username") ?? "",
  code: normalizeCode(new URLSearchParams(location.search).get("room") ?? envStore.get("lastRoom") ?? ""),
  creator: store.get("creatorCode") ?? "",   // remembered once a room was made with it
  link: "",
  loading: false,
  error: null,
  errorField: null,   // username | code | creator | link
  takenHint: false,   // the name is taken: offer rejoining with a code
};

let stopSparkle = () => {};   // the banner's sparkle (the banner is redrawn with the screen)

export function mount(el) {
  shown = null;
  // State changes made together (leaving a room clears it, then picks the join form) render once.
  let alive = true, queued = false;
  const renderSoon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (alive) render(el); });
  };
  const offs = [
    on(["phase", "view", "lang", "roomCode", "membersLoaded"], renderSoon),
    on(["members", "username", "creatorMemberId"], () => renderMembers(el)),
    on(["presence"], () => renderMembers(el)),
    on(["shows", "showsLoaded", "showId", "year"], () => renderShows(el)),
    on(["blindOwn", "blindRoom", "creatorMemberId"], () => renderBlind(el)),
    on(["rejoinCode"], () => renderRejoin(el)),
    on(["installable"], () => renderInstall(el)),
  ];
  const tick = () => renderMembers(el);
  session.onlineTick.listeners.add(tick);
  session.watchPresence(true);
  render(el);
  return () => {
    alive = false;
    offs.forEach(off => off());
    session.onlineTick.listeners.delete(tick);
    session.watchPresence(false);
    stopSparkle();
    stopSparkle = () => {};
  };
}

const joined = () => state.roomCode != null && state.membersLoaded;
// The visible sub-view: in a room, or one of the forms.
const content = () => state.phase !== "ready" ? "loading" : joined() ? "joined"
  : state.roomCode ? "loading" : state.view;

// Leaving the room for the join form with its code filled in (← Leave, or Back on Settings).
export function leaveToJoin() {
  form.code = state.roomCode;
  session.leaveRoom();
  setView("join");
}

// The app's AnimatedContent levels: forward slides in from the right, back from the left.
const LEVEL = { selection: 0, create: 1, join: 1, rejoin: 1, joined: 2 };
let shown = null;   // the last view shown other than the spinner (null: none yet on this mount)

function render(el) {
  const s = t();
  const view = content();
  // Like the app, a form stays up (its button spinning) until the room's members have loaded.
  if (view === "loading" && state.roomCode && LEVEL[shown] === 1) return;
  // Until startup is done (signed in, membership checked) the app shows only a centred spinner.
  if (view === "loading") {
    stopSparkle();
    stopSparkle = () => {};
    el.innerHTML = `<div class="startup">${spinner()}</div>`;
    shown = null;   // what follows appears without a slide
    return;
  }
  const inSelection = view === "selection";
  const animate = shown != null && view !== "loading" && view !== shown;
  const old = animate && {
    view: shown, content: $(".profile-content", el), height: $(".profile-content", el).offsetHeight,
    toggleLeft: $(".lang-toggle", el).getBoundingClientRect().left, back: $("#head-back", el),
  };
  if (old) {
    // The outgoing view keeps its fields as they look now. Moving it into the slide cancels transitions, so a field
    // losing the cursor (with the click that got here, or now) would snap to its unfocused look: its transitions are
    // started here and held at their current values (slide()).
    if (old.content.contains(document.activeElement)) document.activeElement.blur();
    old.held = old.content.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition)
      .map(a => [a.effect.target, a.transitionProperty, getComputedStyle(a.effect.target).getPropertyValue(a.transitionProperty)]);
  }
  if (view !== "loading") shown = view;
  // The banner (with its running sparkle) is kept across views, so its dots don't restart.
  const banner = $("#banner", el);
  el.innerHTML = `
    <div class="profile">
      <div class="banner-wrap" id="banner"><img class="banner" src="assets/banner_full.png" width="1763" height="322" alt="EST — Eurovision Score Tracker"></div>
      <div class="profile-body">
        <div class="profile-head${inSelection ? " centered" : ""}">
          <button class="nav-link head-back" id="head-back" ${inSelection || view === "loading" ? "hidden" : ""}>← ${esc(view === "joined" ? s.leave : s.back)}</button>
          <div class="lang-toggle">${["fi", "en"].map(l =>
            `<button class="lang-btn${l === state.lang ? " active" : ""}" data-lang="${l}">${l.toUpperCase()}</button>`).join("")}</div>
        </div>
        <div class="profile-content view-${view}">${viewHtml(view)}</div>
      </div>
      <button class="disclaimer-link" id="disclaimer">${esc(s.disclaimerLabel)}</button>
    </div>`;

  if (banner) $("#banner", el).replaceWith(banner);
  else {
    bindBanner($("#banner", el));
    stopSparkle = sparkle($("#banner", el));
  }
  el.querySelectorAll(".lang-btn").forEach(b => b.addEventListener("click", () => set({ lang: b.dataset.lang })));
  $("#disclaimer", el).addEventListener("click", () => showDisclaimer(true));
  $("#head-back", el).addEventListener("click", () => {
    if (joined()) {
      // The same step as the Back button (which leaves through the router), as in the app.
      if (history.state?.room && history.state?.above) history.back();
      else leaveToJoin();
    } else {
      clearError();
      backFromView();
    }
  });
  bindView(el, view);
  if (animate) slide(el, old, LEVEL[view] >= LEVEL[old.view] ? 1 : -1);
}

// AnimatedContent's transitionSpec: slideIn/OutHorizontally(tween(300)) + fadeIn/Out(tween(200)),
// SizeTransform(clip = false) (a spring, StiffnessMediumLow); in the header the language toggle moves
// between centre and right and "← Back" fades, both tween(300).
function slide(el, old, dir) {
  const box = $(".profile-content", el);
  const tween = ms => ({ duration: ms, easing: CSS_FAST_OUT_SLOW_IN });
  Object.assign(old.content.style, {
    position: "absolute", left: `${box.offsetLeft}px`, top: `${box.offsetTop}px`, width: `${box.offsetWidth}px`,
    pointerEvents: "none",
  });
  // The outgoing copy must not answer lookups by id meant for the new content.
  old.content.querySelectorAll("[id]").forEach(n => n.removeAttribute("id"));
  box.parentElement.append(old.content);
  old.held.forEach(([e, prop, value]) => e.style.setProperty(prop, value));
  old.content.animate([{ transform: "none" }, { transform: `translateX(${-dir * 100}%)` }], { ...tween(300), fill: "forwards" })
    .finished.then(() => old.content.remove(), () => {});
  old.content.animate([{ opacity: 1 }, { opacity: 0 }], { ...tween(200), fill: "forwards" });
  box.animate([{ transform: `translateX(${dir * 100}%)` }, { transform: "none" }], tween(300));
  box.animate([{ opacity: 0 }, { opacity: 1 }], tween(200));
  // The size change as a bottom margin that springs to 0, so the box keeps its own height meanwhile: content that
  // arrives during the spring (a card filling in) moves what's below at once, instead of with a snap at its end.
  box.animate([{ marginBottom: `${old.height - box.offsetHeight}px` }, { marginBottom: "0px" }], criticalSpring(400));

  const toggle = $(".lang-toggle", el);
  const dx = old.toggleLeft - toggle.getBoundingClientRect().left;
  if (dx) toggle.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], tween(300));
  const back = $("#head-back", el);
  if (!old.back.hidden && back.hidden) {
    // Fading out: keep the old label (Back or Leave) until it's gone.
    back.textContent = old.back.textContent;
    back.hidden = false;
    back.style.pointerEvents = "none";
    back.animate([{ opacity: 1 }, { opacity: 0 }], tween(300)).finished.then(() => { back.hidden = true; }, () => {});
  } else if (old.back.hidden && !back.hidden) {
    back.animate([{ opacity: 0 }, { opacity: 1 }], tween(300));
  }
}

function viewHtml(view) {
  const s = t();
  switch (view) {
    case "loading":
      return spinner();
    case "selection":
      return `
        ${inAppBrowser ? `<div class="notice">${esc(s.inAppBrowser)}</div>` : ""}
        <div class="choice">
          ${gradientButton({ id: "go-create", label: s.createRoom })}
          <div class="or-divider"><span>${esc(s.or)}</span></div>
          ${outlineButton({ id: "go-join", label: s.joinRoom })}
        </div>`;
    case "create":
      return `
        <form id="f" novalidate>
          ${card(`
            <div class="field-heading">${esc(s.username.toUpperCase())}</div>
            ${field({ name: "username", label: s.createNewUsername, value: form.username, maxlength: 2, error: form.errorField === "username" })}
            <div class="field-heading">${esc(s.creatorCode.toUpperCase())}</div>
            ${field({ name: "creator", label: s.enterCreatorCode, value: form.creator, error: form.errorField === "creator" })}
            ${errorText(form.error)}`)}
          ${gradientButton({ id: "submit", type: "submit", label: s.createRoom, loading: form.loading })}
        </form>`;
    case "join":
      return `
        ${inAppBrowser ? `<div class="notice">${esc(s.inAppBrowser)}</div>` : ""}
        <form id="f" novalidate>
          ${card(`
            <div class="field-heading">${esc(s.username.toUpperCase())}</div>
            ${field({ name: "username", label: s.createNewUsername, value: form.username, maxlength: 2, error: form.errorField === "username" })}
            <div class="field-heading">${esc(s.roomCode.toUpperCase())}</div>
            ${field({ name: "code", label: s.enterRoomCode, value: form.code, maxlength: 6, error: form.errorField === "code" })}
            ${errorText(form.error)}
            ${form.takenHint ? `<button class="text-link" type="button" id="taken-rejoin">${esc(s.rejoinTakenHint)}</button>` : ""}`)}
          ${gradientButton({ id: "submit", type: "submit", label: s.joinRoom, loading: form.loading })}
          <button class="text-link" type="button" id="have-code"${form.takenHint ? " hidden" : ""}>${esc(s.rejoinHaveCode)}</button>
        </form>`;
    case "rejoin":
      return `
        <form id="f" novalidate>
          ${card(`
            ${cardLabel(s.rejoinFormTitle)}
            <p class="card-text">${esc(s.rejoinFormIntro)}</p>
            ${field({ name: "link", label: s.rejoinLinkLabel, value: form.link, caps: false, error: form.errorField === "link" })}
            ${errorText(form.error)}`)}
          ${gradientButton({ id: "submit", type: "submit", label: s.rejoinButton, loading: form.loading })}
        </form>`;
    case "joined":
      return `
        ${card(`
          ${cardLabel(s.roomCode)}
          <div class="room-code-row">
            <span class="room-code">${esc(state.roomCode)}</span>
            <button class="share-code" id="share-code" aria-label="${esc(s.shareRoomCode)}">
              ${ICONS.share}
              <span class="share-words${s.shareCodeLabelJustified ? " justified" : ""}">${s.shareCodeLabel.map(w =>
                `<span>${s.shareCodeLabelJustified ? [...w].map(c => `<i>${esc(c)}</i>`).join("") : esc(w)}</span>`).join("")}</span>
            </button>
          </div>
          <div class="divider"></div>
          <div class="members" id="members"></div>`)}
        <div id="shows"></div>
        <div class="blind" id="blind"></div>
        <div id="rejoin"></div>
        <div id="install-box"></div>`;
  }
  return "";
}

function bindView(el, view) {
  switch (view) {
    case "selection":
      $("#go-create", el).addEventListener("click", () => { clearError(); goView("create"); });
      $("#go-join", el).addEventListener("click", () => { clearError(); goView("join"); });
      break;
    case "create":
    case "join":
    case "rejoin":
      bindForm(el, view);
      break;
    case "joined":
      $("#share-code", el).addEventListener("click", async () => {
        const s = t();
        if (await shareOrCopy(s.shareRoomText(state.roomCode, inviteLink(state.roomCode))) === "copied") toast(s.copied);
      });
      renderMembers(el);
      renderShows(el);
      renderBlind(el);
      renderRejoin(el);
      renderInstall(el);
      break;
  }
}

// ── Forms ────────────────────────────────────────────────────────────────────

function clearError() {
  Object.assign(form, { error: null, errorField: null, takenHint: false });
}

function bindForm(el, view) {
  const f = $("#f", el);
  const submit = $("#submit", el);
  const inputs = ["username", "code", "creator", "link"].map(n => f.elements[n]).filter(Boolean);
  const done = () => ({
    username: form.username.length === 2, code: form.code.length === 6,
    creator: form.creator.length === CREATOR_LENGTH, link: false,
  });
  const valid = () => {
    if (view === "create") return done().username && done().creator;
    if (view === "join") return done().username && done().code;
    return parseRejoinInput(form.link) != null;
  };
  const update = e => {
    const input = e?.target;
    if (f.elements.username) form.username = f.elements.username.value = normalizeUsername(f.elements.username.value);
    if (f.elements.code) form.code = f.elements.code.value = normalizeCode(f.elements.code.value);
    if (f.elements.creator) form.creator = f.elements.creator.value = normalizeCreator(f.elements.creator.value);
    if (f.elements.link) form.link = f.elements.link.value.trim();
    if (input && form.error) {
      clearError();
      el.querySelectorAll(".ofield.error").forEach(x => x.classList.remove("error"));
      el.querySelector(".err-text")?.remove();
      el.querySelector("#taken-rejoin")?.remove();
      const haveCode = el.querySelector("#have-code");
      if (haveCode) haveCode.hidden = false;
    }
    // A full name moves on to an unfilled code (on a phone the keyboard stays open for it). Otherwise a
    // full field hides the keyboard on phones; on a computer the cursor stays, so Enter submits the form.
    const second = f.elements.code ?? f.elements.creator;
    const nameFull = input === f.elements.username && done().username && view !== "rejoin";
    const secondFull = input && input === second && done()[input.name];
    if (nameFull && second && !done()[second.name]) second.focus();
    else if (!keyboardFirst() && (nameFull || secondFull)) input.blur();
    submit.disabled = form.loading || !valid();
  };
  inputs.forEach(i => i.addEventListener("input", update));
  // Selecting the whole code on focus makes it easy to replace (as in the app).
  f.elements.code?.addEventListener("focus", e => e.target.select());
  ["#taken-rejoin", "#have-code"].forEach(id => $(id, el)?.addEventListener("click", () => { clearError(); goView("rejoin"); }));
  f.addEventListener("submit", e => {
    e.preventDefault();
    if (!submit.disabled) onSubmit(el, view);
  });
  update();
  // On a computer the cursor starts in the field to type: the one a failed attempt marked, else the first
  // unfilled one.
  if (keyboardFirst() && !form.loading) {
    (f.elements[form.errorField] ?? inputs.find(i => !done()[i.name]))?.focus();
  }
}

async function onSubmit(el, view) {
  const s = t();
  form.loading = true;
  clearError();
  render(el);
  try {
    if (view === "create") {
      await session.createRoom(form.username, form.creator);
      store.set("creatorCode", form.creator);
    }
    else if (view === "join") await session.joinRoom(form.code, form.username);
    else {
      const input = parseRejoinInput(form.link);
      // A link from the other database: open it in the address bar, which reloads into that database
      // (env.js) and asks "Rejoin room …?" there. A typed code is looked up in the current one.
      if (input.hash && input.test !== testMode) return location.replace(`${location.pathname}${location.search}#${input.hash}`);
      await session.rejoinWithCode(input.rejoinCode);
    }
    form.loading = false;
    form.link = "";
    setView("selection");
  } catch (err) {
    form.loading = false;
    const m = err?.message;
    if (m === "notFound") Object.assign(form, { error: s.roomNotFound, errorField: "code" });
    else if (m === "taken") Object.assign(form, { error: s.usernameTaken, errorField: "username", takenHint: view === "join" });
    else if (m === "wrongRejoinCode") Object.assign(form, { error: s.rejoinWrongCode, errorField: "link" });
    else if (m === "creatorCode") Object.assign(form, { error: s.creatorCodeWrong, errorField: "creator" });
    else form.error = failText(err, view === "create" ? s.createFailed : view === "join" ? s.joinFailed : s.rejoinFailed);
    render(el);
  }
}

// ── Joined: members ──────────────────────────────────────────────────────────

function renderMembers(el) {
  const box = $("#members", el);
  if (!box || !joined()) return;
  const s = t();
  const entries = Object.entries(state.members).sort(([, a], [, b]) => byCodePoint(a, b));
  const onlineCount = entries.filter(([id]) => session.isOnline(id)).length;
  morph(box, `
    ${cardLabel(s.members, onlineCount > 1 ? `<span class="faint">  ·  ${esc(s.membersOnline(onlineCount).toUpperCase())}</span>` : "")}
    <div class="pills">${entries.map(([id, name]) => {
      const me = id === state.memberId;
      const online = session.isOnline(id);
      return `<button class="pill${me ? " me" : ""}${!online && !me ? " away" : ""}" data-id="${esc(id)}"
          ${me ? "" : 'tabindex="-1"'} data-online="${online && !me ? "1" : ""}">
        <span>${esc(name)}</span>${me ? ICONS.edit : ""}</button>`;
    }).join("")}</div>`);
  box.querySelectorAll(".pill").forEach(p => {
    p.onclick = p.classList.contains("me") ? renameDialog : null;
    p.onpointerdown = p.dataset.online ? onlineBubble(p, state.members[p.dataset.id]) : null;
    p.oncontextmenu = p.dataset.online ? e => e.preventDefault() : null;
  });
}

// "NN is online" above another online member's pill for as long as the finger (or mouse) is down.
function onlineBubble(pill, name) {
  let bubble = null;
  const hide = () => { bubble?.remove(); bubble = null; };
  return e => {
    hide();
    bubble = document.createElement("div");
    bubble.className = "press-bubble";
    bubble.textContent = t().memberOnline(name);
    document.body.append(bubble);
    const r = pill.getBoundingClientRect();
    const w = bubble.offsetWidth;
    const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    bubble.style.left = `${x}px`;
    bubble.style.top = `${r.top + scrollY - bubble.offsetHeight - 6}px`;
    const up = () => { hide(); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
    e.preventDefault();
  };
}

function renameDialog() {
  const s = t();
  let value = state.username;
  const { el } = openDialog({
    title: s.renameUser,
    content: `${field({ name: "rename", label: s.username, value, maxlength: 2 })}<div class="err-slot"></div>`,
    buttons: [
      { label: s.cancel, kind: "text" },
      {
        label: s.confirm, kind: "text", action: async () => {
          if (value === state.username) return true;
          const btn = el.querySelectorAll(".dlg-btn")[1];
          btn.disabled = true;
          btn.innerHTML = spinnerSvg("sm");   // the app's 16 dp spinner in place of "Confirm"
          try {
            await session.rename(value);
            return true;
          } catch (err) {
            el.querySelector(".err-slot").innerHTML = errorText(err?.message === "taken" ? s.usernameTaken : failText(err, s.joinFailed));
            btn.disabled = false;
            btn.textContent = s.confirm;
            return false;
          }
        },
      },
    ],
  });
  const input = el.querySelector("input");
  const confirmBtn = el.querySelectorAll(".dlg-btn")[1];
  input.addEventListener("input", () => {
    value = input.value = normalizeUsername(input.value);
    el.querySelector(".err-slot").innerHTML = "";
    confirmBtn.disabled = value.length !== 2;
    if (value.length === 2 && !keyboardFirst()) input.blur();
  });
  // Not a form: Enter presses Confirm by hand.
  input.addEventListener("keydown", e => { if (e.key === "Enter" && !confirmBtn.disabled) confirmBtn.click(); });
  input.focus();
  input.setSelectionRange(value.length, value.length);
}

// ── Joined: shows ────────────────────────────────────────────────────────────

function renderShows(el) {
  const box = $("#shows", el);
  if (!box || !joined()) return;
  const s = t();
  const noShowsYet = state.showsLoaded && !SHOW_IDS.some(id => state.shows[id]?.length);
  const index = SHOW_IDS.indexOf(state.showId);
  morph(box, card(`
    ${cardLabel(s.show + (state.year ? ` · ${state.year}` : ""))}
    <div class="segmented" style="--sel:${index}">
      <span class="seg-indicator" ${index < 0 ? "hidden" : ""}></span>
      ${SHOW_IDS.map(id => {
        const enabled = (state.shows[id]?.length ?? 0) > 0;
        return `<button class="seg${id === state.showId ? " active" : ""}" data-show="${id}" ${enabled ? "" : "disabled"}>${esc(s.showLabel[id])}</button>`;
      }).join("")}
    </div>
    ${noShowsYet ? `<div class="coming-soon"><span class="cs-tag">${esc(s.showsComingSoon)}</span><span>${esc(s.showsComingSoonHint)}</span></div>` : ""}`,
  { highlight: !noShowsYet && state.showId == null }));
  box.querySelectorAll(".seg").forEach(b => { b.onclick = () => session.selectShow(b.dataset.show); });
}

// ── Joined: blind scoring ────────────────────────────────────────────────────

function renderBlind(el) {
  const box = $("#blind", el);
  if (!box || !joined()) return;
  const s = t();
  // The room-wide switch overrides yours: shown on and locked while it's set.
  const roomBlind = state.blindRoom === true;
  const isCreator = state.creatorMemberId != null && state.creatorMemberId === state.memberId;
  morph(box, card(`
    ${cardLabel(s.blindScoring)}
    ${switchRow({
      id: "blind-own", title: s.blindScoringOwn, hint: roomBlind ? s.blindScoringForcedHint : s.blindScoringOwnHint,
      checked: state.blindOwn || roomBlind, disabled: roomBlind,
    })}
    ${isCreator ? `<div class="divider"></div>${switchRow({ id: "blind-room", title: s.blindScoringRoom, checked: roomBlind })}` : ""}`));
  $("#blind-own", box).onchange = e => session.setBlindOwn(e.target.checked);
  const room = $("#blind-room", box);
  if (room) room.onchange = e => {
    session.setRoomBlindScoring(e.target.checked).catch(() => { e.target.checked = !e.target.checked; });
  };
}

// ── Joined: rejoin link ──────────────────────────────────────────────────────

function renderRejoin(el) {
  const box = $("#rejoin", el);
  if (!box || !joined()) return;
  box.innerHTML = rejoinCard();
  bindRejoinActions(box, { rerender: () => renderRejoin(el) });
}

// ── Joined: on your home screen ──────────────────────────────────────────────

function renderInstall(el) {
  const box = $("#install-box", el);
  if (!box || !joined()) return;
  box.innerHTML = installCard();
  bindInstall(box);
}

// ── Banner: five quick taps open Maintenance ─────────────────────────────────

function bindBanner(banner) {
  let taps = 0;
  let last = 0;
  banner.addEventListener("click", () => {
    const now = Date.now();
    if (now - last > 2000) taps = 0;
    last = now;
    if (++taps >= 5) {
      taps = 0;
      goTab("maintenance");
    }
  });
}

// ── Disclaimer ───────────────────────────────────────────────────────────────

// On first launch it can't be dismissed without accepting (the back button reopens it); later it
// can be reopened from Settings.
export function showDisclaimer(reopen = false) {
  const s = t();
  openDialog({
    title: s.disclaimerTitle,
    content: `<p>${escLines(s.disclaimerBody)}</p>`,
    dismissable: reopen,
    onClose: () => { if (!state.disclaimerAccepted) setTimeout(() => showDisclaimer(false)); },
    buttons: [{
      label: s.disclaimerButton, kind: "text", action: () => {
        store.set("disclaimerAccepted", "1");
        set({ disclaimerAccepted: true });
      },
    }],
  });
}
