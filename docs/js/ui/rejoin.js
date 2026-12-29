// The rejoin link in the UI: the "Your rejoin link" card on Settings, the "Save your spot" nudge
// after your first points, the bookmark step and the "Rejoin room …?" question for an opened link.
import { state, on } from "../state.js";
import { store, testMode } from "../env.js";
import { t, esc, escLines, toast, openDialog, ICONS } from "./dom.js";
import { card, cardLabel, failText } from "./components.js";
import {
  personalLink, formatRejoinCode, shareOrCopy, copyText, showLinkInAddressBar, clearHash, iosBrowserTab,
} from "../identity.js";
import * as session from "../session.js";

const myLink = () => personalLink(state.rejoinCode);

// Remembered per room and member, so the nudge comes once.
const savedKey = () => `rejoinSaved:${testMode ? "test:" : ""}${state.roomCode}:${state.memberId}`;
const markSaved = () => store.set(savedKey(), "1");

let codeShown = false;

export function rejoinCard() {
  if (!state.rejoinCode) return "";
  const s = t();
  return card(`
    ${cardLabel(s.rejoinTitle)}
    <p class="card-text">${esc(s.rejoinIntro)}</p>
    ${actionButtons()}
    <div class="rejoin-code" ${codeShown ? "" : "hidden"}>
      <span class="rejoin-code-label">${esc(s.rejoinCodeLabel)}</span>
      <code>${esc(formatRejoinCode(state.rejoinCode))}</code>
    </div>`, { cls: "rejoin-card" });
}

const actionButtons = (withCode = true) => {
  const s = t();
  return `<div class="rejoin-actions">
    <button class="chip-btn" data-rejoin="send">${ICONS.send}<span>${esc(s.rejoinSend)}</span></button>
    <button class="chip-btn" data-rejoin="copy">${ICONS.copy}<span>${esc(s.rejoinCopy)}</span></button>
    <button class="chip-btn" data-rejoin="bookmark">${ICONS.bookmark}<span>${esc(s.rejoinBookmark)}</span></button>
    ${withCode ? `<button class="chip-btn" data-rejoin="code">${ICONS.key}<span>${esc(codeShown ? s.rejoinHideCode : s.rejoinShowCode)}</span></button>` : ""}
  </div>`;
};

// Wires the action buttons inside `root` (the card, or the nudge dialog). onDone runs after an action
// that saved the link (the nudge closes then).
export function bindRejoinActions(root, { onDone, rerender } = {}) {
  root.querySelectorAll("[data-rejoin]").forEach(b => b.addEventListener("click", async () => {
    const s = t();
    switch (b.dataset.rejoin) {
      case "send": {
        const result = await shareOrCopy(`${s.rejoinShareText(state.username, state.roomCode)}\n${myLink()}`);
        if (result === "cancelled") return;
        if (result === "copied") toast(s.copied);
        break;
      }
      case "copy":
        await copyText(myLink());
        toast(s.copied);
        break;
      case "bookmark":
        markSaved();
        bookmarkStep(onDone);
        return;
      case "code":
        codeShown = !codeShown;
        rerender?.();
        return;
    }
    markSaved();
    onDone?.();
  }));
}

// The personal link goes into the address bar only while this dialog is open. onDone runs after it
// closes (the nudge underneath closes then).
function bookmarkStep(onDone) {
  const s = t();
  showLinkInAddressBar(myLink());
  openDialog({
    title: s.rejoinBookmarkTitle,
    content: `<p>${esc(s.rejoinBookmarkBody)}</p>`,
    buttons: [{ label: s.rejoinBookmarkDone, kind: "text" }],
    dismissable: false,
    onClose: () => {
      clearHash();
      // The dialog's history entry, now ahead of this one, still holds the link (SEC-027). Pushing a
      // clean copy of this entry drops it; stepping back lands here again. Then the rest closes.
      addEventListener("popstate", () => onDone?.(), { once: true });
      history.pushState(history.state, "", location.href);
      history.back();
    },
  });
}

// After your first points in a room: once per member, unless the link was already saved.
export function maybeNudge() {
  if (!state.rejoinCode || store.get(savedKey())) return;
  markSaved();
  const s = t();
  const { el, close } = openDialog({
    title: s.rejoinNudgeTitle,
    content: `<p>${esc(s.rejoinNudgeBody)}</p>${actionButtons(false)}
      ${iosBrowserTab ? `<p class="card-hint">${esc(s.rejoinIosHint)}</p>` : ""}`,
    buttons: [{ label: s.rejoinLater, kind: "text" }],
    className: "nudge",
  });
  bindRejoinActions(el, { onDone: close });
}

// A personal link opened in this browser for a member it isn't linked to yet ({rejoinCode, code}:
// code is the room's), or null when its rejoin code belongs to no one. On a first visit it waits
// for the disclaimer to be accepted: opened over it, it would leave the disclaimer untappable in
// WebKit (only the top modal dialog takes input there; Chromium let the tap through). Accepting
// sets the flag inside the disclaimer's button action, before it closes, so the question opens a
// task later: opened over the still-open disclaimer, it would take the disclaimer's history step,
// and its own first answer would only close that.
export function confirmPersonalLink(link) {
  if (!state.disclaimerAccepted) {
    const off = on(["disclaimerAccepted"], () => { off(); setTimeout(() => confirmPersonalLink(link)); });
    return;
  }
  const s = t();
  if (!link) return toast(s.rejoinWrongCode);
  openDialog({
    title: s.rejoinConfirmTitle.replace("{code}", link.code),
    content: `<p>${escLines(s.rejoinConfirmBody(link.code))}</p>`,
    buttons: [
      { label: s.cancel, kind: "text" },
      {
        label: s.rejoinConfirmYes, kind: "text", action: async () => {
          try {
            await session.rejoinWithCode(link.rejoinCode);
          } catch (err) {
            toast(err.message === "wrongRejoinCode" ? s.rejoinWrongCode : failText(err, s.rejoinFailed));
          }
        },
      },
    ],
  });
}
