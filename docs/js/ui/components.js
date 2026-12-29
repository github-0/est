// HTML builders for the app's recurring pieces (cards, fields, switches, buttons), matching the
// Compose components in UsernameShowScreen.kt. Text arguments are escaped here; `content`
// arguments are trusted HTML.
import { esc, t } from "./dom.js";

// SectionCard: surface card with a faint outline; `highlight` pulses it blue (pick a show).
export const card = (content, { highlight = false, cls = "" } = {}) =>
  `<section class="card${highlight ? " pulse" : ""} ${cls}">${content}</section>`;

// The small, faded, uppercase heading inside a card.
export const cardLabel = (text, extra = "") =>
  `<div class="card-label">${esc(text.toUpperCase())}${extra}</div>`;

// OutlinedTextField with a floating label and a glow while focused. Plain text fields are
// type="search": on a text field Chrome on Android puts its autofill bar (passwords, cards) above
// the keyboard whatever autocomplete says; it leaves search fields alone (tested on the phone).
// app.css hides the search field's clear button; the keyboard's Enter key is "Done", like the app's.
// The outline is a fieldset whose legend (an invisible copy of the label) cuts the gap for the floating
// label, so the label needs no background and the focus glow shows behind it.
export const field = ({ name, label, value = "", maxlength, error = false, caps = true, mono = false, type = "search", inputmode }) => `
  <label class="ofield${error ? " error" : ""}${mono ? " mono" : ""}">
    <input name="${name}" type="${type}" value="${esc(value)}" placeholder=" " autocomplete="off" spellcheck="false" enterkeyhint="done"
      ${maxlength ? `maxlength="${maxlength}"` : ""} ${caps ? 'autocapitalize="characters"' : ""}
      ${inputmode ? `inputmode="${inputmode}"` : ""}>
    <span class="ofield-label">${esc(label)}</span>
    <fieldset class="ofield-outline" aria-hidden="true"><legend><span>${esc(label)}</span></legend></fieldset>
  </label>`;

// SettingSwitchRow: title (and hint) on the left, a Material switch on the right.
export const switchRow = ({ id, title, hint, checked, disabled = false }) => `
  <label class="switch-row${disabled ? " disabled" : ""}">
    <span class="switch-text"><span class="switch-title">${esc(title)}</span>${hint ? `<small>${esc(hint)}</small>` : ""}</span>
    <input type="checkbox" id="${id}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
    <span class="m3-switch" aria-hidden="true"></span>
  </label>`;

// GradientSaveButton: full-width pink→purple pill with a glow; a spinner while loading.
export const gradientButton = ({ id, label, disabled = false, loading = false, type = "button" }) => `
  <button class="grad-btn" id="${id}" type="${type}" ${disabled || loading ? "disabled" : ""} ${loading ? 'aria-busy="true"' : ""}>
    ${loading ? spinnerSvg() : `✦ ${esc(label)}`}</button>`;

// CircularProgressIndicator (M3, indeterminate): an arc that grows and shrinks while turning, no track.
// Size, colour and stroke come from the class (.spinner, .big, .sm, .cap-spin).
export const spinnerSvg = (cls = "") =>
  `<svg class="spinner ${cls}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5" pathLength="100"/></svg>`;

// The outlined variant (gradient border and text), as used for "Join Room" on the room choice.
export const outlineButton = ({ id, label }) =>
  `<button class="grad-outline-btn" id="${id}" type="button"><span>✦ ${esc(label)}</span></button>`;

export const errorText = text => text ? `<div class="err-text">${esc(text)}</div>` : "";

// The message for a failure no screen recognises: `connectionText` ("… Check your connection") when
// the network is the likely cause, otherwise a general one with the error's code, so a server's
// refusal doesn't read as a connection problem.
const NETWORK_CODES = ["unavailable", "deadline-exceeded", "auth/network-request-failed"];
export const failText = (err, connectionText) =>
  !navigator.onLine || NETWORK_CODES.includes(err?.code) || !err?.code
    ? connectionText : t().unexpectedError(err.code);

export const spinner = () => `<div class="center-spinner">${spinnerSvg("big")}</div>`;
