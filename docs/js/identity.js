// Rejoin links and codes: how a member gets back into a room from another browser or device.
//
// The personal link carries the rejoin code after "#", which browsers never send to a server and
// never pass on in the Referer header: …/est/#c=CODE. The rejoin code alone is enough: its lookup
// record (rejoin/{rejoinCode}) names the room and member. Older links also carry r=, m= and n=,
// which are ignored. Links made in the test database end with &t=1, and opening one switches the
// page to the database it names (env.js).
import { CODE_ALPHABET, REJOIN_CODE_LENGTH, normalizeRejoinCode } from "./repo.js";
import { emulator, testMode } from "./env.js";

// The app's address with these query parameters. Links made against the emulators keep
// ?emulator=…, so they (and a reload after the bookmark step) stay on the emulators.
function appUrl(params = {}) {
  const q = new URLSearchParams(params);
  if (emulator) q.set("emulator", emulator.param);
  const query = q.toString();
  return location.origin + location.pathname + (query ? `?${query}` : "");
}

export function personalLink(rejoinCode) {
  const p = new URLSearchParams({ c: rejoinCode });
  if (testMode) p.set("t", "1");
  return `${appUrl()}#${p}`;
}

// The parts of a personal link (a full URL or just its "#…" part), or null if it isn't one.
export function parsePersonalLink(text) {
  const hash = String(text).trim().split("#")[1];
  if (!hash) return null;
  const p = new URLSearchParams(hash);
  const raw = p.get("c") ?? "";
  const rejoinCode = normalizeRejoinCode(raw);
  if (raw.length !== REJOIN_CODE_LENGTH || rejoinCode.length !== REJOIN_CODE_LENGTH) return null;
  return { rejoinCode, test: p.get("t") === "1", hash };
}

// What was pasted or typed into the rejoin form: a personal link, or the 16-character rejoin code
// (dashes and spaces allowed). {rejoinCode, test, hash} for a link, {rejoinCode} for a code, or null.
export function parseRejoinInput(text) {
  const s = String(text).trim();
  if (/[#/:]/.test(s)) return parsePersonalLink(s);
  const rejoinCode = normalizeRejoinCode(s);
  return rejoinCode.length === REJOIN_CODE_LENGTH && s.replace(/[\s-]/g, "").length === REJOIN_CODE_LENGTH
    ? { rejoinCode } : null;
}

// The rejoin code as people read and type it: XXXX-XXXX-XXXX-XXXX.
export const formatRejoinCode = rejoinCode => rejoinCode.match(/.{1,4}/g)?.join("-") ?? "";

// The invite link for a room: no identity, just the code to pre-fill.
export const inviteLink = code => appUrl({ room: code });

// The address without the "#…" part, so a personal link never stays in the address bar.
export function clearHash() {
  if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
}

// Puts the personal link in the address bar (for bookmarking / adding to the home screen).
export function showLinkInAddressBar(link) {
  history.replaceState(history.state, "", link);
}

// Apps' built-in browsers keep their own storage, so whoever joins there is a stranger in their
// real browser. Detected from user-agent hints; not every in-app browser can be recognised.
export const inAppBrowser = /FBAN|FBAV|FB_IAB|Instagram|Messenger|WhatsApp|Line\/|Snapchat|TikTok|musical_ly|Twitter|LinkedInApp|; wv\)/i
  .test(navigator.userAgent);

// iPhone/iPad Safari (where site data can be cleared after 7 days without a visit), not running
// as a home-screen app. iPad Safari asks for desktop sites and says "Macintosh"; a Mac has no touch.
export const iosBrowserTab = (/iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
  && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches;

// Shares text through the system share sheet, or copies it where there is none.
// Resolves to "shared", "copied" or "cancelled".
export async function shareOrCopy(text) {
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return "shared";
    } catch (err) {
      if (err?.name === "AbortError") return "cancelled";
      // Other failures (e.g. not allowed here): fall back to copying.
    }
  }
  await copyText(text);
  return "copied";
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers or no permission: a hidden textarea and the legacy copy command.
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

export { CODE_ALPHABET, REJOIN_CODE_LENGTH, normalizeRejoinCode };
