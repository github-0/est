// Service worker: lets the web app open without a connection and move to a new version on its own.
//
// - The app's own files (APP_FILES) are served from a cache, so the page starts at once, offline too.
//   Firestore keeps its own persistent cache (IndexedDB); its requests and Auth's never pass
//   through here.
// - New version: on every start (and when the page comes back to the foreground) the worker fetches
//   the app's files again past the HTTP cache (conditional requests, so unchanged files cost a 304)
//   and compares them byte for byte with the cached copies. If any changed, the whole set goes into
//   a new cache at once and the open pages are told; they reload at a quiet moment (js/pwa.js).
//   So a deploy needs no version number here. The page loads all its modules at start, so swapping
//   the cache under an open page can't mix versions in it.
// - Everything is on this site, the Firebase SDK and the fonts included (vendor/, fonts/), so all of
//   it is in APP_FILES; nothing is loaded from another host.
//
// A change to this file is picked up by the browser itself: it fetches sw.js again on navigations
// (and js/pwa.js asks on return to the foreground), past the HTTP cache (the default updateViaCache
// "imports" uses it only for imported scripts). The new worker builds a fresh cache and takes over
// at once; open pages reload at a quiet moment as above.
//
// APP_FILES must list every file the app loads from this site (tests/web/sw.test.mjs checks it
// against docs/), or that file won't be there offline.

const APP_FILES = [
  "./",
  "app.js",
  "app.css",
  "firebase-config.js",
  "i18n.js",
  "manifest.webmanifest",
  "css/aftershow.css",
  "css/maintenance.css",
  "css/points.css",
  "css/profile.css",
  "css/summary.css",
  "fonts/montserrat-bold.woff2",
  "fonts/montserrat-extrabold.woff2",
  "fonts/TwemojiCountryFlags.woff2",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
  "js/aftershowstats.js",
  "js/env.js",
  "js/firebase.js",
  "js/flagfont.js",
  "js/heatfield.js",
  "js/identity.js",
  "js/mapdata.js",
  "js/pwa.js",
  "js/repo.js",
  "js/roomdata.js",
  "js/session.js",
  "js/state.js",
  "js/screens/aftershow.js",
  "js/screens/aftershowcards.js",
  "js/screens/aftershowshare.js",
  "js/screens/feed.js",
  "js/screens/maintenance.js",
  "js/screens/picker.js",
  "js/screens/points.js",
  "js/screens/profile.js",
  "js/screens/summary.js",
  "js/ui/anim.js",
  "js/ui/color.js",
  "js/ui/components.js",
  "js/ui/dom.js",
  "js/ui/effects.js",
  "js/ui/heatmap.js",
  "js/ui/navbar.js",
  "js/ui/rejoin.js",
  "js/ui/ripple.js",
  "js/ui/router.js",
  "vendor/firebase-13.0.0/firebase-app.js",
  "vendor/firebase-13.0.0/firebase-auth.js",
  "vendor/firebase-13.0.0/firebase-firestore.js",
  "favicon.svg",
  "assets/banner_full.png",
  "assets/est_banner_short.png",
  "assets/est_banner_short_transparent.png",
].map(f => new URL(f, self.registration.scope).href);

const APP_PREFIX = "est-app-";   // + creation time: one cache per version of the app's files
const OLD_EXT_CACHE = "est-ext";  // the SDK and flag font from other hosts, before they were served from here
const INDEX = APP_FILES[0];
const CHECK_INTERVAL_MS = 10_000;   // at most one check per this long (starts and app switches)

let lastCheck = 0;
let checking = null;

// The current app cache: the newest one (normally the only one).
async function appCacheName() {
  const names = (await caches.keys()).filter(n => n.startsWith(APP_PREFIX));
  return names.sort((a, b) => Number(a.slice(APP_PREFIX.length)) - Number(b.slice(APP_PREFIX.length))).at(-1);
}

// Every app file from the network, past the HTTP cache (GitHub Pages lets it keep files 10 minutes).
// Throws if any is missing, so a half-fetched set is never used.
async function fetchAppFiles() {
  return Promise.all(APP_FILES.map(async url => {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return [url, res];
  }));
}

// Stored with "Cache-Control: no-cache": with the server's max-age (10 minutes on GitHub Pages),
// Chrome keeps reusing the old scripts from its in-memory cache across a reload, without asking
// the worker (seen in the end-to-end run: the page reloaded into the old app.js).
const noCache = res => {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-cache");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

async function storeAppFiles(files) {
  const name = APP_PREFIX + Date.now();
  const cache = await caches.open(name);
  await Promise.all(files.map(([url, res]) => cache.put(url, noCache(res))));
  for (const old of await caches.keys()) {
    if ((old.startsWith(APP_PREFIX) && old !== name) || old === OLD_EXT_CACHE) await caches.delete(old);
  }
}

async function notifyPages() {
  for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage({ type: "updated" });
}

const sameBytes = async (a, b) => {
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  if (x.byteLength !== y.byteLength) return false;
  const u = new Uint8Array(x), v = new Uint8Array(y);
  for (let i = 0; i < u.length; i++) if (u[i] !== v[i]) return false;
  return true;
};

// Fetches the app's files and switches to them if any differs from the cached copy.
function checkForUpdate() {
  if (checking) return checking;
  if (Date.now() - lastCheck < CHECK_INTERVAL_MS) return Promise.resolve();
  lastCheck = Date.now();
  checking = (async () => {
    const name = await appCacheName();
    if (!name) return;
    const files = await fetchAppFiles();
    const cache = await caches.open(name);
    let changed = false;
    for (const [url, res] of files) {
      const cached = await cache.match(url);
      if (!cached || !(await sameBytes(cached, res.clone()))) { changed = true; break; }
    }
    if (!changed) return;
    await storeAppFiles(files);
    await notifyPages();
  })().catch(() => { lastCheck = 0; /* offline or a failed fetch: try again next time */ })
    .finally(() => { checking = null; });
  return checking;
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    await storeAppFiles(await fetchAppFiles());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Pages open under an older worker reload into the new files at a quiet moment. A first install
    // has none: the page that registered it isn't controlled yet (matchAll lists controlled ones).
    const hadOlder = (await self.clients.matchAll({ type: "window" })).length > 0;
    await self.clients.claim();
    if (hadOlder) await notifyPages();
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "check") event.waitUntil(checkForUpdate());
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = req.url;

  // Page loads (any address in scope, with any query or #part): the cached index, then a check.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const name = await appCacheName();
      const cached = name && await (await caches.open(name)).match(INDEX);
      return cached ?? fetch(req);
    })());
    event.waitUntil(checkForUpdate());
    return;
  }

  if (APP_FILES.includes(url)) {
    event.respondWith((async () => {
      const name = await appCacheName();
      return (name && await (await caches.open(name)).match(url)) ?? fetch(req);
    })());
    return;
  }
  // Everything else (Firestore, Auth, the emulators) goes straight to the network.
});
