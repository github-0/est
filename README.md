# Eurovision Score Tracker

A web app for scoring Eurovision entries in real time with your group, from the same couch or remotely. Guess the winners and see post-show analytics. 

## Features

- **Score entries:** give 1–12 points for each entry as the show plays out
- **Group sync:** see in real time what others in your group are voting
- **Top 3 predictions:** guess the final's placements before the results are announced
- **Aftershow:** see how your group voted and compare your scores to the official results
- **No registration needed:** join a group room with a code


## Technical

- The app uses a Google Firestore backend. 
- Participants and official results has to be updated by each year using the admin.py -tool.

## Host your own copy

The app is static files in `docs/`, with no build step. You need your own Firebase project with Firestore and Anonymous Auth enabled.

1. Clone the repo
2. Put your Firebase web app config in `docs/firebase-config.js`
3. Serve `docs/` from any static host (e.g. GitHub Pages)

### Backend setup

- Deploy the included security rules to Firebase
- Shows and official results are uploaded to Firestore with `python3 "maintenance tools/admin.py"`, which needs your Firebase service account key in `maintenance tools/service_account.json` (see the `.template` next to it). A show can only be selected once its participants have been uploaded.

## License

[MIT](LICENSE). The project is published as-is and does not accept contributions or issues.

Third-party files keep their own licenses: the Firebase JS SDK in `docs/vendor/` (Apache 2.0), the fonts in `docs/fonts/` (SIL Open Font License, CC BY 4.0, MIT; see `docs/fonts/LICENSES.md`) and the map data in `maintenance tools/natural-earth/` (public domain, ISC).
