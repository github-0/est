#!/usr/bin/env python3
"""Eurovision Firestore maintenance tool."""

import argparse
import base64
import functools
import html
import json
import random
import re
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path

from _credentials import PROJECT_ID, SERVICE_ACCOUNT_KEY

BASE_URL            = f"https://firestore.googleapis.com/v1/projects/{PROJECT_ID}/databases/(default)/documents"
AUTH_BASE_URL       = f"https://identitytoolkit.googleapis.com/v1/projects/{PROJECT_ID}"
AUTH_V3_URL         = "https://www.googleapis.com/identitytoolkit/v3/relyingparty"
BACKUPS_DIR         = Path(__file__).parent.parent / "backups"
PARTICIPANTS_FILE   = Path(__file__).parent / "participants.json"
RESULTS_FILE        = Path(__file__).parent / "results.json"

_TIMESTAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?$")

# ── Environment ───────────────────────────────────────────────────────────────
# Test mode (the default) maps the top-level collections to their test copies
# (rooms → test_rooms, …), the same ones the app's test-database mode uses. Code
# keeps writing production paths ("rooms/ABC123"); _encode_path() applies the
# mapping, so every request goes to the active environment. Backup, restore and
# the production → test copy work on the whole database inside _whole_database().
_ENV_COLLECTIONS = ("rooms", "shows", "results", "rejoin")
_TEST_PREFIX     = "test_"
_production      = False
_env_scoping     = True


def _env_path(path):
    if _production or not _env_scoping:
        return path
    head, sep, rest = path.partition("/")
    if head in _ENV_COLLECTIONS:
        return f"{_TEST_PREFIX}{head}{sep}{rest}"
    return path


@contextmanager
def _whole_database():
    """Use real paths (no test mapping) inside the block."""
    global _env_scoping
    _env_scoping = False
    try:
        yield
    finally:
        _env_scoping = True


def _production_tag():
    tag = "*** PRODUCTION ***"
    return f"\033[1;97;41m {tag} \033[0m" if sys.stdout.isatty() else tag


def print_menu_title(title):
    """Menu heading; in production mode it carries a PRODUCTION tag on every menu."""
    print(f"\n{_production_tag()}  {title}" if _production else f"\n{title}")

_DEMO_ROOM_CODE = "DEMO01"
_DEMO_SHOW_ID   = "final"
_DEMO_NOW_TS    = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
_DEMO_MEMBERS   = [
    {"uid": "demouid-AA",                   "username": "AA"},
    {"uid": "demouid-JJ",                   "username": "JJ"},
    {"uid": "demouid-MK",                   "username": "MK"},
    {"uid": "demouid-TV",                  "username": "TV"},
]
# Demo comments grouped by length, from one word up to the 100-char limit.
# Each member gets one comment from a different number of bands (see do_create_demo_room).
_DEMO_COMMENT_BANDS = [
    ["Wow", "Iconic", "Meh", "Banger", "Brave", "Interesting", "Noted", "Lovely"],
    [
        "That key change though", "Not my cup of tea", "Costume of the year", "Pure televote bait",
        "Well, that happened", "Bit much, isn't it", "Brave choice of trousers", "Mum would call it lively",
    ],
    [
        "Goosebumps from the very first note, honestly",
        "Staging was wild and I loved every second",
        "Vocals were a bit shaky live but still fun",
        "This one really grows on you after a while",
        "Has the same energy as a wet Sunday afternoon",
        "I've seen livelier queues at the post office",
        "Bold to sing in that key. Wrong, but bold",
        "Perfectly fine. Like a plain cracker, really",
    ],
    [
        "Why is nobody talking about this? Easily one of the best of the night",
        "Bring back the wind machine, this needed more hair blowing drama",
        "Dance break was iconic, I already tried copying it in the living room",
        "Strong lyrics and a great verse, but the chorus never quite takes off",
        "Not saying it was bad, but I suddenly remembered some laundry",
        "Very much a song. It had a beginning, a middle and, mercifully, an end",
        "Nul points from the cat, who left the room during the first chorus",
        "The outfit was doing a lot of the work. The song stood well back",
    ],
    [
        "Gave me serious 2000s vibes, like something I would have burned onto a CD and played on repeat",
        "Pyro budget: unlimited. Song budget: questionable. Still entertained for three minutes though",
        "Dark horse for the win here, the jury will eat this up and the televote might even follow along",
        "Skipping this one on Spotify for sure, but on stage it somehow worked better than it had any right",
        "I'd call it perfectly adequate, which in this house is the highest honour going",
        "Lovely stuff. Reminds me of the music in a lift I was once stuck in for forty minutes",
        "The wind machine worked harder than anyone else on that stage and frankly deserved the points",
        "Not for me, but I'm sure it's someone's favourite. Possibly the songwriter's mum. Possibly",
    ],
    [
        "Okay hear me out: this is the best entry of the year and anyone who disagrees is simply wrong, sorry",
        "I was ready to hate it, then the bridge hit and now I am emotionally invested in this whole country.",
        "Three minutes of pure chaos with a choir, a violin, a fake snowstorm and somehow it all works. 12/10",
        "My grandma would love this, my little brother hates it, and I have been humming it all evening long.",
        "Started a coffee at the first note. It was brewed, poured and stone cold before the chorus arrived.",
        "We'll remember this one fondly, the way one fondly remembers a camping trip where it rained all week",
        "Mildly pleasant. I'd say more, but that is already all the enthusiasm I can muster on a weeknight.",
        "Brave to attempt that key change without telling the singer first. Admirable, in its own little way",
    ],
]


# ── Auth ──────────────────────────────────────────────────────────────────────

def get_token():
    if not SERVICE_ACCOUNT_KEY.exists():
        sys.exit(
            f"Error: {SERVICE_ACCOUNT_KEY} not found.\n"
            "Download it from: Firebase console → Project settings → "
            "Service accounts → Generate new private key"
        )
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    with open(SERVICE_ACCOUNT_KEY) as f:
        key = json.load(f)

    now     = int(time.time())
    header  = {"alg": "RS256", "typ": "JWT"}
    payload = {
        "iss":   key["client_email"],
        "sub":   key["client_email"],
        "scope": "https://www.googleapis.com/auth/cloud-platform",
        "aud":   "https://oauth2.googleapis.com/token",
        "iat":   now,
        "exp":   now + 3600,
    }

    def b64url(obj):
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()

    signing_input = f"{b64url(header)}.{b64url(payload)}".encode()
    private_key   = serialization.load_pem_private_key(key["private_key"].encode(), password=None)
    signature     = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    jwt           = f"{signing_input.decode()}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode()}"

    body = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion":  jwt,
    }).encode()
    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token", data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read())["access_token"]
    except urllib.error.HTTPError as e:
        sys.exit(
            f"Error: could not authenticate with service account ({e.code} {e.reason}).\n"
            "Check that service_account.json is valid and has Firestore access."
        )


# ── Firestore helpers ─────────────────────────────────────────────────────────

def to_fs(value):
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, str):
        if _TIMESTAMP_RE.match(value):
            return {"timestampValue": value}
        return {"stringValue": value}
    if value is None:
        return {"nullValue": None}
    if isinstance(value, list):
        return {"arrayValue": {"values": [to_fs(v) for v in value]}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": {k: to_fs(v) for k, v in value.items()}}}
    return {"nullValue": None}


def from_fs(value):
    if "stringValue"    in value: return value["stringValue"]
    if "integerValue"   in value: return int(value["integerValue"])
    if "doubleValue"    in value: return value["doubleValue"]
    if "booleanValue"   in value: return value["booleanValue"]
    if "nullValue"      in value: return None
    if "timestampValue" in value: return value["timestampValue"]
    if "bytesValue"     in value: return value["bytesValue"]
    if "referenceValue" in value: return value["referenceValue"]
    if "geoPointValue"  in value: return value["geoPointValue"]
    if "arrayValue"     in value:
        return [from_fs(v) for v in value["arrayValue"].get("values", [])]
    if "mapValue"       in value:
        return {k: from_fs(v) for k, v in value["mapValue"]["fields"].items()}
    return None


def _fs_field_path(name):
    if re.match(r"^[a-zA-Z_][a-zA-Z0-9_]*$", name):
        return name
    return f"`{name}`"


def _encode_path(path):
    """Percent-encode each segment of a Firestore document/collection path.

    Doc IDs can contain non-ASCII characters (e.g. usernames with accented
    letters), which urllib refuses to send unencoded. Also maps the path to the
    active environment (see _env_path).
    """
    return "/".join(urllib.parse.quote(seg, safe="") for seg in _env_path(path).split("/"))


def patch(token, path, fields):
    url  = f"{BASE_URL}/{_encode_path(path)}"
    body = json.dumps({"fields": {k: to_fs(v) for k, v in fields.items()}}).encode()
    req  = urllib.request.Request(
        url, data=body, method="PATCH",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        return r.status


def patch_raw(token, path, raw_fields):
    """PATCH with pre-encoded Firestore wire-format fields (used for rename ops)."""
    url  = f"{BASE_URL}/{_encode_path(path)}"
    body = json.dumps({"fields": raw_fields}).encode()
    req  = urllib.request.Request(
        url, data=body, method="PATCH",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        return r.status


def delete_field(token, path, field_name):
    """Remove one field from a document via updateMask (field not present in body = deleted)."""
    fp  = _fs_field_path(field_name)
    url = f"{BASE_URL}/{_encode_path(path)}?updateMask.fieldPaths={urllib.parse.quote(fp)}"
    body = json.dumps({"fields": {}}).encode()
    req  = urllib.request.Request(
        url, data=body, method="PATCH",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        return r.status


def get_doc(token, path):
    req = urllib.request.Request(
        f"{BASE_URL}/{_encode_path(path)}",
        headers={"Authorization": f"Bearer {token}"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def list_collection(token, path):
    page_token = None
    while True:
        url = f"{BASE_URL}/{_encode_path(path)}?showMissing=true"
        if page_token:
            url += f"&pageToken={page_token}"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(req) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return
            raise
        yield from data.get("documents", [])
        page_token = data.get("nextPageToken")
        if not page_token:
            break


def delete_doc(token, path):
    req = urllib.request.Request(
        f"{BASE_URL}/{_encode_path(path)}", method="DELETE",
        headers={"Authorization": f"Bearer {token}"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return r.status
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return 404
        raise


def list_collection_ids(token, doc_path=None):
    url = f"{BASE_URL}/{_encode_path(doc_path)}:listCollectionIds" if doc_path else f"{BASE_URL}:listCollectionIds"
    ids, page_token = [], None
    while True:
        body = {"pageSize": 100}
        if page_token:
            body["pageToken"] = page_token
        req = urllib.request.Request(
            url, data=json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req) as r:
            data = json.loads(r.read())
        ids.extend(data.get("collectionIds", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return ids


# ── Input helpers ─────────────────────────────────────────────────────────────

def _input_safe(prompt=""):
    try:
        return input(prompt)
    except KeyboardInterrupt:
        print("\nAborted.")
        sys.exit(0)


def confirm(prompt="Press Y to proceed (anything else cancels): "):
    return _input_safe(prompt).strip().upper() == "Y"


# ── Room operations ───────────────────────────────────────────────────────────

def fetch_room(token, room_code):
    """Return (room_fields_dict, members_list) or None if room not found.
    Each member has member_id, username and lastSeenAt (presence heartbeat timestamp or None)."""
    doc = get_doc(token, f"rooms/{room_code}")
    if doc is None:
        return None
    room_fields = {k: from_fs(v) for k, v in doc.get("fields", {}).items()}
    last_seen = {}
    for p_doc in list_collection(token, f"rooms/{room_code}/presence"):
        f = p_doc.get("fields", {})
        if "lastSeenAt" in f:
            last_seen[p_doc["name"].rsplit("/", 1)[-1]] = from_fs(f["lastSeenAt"])
    members = []
    for m_doc in list_collection(token, f"rooms/{room_code}/members"):
        member_id = m_doc["name"].rsplit("/", 1)[-1]
        f         = m_doc.get("fields", {})
        members.append({
            "member_id":  member_id,
            "username":   from_fs(f["username"]) if "username" in f else member_id,
            "lastSeenAt": last_seen.get(member_id),
        })
    return room_fields, members


# Must match ONLINE_MS in docs/js/session.js.
PRESENCE_ONLINE_WINDOW = timedelta(minutes=12)


def presence_label(last_seen_at):
    """'online', 'last seen 12 min ago' or 'never seen' from a presence lastSeenAt timestamp."""
    if last_seen_at is None:
        return "never seen"
    ts  = datetime.fromisoformat(last_seen_at.rstrip("Z").split(".")[0]).replace(tzinfo=timezone.utc)
    age = datetime.now(timezone.utc) - ts
    if age < PRESENCE_ONLINE_WINDOW:
        return "online"
    minutes = int(age.total_seconds() // 60)
    if minutes < 120:
        return f"last seen {minutes} min ago"
    if minutes < 48 * 60:
        return f"last seen {minutes // 60} h ago"
    return f"last seen {ts.strftime('%Y-%m-%d')}"


def _rejoin_codes_for_room(token, room_code):
    """IDs (rejoin codes) of the rejoin records (rejoin/{rejoinCode} = {room, memberId}) pointing at a
    room. Found by a query, so this includes the records of members the creator removed in the app:
    their rejoin code docs are gone, but clients can't delete the records."""
    body = {"structuredQuery": {
        "from":  [{"collectionId": _env_path("rejoin")}],
        "where": {"fieldFilter": {"field": {"fieldPath": "room"}, "op": "EQUAL",
                                  "value": {"stringValue": room_code}}},
    }}
    req = urllib.request.Request(
        f"{BASE_URL}:runQuery", data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        rows = json.loads(r.read())
    return [row["document"]["name"].rsplit("/", 1)[-1] for row in rows if "document" in row]


def delete_member(token, room_code, uid, username):
    """Delete a member and everything keyed by its member ID (`uid`), plus its rejoin code (and the
    code's rejoin record) and the links of every browser (Firebase ID) that acts as it."""
    base = f"rooms/{room_code}"

    delete_doc(token, f"{base}/members/{uid}")
    print(f"  Deleted member document ({uid})")

    code_doc = get_doc(token, f"{base}/rejoinCodes/{uid}")
    if code_doc:
        rejoin_code = from_fs(code_doc.get("fields", {}).get("code", {"stringValue": ""}))
        if rejoin_code and delete_doc(token, f"rejoin/{rejoin_code}") != 404:
            print("  Deleted rejoin record")
    if delete_doc(token, f"{base}/rejoinCodes/{uid}") != 404:
        print("  Deleted rejoin code")

    links = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/links")
             if from_fs(d.get("fields", {}).get("memberId", {"stringValue": ""})) == uid]
    for firebase_id in links:
        delete_doc(token, f"{base}/links/{firebase_id}")
        delete_doc(token, f"{base}/linkCodes/{firebase_id}")
    if links:
        print(f"  Deleted {len(links)} browser link(s)")

    delete_doc(token, f"{base}/usernames/{username.lower()}")
    print(f"  Deleted username lock '{username.lower()}'")

    if delete_doc(token, f"{base}/presence/{uid}") != 404:
        print("  Deleted presence document")

    for show_doc in list_collection(token, f"{base}/votes"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        count   = 0
        for entry_doc in list_collection(token, f"{base}/votes/{show_id}/entries"):
            order = entry_doc["name"].rsplit("/", 1)[-1]
            if uid in entry_doc.get("fields", {}):
                delete_field(token, f"{base}/votes/{show_id}/entries/{order}", uid)
                count += 1
        if count:
            print(f"  Removed votes from {count} entr{'y' if count == 1 else 'ies'} (show: {show_id})")

    for show_doc in list_collection(token, f"{base}/comments"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        count   = 0
        for entry_doc in list_collection(token, f"{base}/comments/{show_id}/entries"):
            order = entry_doc["name"].rsplit("/", 1)[-1]
            if uid in entry_doc.get("fields", {}):
                delete_field(token, f"{base}/comments/{show_id}/entries/{order}", uid)
                count += 1
        if count:
            print(f"  Removed comments from {count} entr{'y' if count == 1 else 'ies'} (show: {show_id})")

    for show_doc in list_collection(token, f"{base}/guesses"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        status  = delete_doc(token, f"{base}/guesses/{show_id}/picks/{uid}")
        if status != 404:
            print(f"  Deleted guess picks (show: {show_id})")


def delete_room(token, room_code):
    base = f"rooms/{room_code}"

    uids = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/members")]
    for uid in uids:
        delete_doc(token, f"{base}/members/{uid}")
    print(f"  Deleted {len(uids)} member document(s)")

    names = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/usernames")]
    for name in names:
        delete_doc(token, f"{base}/usernames/{name}")
    print(f"  Deleted {len(names)} username lock(s)")

    for sub, what in (("rejoinCodes", "rejoin code(s)"), ("links", "browser link(s)"), ("linkCodes", "link code(s)")):
        ids = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/{sub}")]
        for doc_id in ids:
            delete_doc(token, f"{base}/{sub}/{doc_id}")
        print(f"  Deleted {len(ids)} {what}")

    rejoin_codes = _rejoin_codes_for_room(token, room_code)
    for rejoin_code in rejoin_codes:
        delete_doc(token, f"rejoin/{rejoin_code}")
    print(f"  Deleted {len(rejoin_codes)} rejoin record(s)")

    presence = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/presence")]
    for uid in presence:
        delete_doc(token, f"{base}/presence/{uid}")
    print(f"  Deleted {len(presence)} presence document(s)")

    for show_doc in list_collection(token, f"{base}/votes"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        orders  = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/votes/{show_id}/entries")]
        for order in orders:
            delete_doc(token, f"{base}/votes/{show_id}/entries/{order}")
        print(f"  Deleted {len(orders)} vote entries (show: {show_id})")

    for show_doc in list_collection(token, f"{base}/comments"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        orders  = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/comments/{show_id}/entries")]
        for order in orders:
            delete_doc(token, f"{base}/comments/{show_id}/entries/{order}")
        print(f"  Deleted {len(orders)} comment entries (show: {show_id})")

    for show_doc in list_collection(token, f"{base}/guesses"):
        show_id = show_doc["name"].rsplit("/", 1)[-1]
        uids2   = [d["name"].rsplit("/", 1)[-1] for d in list_collection(token, f"{base}/guesses/{show_id}/picks")]
        for uid in uids2:
            delete_doc(token, f"{base}/guesses/{show_id}/picks/{uid}")
        print(f"  Deleted {len(uids2)} guess pick(s) (show: {show_id})")

    delete_doc(token, f"{base}/private/creator")
    delete_doc(token, base)
    print(f"  Deleted room document {room_code}")


# ── Creator code ──────────────────────────────────────────────────────────────
# One shared password for making rooms, in config/creatorCode = {code}. Not an environment
# collection, so production and test share it. The rules compare it with the code a new room is
# written with; no client can read it. Rotating stops the old code for new rooms only.
CREATOR_CODE_PATH   = "config/creatorCode"
CREATOR_CODE_LENGTH = 8
_CODE_ALPHABET      = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # the app's room code alphabet (no 0/O, 1/I)


def new_creator_code():
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(CREATOR_CODE_LENGTH))


def get_creator_code(token):
    doc = get_doc(token, CREATOR_CODE_PATH)
    return from_fs(doc["fields"]["code"]) if doc else None


def menu_creator_code(token):
    current = get_creator_code(token)
    print("\nCreator code: the password the app asks for when making a room (production and test share it).")
    print(f"  Current: {current or '(none: nobody can make rooms)'}")
    print("Rotating makes a new code. The old one stops working for new rooms; existing rooms aren't affected.")
    if not confirm("Press Y to rotate (anything else goes back): "):
        return
    code = new_creator_code()
    patch(token, CREATOR_CODE_PATH, {"code": code})
    print(f"  New creator code: {code}")


def purge_stale_rooms(token, days=90):
    """Delete all rooms with no activity in the last `days` days. Returns count deleted."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)

    print(f"Scanning rooms (cutoff: inactive since {cutoff.strftime('%Y-%m-%d')})...")
    stale = []
    for room_doc in list_collection(token, "rooms"):
        room_code = room_doc["name"].rsplit("/", 1)[-1]
        fields    = room_doc.get("fields", {})
        last_act  = from_fs(fields["lastActivityAt"]) if "lastActivityAt" in fields else None
        if last_act is None:
            stale.append((room_code, "unknown"))
            continue
        ts = datetime.fromisoformat(last_act.rstrip("Z").split(".")[0]).replace(tzinfo=timezone.utc)
        if ts < cutoff:
            stale.append((room_code, last_act[:10]))

    if not stale:
        print("No stale rooms found.")
        return 0

    print(f"\nFound {len(stale)} stale room(s):")
    for code, last in stale:
        print(f"  {code}  (last activity: {last})")

    print(f"\nThis will permanently delete {len(stale)} room(s) and all their data.")
    if not confirm():
        return 0

    for code, _ in stale:
        print(f"\nDeleting {code}...")
        delete_room(token, code)

    print(f"\nPurged {len(stale)} room(s).")
    return len(stale)


# ── Backup ────────────────────────────────────────────────────────────────────

def _count_documents(token, collection_path):
    parts  = collection_path.split("/")
    col_id = parts[-1]
    parent = "/".join(parts[:-1])
    url    = f"{BASE_URL}/{_encode_path(parent)}:runAggregationQuery" if parent else f"{BASE_URL}:runAggregationQuery"
    body   = {
        "structuredAggregationQuery": {
            "aggregations": [{"count": {}, "alias": "count"}],
            "structuredQuery": {"from": [{"collectionId": col_id}]},
        }
    }
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        data = json.loads(r.read())
    return int(data[0]["result"]["aggregateFields"]["count"]["integerValue"])


def _backup_collection(token, collection_path, depth=1):
    result   = {}
    raw_docs = list(list_collection(token, collection_path))
    implicit = sum(1 for d in raw_docs if not d.get("fields"))
    note     = f"  ({implicit} implicit)" if implicit else ""
    print(f"  {'  ' * depth}{collection_path}/  ({len(raw_docs)} doc(s){note})")
    for doc in raw_docs:
        doc_id    = doc["name"].rsplit("/", 1)[-1]
        entry     = {"fields": {k: from_fs(v) for k, v in doc.get("fields", {}).items()}}
        sub_names = list_collection_ids(token, f"{collection_path}/{doc_id}")
        if sub_names:
            entry["collections"] = {
                sub: _backup_collection(token, f"{collection_path}/{doc_id}/{sub}", depth + 1)
                for sub in sub_names
            }
        result[doc_id] = entry
    return result


def _check_backup_counts(token, backup):
    mismatches = []

    def walk(col_path, col_docs):
        backed_up = sum(1 for d in col_docs.values() if d.get("fields") or not d.get("collections"))
        live      = _count_documents(token, col_path)
        ok        = backed_up == live
        print(f"  {col_path}: {backed_up} backed up, {live} live  [{'OK' if ok else 'MISMATCH'}]")
        if not ok:
            mismatches.append(col_path)
        for doc_id, doc_data in col_docs.items():
            for sub_name, sub_docs in doc_data.get("collections", {}).items():
                walk(f"{col_path}/{doc_id}/{sub_name}", sub_docs)

    for col_name, col_docs in backup["collections"].items():
        walk(col_name, col_docs)
    return mismatches


def do_backup(token):
    print("\nDiscovering root collections:")
    root_cols = list_collection_ids(token)
    for name in root_cols:
        print(f"  {name}")

    backup = {
        "timestamp":   datetime.now().isoformat(),
        "project_id":  PROJECT_ID,
        "collections": {},
    }

    print("\nBacking up:")
    for col in root_cols:
        backup["collections"][col] = _backup_collection(token, col)

    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    ts       = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_path = BACKUPS_DIR / f"backup_{ts}.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(backup, f, ensure_ascii=False, indent=2)

    size_kb = out_path.stat().st_size / 1024
    print(f"\nSaved → {out_path}  ({size_kb:.1f} KB)")

    print("\nVerifying counts:")
    mismatches = _check_backup_counts(token, backup)
    if mismatches:
        print(f"\nWARNING: count mismatch in {len(mismatches)} collection(s):")
        for p in mismatches:
            print(f"  {p}")
    else:
        print("All counts match.")


# ── Restore ───────────────────────────────────────────────────────────────────

def _restore_collection(token, col_path, col_docs, counters):
    for doc_id, doc_data in col_docs.items():
        fields      = doc_data.get("fields", {})
        sub_cols    = doc_data.get("collections", {})
        doc_path    = f"{col_path}/{doc_id}"
        is_implicit = not fields and sub_cols
        if not is_implicit:
            try:
                patch(token, doc_path, fields)
                print(f"  OK  {doc_path}")
                counters["written"] += 1
            except urllib.error.HTTPError as e:
                body_text = e.read().decode(errors="replace")
                print(f"  ERROR  {doc_path}: {e.code} {e.reason} — {body_text[:200]}", file=sys.stderr)
        for sub_name, sub_docs in sub_cols.items():
            _restore_collection(token, f"{doc_path}/{sub_name}", sub_docs, counters)


def do_restore(token):
    files = sorted(BACKUPS_DIR.glob("backup_*.json"), reverse=True) if BACKUPS_DIR.exists() else []
    if not files:
        print(f"No backup files found in {BACKUPS_DIR}")
        return

    print("\nAvailable backups:")
    for i, f in enumerate(files):
        size_kb = f.stat().st_size / 1024
        print(f"  [{i + 1}] {f.name}  ({size_kb:.1f} KB)")

    try:
        idx = int(_input_safe(f"\nSelect backup [1-{len(files)}]: ").strip()) - 1
        if not 0 <= idx < len(files):
            raise ValueError
    except ValueError:
        print("Cancelled.")
        return

    backup_path = files[idx]
    with open(backup_path, encoding="utf-8") as f:
        backup = json.load(f)

    timestamp  = backup.get("timestamp", "unknown")
    project_id = backup.get("project_id", "unknown")
    all_cols   = list(backup["collections"].keys())

    print(f"\nBackup:      {backup_path.name}")
    print(f"Taken at:    {timestamp}")
    print(f"Project:     {project_id}")
    print(f"Target:      {PROJECT_ID}")
    print(f"Collections: {', '.join(all_cols)}")

    if project_id != PROJECT_ID:
        print(f"\nWARNING: backup is from '{project_id}' but target is '{PROJECT_ID}'.")

    if not confirm():
        return

    counters = {"written": 0}
    for col in all_cols:
        print(f"\n{col}/")
        _restore_collection(token, col, backup["collections"][col], counters)

    print(f"\nWritten: {counters['written']} document(s) across {len(all_cols)} collection(s).")


# ── Production → test copy ────────────────────────────────────────────────────
# Call these inside _whole_database(): they take real paths.

def _doc_id(doc):
    return doc["name"].rsplit("/", 1)[-1]


def _copy_collection(token, src, dst):
    """Copy every document under src (recursively) to the same IDs under dst. Returns the count."""
    copied = 0
    for doc in list_collection(token, src):
        doc_id = _doc_id(doc)
        # showMissing lists implicit parents (no createTime): nothing to write, but recurse.
        if "createTime" in doc:
            patch_raw(token, f"{dst}/{doc_id}", doc.get("fields", {}))
            copied += 1
        for sub in list_collection_ids(token, f"{src}/{doc_id}"):
            copied += _copy_collection(token, f"{src}/{doc_id}/{sub}", f"{dst}/{doc_id}/{sub}")
    return copied


def _delete_collection(token, path):
    """Delete every document under path (recursively). Returns the count."""
    deleted = 0
    for doc in list_collection(token, path):
        doc_id = _doc_id(doc)
        for sub in list_collection_ids(token, f"{path}/{doc_id}"):
            deleted += _delete_collection(token, f"{path}/{doc_id}/{sub}")
        if "createTime" in doc:
            delete_doc(token, f"{path}/{doc_id}")
            deleted += 1
    return deleted


def do_copy_production_to_test(token):
    names = ", ".join(_ENV_COLLECTIONS)
    print(f"\nCopy production ({names}) to test ({', '.join(_TEST_PREFIX + n for n in _ENV_COLLECTIONS)}).")
    print("Documents that already exist in test are overwritten.")
    wipe = confirm("Delete all existing test data first? Press Y to delete (anything else keeps it): ")
    if not confirm():
        return
    with _whole_database():
        if wipe:
            for name in _ENV_COLLECTIONS:
                print(f"  Deleting {_TEST_PREFIX}{name}...", end=" ", flush=True)
                print(f"{_delete_collection(token, _TEST_PREFIX + name)} document(s)")
        for name in _ENV_COLLECTIONS:
            print(f"  Copying {name} → {_TEST_PREFIX}{name}...", end=" ", flush=True)
            print(f"{_copy_collection(token, name, _TEST_PREFIX + name)} document(s)")
    print("Done.")


# ── Participants and results ──────────────────────────────────────────────────
# Two steps: fetch (Wikipedia or a pasted table → participants.json / results.json) and
# upload (file → Firestore). Both print a preview and run the checks; an upload whose checks
# failed needs a confirmation (menu) or --force (command line). The rank is always taken
# from the source, never computed, so it can be checked against it.

APP_ROOT        = Path(__file__).parent.parent
WIKI_API        = "https://en.wikipedia.org/w/api.php"
WIKI_HEADERS    = {"User-Agent": "EvFunEnhancer-admin/1.0 (https://github.com/github-0/est)"}
POINTS_PER_VOTE = 58  # 1–8, 10 and 12 points from every jury and every televote
SHOW_NAMES      = {"semi1": "first semi-final", "semi2": "second semi-final", "final": "final"}
SHOW_HEADINGS   = {"semi1": "Semi-final 1", "semi2": "Semi-final 2", "final": "Final"}


class WikiError(Exception):
    """The Wikipedia article didn't contain what the parser looks for."""


def fetch_wikitext(year):
    query = urllib.parse.urlencode({
        "action": "parse", "page": f"Eurovision Song Contest {year}", "prop": "wikitext",
        "format": "json", "formatversion": "2", "redirects": "1",
    })
    req = urllib.request.Request(f"{WIKI_API}?{query}", headers=WIKI_HEADERS)
    with urllib.request.urlopen(req) as r:
        data = json.loads(r.read())
    if "error" in data:
        raise WikiError(f"Wikipedia: {data['error'].get('info', data['error'])}")
    return data["parse"]["wikitext"]


_HEADING_RE = re.compile(r"^(=+)\s*(.*?)\s*\1\s*$", re.M)


def _section(text, title):
    """Text of the first section headed `title`, up to the next heading of the same or a higher level."""
    for m in _HEADING_RE.finditer(text):
        if m.group(2).lower() == title.lower():
            level = len(m.group(1))
            end = next((n.start() for n in _HEADING_RE.finditer(text, m.end()) if len(n.group(1)) <= level), len(text))
            return text[m.end():end]
    raise WikiError(f'no "{title}" section')


def _split_top(s, sep):
    """Split `s` on `sep` where it's outside {{templates}} and [[links]]."""
    parts, depth, start, i = [], 0, 0, 0
    while i < len(s):
        if s[i:i + 2] in ("{{", "[["):
            depth += 1
            i += 2
        elif s[i:i + 2] in ("}}", "]]"):
            depth = max(depth - 1, 0)
            i += 2
        elif depth == 0 and s.startswith(sep, i):
            parts.append(s[start:i])
            i += len(sep)
            start = i
        else:
            i += 1
    parts.append(s[start:])
    return parts


def _template(body):
    """Plain text of one {{template}}: the country, language text or abbreviation it shows; '' for footnotes etc."""
    parts = [p.strip() for p in _split_top(body, "|")]
    name = parts[0].lower()
    args = [p for p in parts[1:] if not re.match(r"^[\w-]+\s*=", p)]
    if name in ("esc", "abbr", "nowrap", "nobr"):
        return args[0] if args else ""
    if name == "lang":
        return args[1] if len(args) > 1 else ""
    return ""


def _clean(s):
    """Wikitext of one cell → plain text."""
    s = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"<br\s*/?>", " ", s)
    while (t := re.sub(r"\{\{([^{}]*)\}\}", lambda m: _template(m.group(1)), s)) != s:
        s = t
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\s*([^\]]*)\]", r"\1", s)
    s = re.sub(r"<[^>]+>|'{2,}", "", s)
    return " ".join(html.unescape(s).split())


def _cell(text):
    """(attributes, content) of one table cell: `style="…" | content` or just `content`."""
    parts = _split_top(text, "|")
    if len(parts) > 1 and ("=" in parts[0] or not parts[0].strip()):
        return parts[0], "|".join(parts[1:])
    return "", text


def _first_table(text, what):
    """Rows of the first table in `text`, each a list of (is_header, attributes, content) cells."""
    lines = text.split("\n")
    start = next((i for i, line in enumerate(lines) if line.lstrip().startswith("{|")), None)
    if start is None:
        raise WikiError(f"no table in {what}")
    rows, row = [], []
    for line in lines[start + 1:]:
        s = line.strip()
        if s.startswith("|}"):
            break
        if s.startswith("|-"):
            if row:
                rows.append(row)
            row = []
        elif s.startswith("|+"):
            continue
        elif s.startswith("!"):
            row += [(True, *_cell(c)) for c in _split_top(s[1:], "!!")]
        elif s.startswith("|"):
            row += [(False, *_cell(c)) for c in _split_top(s[1:], "||")]
        elif row and s:
            header, attrs, content = row[-1]
            row[-1] = (header, attrs, f"{content} {s}")
    if row:
        rows.append(row)
    return rows


def _is_header_row(row):
    return all(header for header, _, _ in row)


def _int(text):
    return int(text) if text.isdigit() else None


# What Wikipedia shows instead of points for a finalist without a score (e.g. the Netherlands,
# disqualified before the 2024 final).
_NO_SCORE = ("", "—", "–", "-")


def _parse_show_table(wikitext, show):
    """Running-order table of one show: dicts with order, country, artist, song, points and place
    (points and place are None before the show)."""
    what = f"the {SHOW_NAMES[show]} table"
    rows = _first_table(_section(_section(wikitext, "Contest overview"), SHOW_HEADINGS[show]), what)
    header = next((r for r in rows if _is_header_row(r)), None)
    if header is None:
        raise WikiError(f"{what} has no header row")
    labels = [_clean(c).lower() for _, _, c in header]

    def col(name, required=True):
        i = next((i for i, label in enumerate(labels) if label.startswith(name)), None)
        if i is None and required:
            raise WikiError(f'{what} has no "{name}" column (columns: {", ".join(labels)})')
        return i

    i_order, i_country, i_artist, i_song = col("r/o"), col("country"), col("artist"), col("song")
    i_points, i_place = col("points", False), col("place", False)
    entries = []
    for row in rows:
        if _is_header_row(row):
            continue
        if len(row) != len(labels):
            raise WikiError(f"{what}: a row has {len(row)} cells, the header {len(labels)}")
        cells = [_clean(c) for _, _, c in row]
        if not cells[i_order].isdigit():
            raise WikiError(f'{what}: running order "{cells[i_order]}" isn\'t a number')
        entries.append({
            "order":   int(cells[i_order]),
            "country": canonical_country(cells[i_country]),
            "artist":  cells[i_artist],
            "song":    cells[i_song].strip('"“”'),
            "points":  _int(cells[i_points]) if i_points is not None else None,
            "place":   _int(cells[i_place]) if i_place is not None else None,
        })
    if not entries:
        raise WikiError(f"{what} has no rows")
    return sorted(entries, key=lambda e: e["order"])


def _parse_split_results(wikitext):
    """({country: jury points}, {country: televote points}) from the final's split results table."""
    what = "the final's split results table"
    rows = _first_table(_section(_section(wikitext, "Detailed voting results"), "Final"), what)
    headers = [r for r in rows if _is_header_row(r)]
    if not headers:
        raise WikiError(f"{what} has no header row")
    # The first header row spans groups ("Jury", colspan 2); the second names their columns
    # ("Country", "Points") under every group cell that isn't two rows tall.
    labels, open_cols = [], []
    for _, attrs, content in headers[0]:
        span = re.search(r'colspan\s*=\s*"?(\d+)', attrs)
        tall = re.search(r'rowspan\s*=\s*"?[2-9]', attrs)
        for _ in range(int(span.group(1)) if span else 1):
            if not tall:
                open_cols.append(len(labels))
            labels.append(_clean(content).lower())
    for i, (_, _, content) in zip(open_cols, headers[1] if len(headers) > 1 else []):
        labels[i] += " " + _clean(content).lower()

    def col(group, name):
        i = next((i for i, label in enumerate(labels) if label.startswith(group) and label.endswith(name)), None)
        if i is None:
            raise WikiError(f'{what} has no "{group}… {name}" column (columns: {", ".join(labels)})')
        return i

    scores = []
    for group in ("jury", "televot"):
        i_country, i_points = col(group, "country"), col(group, "points")
        points = {}
        for row in rows:
            if _is_header_row(row):
                continue
            if len(row) != len(labels):
                raise WikiError(f"{what}: a row has {len(row)} cells, the header {len(labels)}")
            country, value = _clean(row[i_country][2]), _clean(row[i_points][2])
            if value in _NO_SCORE:
                continue
            if not value.isdigit():
                raise WikiError(f'{what}: {group} points "{value}" for {country} aren\'t a number')
            points[canonical_country(country)] = int(value)
        scores.append(points)
    return tuple(scores)


# The web version's country tables, read from docs/i18n.js so they never need a copy here.

def js_object(name):
    """The `const name = {…};` object literal (one line of JSON) in docs/i18n.js."""
    js = (APP_ROOT / "docs/i18n.js").read_text(encoding="utf-8")
    return json.loads(re.search(rf"^const {name} = (\{{.*?\}});$", js, re.M).group(1))


@functools.cache
def _country_tables():
    flags, finnish, centres = js_object("ISO"), js_object("FI_NAMES"), js_object("CENTRES")
    return {
        "aliases": js_object("ALIASES"),
        "flags":   set(flags),
        "map":     set(centres),
        # FI_NAMES leaves out names that are the same in Finnish, so a country is known if any
        # table has it.
        "known":   set(flags) | set(finnish) | set(centres),
    }


def canonical_country(name):
    """The name the country tables use (same as canonicalCountry() in i18n.js)."""
    return _country_tables()["aliases"].get(name.strip(), name.strip())


# Checks: each returns a list of failures (which need a confirmation to upload anyway);
# check_participants also returns warnings, which are only printed.

def _numbering_problem(numbers):
    """What's wrong with `numbers` as 1…N (N = how many there are), or None."""
    missing = sorted(set(range(1, len(numbers) + 1)) - set(numbers))
    repeated = sorted({n for n in numbers if numbers.count(n) > 1})
    if not missing and not repeated:
        return None
    return (f"isn't 1–{len(numbers)}: " + (f"missing {missing}" if missing else "")
            + (", " if missing and repeated else "") + (f"repeated {repeated}" if repeated else ""))


def check_participants(rows):
    tables = _country_tables()
    fails, warns = [], []
    if problem := _numbering_problem([r["order"] for r in rows]):
        fails.append(f"the running order {problem}")
    countries = [canonical_country(r["country"]) for r in rows]
    if dupes := sorted({c for c in countries if countries.count(c) > 1}):
        fails.append(f"listed more than once: {', '.join(dupes)}")
    for r, country in zip(rows, countries):
        if not r["artist"] or not r["song"]:
            fails.append(f"{country}: the artist or song is empty")
        if country not in tables["known"]:
            fails.append(f"{country}: unknown country, not in the country tables (docs/i18n.js); "
                         "add it there or fix the name")
            continue
        if country not in tables["flags"]:
            warns.append(f"{country}: no flag emoji, the app shows a white flag")
        if country not in tables["map"]:
            warns.append(f"{country}: not on the Aftershow map")
    return fails, warns


def _total(entry):
    return entry["juryScore"] + entry["publicScore"]


def check_results(entries, finalists):
    """`finalists` is {running order: country} of the final's participants."""
    fails = []
    orders = [e["order"] for e in entries]
    if missing := sorted(finalists.keys() - set(orders)):
        fails.append("no result for " + ", ".join(f"{finalists[o]} ({o})" for o in missing))
    if extra := sorted(set(orders) - finalists.keys()):
        fails.append(f"results for running orders that aren't in the final: {extra}")
    if dupes := sorted({o for o in orders if orders.count(o) > 1}):
        fails.append(f"more than one result for running order {dupes}")
    for e in entries:
        finalist = finalists.get(e["order"])
        if finalist and "country" in e and canonical_country(e["country"]) != canonical_country(finalist):
            fails.append(f"running order {e['order']} is {finalist} in the final, {e['country']} in the results")
    if problem := _numbering_problem([e["rank"] for e in entries]):
        fails.append(f"the ranking {problem}")

    def name(e):
        return finalists.get(e["order"]) or e.get("country", f"running order {e['order']}")

    by_rank = sorted(entries, key=lambda e: e["rank"])
    for better, worse in zip(by_rank, by_rank[1:]):
        if _total(better) < _total(worse):
            fails.append(f"rank {better['rank']} {name(better)} ({_total(better)} points) has fewer points than "
                         f"rank {worse['rank']} {name(worse)} ({_total(worse)})")
    for key, label in (("juryScore", "jury"), ("publicScore", "televote")):
        total = sum(e[key] for e in entries)
        if total % POINTS_PER_VOTE:
            fails.append(f"the {label} points add up to {total}, not a multiple of {POINTS_PER_VOTE}: "
                         "a score is missing or mistyped")
    return fails


def _print_checks(fails, warns=()):
    print("\nChecks:")
    for w in warns:
        print(f"  warning: {w}")
    for f in fails:
        print(f"  FAILED:  {f}")
    if not fails:
        print("  All checks passed.")


# Previews

def print_participants(show, year, rows):
    print(f"\nThe {year} {SHOW_NAMES[show]}: {len(rows)} participants")
    for r in sorted(rows, key=lambda r: r["order"]):
        print(f"  {r['order']:>2}  {r['country']:<22} {r['artist']} – {r['song']}")


def print_results(year, entries, names):
    """`names` is {running order: country}."""
    print(f"\nResults of the {year} final, by rank")
    print(f"  {'rank':>4}  {'country':<22} {'R/O':>3} {'jury':>5} {'tele':>5} {'total':>5}")
    for e in sorted(entries, key=lambda e: e["rank"]):
        print(f"  {e['rank']:>4}  {names.get(e['order'], '?'):<22} {e['order']:>3} "
              f"{e['juryScore']:>5} {e['publicScore']:>5} {_total(e):>5}")
    for key, label in (("juryScore", "Jury points:    "), ("publicScore", "Televote points:")):
        total = sum(e[key] for e in entries)
        votes, rest = divmod(total, POINTS_PER_VOTE)
        print(f"  {label} {total} = {votes} × {POINTS_PER_VOTE}" if not rest
              else f"  {label} {total}, not a multiple of {POINTS_PER_VOTE}")
    print("  (televotes include Rest of the World)")


def _diff_participants(old_year, old, year, new):
    if not old:
        return ["the show has no participants there yet"]
    lines = [f"year {old_year} → {year}"] if old_year != year else []
    old_by, new_by = {r["order"]: r for r in old}, {r["order"]: r for r in new}
    for order in sorted(old_by.keys() | new_by.keys()):
        a, b = old_by.get(order), new_by.get(order)
        if a is None:
            lines.append(f"+ {order:>2} {b['country']}")
        elif b is None:
            lines.append(f"- {order:>2} {a['country']}")
        else:
            lines += [f"~ {order:>2} {key}: {a.get(key)} → {b.get(key)}"
                      for key in ("country", "artist", "song") if a.get(key) != b.get(key)]
    return lines or ["no changes"]


# Files: one row per line, columns aligned, so they're easy to read and diff.

def _json_block(key, rows, last):
    end = "" if last else ","
    if not rows:
        return [f'  "{key}": []{end}']
    keys = list(rows[0])
    cells = [[f'"{k}": {json.dumps(r[k], ensure_ascii=False)}' for k in keys] for r in rows]
    widths = [max(len(c[i]) + 1 for c in cells) for i in range(len(keys) - 1)]
    lines = ["{" + " ".join([(c[i] + ",").ljust(widths[i]) for i in range(len(keys) - 1)] + [c[-1]]) + "}"
             for c in cells]
    return [f'  "{key}": ['] + [f"    {line}," for line in lines[:-1]] + [f"    {lines[-1]}", f"  ]{end}"]


def _read_json(path):
    """Contents of a JSON file, or None if it's missing or empty."""
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    return json.loads(text) if text.strip() else None


def _read_participants():
    return _read_json(PARTICIPANTS_FILE) or {"year": None, **{s: [] for s in SHOW_IDS}}


def _write_participants(show, year, rows):
    """Replace one show in participants.json. A new year empties the other shows (they're last year's)."""
    data = _read_participants()
    if data["year"] != year:
        data = {"year": year, **{s: [] for s in data if s != "year"}}
    data[show] = [{k: r[k] for k in ("order", "country", "artist", "song")} for r in rows]
    shows = [s for s in data if s != "year"]
    lines = ["{", f'  "year": {year},']
    for i, s in enumerate(shows):
        lines += _json_block(s, data[s], i == len(shows) - 1)
    PARTICIPANTS_FILE.write_text("\n".join(lines + ["}"]) + "\n", encoding="utf-8")


def _write_results(year, entries):
    lines = ["{", f'  "year": {year},', *_json_block("entries", entries, True), "}"]
    RESULTS_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")


# Fetch / paste → file

def fetch_participants(show, year, preview=True):
    """Fetch one show's running order from Wikipedia into participants.json. Returns True if saved."""
    print(f"Fetching the {year} {SHOW_NAMES[show]} from Wikipedia...")
    try:
        rows = _parse_show_table(fetch_wikitext(year), show)
    except (WikiError, urllib.error.URLError) as e:
        print(f"Error: {e}")
        return False
    _write_participants(show, year, rows)
    print(f"Saved to {PARTICIPANTS_FILE.name}.")
    if preview:
        rows = _read_participants()[show]
        print_participants(show, year, rows)
        _print_checks(*check_participants(rows))
    return True


def _final_orders(year):
    """({country: running order}, failures) of the final in participants.json, for matching results to it."""
    data = _read_participants()
    if data["year"] != year:
        return {}, [f"{PARTICIPANTS_FILE.name} is for {data['year']}, not {year}: fetch the {year} final first"]
    if not data["final"]:
        return {}, [f"{PARTICIPANTS_FILE.name} has no final: fetch it first"]
    return {canonical_country(p["country"]): p["order"] for p in data["final"]}, []


def _save_results(year, entries, fails, preview):
    entries.sort(key=lambda e: e["order"])
    _write_results(year, entries)
    print(f"Saved to {RESULTS_FILE.name}.")
    if preview:
        names = {e["order"]: e["country"] for e in entries}
        orders, _ = _final_orders(year)
        finalists = {o: c for c, o in orders.items()} or names
        print_results(year, entries, names)
        _print_checks(fails + check_results(entries, finalists))


def fetch_results(year, preview=True):
    """Fetch the final's results from Wikipedia into results.json. Returns True if saved."""
    print(f"Fetching the {year} final's results from Wikipedia...")
    try:
        wikitext = fetch_wikitext(year)
        final = _parse_show_table(wikitext, "final")
        jury, televote = _parse_split_results(wikitext)
    except (WikiError, urllib.error.URLError) as e:
        print(f"Error: {e}")
        return False
    if all(r["place"] is None for r in final):
        print("Error: the final's table on Wikipedia has no places yet.")
        return False
    orders, fails = _final_orders(year)
    entries = []
    for r in final:
        country = r["country"]
        if r["place"] is None or r["points"] is None:
            fails.append(f"{country} has no points or place on Wikipedia, so it has no result")
            continue
        if country not in jury or country not in televote:
            print(f"Error: {country} is missing from the split results table.")
            return False
        order = orders.get(country, r["order"])
        if orders and country not in orders:
            fails.append(f"{country} isn't in the final in {PARTICIPANTS_FILE.name}")
        elif order != r["order"]:
            fails.append(f"{country}: running order {order} in {PARTICIPANTS_FILE.name}, {r['order']} on Wikipedia")
        if jury[country] + televote[country] != r["points"]:
            fails.append(f"{country}: jury {jury[country]} + televote {televote[country]} isn't "
                         f"the total of {r['points']} on Wikipedia")
        entries.append({"order": order, "country": country, "rank": r["place"],
                        "juryScore": jury[country], "publicScore": televote[country]})
    _save_results(year, entries, fails, preview)
    return True


def _read_pasted_rows():
    """Lines pasted into the terminal, split into cells (tabs, or else runs of 2+ spaces)."""
    print("Paste the table, then type END on a line of its own:")
    rows = []
    while (line := _input_safe()).strip() != "END":
        cells = line.split("\t") if "\t" in line else re.split(r"\s{2,}", line)
        rows.append([c.strip() for c in cells if c.strip()])
    return rows


def _find_country(cells):
    """(index, name) of the first cell that is a known country (flag emoji and [a] footnotes ignored)."""
    for i, cell in enumerate(cells):
        name = canonical_country(re.sub(r"\[\w+\]$", "", re.sub(r"^\W+", "", cell)))
        if name in _country_tables()["known"]:
            return i, name
    return None, None


def paste_participants(show, year, preview=True):
    """Running order from a pasted table: the country, then artist and song in the next cells;
    the running order is a number before the country, or else the line's position."""
    rows = []
    for cells in _read_pasted_rows():
        i, country = _find_country(cells)
        if i is None:
            continue
        numbers = [c for c in cells[:i] if c.isdigit()]
        texts = [c for c in cells[i + 1:] if not c.isdigit()]
        if len(texts) < 2:
            print(f"Skipped, no artist and song after the country: {' | '.join(cells)}")
            continue
        rows.append({"order": int(numbers[0]) if numbers else len(rows) + 1, "country": country,
                     "artist": texts[0], "song": texts[1].strip('"“”')})
    if not rows:
        print("No lines with a known country name.")
        return False
    _write_participants(show, year, sorted(rows, key=lambda r: r["order"]))
    print(f"Saved to {PARTICIPANTS_FILE.name}.")
    if preview:
        print_participants(show, year, rows)
        _print_checks(*check_participants(rows))
    return True


def paste_results(preview=True):
    """Results from a pasted table: each line has a country and numbers; the user says which
    numbers are the rank, jury and televote points. Running orders come from the final in participants.json."""
    year = _read_participants()["year"]
    orders, fails = _final_orders(year)
    if fails:
        print(f"Error: {fails[0]}")
        return False
    lines = []
    for cells in _read_pasted_rows():
        i, country = _find_country(cells)
        if i is not None:
            lines.append((country, [int(c) for j, c in enumerate(cells) if j != i and c.isdigit()]))
    if not lines:
        print("No lines with a known country name.")
        return False
    country, numbers = lines[0]
    print(f"\nNumbers on the first line ({country}): " + "  ".join(f"{i}) {n}" for i, n in enumerate(numbers, 1)))
    picks = _input_safe("Which are the rank, jury and televote points? Three positions, e.g. 1 3 4: ").split()
    if len(picks) != 3 or not all(p.isdigit() and 1 <= int(p) <= len(numbers) for p in picks):
        print("Cancelled: that isn't three positions from the list.")
        return False
    i_rank, i_jury, i_tele = (int(p) - 1 for p in picks)
    entries = []
    for country, numbers in lines:
        if len(numbers) <= max(i_rank, i_jury, i_tele):
            print(f"Skipped, not enough numbers: {country} {numbers}")
        elif country not in orders:
            print(f"Skipped, not in the final in {PARTICIPANTS_FILE.name}: {country}")
        else:
            entries.append({"order": orders[country], "country": country, "rank": numbers[i_rank],
                            "juryScore": numbers[i_jury], "publicScore": numbers[i_tele]})
    _save_results(year, entries, [], preview)
    return True


# File → Firestore

def _env_name():
    return "PRODUCTION" if _production else "test"


def _ok_to_upload(fails, ask, force):
    if ask:
        if fails:
            return confirm(f"\nSome checks failed. Press Y to upload to the {_env_name()} database anyway "
                           "(anything else cancels): ")
        return confirm(f"\nPress Y to upload to the {_env_name()} database (anything else cancels): ")
    if fails and not force:
        print("\nNot uploaded: some checks failed. Run again with --force to upload anyway.")
        return False
    return True


def _firestore_show(token, show):
    """(year, participants) of a show in Firestore; (None, []) if it doesn't exist."""
    doc = get_doc(token, f"shows/{show}") or {}
    fields = {k: from_fs(v) for k, v in doc.get("fields", {}).items()}
    return fields.get("year"), fields.get("participants", [])


def upload_participants(token, show, ask=True, force=False):
    """Upload one show from participants.json. Returns True if uploaded."""
    data = _read_participants()
    year, rows = data["year"], data.get(show) or []
    if not rows:
        print(f"{PARTICIPANTS_FILE.name} has no participants for the {SHOW_NAMES[show]}.")
        return False
    print_participants(show, year, rows)
    fails, warns = check_participants(rows)
    _print_checks(fails, warns)
    print(f"\nChanges compared to the {_env_name()} database:")
    for line in _diff_participants(*_firestore_show(token, show), year, rows):
        print(f"  {line}")
    if not _ok_to_upload(fails, ask, force):
        return False
    # The year is written onto every show document; the app shows it as the active year.
    status = patch(token, f"shows/{show}", {"year": year, "participants": rows})
    print(f"Uploaded shows/{show} to the {_env_name()} database: HTTP {status}")
    return True


def upload_results(token, ask=True, force=False):
    """Upload results.json, checked against the final in Firestore. Returns True if uploaded."""
    if not (data := _read_json(RESULTS_FILE)):
        print(f"{RESULTS_FILE.name} is missing or empty: fetch or paste the results first.")
        return False
    year, entries = data["year"], data["entries"]
    final_year, final = _firestore_show(token, "final")
    finalists = {p["order"]: p["country"] for p in final}
    print_results(year, entries, {**{e["order"]: e.get("country", "?") for e in entries}, **finalists})
    fails = check_results(entries, finalists)
    if not final:
        fails.insert(0, f"the {_env_name()} database has no participants for the final")
    elif final_year != year:
        fails.insert(0, f"the final in the {_env_name()} database is for {final_year or 'no year'}, "
                        f"the results for {year}")
    _print_checks(fails)

    current = (get_doc(token, "results/final") or {}).get("fields", {})
    existing = {int(_doc_id(d)) for d in list_collection(token, "results/final/entries") if "fields" in d}
    stale = sorted(existing - {e["order"] for e in entries})
    has = f"results for {from_fs(current['year'])}" if "year" in current else "no results"
    print(f"\nThe {_env_name()} database has {has} ({len(existing)} entries).")
    if stale:
        print(f"Entries {stale} aren't in {RESULTS_FILE.name} and will be deleted.")
    if not _ok_to_upload(fails, ask, force):
        return False

    for e in entries:
        patch(token, f"results/final/entries/{e['order']}",
              {"rank": e["rank"], "juryScore": e["juryScore"], "publicScore": e["publicScore"]})
    for order in stale:
        delete_doc(token, f"results/final/entries/{order}")
    # Write the parent document last so the app's Firestore listener only fires
    # once all entries are already in the database.
    status = patch(token, "results/final", {"year": year})
    print(f"Uploaded {len(entries)} entries and results/final to the {_env_name()} database: HTTP {status}")
    return True


def _ask_show():
    print("  1) Semi-final 1   2) Semi-final 2   3) Final")
    return {"1": "semi1", "2": "semi2", "3": "final"}.get(_input_safe("Show: ").strip())


def _ask_year():
    default = datetime.now().year
    text = _input_safe(f"Year [{default}]: ").strip()
    return default if not text else int(text) if text.isdigit() else None


def menu_participants(token):
    while True:
        print_menu_title("Participants")
        print("  1) Fetch from Wikipedia")
        print("  2) Paste a table")
        print(f"  3) Upload from {PARTICIPANTS_FILE.name}")
        print("\n  Enter = Back")
        choice = _input_safe("\nChoice: ").strip()
        if not choice:
            return
        if choice not in ("1", "2", "3") or not (show := _ask_show()):
            continue
        if choice in ("1", "2"):
            if (year := _ask_year()) is None:
                continue
            saved = fetch_participants(show, year, False) if choice == "1" else paste_participants(show, year, False)
            if not saved:
                continue
        upload_participants(token, show)


def menu_results(token):
    while True:
        print_menu_title("Results (final)")
        print("  1) Fetch from Wikipedia")
        print("  2) Paste a table")
        print(f"  3) Upload from {RESULTS_FILE.name}")
        print("\n  Enter = Back")
        choice = _input_safe("\nChoice: ").strip()
        if choice == "1":
            if (year := _ask_year()) is None or not fetch_results(year, False):
                continue
        elif choice == "2":
            if not paste_results(False):
                continue
        elif choice != "3":
            if not choice:
                return
            continue
        upload_results(token)


def do_create_demo_room(token):
    room = _DEMO_ROOM_CODE
    show = _DEMO_SHOW_ID

    status = patch(token, f"rooms/{room}", {
        "createdAt":      _DEMO_NOW_TS,
        "lastActivityAt": _DEMO_NOW_TS,
    })
    print(f"  Room {room}  [HTTP {status}]")

    for m in _DEMO_MEMBERS:
        uid, name = m["uid"], m["username"]
        status = patch(token, f"rooms/{room}/members/{uid}", {"username": name, "joinedAt": _DEMO_NOW_TS})
        print(f"  Member {name} ({uid})  [HTTP {status}]")
        status = patch(token, f"rooms/{room}/usernames/{name.lower()}", {"memberId": uid})
        print(f"  Username lock '{name.lower()}'  [HTTP {status}]")

    all_uids = [m["uid"] for m in _DEMO_MEMBERS]
    votes = {uid: {order: random.randint(5, 12) for order in range(1, 26)} for uid in all_uids}
    for order in range(1, 26):
        fields = {uid: votes[uid][order] for uid in all_uids}
        status = patch(token, f"rooms/{room}/votes/{show}/entries/{order}", fields)
        print(f"  Vote entry {order:2d}  [HTTP {status}]")

    for uid in all_uids:
        top3 = random.sample(range(1, 26), 3)
        picks = {str(rank): order for rank, order in enumerate(top3, 1)}
        status = patch(token, f"rooms/{room}/guesses/{show}/picks/{uid}", picks)
        name   = next(m["username"] for m in _DEMO_MEMBERS if m["uid"] == uid)
        print(f"  Guess picks for {name} ({uid})  [HTTP {status}]")

    # Clear comments from a previous run first: patch replaces whole documents,
    # so entries not picked this time would otherwise keep stale comments.
    comments_path = f"rooms/{room}/comments/{show}/entries"
    for doc in list_collection(token, comments_path):
        delete_doc(token, f"{comments_path}/{doc['name'].rsplit('/', 1)[-1]}")

    # Each member gets a different number of comments (6, 5, 4, 3 in random
    # member order), so the Chatterbox award never ties.
    comments = {}
    counts = range(len(_DEMO_COMMENT_BANDS), len(_DEMO_COMMENT_BANDS) - len(all_uids), -1)
    for uid, count in zip(random.sample(all_uids, len(all_uids)), counts):
        bands = random.sample(_DEMO_COMMENT_BANDS, count)
        texts = [random.choice(band) for band in bands]
        for order, text in zip(random.sample(range(1, 26), len(texts)), texts):
            comments.setdefault(order, {})[uid] = text
    for order in sorted(comments):
        status = patch(token, f"{comments_path}/{order}", comments[order])
        print(f"  Comments entry {order:2d} ({len(comments[order])})  [HTTP {status}]")

    print(f"\nDone. Demo room {room} created.")


# ── Rename / restore shows and results ───────────────────────────────────────

SHOW_IDS = ["semi1", "semi2", "final"]


def _move_show_doc(token, src, dst):
    print(f"Reading shows/{src}...", end=" ", flush=True)
    doc = get_doc(token, f"shows/{src}")
    if doc is None:
        print("not found.")
        return
    fields       = doc.get("fields", {})
    participants = fields.get("participants", {}).get("arrayValue", {}).get("values", [])
    print(f"OK ({len(participants)} participant(s))")

    print(f"Writing shows/{dst}...", end=" ", flush=True)
    status = patch_raw(token, f"shows/{dst}", fields)
    print(f"HTTP {status}")

    print(f"Deleting shows/{src}...", end=" ", flush=True)
    status = delete_doc(token, f"shows/{src}")
    print(f"HTTP {status}")


def do_rename_shows(token, show_ids):
    for show_id in show_ids:
        _move_show_doc(token, show_id, f"{show_id}_test")
    print("Done.")


def do_restore_shows(token, show_ids):
    for show_id in show_ids:
        _move_show_doc(token, f"{show_id}_test", show_id)
    print("Done.")


def do_rename_results_final(token):
    print("Reading results/final...", end=" ", flush=True)
    doc = get_doc(token, "results/final")
    if doc is None:
        print("not found.")
        return
    parent_fields = doc.get("fields", {})
    print("OK")

    print("Reading results/final/entries...", end=" ", flush=True)
    entries = list(list_collection(token, "results/final/entries"))
    print(f"OK ({len(entries)} entr{'y' if len(entries) == 1 else 'ies'})")

    print("Writing results/final_test...", end=" ", flush=True)
    status = patch_raw(token, "results/final_test", parent_fields)
    print(f"HTTP {status}")

    for entry_doc in entries:
        order = entry_doc["name"].rsplit("/", 1)[-1]
        print(f"Writing results/final_test/entries/{order}...", end=" ", flush=True)
        status = patch_raw(token, f"results/final_test/entries/{order}", entry_doc.get("fields", {}))
        print(f"HTTP {status}")

    for entry_doc in entries:
        order = entry_doc["name"].rsplit("/", 1)[-1]
        print(f"Deleting results/final/entries/{order}...", end=" ", flush=True)
        status = delete_doc(token, f"results/final/entries/{order}")
        print(f"HTTP {status}")

    print("Deleting results/final...", end=" ", flush=True)
    status = delete_doc(token, "results/final")
    print(f"HTTP {status}")
    print("Done.")


def do_restore_results_final_test(token):
    print("Reading results/final_test...", end=" ", flush=True)
    doc = get_doc(token, "results/final_test")
    if doc is None:
        print("not found.")
        return
    parent_fields = doc.get("fields", {})
    print("OK")

    print("Reading results/final_test/entries...", end=" ", flush=True)
    entries = list(list_collection(token, "results/final_test/entries"))
    print(f"OK ({len(entries)} entr{'y' if len(entries) == 1 else 'ies'})")

    for entry_doc in entries:
        order = entry_doc["name"].rsplit("/", 1)[-1]
        print(f"Writing results/final/entries/{order}...", end=" ", flush=True)
        status = patch_raw(token, f"results/final/entries/{order}", entry_doc.get("fields", {}))
        print(f"HTTP {status}")

    # Write parent document last so the app's snapshot listener only fires once entries exist.
    print("Writing results/final...", end=" ", flush=True)
    status = patch_raw(token, "results/final", parent_fields)
    print(f"HTTP {status}")

    for entry_doc in entries:
        order = entry_doc["name"].rsplit("/", 1)[-1]
        print(f"Deleting results/final_test/entries/{order}...", end=" ", flush=True)
        status = delete_doc(token, f"results/final_test/entries/{order}")
        print(f"HTTP {status}")

    print("Deleting results/final_test...", end=" ", flush=True)
    status = delete_doc(token, "results/final_test")
    print(f"HTTP {status}")
    print("Done.")


# ── Firebase Auth user cleanup ────────────────────────────────────────────────

def list_auth_users(token):
    """Yield all Firebase Auth user records via v3 downloadAccount."""
    page_token = None
    while True:
        payload = {"maxResults": 1000}
        if page_token:
            payload["nextPageToken"] = page_token
        body = json.dumps(payload).encode()
        req  = urllib.request.Request(
            f"{AUTH_V3_URL}/downloadAccount", data=body,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            body_text = e.read().decode(errors="replace")
            sys.exit(f"Error listing Auth users: {e.code} {e.reason} — {body_text[:300]}")
        yield from data.get("users", [])
        page_token = data.get("nextPageToken")
        if not page_token:
            break


def _delete_auth_user(token, uid):
    """Delete a single Firebase Auth user by UID via v3 deleteAccount. Returns True on success."""
    body = json.dumps({"localId": uid}).encode()
    req  = urllib.request.Request(
        f"{AUTH_V3_URL}/deleteAccount", data=body,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            r.read()
        return True
    except urllib.error.HTTPError as e:
        body_text = e.read().decode(errors="replace")
        print(f"  ERROR deleting {uid}: {e.code} {e.reason} — {body_text[:120]}", file=sys.stderr)
        return False


def _last_active_ms(user):
    """Latest activity of an Auth user in epoch ms, or None.

    Anonymous users sign in only once (lastLoginAt stays at createdAt); after that the client
    just refreshes its token, which only lastRefreshAt records (RFC 3339, e.g.
    "2026-10-08T20:13:39.594605Z", with a varying number of fraction digits)."""
    times = [int(user[k]) for k in ("createdAt", "lastLoginAt") if user.get(k)]
    refresh = user.get("lastRefreshAt")
    if refresh:
        m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z$", refresh)
        if m:
            dt = datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
            times.append(int(dt.timestamp() * 1000))
    return max(times) if times else None


def purge_stale_auth_users(token, days=90):
    """Delete anonymous Firebase Auth users with no activity (sign-in or token refresh) in the last `days` days."""
    cutoff    = datetime.now(timezone.utc) - timedelta(days=days)
    cutoff_ms = cutoff.timestamp() * 1000

    print(f"Scanning Firebase Auth users (cutoff: inactive since {cutoff.strftime('%Y-%m-%d')})...")
    stale = []
    total = 0
    for user in list_auth_users(token):
        total += 1
        if user.get("providerUserInfo"):
            continue  # not anonymous
        last_ms = _last_active_ms(user)
        if last_ms is None or last_ms < cutoff_ms:
            stale.append((user["localId"], last_ms))

    print(f"Scanned {total} user(s). Found {len(stale)} stale anonymous user(s).")
    if not stale:
        return 0

    show_n = min(10, len(stale))
    print(f"\nSample (first {show_n}):")
    for uid, ts_ms in stale[:show_n]:
        last = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d") if ts_ms else "unknown"
        print(f"  {uid}  (last active: {last})")
    if len(stale) > show_n:
        print(f"  ... and {len(stale) - show_n} more")

    print(f"\nThis will permanently delete {len(stale)} anonymous Auth user(s).")
    if not confirm():
        return 0

    deleted = 0
    for i, (uid, _) in enumerate(stale, 1):
        if _delete_auth_user(token, uid):
            deleted += 1
        if i % 50 == 0:
            print(f"  Progress: {i}/{len(stale)} processed, {deleted} deleted so far")

    print(f"\nPurged {deleted} of {len(stale)} anonymous Auth user(s).")
    return deleted


# ── Menus ─────────────────────────────────────────────────────────────────────

def menu_rename_restore(token):
    while True:
        print_menu_title("Rename / restore shows and results")
        print("  1) Rename  shows/final        →  shows/final_test")
        print("  2) Restore shows/final_test   →  shows/final")
        print("  3) Rename  results/final       →  results/final_test")
        print("  4) Restore results/final_test  →  results/final")
        print("  5) Rename  all shows          →  shows/<id>_test")
        print("  6) Restore all shows          ←  shows/<id>_test")
        print("\n  Enter = Back")
        choice = _input_safe("\nChoice: ").strip()
        if not choice:
            return
        elif choice == "1":
            print("\nRename shows/final → shows/final_test")
            if confirm():
                do_rename_shows(token, ["final"])
        elif choice == "2":
            print("\nRestore shows/final_test → shows/final")
            if confirm():
                do_restore_shows(token, ["final"])
        elif choice == "3":
            print("\nRename results/final → results/final_test")
            if confirm():
                do_rename_results_final(token)
        elif choice == "4":
            print("\nRestore results/final_test → results/final")
            if confirm():
                do_restore_results_final_test(token)
        elif choice == "5":
            print(f"\nRename all shows ({', '.join(SHOW_IDS)}) → shows/<id>_test")
            print("The app then shows no selectable show (\"coming soon\").")
            if confirm():
                do_rename_shows(token, SHOW_IDS)
        elif choice == "6":
            print(f"\nRestore all shows: shows/<id>_test → shows/<id> ({', '.join(SHOW_IDS)})")
            if confirm():
                do_restore_shows(token, SHOW_IDS)


def menu_database(token):
    while True:
        print_menu_title("Database maintenance")
        print("  1) Backup Firestore (whole database, production and test)")
        print("  2) Restore Firestore from backup (whole database)")
        print("  3) Participants (fetch from Wikipedia, paste, upload)")
        print("  4) Results (fetch from Wikipedia, paste, upload)")
        print(f"  5) Create demo room ({_DEMO_ROOM_CODE})")
        print("  6) Rename / restore shows and results")
        print("  7) Purge stale anonymous Auth users (90+ days)")
        print("  8) Copy production data to test")
        print("  9) Creator code (the password for making rooms: show, rotate)")
        print("\n  Enter = Back")
        choice = _input_safe("\nChoice: ").strip()
        if not choice:
            return
        elif choice == "1":
            with _whole_database():
                do_backup(token)
        elif choice == "2":
            with _whole_database():
                do_restore(token)
        elif choice == "3":
            menu_participants(token)
        elif choice == "4":
            menu_results(token)
        elif choice == "5":
            print(f"\nCreate demo room {_DEMO_ROOM_CODE} with fixed members and randomly generated votes/guesses/comments (overwrites existing data).")
            if confirm():
                do_create_demo_room(token)
        elif choice == "6":
            menu_rename_restore(token)
        elif choice == "7":
            purge_stale_auth_users(token)
        elif choice == "8":
            do_copy_production_to_test(token)
        elif choice == "9":
            menu_creator_code(token)


def _menu_room_manage(token):
    while True:
        room_code = _input_safe("\nEnter room code: ").strip().upper()
        if not room_code:
            return

        result = fetch_room(token, room_code)
        if result is None:
            print("Room not found.")
            continue

        room_fields, members = result
        created  = room_fields.get("createdAt", "—")
        last_act = room_fields.get("lastActivityAt", "—")

        def _print_members():
            if members:
                print("Members:")
                for i, m in enumerate(members, 1):
                    print(f"  {i}) {m['username']}  (member ID: {m['member_id']})  {presence_label(m['lastSeenAt'])}")
            else:
                print("Members: (none)")

        print_menu_title(f"Room: {room_code}")
        print(f"Created:       {created}")
        print(f"Last activity: {last_act}")
        _print_members()

        while True:
            print("\n  1) Delete a member")
            print("  2) Delete whole room")
            print("\n  Enter = Back")
            choice = _input_safe("\nChoice: ").strip()
            if not choice:
                break
            elif choice == "1":
                if not members:
                    print("No members in this room.")
                    continue
                selection = _input_safe(f"Select member [1-{len(members)}]: ").strip()
                if not selection:
                    continue
                try:
                    idx = int(selection) - 1
                    if not 0 <= idx < len(members):
                        raise ValueError
                except ValueError:
                    print("Invalid selection.")
                    continue
                m = members[idx]
                print(f"\nDelete {m['username']} (member ID: {m['member_id']}) and all their votes/comments/guesses?")
                if confirm():
                    delete_member(token, room_code, m["member_id"], m["username"])
                    members.pop(idx)
                    print("Done.")
                    _print_members()
            elif choice == "2":
                print(f"\nDelete room {room_code} and ALL its data (members, presence, votes, comments, guesses)?")
                if confirm():
                    delete_room(token, room_code)
                    print("Done.")
                    break


def menu_room(token):
    while True:
        print_menu_title("Room maintenance")
        print("  1) Manage a room")
        print("  2) Purge stale rooms (90+ days)")
        print("\n  Enter = Back")
        choice = _input_safe("\nChoice: ").strip()
        if not choice:
            return
        elif choice == "1":
            _menu_room_manage(token)
        elif choice == "2":
            purge_stale_rooms(token)


def main():
    if not SERVICE_ACCOUNT_KEY.exists():
        sys.exit(
            f"Error: {SERVICE_ACCOUNT_KEY} not found.\n"
            "Download it from: Firebase console → Project settings → "
            "Service accounts → Generate new private key"
        )

    global _production

    print("Authenticating...", end=" ", flush=True)
    token = get_token()
    print("OK")

    while True:
        print_menu_title("Main menu")
        if not _production:
            print(f"  (test database: {', '.join(_TEST_PREFIX + n for n in _ENV_COLLECTIONS)})")
        print("  1) Room maintenance")
        print("  2) Database maintenance")
        print(f"  3) Switch to {'test' if _production else 'PRODUCTION'}")
        print("\n  Enter = Quit")
        choice = _input_safe("\nChoice: ").strip()
        if not choice:
            print("Goodbye.")
            break
        elif choice == "1":
            menu_room(token)
        elif choice == "2":
            menu_database(token)
        elif choice == "3":
            if _production:
                _production = False
            else:
                print("\nEverything after this reads and writes the live data the app's users see.")
                _production = confirm("Press Y to switch to PRODUCTION (anything else cancels): ")


def cli(argv):
    """Non-interactive fetch / upload (used by the GitHub Actions workflow). Returns the exit code."""
    global _production
    parser = argparse.ArgumentParser(
        prog="admin.py",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description="Without arguments: the interactive menu.",
        epilog="""\
Two steps: fetch (Wikipedia → participants.json / results.json), then upload (file → Firestore).
Every fetch and upload prints a preview and runs checks; upload refuses on failed checks unless --force.
Upload goes to the test database unless --prod.

examples:
  admin.py fetch participants --show final --year 2027
  admin.py upload participants --show final
  admin.py fetch results
  admin.py upload results --prod

admin.py fetch -h / admin.py upload -h show each command's options.""",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    fetch = commands.add_parser("fetch", help="Wikipedia → participants.json / results.json")
    upload = commands.add_parser("upload", help="participants.json / results.json → Firestore (test unless --prod)")
    for p in (fetch, upload):
        p.add_argument("kind", choices=["participants", "results"])
        p.add_argument("--show", choices=SHOW_IDS, help="the show (participants only)")
    fetch.add_argument("--year", type=int, default=datetime.now().year, help="default: this year")
    upload.add_argument("--prod", action="store_true", help="upload to production (default: the test database)")
    upload.add_argument("--force", action="store_true", help="upload even if checks fail")
    args = parser.parse_args(argv)
    if args.kind == "participants" and not args.show:
        parser.error("participants need --show")

    if args.command == "fetch":
        ok = fetch_participants(args.show, args.year) if args.kind == "participants" else fetch_results(args.year)
    else:
        _production = args.prod
        token = get_token()
        ok = (upload_participants(token, args.show, ask=False, force=args.force) if args.kind == "participants"
              else upload_results(token, ask=False, force=args.force))
    return 0 if ok else 1


if __name__ == "__main__":
    if len(sys.argv) > 1:
        sys.exit(cli(sys.argv[1:]))
    try:
        main()
    except KeyboardInterrupt:
        print("\nAborted.")
        sys.exit(0)
