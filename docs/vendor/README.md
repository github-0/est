# Third-party files

Served from here so the page loads no script from another host (CSP `script-src 'self'`).

## Firebase JS SDK 13.0.0 (`firebase-13.0.0/`)

Apache License 2.0, © Google LLC: full text in `firebase-13.0.0/LICENSE.md` (only `firebase-app.js` keeps its license header; the minified auth and firestore files have none). Downloaded from Google's CDN:

- `https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js` (unchanged)
- `https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js`
- `https://www.gstatic.com/firebasejs/13.0.0/firebase-firestore.js`

The only changes: auth and firestore import the app module from its gstatic address, rewritten to `./firebase-app.js`, and each starts with an added comment line saying so (the Apache license asks modified files to say they were changed). To check a file against its checksum, drop that first line and undo the rewrite.

| File | SHA-256 of the gstatic original |
|---|---|
| `firebase-app.js` | `7cb48cbc5728f220562d05bd0aab8c17d8bda03c599ad8cb4ad0f042e4f65765` |
| `firebase-auth.js` | `286224de4d870ef55e4301f718488fa77f146d60d6953b3a76f9a3883669b34a` |
| `firebase-firestore.js` | `36a6733b2afdcafb82f5a76b02a557fa73a5edebf9729f464210aded0476be8e` |

To move to another version `V`, from `docs/` (then point `js/firebase.js` and `sw.js`'s `APP_FILES` at the new folder, delete the old one, and run the tests and the e2e run):

```bash
V=13.0.0; D=vendor/firebase-$V; mkdir -p $D
curl -sSf https://www.gstatic.com/firebasejs/$V/firebase-app.js > $D/firebase-app.js
for m in auth firestore; do
  { echo "// Modified by this project: added this line, and the firebase-app.js import rewritten from its gstatic address to ./firebase-app.js (see ../README.md; license in LICENSE.md)."
    curl -sSf https://www.gstatic.com/firebasejs/$V/firebase-$m.js \
      | sed "s#from\"https://www.gstatic.com/firebasejs/$V/firebase-app.js\"#from\"./firebase-app.js\"#"
  } > $D/firebase-$m.js
done
grep -c 'from"./firebase-app.js"' $D/*.js   # auth and firestore: 1 each
```

## Montserrat (`../fonts/montserrat-bold.woff2`, `../fonts/montserrat-extrabold.woff2`)

The Android app's own font files (`app/src/main/res/font/montserrat_bold.ttf`, `montserrat_extrabold.ttf`, Montserrat v9.000, SIL Open Font License 1.1, © The Montserrat Project Authors), converted to WOFF2 with fontTools; no other change. Copyright notice and license text: `../fonts/LICENSES.md`.

## Flag font (`../fonts/TwemojiCountryFlags.woff2`)

From `country-flag-emoji-polyfill` 0.1.10 (MIT, © TalkJS), `https://cdn.jsdelivr.net/npm/country-flag-emoji-polyfill@0.1.10/dist/TwemojiCountryFlags.woff2`, SHA-256 `9f04f14429bb6a9f415c7a4dd902a918d7e81a4f7526c415496fdb063954e3b8`. The flag images are Twemoji, © Twitter, Inc and other contributors, CC-BY 4.0. The polyfill's detection code is ported in `js/flagfont.js`. Credits and license texts: `../fonts/LICENSES.md`.
