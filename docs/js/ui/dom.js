// Small DOM helpers shared by every screen: escaping, toasts and dialogs.
import { state } from "../state.js";
import { STRINGS } from "../../i18n.js";
import { pushDialog, popDialog } from "./router.js";

export const t = () => STRINGS[state.lang];
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Every value put into innerHTML goes through esc(): usernames, comments and anything else people type.
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Plain text with line breaks kept (\n → <br>), escaped.
export const escLines = s => esc(s).replace(/\n/g, "<br>");

// Sets box's content to html like innerHTML, but keeps the elements that are still there (same tag
// at the same place, same data-id) and only changes their attributes and text, so CSS transitions
// run as they do when Compose recomposes. Handlers on kept elements stay: set them as properties
// (el.onclick = …), not with addEventListener, so they aren't added twice.
export function morph(box, html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  patchChildren(box, tpl.content);
}
function patchChildren(a, b) {
  const old = [...a.childNodes], fresh = [...b.childNodes];
  fresh.forEach((n, i) => {
    const o = old[i];
    if (!o) a.append(n);
    else if (o.nodeName !== n.nodeName || (o.nodeType === 1 && o.dataset.id !== n.dataset.id)) o.replaceWith(n);
    else if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; }
    else {
      for (const { name } of [...o.attributes]) if (!n.hasAttribute(name)) o.removeAttribute(name);
      for (const { name, value } of n.attributes) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
      if (o instanceof HTMLInputElement) o.checked = n.checked;
      patchChildren(o, n);
    }
  });
  old.slice(fresh.length).forEach(n => n.remove());
}

let toastTimer = null;
export function toast(text) {
  const el = $("#toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2000);   // Toast.LENGTH_SHORT
}

// ── Dialogs ──────────────────────────────────────────────────────────────────
// Modal dialogs styled like the app's AlertDialog. Each open dialog has a history entry, so the
// back button / gesture closes it, like Android's back. Closing in the UI goes through history.back().

const open = [];   // stack of { el, onClose, dismissable }
// history.back() is asynchronous: a dialog opened while one is still closing waits for that
// popstate, or its history entry would land in the wrong place.
let pendingBacks = 0;
let queued = [];

/**
 * Opens a dialog. `content` is trusted HTML (escape everything in it). Buttons: [{ label, kind:
 * "text" | "danger" | "primary", action(close) }]; an action that returns false keeps it open.
 * Returns { el, close }.
 */
export function openDialog({ title = "", content = "", buttons = [], dismissable = true, className = "", onClose }) {
  const el = document.createElement("dialog");
  el.className = `dlg ${className}`;
  el.innerHTML = `
    <div class="dlg-panel" role="document" tabindex="-1" autofocus>
      ${title ? `<h2 class="dlg-title">${esc(title)}</h2>` : ""}
      <div class="dlg-body">${content}</div>
      ${buttons.length ? `<div class="dlg-buttons">${buttons.map((b, i) =>
        `<button class="dlg-btn ${b.kind ?? "text"}" data-i="${i}" ${b.disabled ? "disabled" : ""}>${esc(b.label)}</button>`).join("")}</div>` : ""}
    </div>`;
  const entry = { el, onClose, dismissable };
  const close = () => closeDialog(entry);
  el.querySelectorAll(".dlg-btn").forEach(btn => btn.addEventListener("click", async () => {
    const b = buttons[Number(btn.dataset.i)];
    if (!b.action || (await b.action(close)) !== false) close();
  }));
  // Escape and backdrop clicks close it only when it's dismissable.
  el.addEventListener("cancel", e => { e.preventDefault(); if (entry.dismissable) close(); });
  el.addEventListener("click", e => { if (e.target === el && entry.dismissable) close(); });
  if (pendingBacks > 0) queued.push(entry);
  else showDialog(entry);
  return { el, close, entry };
}

// A layer that isn't a <dialog> (the comment feed sheet) but that Back closes like one. onClose runs
// however it closes. Returns the function that closes it.
export function openLayer(onClose) {
  const entry = { el: null, onClose, dismissable: true };
  if (pendingBacks > 0) queued.push(entry);
  else showDialog(entry);
  return () => closeDialog(entry);
}

// The app's dialog windows (Animation.Material.Dialog, read from the phone): the dialog and its dim
// fade in and out over 150 ms, decelerate_cubic (1 - (1 - t)³ ≈ this cubic-bezier), no scaling.
const DIALOG_FADE = { duration: 150, easing: "cubic-bezier(.215,.61,.355,1)", fill: "forwards" };
const fadeDialog = (el, from, to) => {
  el.animate([{ opacity: from }, { opacity: to }], { ...DIALOG_FADE, pseudoElement: "::backdrop" });
  return el.animate([{ opacity: from }, { opacity: to }], DIALOG_FADE);
};

function showDialog(entry) {
  open.push(entry);
  if (entry.el) {
    document.body.append(entry.el);
    entry.el.showModal();
    fadeDialog(entry.el, 0, 1);
  }
  pushDialog();
}

// Closes through history so the entry the dialog pushed goes away too.
function closeDialog(entry) {
  if (queued.includes(entry)) {
    queued = queued.filter(q => q !== entry);
    return;
  }
  if (!open.includes(entry)) return;
  if (open.at(-1) === entry) {
    pendingBacks++;
    history.back();   // popstate → closeDialogsAbove()
  } else {
    removeDialog(entry);
  }
}

function removeDialog(entry) {
  const i = open.indexOf(entry);
  if (i < 0) return;
  open.splice(i, 1);
  const el = entry.el;
  if (el) {
    // Fading out. Android takes input away from a closing dialog at once, so when it was the last
    // one it fades as a plain (non-modal) copy over its own dim, and the page takes taps and typing
    // straight away. Over another dialog it stays in the top layer, so it doesn't drop behind it.
    if (open.some(o => o.el)) {
      el.inert = true;
      fadeDialog(el, 1, 0).finished.catch(() => {}).then(() => { el.close(); el.remove(); });
    } else {
      el.close();
      el.classList.add("closing");
      el.show();
      el.inert = true;
      const dim = document.createElement("div");
      dim.className = "dlg-dim";
      el.before(dim);
      const fade = node => node.animate([{ opacity: 1 }, { opacity: 0 }], DIALOG_FADE).finished.catch(() => {});
      Promise.all([fade(el), fade(dim)]).then(() => { el.remove(); dim.remove(); });
    }
  }
  popDialog();
  entry.onClose?.();
}

// Called by the router on popstate: closes dialogs above the given depth, then opens any dialog
// that was waiting for a back step to finish.
export function closeDialogsAbove(depth) {
  while (open.length > depth) removeDialog(open.at(-1));
  pendingBacks = Math.max(0, pendingBacks - 1);
  if (pendingBacks === 0) {
    const waiting = queued;
    queued = [];
    waiting.forEach(showDialog);
  }
}

export const dialogDepth = () => open.length;

// ── Icons ────────────────────────────────────────────────────────────────────
// Material icons as inline SVG (the same ones the app uses).
const svg = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
export const ICONS = {
  lock: svg("M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"),
  share: svg("M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"),
  edit: svg("M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"),
  back: svg("M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"),
  refresh: svg("M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"),
  link: svg("M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"),
  send: svg("M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"),
  copy: svg("M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"),
  bookmark: svg("M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"),
  key: svg("M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z"),
  addToHome: svg("M18 1.01L8 1c-1.1 0-2 .9-2 2v3h2V5h10v14H8v-1H6v3c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM10 15h2V8H5v2h3.59L3 15.59 4.41 17 10 11.41V15z"),
};
