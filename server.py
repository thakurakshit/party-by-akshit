"""Local/Cloud HTTP server for PARTY BY AKSHIT with Owner-only access lock, user auth, search & sync."""
from concurrent.futures import ThreadPoolExecutor
import base64
import csv
import hashlib
import hmac
import html as html_lib
import http.server
import io
import json
import mimetypes
import os
import re
import secrets
import socket
import socketserver
import threading
import time
import urllib.parse
import urllib.request

import firebase_sync

PORT = int(os.environ.get("PORT", 8765))
ROOT = os.path.dirname(os.path.abspath(__file__))
IS_CLOUD = bool(os.environ.get("VERCEL") or os.environ.get("RENDER") or os.environ.get("RAILWAY_ENVIRONMENT"))
DATA_DIR = "/tmp" if os.environ.get("VERCEL") else ROOT
ACCOUNTS_FILE = os.path.join(DATA_DIR, "accounts.json")
ACCOUNTS_BACKUP_FILE = os.path.join(DATA_DIR, "accounts.backup.json")
STATE_LOCK = threading.Lock()
OWNER_USERNAME = "akshit"

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/svg+xml", ".svg")


def _hash_password(password: str, salt_hex: str) -> str:
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        bytes.fromhex(salt_hex),
        120_000,
    )
    return dk.hex()


def _load_accounts_db():
    changed = False
    db = None
    for candidate in (ACCOUNTS_FILE, ACCOUNTS_BACKUP_FILE):
        if os.path.exists(candidate):
            try:
                with open(candidate, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict) and isinstance(loaded.get("users"), dict):
                    db = loaded
                    if candidate == ACCOUNTS_BACKUP_FILE:
                        changed = True
                    break
            except Exception:
                pass
    if db is None:
        db = {"users": {}, "sessions": {}, "config": {}}
        changed = True

    db.setdefault("users", {})
    db.setdefault("sessions", {})
    db.setdefault("config", {})

    if "ownerOnly" not in db["config"]:
        db["config"]["ownerOnly"] = False
        changed = True
    if "ownerKey" not in db["config"]:
        db["config"]["ownerKey"] = os.environ.get("OWNER_KEY") or secrets.token_hex(4).upper()
        changed = True

    if OWNER_USERNAME not in db["users"]:
        salt_hex = secrets.token_hex(16)
        db["users"][OWNER_USERNAME] = {
            "username": OWNER_USERNAME,
            "accountId": "PBA-1001",
            "displayName": "Akshit (Owner)",
            "bio": "",
            "avatar": "",
            "role": "owner",
            "salt": salt_hex,
            "passwordHash": _hash_password(db["config"]["ownerKey"], salt_hex),
            "createdAt": int(time.time() * 1000),
            "state": {"updatedAt": 0, "tracks": [], "crates": [], "settings": None},
        }
        changed = True

    # Ensure every existing user has accountId and displayName
    next_num = 1001
    used_ids = set()
    for u in db["users"].values():
        aid = u.get("accountId", "")
        if aid.startswith("PBA-") and aid[4:].isdigit():
            used_ids.add(aid)
            next_num = max(next_num, int(aid[4:]) + 1)
    for uname, u in db["users"].items():
        if not u.get("accountId"):
            while f"PBA-{next_num}" in used_ids:
                next_num += 1
            u["accountId"] = f"PBA-{next_num}"
            used_ids.add(u["accountId"])
            next_num += 1
            changed = True
        if not u.get("displayName"):
            u["displayName"] = "Akshit (Owner)" if uname == OWNER_USERNAME else uname.title()
            changed = True
        if "avatar" not in u:
            u["avatar"] = ""
            changed = True
        if "bio" not in u:
            u["bio"] = ""
            changed = True

    if changed:
        _save_accounts_db(db)
    return db


def _safe_user_profile(user: dict) -> dict:
    return {
        "accountId": user.get("accountId", ""),
        "username": user.get("username", ""),
        "displayName": user.get("displayName") or user.get("username", ""),
        "bio": user.get("bio", ""),
        "avatar": user.get("avatar", ""),
        "role": user.get("role", "user"),
        "createdAt": user.get("createdAt", 0),
    }


def _save_accounts_db(db: dict):
    tmp_path = ACCOUNTS_FILE + ".tmp"
    payload = json.dumps(db, ensure_ascii=False, indent=2)
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(payload)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, ACCOUNTS_FILE)

    has_songs = any(len((u.get("state") or {}).get("tracks") or []) > 0 for u in (db.get("users") or {}).values())
    if has_songs:
        tmp_bak = ACCOUNTS_BACKUP_FILE + ".tmp"
        with open(tmp_bak, "w", encoding="utf-8") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_bak, ACCOUNTS_BACKUP_FILE)


def _decode_stateless_token(token: str):
    if not token.startswith("fb1."):
        return None
    try:
        raw_b64 = token[4:]
        pad = "=" * ((4 - len(raw_b64) % 4) % 4)
        obj = json.loads(base64.urlsafe_b64decode(raw_b64 + pad).decode("utf-8"))
        if isinstance(obj, dict) and obj.get("idToken") and obj.get("refreshToken"):
            return obj
    except Exception:
        pass
    return None


def _get_session_for_token(token: str):
    if not token:
        return None, None

    stateless = _decode_stateless_token(token)
    if stateless is not None:
        now_ms = int(time.time() * 1000)
        id_tok = stateless.get("idToken", "")
        ref_tok = stateless.get("refreshToken", "")
        verified = None
        if now_ms < int(stateless.get("expiresAt") or 0) - 180_000:
            try:
                verified = firebase_sync.lookup_account(id_tok)
            except Exception:
                verified = None
        if verified is None and ref_tok:
            try:
                refreshed = firebase_sync.refresh_id_token(ref_tok)
                id_tok = refreshed["idToken"]
                ref_tok = refreshed["refreshToken"]
                stateless["idToken"] = id_tok
                stateless["refreshToken"] = ref_tok
                stateless["expiresAt"] = refreshed["expiresAt"]
                verified = firebase_sync.lookup_account(id_tok)
            except Exception:
                verified = None
        if not verified:
            return None, None

        uid = verified["uid"]
        is_owner = (uid == firebase_sync.FIREBASE_OWNER_UID)
        if not is_owner and (firebase_sync.get_owner_only() or firebase_sync.is_uid_deleted(uid, id_tok)):
            return None, None

        user = dict(stateless.get("user") or {})
        user["uid"] = uid
        user["role"] = "owner" if is_owner else "user"
        stateless["uid"] = uid
        stateless["user"] = user
        return user, stateless

    with STATE_LOCK:
        db = _load_accounts_db()
        sess = db["sessions"].get(token)
        if not sess:
            return None, None
        # Legacy local string session compatibility
        if isinstance(sess, str):
            uname = sess
            if uname in db["users"]:
                user = db["users"][uname]
                if db["config"].get("ownerOnly", False) and uname != OWNER_USERNAME:
                    return None, None
                return _safe_user_profile(user), {"username": uname, "localOnly": True}
            return None, None
        if not isinstance(sess, dict) or not sess.get("uid"):
            return None, None
        sess_copy = dict(sess)

    # Check global ownerOnly lock or owner deletion
    uid = sess_copy["uid"]
    is_owner = (uid == firebase_sync.FIREBASE_OWNER_UID)
    if not is_owner and (firebase_sync.get_owner_only() or firebase_sync.is_uid_deleted(uid, sess_copy.get("idToken", ""))):
        return None, None

    # Auto-refresh Firebase idToken before 1h expiry
    now_ms = int(time.time() * 1000)
    if sess_copy.get("refreshToken") and now_ms >= int(sess_copy.get("expiresAt") or 0) - 180_000:
        try:
            refreshed = firebase_sync.refresh_id_token(sess_copy["refreshToken"])
            sess_copy["idToken"] = refreshed["idToken"]
            sess_copy["refreshToken"] = refreshed["refreshToken"]
            sess_copy["expiresAt"] = refreshed["expiresAt"]
            with STATE_LOCK:
                db = _load_accounts_db()
                if isinstance(db["sessions"].get(token), dict):
                    db["sessions"][token].update(refreshed)
                    _save_accounts_db(db)
        except Exception:
            return None, None

    return sess_copy.get("user"), sess_copy


def _get_user_for_token(token: str):
    user, _ = _get_session_for_token(token)
    return user


def _store_firebase_session(fb: dict, owner_key: str = "") -> str:
    payload = {
        "uid": fb["uid"],
        "username": fb["user"]["username"],
        "idToken": fb["idToken"],
        "refreshToken": fb["refreshToken"],
        "expiresAt": fb["expiresAt"],
        "user": fb["user"],
    }
    if IS_CLOUD:
        encoded = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8")).decode("ascii").rstrip("=")
        return f"fb1.{encoded}"

    token = secrets.token_urlsafe(32)
    with STATE_LOCK:
        db = _load_accounts_db()
        db["sessions"][token] = payload
        if owner_key and fb["uid"] == firebase_sync.FIREBASE_OWNER_UID:
            db["config"]["ownerKey"] = owner_key
        _save_accounts_db(db)
    return token


def login_with_owner_key(key_raw: str):
    key = key_raw.strip()
    if len(key) < 6:
        return None, "Invalid Owner Passcode."
    fb, err = firebase_sync.login("owner", key, platform="web", is_owner_prompt=True)
    if err or not fb:
        return None, err or "Invalid Owner Passcode."
    token = _store_firebase_session(fb, owner_key=key)
    return {
        "token": token,
        "user": fb["user"],
        "ownerOnly": firebase_sync.get_owner_only(),
        "ownerKey": key,
    }, None


def signup_user(username_raw: str, password: str):
    username = username_raw.strip().lower()
    if len(username) < 2 or not re.match(r"^[a-z0-9._-]+$", username) or username == "owner":
        return None, "Username must be 2+ chars (letters, numbers, . _ -) and cannot be 'owner'."
    if len(password) < 6:
        return None, "Password must be at least 6 characters."

    if firebase_sync.get_owner_only():
        return None, "Private App: Only the Owner can access right now."

    fb, err = firebase_sync.signup(username, password, platform="web")
    if err or not fb:
        return None, err or "Could not create account."

    token = _store_firebase_session(fb)
    return {
        "token": token,
        "user": fb["user"],
        "ownerOnly": False,
    }, None


def login_user(username_raw: str, password: str):
    username = username_raw.strip().lower()
    if not username or not password:
        return None, "Enter username and password."
    is_owner_login = (username == "owner")
    owner_only = firebase_sync.get_owner_only()
    if owner_only and not is_owner_login:
        return None, "Private App: Locked to Owner Only."

    fb, err = firebase_sync.login(username, password, platform="web", is_owner_prompt=is_owner_login)
    if fb:
        token = _store_firebase_session(fb, owner_key=password if is_owner_login else "")
        resp = {
            "token": token,
            "user": fb["user"],
            "ownerOnly": owner_only,
        }
        if fb["user"].get("role") == "owner":
            resp["ownerKey"] = password
        return resp, None

    # Seamless auto-migration for legacy local PC accounts into shared Firebase cloud
    if not IS_CLOUD and not is_owner_login:
        with STATE_LOCK:
            db = _load_accounts_db()
            legacy = db["users"].get(username)
        if legacy and hmac.compare_digest(_hash_password(password, legacy["salt"]), legacy["passwordHash"]):
            if len(password) < 6:
                return None, "Legacy password under 6 chars: please Sign Up with 6+ chars or contact Owner."
            migrated, mig_err = firebase_sync.signup(username, password, platform="web")
            if migrated and not mig_err:
                st = legacy.get("state") or {}
                if st.get("tracks") or st.get("crates"):
                    try:
                        firebase_sync.save_state(migrated["uid"], migrated["idToken"], st)
                    except Exception:
                        pass
                token = _store_firebase_session(migrated)
                return {
                    "token": token,
                    "user": migrated["user"],
                    "ownerOnly": owner_only,
                }, None

    return None, err or "Invalid username or password."


def update_user_profile(token: str, display_name=None, bio=None, avatar=None):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("localOnly"):
        return None, "Account not found."
    patch = {}
    if display_name is not None:
        clean_name = display_name.strip()[:40]
        if len(clean_name) < 1:
            return None, "Display name cannot be empty."
        patch["displayName"] = clean_name
    if bio is not None:
        patch["bio"] = bio.strip()[:120]
    if avatar is not None:
        if avatar != "" and not (avatar.startswith("data:image/") and len(avatar) < 260_000):
            return None, "Invalid or oversized profile image."
        patch["avatar"] = avatar

    updated = firebase_sync.update_profile(sess["uid"], sess["idToken"], patch) if patch else user
    if not token.startswith("fb1."):
        with STATE_LOCK:
            db = _load_accounts_db()
            if isinstance(db["sessions"].get(token), dict):
                db["sessions"][token]["user"] = updated
                _save_accounts_db(db)
    return updated, None


def list_public_accounts(token: str):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("uid") != firebase_sync.FIREBASE_OWNER_UID:
        return {"total": 0, "accounts": []}
    return firebase_sync.list_directory(sess["idToken"])


def logout_token(token: str):
    if not token or token.startswith("fb1."):
        return
    with STATE_LOCK:
        db = _load_accounts_db()
        if token in db["sessions"]:
            del db["sessions"][token]
            _save_accounts_db(db)


def delete_user_account(token: str):
    user, sess = _get_session_for_token(token)
    if not user or not sess:
        return False, "Unauthorized"
    uid = sess.get("uid", "")
    if uid == firebase_sync.FIREBASE_OWNER_UID or user.get("role") == "owner":
        return False, "Owner account cannot be deleted."
    ok, err = firebase_sync.delete_account(uid, sess.get("idToken", ""))
    if not ok:
        return False, err or "Could not delete account."
    uname = user.get("username", "")
    if not token.startswith("fb1."):
        with STATE_LOCK:
            db = _load_accounts_db()
            db["sessions"].pop(token, None)
            if uname in db["users"] and uname != OWNER_USERNAME:
                del db["users"][uname]
            _save_accounts_db(db)
    return True, None


def delete_account_as_owner(token: str, target_uid: str):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("uid") != firebase_sync.FIREBASE_OWNER_UID or user.get("role") != "owner":
        return False, "Owner permission required."
    return firebase_sync.delete_account_by_owner(sess.get("idToken", ""), target_uid)


def update_owner_config(token: str, owner_only=None, new_owner_key=None):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("uid") != firebase_sync.FIREBASE_OWNER_UID:
        return None, "Owner permission required."

    current_id_token = sess["idToken"]
    if owner_only is not None:
        firebase_sync.set_owner_only(current_id_token, bool(owner_only))
        if not IS_CLOUD:
            with STATE_LOCK:
                db = _load_accounts_db()
                db["config"]["ownerOnly"] = bool(owner_only)
                _save_accounts_db(db)

    saved_key = ""
    if new_owner_key is not None:
        clean_key = new_owner_key.strip()
        if len(clean_key) < 6:
            return None, "Owner Passcode must be at least 6 characters."
        upd, err = firebase_sync.update_password(current_id_token, clean_key)
        if err or not upd:
            return None, err or "Could not update Owner Passcode."
        saved_key = clean_key
        if not IS_CLOUD:
            with STATE_LOCK:
                db = _load_accounts_db()
                db["config"]["ownerKey"] = clean_key
                if isinstance(db["sessions"].get(token), dict):
                    db["sessions"][token].update(upd)
                _save_accounts_db(db)

    if not saved_key and not IS_CLOUD:
        with STATE_LOCK:
            db = _load_accounts_db()
            saved_key = db["config"].get("ownerKey", "")
    return {
        "ownerOnly": firebase_sync.get_owner_only(),
        "ownerKey": saved_key,
    }, None


def get_lan_ip() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip and not ip.startswith("127."):
                return ip
    except Exception:
        pass
    return "127.0.0.1"


def get_public_auth_info():
    lan_ip = "" if IS_CLOUD else get_lan_ip()
    return {
        "app": "PARTY BY AKSHIT",
        "ownerOnly": firebase_sync.get_owner_only(),
        "lanIp": lan_ip,
        "lanUrl": f"http://{lan_ip}:{PORT}" if lan_ip else "",
    }


def get_owner_meta():
    saved_key = ""
    if not IS_CLOUD:
        with STATE_LOCK:
            db = _load_accounts_db()
            saved_key = db["config"].get("ownerKey", "")
    return {
        "ownerOnly": firebase_sync.get_owner_only(),
        "ownerKey": saved_key,
    }


_LAST_SEEN_CACHE = {}
_LAST_SEEN_LOCK = threading.Lock()


def _maybe_touch_last_seen(uid: str, id_token: str, force: bool = False):
    if not uid or not id_token:
        return
    now = time.time()
    if not force:
        with _LAST_SEEN_LOCK:
            prev = _LAST_SEEN_CACHE.get(uid, 0)
            if now - prev < 45:
                return
            _LAST_SEEN_CACHE[uid] = now
    else:
        with _LAST_SEEN_LOCK:
            _LAST_SEEN_CACHE[uid] = now
    firebase_sync.touch_last_seen(uid, id_token, platform="web")


def load_user_state(token: str, since: int = 0):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("localOnly"):
        return {"changed": True, "updatedAt": 0, "tracks": [], "crates": [], "settings": None}
    _maybe_touch_last_seen(sess["uid"], sess["idToken"], force=False)
    return firebase_sync.load_state_if_newer(sess["uid"], sess["idToken"], since=since)


def save_user_state(token: str, payload: dict):
    user, sess = _get_session_for_token(token)
    if not user or not sess or sess.get("localOnly"):
        return None
    _maybe_touch_last_seen(sess["uid"], sess["idToken"], force=True)
    return firebase_sync.save_state(sess["uid"], sess["idToken"], payload)


def parse_duration_sec(text: str) -> int:
    if not text or ":" not in text:
        return 0
    parts = [int(p) for p in text.strip().split(":") if p.isdigit()]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0


def walk_video_renderers(obj):
    if isinstance(obj, dict):
        if "videoRenderer" in obj:
            yield obj["videoRenderer"]
        for v in obj.values():
            yield from walk_video_renderers(v)
    elif isinstance(obj, list):
        for item in obj:
            yield from walk_video_renderers(item)


_EMBED_CACHE = {}
_EMBED_CACHE_LOCK = threading.Lock()
_EMBED_CACHE_TTL_SEC = 6 * 3600
_SEARCH_CACHE = {}
_SEARCH_CACHE_LOCK = threading.Lock()
_SEARCH_CACHE_TTL_SEC = 900
_YT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
_NON_SONG_TOKENS = (
    "making of", "breakdown", "interview", "reaction", "explained", "explaining",
    "explain ", "meaning", "lyric meaning", "lyrics meaning", "tutorial", "podcast",
    "unboxing", "todd-fodd", "review", "roast", "commentary", "analysis",
    "guitar lesson", "piano cover", "violin cover", "dance cover", "choreography",
    "whatsapp status", "status video", "ringtone", "karaoke", "instrumental",
    "teaser", "trailer", "behind the scenes", "news", "vlog", "story behind",
    "facts about", "#shorts", "jukebox", "full album", "nonstop",
)
_REMIX_OR_ALT_TOKENS = ("mashup", "megamix", "slowed", "reverb", "lofi", "cover")


def _norm_words(text: str):
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) >= 2]


def _is_clean_song_candidate(cand_title: str, query_text: str) -> bool:
    ct = (cand_title or "").lower()
    qt = (query_text or "").lower()
    if not ct:
        return False
    for bad in _NON_SONG_TOKENS:
        if bad in ct and bad.strip() not in qt:
            return False
    return True


def _score_song_candidate(cand: dict, song_title: str, artist: str = "", target_dur: int = 0) -> float:
    ct = (cand.get("title") or "").lower()
    ca = (cand.get("artist") or "").lower()
    if not _is_clean_song_candidate(ct, f"{song_title} {artist}"):
        return -999.0

    t_words = _norm_words(song_title)
    hay = f"{ct} {ca}"
    if t_words:
        matched_title = sum(1 for w in t_words if w in ct)
        if matched_title < max(1, (len(t_words) + 1) // 2):
            return -500.0
    else:
        matched_title = 0

    score = matched_title * 25.0
    if song_title.lower().strip() in ct:
        score += 45.0

    a_words = [w for w in _norm_words(artist) if len(w) >= 3]
    for w in a_words:
        if w in hay:
            score += 18.0

    if any(k in ct for k in ("official audio", "audio", "lyric", "lyrics", "full song")):
        score += 14.0
    if any(k in ca for k in ("topic", "lyrics", "7clouds", "t-series", "zee music", "speed records")):
        score += 10.0

    qt_low = f"{song_title} {artist}".lower()
    for penalty_tok in _REMIX_OR_ALT_TOKENS:
        if penalty_tok in ct and penalty_tok not in qt_low:
            score -= 8.0
    if ("live" in ct or "concert" in ct) and ("live" not in qt_low and "concert" not in qt_low):
        score -= 12.0

    dur = int(cand.get("duration") or 0)
    if target_dur > 0 and dur > 0:
        diff = abs(dur - target_dur)
        if diff <= 15:
            score += 20.0
        else:
            score -= min(45.0, diff * 0.4)
    return score


def _search_ytmusic_songs(query: str, limit: int = 10):
    payload = json.dumps({
        "query": query,
        "params": "EgWKAQIIAWoKEAMQBBAJEAoQBQ==",
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": "1.20240724.01.00",
                "hl": "en",
                "gl": "IN",
            }
        },
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
        data=payload,
        headers={"User-Agent": _YT_UA, "Content-Type": "application/json", "Origin": "https://music.youtube.com"},
    )
    raw = urllib.request.urlopen(req, timeout=8).read().decode("utf-8", "ignore")
    data = json.loads(raw)

    renderers = []

    def walk_ytm(node):
        if isinstance(node, dict):
            if "musicResponsiveListItemRenderer" in node:
                renderers.append(node["musicResponsiveListItemRenderer"])
            for v in node.values():
                walk_ytm(v)
        elif isinstance(node, list):
            for x in node:
                walk_ytm(x)

    walk_ytm(data)
    songs = []
    seen = set()
    for it in renderers:
        vid = (it.get("playlistItemData") or {}).get("videoId")
        if not vid or vid in seen:
            continue
        cols = it.get("flexColumns") or []
        title = "".join(
            r.get("text", "")
            for r in ((cols[0].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
        ).strip() if len(cols) > 0 else ""
        sub = "".join(
            r.get("text", "")
            for r in ((cols[1].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
        ).strip() if len(cols) > 1 else ""
        if not title:
            continue

        parts = [p.strip() for p in sub.split("•") if p.strip()]
        artist = parts[0] if parts else "Music"
        dur_text = parts[-1] if (parts and ":" in parts[-1]) else ""
        dur_sec = parse_duration_sec(dur_text)
        if dur_sec and (dur_sec < 35 or dur_sec > 720):
            continue

        thumbs = ((it.get("thumbnail") or {}).get("musicThumbnailRenderer") or {}).get("thumbnail", {}).get("thumbnails") or []
        thumb = thumbs[-1].get("url", "") if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        if "googleusercontent.com" in thumb:
            thumb = re.sub(r"=w\d+-h\d+", "=w320-h320", thumb)

        seen.add(vid)
        songs.append({
            "videoId": vid,
            "title": title,
            "artist": artist,
            "duration": dur_sec or 190,
            "durationText": dur_text or "3:10",
            "thumbnail": thumb,
        })
        if len(songs) >= limit:
            break
    return songs


def is_video_embeddable(vid: str) -> bool:
    if not vid:
        return False
    now = time.time()
    with _EMBED_CACHE_LOCK:
        cached = _EMBED_CACHE.get(vid)
        if cached and (now - cached[1]) < _EMBED_CACHE_TTL_SEC:
            return cached[0]

    ok = False
    try:
        req = urllib.request.Request(
            f"https://www.youtube.com/embed/{vid}",
            headers={
                "User-Agent": _YT_UA,
                "Referer": "https://party-by-akshit.onrender.com/",
                "Accept-Language": "en-US,en;q=0.9",
            },
        )
        chunks = []
        total_read = 0
        with urllib.request.urlopen(req, timeout=4.5) as resp:
            while total_read < 180_000:
                chunk = resp.read(16_384)
                if not chunk:
                    break
                text_chunk = chunk.decode("utf-8", "ignore")
                chunks.append(text_chunk)
                total_read += len(chunk)
                joined = "".join(chunks)
                if '"embedded_player_response"' in joined and 'previewPlayabilityStatus' in joined and total_read > 24_000:
                    # Ensure closing quote captured
                    m = re.search(r'"embedded_player_response"\s*:\s*"((?:[^"\\]|\\.)*)"', joined)
                    if m:
                        break
        html = "".join(chunks)
        m = re.search(r'"embedded_player_response"\s*:\s*"((?:[^"\\]|\\.)*)"', html)
        if m:
            raw_json = json.loads('"' + m.group(1) + '"')
            epr = json.loads(raw_json)
            ps = epr.get("previewPlayabilityStatus") or {}
            ok = ps.get("status") == "OK" and ps.get("playableInEmbed") is not False
    except Exception:
        ok = False

    with _EMBED_CACHE_LOCK:
        _EMBED_CACHE[vid] = (ok, now)
    return ok


def _fetch_yt_search_raw(query: str, limit: int = 18, exclude_vid: str = ""):
    url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote(query)
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _YT_UA,
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    html = urllib.request.urlopen(req, timeout=5.5).read().decode("utf-8", "ignore")
    match = re.search(r"var ytInitialData\s*=\s*(\{.*?\});\s*</script>", html)
    if not match:
        return []
    data = json.loads(match.group(1))
    results = []
    seen = {exclude_vid} if exclude_vid else set()
    for vr in walk_video_renderers(data):
        vid = vr.get("videoId")
        if not vid or vid in seen:
            continue
        dur_text = vr.get("lengthText", {}).get("simpleText", "")
        dur_sec = parse_duration_sec(dur_text)
        if dur_sec < 35 or dur_sec > 900:
            continue
        title = "".join(r.get("text", "") for r in vr.get("title", {}).get("runs", []))
        channel = "".join(r.get("text", "") for r in vr.get("ownerText", {}).get("runs", []))
        if not title:
            continue
        seen.add(vid)
        results.append({
            "videoId": vid,
            "title": title,
            "artist": channel or "YouTube",
            "duration": dur_sec,
            "durationText": dur_text,
            "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        })
        if len(results) >= limit:
            break
    return results


def _resolve_clean_song_embed(song_title: str, artist: str = "", target_dur: int = 0, exclude_vid: str = "", deep: bool = False):
    base_q = f"{song_title} {artist}".strip() if artist else song_title
    queries = (f"{base_q} lyrics", base_q) if deep else (f"{base_q} lyrics",)

    pool = {}
    for q in queries:
        try:
            for c in _fetch_yt_search_raw(q, limit=10, exclude_vid=exclude_vid):
                if c["videoId"] not in pool:
                    pool[c["videoId"]] = c
            if pool:
                break
        except Exception:
            pass
    if not pool:
        return None

    ranked = []
    for c in pool.values():
        sc = _score_song_candidate(c, song_title, artist, target_dur=target_dur)
        if sc > -100:
            ranked.append((sc, c))
    ranked.sort(key=lambda x: x[0], reverse=True)
    max_checks = 6 if deep else 4
    top = [c for _, c in ranked[:max_checks]]
    if not top:
        return None
    with ThreadPoolExecutor(max_workers=6) as ex:
        checks = list(ex.map(lambda c: is_video_embeddable(c["videoId"]), top))
    for c, ok in zip(top, checks):
        if ok:
            return c
    return None


def search_youtube(query: str, limit: int = 8, verify_embed: bool = True, exclude_vid: str = ""):
    cache_key = f"{query.strip().lower()}:{limit}:{int(verify_embed)}:{exclude_vid}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[1]) < _SEARCH_CACHE_TTL_SEC:
            return list(cached[0])

    # Run official YouTube Music "Songs" search AND clean YouTube song search in parallel
    # so cold searches finish in a single round-trip instead of sequential waterfalls.
    song_q = query if "song" in query.lower() else f"{query} song"

    def _safe_ytm():
        try:
            return _search_ytmusic_songs(query, limit=min(8, limit))
        except Exception:
            return []

    def _safe_yt_raw():
        try:
            return _fetch_yt_search_raw(song_q, limit=14, exclude_vid=exclude_vid)
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=2) as ex:
        fut_ytm = ex.submit(_safe_ytm)
        fut_yt = ex.submit(_safe_yt_raw)
        ytm_items = fut_ytm.result()
        raw_yt = fut_yt.result()

    candidates = []
    seen_vids = {exclude_vid} if exclude_vid else set()
    ytm_vids = set()

    for it in ytm_items:
        vid = it.get("videoId") or ""
        if vid and vid not in seen_vids:
            seen_vids.add(vid)
            ytm_vids.add(vid)
            candidates.append(it)

    filtered_yt = [
        c for c in raw_yt
        if (c.get("videoId") or "") not in seen_vids and _is_clean_song_candidate(c.get("title") or "", query)
    ]
    ranked_yt = sorted(
        ((_score_song_candidate(c, query, "", 0), c) for c in filtered_yt),
        key=lambda x: x[0],
        reverse=True,
    )
    for sc, c in ranked_yt:
        if sc <= -200:
            continue
        vid = c.get("videoId") or ""
        if vid and vid not in seen_vids:
            seen_vids.add(vid)
            candidates.append(c)
            if len(candidates) >= min(14, limit + 6):
                break

    if not verify_embed:
        final_res = candidates[:limit]
        if final_res:
            with _SEARCH_CACHE_LOCK:
                _SEARCH_CACHE[cache_key] = (list(final_res), time.time())
        return final_res

    results = []
    unplayable_ytm = []
    if candidates:
        with ThreadPoolExecutor(max_workers=12) as ex:
            checks = list(ex.map(lambda c: is_video_embeddable(c["videoId"]), candidates))
        for c, ok in zip(candidates, checks):
            if ok:
                results.append(c)
                if len(results) >= limit:
                    break
            elif c.get("videoId") in ytm_vids and len(unplayable_ytm) < 2:
                unplayable_ytm.append(c)

    # Rare fallback: if fewer than 2 playable tracks survived and YTM had blocked art tracks,
    # try targeted single-hop embed resolution for at most 2 tracks.
    if len(results) < 2 and unplayable_ytm:
        used_res = {r["videoId"] for r in results} | ({exclude_vid} if exclude_vid else set())

        def resolve_one(orig):
            return orig, _resolve_clean_song_embed(
                orig["title"],
                orig["artist"],
                target_dur=orig.get("duration") or 0,
                exclude_vid=orig["videoId"],
                deep=False,
            )

        with ThreadPoolExecutor(max_workers=2) as ex:
            for orig, alt in ex.map(resolve_one, unplayable_ytm):
                if alt and alt["videoId"] not in used_res:
                    used_res.add(alt["videoId"])
                    results.append({
                        "videoId": alt["videoId"],
                        "title": orig["title"],
                        "artist": orig["artist"],
                        "duration": alt.get("duration") or orig.get("duration") or 190,
                        "durationText": alt.get("durationText") or orig.get("durationText") or "",
                        "thumbnail": orig.get("thumbnail") or alt.get("thumbnail"),
                    })
                    if len(results) >= limit:
                        break

    final_res = results[:limit]
    if final_res:
        with _SEARCH_CACHE_LOCK:
            _SEARCH_CACHE[cache_key] = (list(final_res), time.time())
    return final_res


def _resolve_jiosaavn_song(item: dict):
    """Resolve a JioSaavn search entry into a direct CORS-open 320/160kbps AAC audio stream."""
    mi = item.get("more_info") or {}
    enc = mi.get("encrypted_media_url") or ""
    sid = str(item.get("id") or "")
    if not enc or not sid:
        return None
    try:
        auth_u = (
            "https://www.jiosaavn.com/api.php?__call=song.generateAuthToken"
            f"&url={urllib.parse.quote(enc)}&bitrate=160&api_version=4&_format=json&ctx=web6dot0&_marker=0"
        )
        req = urllib.request.Request(auth_u, headers={"User-Agent": _YT_UA})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.loads(resp.read().decode("utf-8", "ignore"))
        raw_url = (data.get("auth_url") or "").split("?")[0]
        if not raw_url:
            return None
        cdn_url = raw_url.replace("https://web.saavncdn.com/", "https://aac.saavncdn.com/")
        if str(mi.get("320kbps", "")).lower() == "true":
            cdn_url = cdn_url.replace("_96.mp4", "_320.mp4").replace("_160.mp4", "_320.mp4")
        else:
            cdn_url = cdn_url.replace("_96.mp4", "_160.mp4")

        dur = int(mi.get("duration") or 190) if str(mi.get("duration") or "").isdigit() else 190
        dur_text = f"{dur // 60}:{dur % 60:02d}"
        artist_map = ((mi.get("artistMap") or {}).get("primary_artists") or [])
        artist = ", ".join(html_lib.unescape(a.get("name", "")) for a in artist_map if a.get("name"))
        if not artist:
            raw_sub = html_lib.unescape(item.get("subtitle") or "")
            artist = raw_sub.split(" - ")[0].strip() or "JioSaavn"
        thumb = (item.get("image") or "").replace("-150x150", "-500x500").replace("150x150", "500x500")
        return {
            "videoId": f"saavn:{sid}",
            "saavnId": sid,
            "title": html_lib.unescape(item.get("title") or "Unknown Song"),
            "artist": artist,
            "duration": dur,
            "durationText": dur_text,
            "thumbnail": thumb,
            "url": cdn_url,
            "sourceType": "audio",
            "streamSource": "jiosaavn",
        }
    except Exception:
        return None


def search_jiosaavn(query: str, limit: int = 8):
    cache_key = f"jiosaavn:{query.strip().lower()}:{limit}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[1]) < _SEARCH_CACHE_TTL_SEC:
            return list(cached[0])

    q = urllib.parse.quote(query.strip())
    url = (
        f"https://www.jiosaavn.com/api.php?__call=search.getResults"
        f"&p=1&q={q}&_format=json&_marker=0&api_version=4&ctx=web6dot0"
    )
    req = urllib.request.Request(url, headers={"User-Agent": _YT_UA})
    with urllib.request.urlopen(req, timeout=8) as resp:
        data = json.loads(resp.read().decode("utf-8", "ignore"))
    rows = [r for r in (data.get("results") or []) if r.get("type") == "song"][:limit]
    if not rows:
        return []
    with ThreadPoolExecutor(max_workers=8) as ex:
        resolved = [r for r in ex.map(_resolve_jiosaavn_song, rows) if r]
    if resolved:
        with _SEARCH_CACHE_LOCK:
            _SEARCH_CACHE[cache_key] = (list(resolved), time.time())
    return resolved


def search_ytmusic_only(query: str, limit: int = 8):
    cache_key = f"ytmusic:{query.strip().lower()}:{limit}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[1]) < _SEARCH_CACHE_TTL_SEC:
            return list(cached[0])

    items = []
    try:
        items = _search_ytmusic_songs(query, limit=min(12, limit + 4))
    except Exception:
        items = []
    results = []
    if items:
        with ThreadPoolExecutor(max_workers=10) as ex:
            checks = list(ex.map(lambda c: is_video_embeddable(c["videoId"]), items))
        for it, ok in zip(items, checks):
            if ok:
                row = dict(it)
                row["streamSource"] = "ytmusic"
                results.append(row)
                if len(results) >= limit:
                    break
    if not results:
        results = search_youtube(query, limit=limit, verify_embed=True)
        for r in results:
            r["streamSource"] = "ytmusic"
    if results:
        with _SEARCH_CACHE_LOCK:
            _SEARCH_CACHE[cache_key] = (list(results), time.time())
    return results[:limit]


def search_by_source(query: str, source: str = "jiosaavn", limit: int = 8):
    src = (source or "jiosaavn").strip().lower()
    if src == "jiosaavn":
        return search_jiosaavn(query, limit=limit)
    if src == "ytmusic":
        return search_ytmusic_only(query, limit=limit)
    if src == "all":
        with ThreadPoolExecutor(max_workers=2) as ex:
            f_saavn = ex.submit(lambda: search_jiosaavn(query, limit=4))
            f_ytm = ex.submit(lambda: search_ytmusic_only(query, limit=4))
            saavn_res = f_saavn.result() if f_saavn else []
            ytm_res = f_ytm.result() if f_ytm else []
        merged = []
        for idx in range(max(len(saavn_res), len(ytm_res))):
            if idx < len(saavn_res):
                merged.append(saavn_res[idx])
            if idx < len(ytm_res):
                merged.append(ytm_res[idx])
        return merged[:limit]
    yt_res = search_youtube(query, limit=limit, verify_embed=True)
    for r in yt_res:
        r.setdefault("streamSource", "youtube")
    return yt_res


def get_search_suggestions(query: str, source: str = "jiosaavn"):
    q_clean = (query or "").strip()
    if not q_clean:
        return {"queries": [], "songs": []}
    cache_key = f"suggest:{q_clean.lower()}:{source}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[1]) < _SEARCH_CACHE_TTL_SEC:
            return cached[0]

    def _fetch_yt_suggest():
        try:
            u = "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=" + urllib.parse.quote(q_clean)
            req = urllib.request.Request(u, headers={"User-Agent": _YT_UA})
            with urllib.request.urlopen(req, timeout=3.5) as resp:
                data = json.loads(resp.read().decode("utf-8", "ignore"))
            raw_list = data[1] if isinstance(data, list) and len(data) > 1 and isinstance(data[1], list) else []
            return [str(x).strip() for x in raw_list if str(x).strip()][:6]
        except Exception:
            return []

    def _fetch_saavn_auto():
        try:
            u = (
                "https://www.jiosaavn.com/api.php?__call=autocomplete.get"
                "&_format=json&_marker=0&cc=in&includeMetaTags=1&query=" + urllib.parse.quote(q_clean)
            )
            req = urllib.request.Request(u, headers={"User-Agent": _YT_UA})
            with urllib.request.urlopen(req, timeout=4.0) as resp:
                data = json.loads(resp.read().decode("utf-8", "ignore"))
            songs_raw = ((data.get("songs") or {}).get("data") or [])
            seen = set()
            out = []
            for s in songs_raw:
                title = html_lib.unescape(s.get("title") or "").strip()
                if not title or title.lower() in seen:
                    continue
                seen.add(title.lower())
                mi = s.get("more_info") or {}
                artist = html_lib.unescape(mi.get("primary_artists") or mi.get("singers") or s.get("description") or "").strip()
                thumb = (s.get("image") or "").replace("50x50", "150x150").replace("150x150", "300x300")
                out.append({
                    "id": str(s.get("id") or ""),
                    "title": title,
                    "artist": artist,
                    "thumbnail": thumb,
                    "query": f"{title} {artist.split(',')[0].strip()}".strip(),
                })
                if len(out) >= 5:
                    break
            return out
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=2) as ex:
        f_yt = ex.submit(_fetch_yt_suggest)
        f_sv = ex.submit(_fetch_saavn_auto)
        yt_queries = f_yt.result()
        saavn_songs = f_sv.result()

    # Combine prefix-matching song titles + YT autocomplete queries cleanly
    merged_q = []
    seen_q = set()
    for s in saavn_songs:
        t = s["title"]
        if t.lower() not in seen_q:
            seen_q.add(t.lower())
            merged_q.append(t)
    for q_item in yt_queries:
        if q_item.lower() not in seen_q:
            seen_q.add(q_item.lower())
            merged_q.append(q_item)

    res = {"queries": merged_q[:7], "songs": saavn_songs}
    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE[cache_key] = (res, time.time())
    return res


def find_embeddable_alternative(query: str, exclude_vid: str = ""):
    q_low = query.lower()
    queries = [
        f"{query} lyrics",
        f"{query} official audio",
        f"{query} song",
    ]
    tried = {exclude_vid} if exclude_vid else set()
    pool = []
    for q in queries:
        try:
            raw = _fetch_yt_search_raw(q, limit=16, exclude_vid=exclude_vid)
        except Exception:
            continue
        for c in raw:
            if c["videoId"] in tried:
                continue
            tried.add(c["videoId"])
            if _is_clean_song_candidate(c["title"], q_low):
                pool.append(c)
        if len(pool) >= 12:
            break
    if not pool:
        return None
    pool.sort(key=lambda c: _score_song_candidate(c, query, "", 0), reverse=True)
    with ThreadPoolExecutor(max_workers=8) as ex:
        checks = list(ex.map(lambda c: is_video_embeddable(c["videoId"]), pool[:12]))
    for c, ok in zip(pool[:12], checks):
        if ok:
            return c
    return None


def _fetch_url_text(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _YT_UA,
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    return urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8", "ignore")


def _parse_iso_duration(iso_val: str) -> int:
    if not iso_val or not isinstance(iso_val, str):
        return 0
    m = re.match(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", iso_val.strip())
    if not m:
        return 0
    h = int(m.group(1) or 0)
    mins = int(m.group(2) or 0)
    sec = int(m.group(3) or 0)
    return h * 3600 + mins * 60 + sec


def _spotify_track_cover(sp_uri: str) -> str:
    m = re.search(r"spotify:track:([A-Za-z0-9]+)", sp_uri or "")
    if not m:
        return ""
    tid = m.group(1)
    try:
        oe_url = f"https://open.spotify.com/oembed?url=https://open.spotify.com/track/{tid}"
        req = urllib.request.Request(oe_url, headers={"User-Agent": _YT_UA})
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8", "ignore"))
        return (data.get("thumbnail_url") or "").strip()
    except Exception:
        return ""


_SPOTIFY_PF_LOCK = threading.Lock()
_SPOTIFY_CLIENT_TOKEN_CACHE = {"token": "", "expiresAt": 0.0}
_SPOTIFY_PF_HASH_CACHE = {"hash": "5c94045b048151be305a86df3e5c339309cbe07082e2f7975dbf14b055b06e6b", "ts": 0.0}
_SPOTIFY_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def _spotify_get_client_token() -> str:
    now = time.time()
    with _SPOTIFY_PF_LOCK:
        if _SPOTIFY_CLIENT_TOKEN_CACHE["token"] and now < _SPOTIFY_CLIENT_TOKEN_CACHE["expiresAt"] - 120:
            return _SPOTIFY_CLIENT_TOKEN_CACHE["token"]
    body = json.dumps({
        "client_data": {
            "client_version": "1.2.52.442.g011f21a3",
            "client_id": "d8a5ed958d274c2e8ee717e6a4b0971d",
            "js_sdk_data": {
                "device_brand": "unknown",
                "device_model": "unknown",
                "os": "windows",
                "os_version": "NT 10.0",
                "device_id": "1234567890abcdef",
                "device_type": "computer",
            },
        }
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://clienttoken.spotify.com/v1/clienttoken",
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": _SPOTIFY_WEB_UA,
        },
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        data = json.loads(resp.read().decode("utf-8", "ignore"))
    gt = data.get("granted_token") or {}
    tok = (gt.get("token") or "").strip()
    ttl = int(gt.get("refresh_after_seconds") or gt.get("expires_after_seconds") or 3600)
    if tok:
        with _SPOTIFY_PF_LOCK:
            _SPOTIFY_CLIENT_TOKEN_CACHE["token"] = tok
            _SPOTIFY_CLIENT_TOKEN_CACHE["expiresAt"] = time.time() + ttl
    return tok


def _refresh_spotify_pathfinder_hash(sp_id: str) -> str:
    try:
        p_html = _fetch_url_text(f"https://open.spotify.com/playlist/{sp_id}", timeout=12)
        js_urls = re.findall(r'https://open\.spotifycdn\.com/cdn/build/web-player/[^"\'\s]+\.js', p_html)
        for ju in js_urls:
            if "web-player." in ju or "playlist" in ju or "xpui" in ju:
                js_txt = _fetch_url_text(ju, timeout=14)
                m = re.search(r'"fetchPlaylist(?:Contents)?"\s*,\s*"query"\s*,\s*"([0-9a-f]{64})"', js_txt)
                if m:
                    with _SPOTIFY_PF_LOCK:
                        _SPOTIFY_PF_HASH_CACHE["hash"] = m.group(1)
                        _SPOTIFY_PF_HASH_CACHE["ts"] = time.time()
                    return m.group(1)
    except Exception:
        pass
    return _SPOTIFY_PF_HASH_CACHE["hash"]


def _spotify_pathfinder_playlist(sp_id: str, access_token: str, max_songs: int = 1000):
    if not access_token:
        return None
    ct_tok = _spotify_get_client_token()
    if not ct_tok:
        return None

    pf_hash = _SPOTIFY_PF_HASH_CACHE["hash"]
    pl_title = ""
    pl_cover = ""
    songs = []
    offset = 0
    total_count = None
    page_size = 250
    refreshed_hash = False

    while len(songs) < max_songs:
        payload = json.dumps({
            "variables": {
                "uri": f"spotify:playlist:{sp_id}",
                "offset": offset,
                "limit": min(page_size, max_songs - len(songs)),
                "enableWatchFeedEntrypoint": False,
            },
            "operationName": "fetchPlaylist",
            "extensions": {"persistedQuery": {"version": 1, "sha256Hash": pf_hash}},
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://api-partner.spotify.com/pathfinder/v2/query",
            data=payload,
            method="POST",
            headers={
                "Authorization": f"Bearer {access_token}",
                "client-token": ct_tok,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": _SPOTIFY_WEB_UA,
                "app-platform": "WebPlayer",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=14) as resp:
                data = json.loads(resp.read().decode("utf-8", "ignore"))
        except Exception:
            if not refreshed_hash:
                refreshed_hash = True
                pf_hash = _refresh_spotify_pathfinder_hash(sp_id)
                continue
            break

        if data.get("errors") and not (data.get("data") or {}).get("playlistV2"):
            if not refreshed_hash:
                refreshed_hash = True
                pf_hash = _refresh_spotify_pathfinder_hash(sp_id)
                continue
            break

        pl = (data.get("data") or {}).get("playlistV2") or {}
        if not pl_title and pl.get("name"):
            pl_title = str(pl["name"]).strip()
        if not pl_cover:
            img_items = ((pl.get("images") or {}).get("items") or [])
            if img_items and isinstance(img_items[0], dict):
                srcs = img_items[0].get("sources") or []
                if srcs and isinstance(srcs[0], dict):
                    pl_cover = (srcs[0].get("url") or "").strip()

        content = pl.get("content") or {}
        if total_count is None and content.get("totalCount") is not None:
            total_count = int(content.get("totalCount") or 0)
        items = content.get("items") or []
        if not items:
            break

        for row in items:
            tr = ((row or {}).get("itemV2") or {}).get("data") or {}
            if not isinstance(tr, dict):
                continue
            t_title = (tr.get("name") or "").strip()
            if not t_title or tr.get("__typename") == "Episode":
                continue
            art_items = ((tr.get("artists") or {}).get("items") or [])
            artists = ", ".join(
                ((a.get("profile") or {}).get("name") or "").strip()
                for a in art_items
                if isinstance(a, dict) and ((a.get("profile") or {}).get("name") or "").strip()
            )
            dur_ms = ((tr.get("trackDuration") or {}).get("totalMilliseconds") or 0)
            t_dur = int(dur_ms / 1000) or 190
            cov_srcs = (((tr.get("albumOfTrack") or {}).get("coverArt") or {}).get("sources") or [])
            cov = (cov_srcs[0].get("url") or "").strip() if (cov_srcs and isinstance(cov_srcs[0], dict)) else ""
            songs.append({
                "title": t_title,
                "artist": artists.replace("\xa0", " ").strip(),
                "duration": t_dur,
                "thumbnail": cov,
            })

        offset += len(items)
        if total_count is not None and offset >= total_count:
            break

    if not songs:
        return None
    return {
        "platform": "Spotify",
        "playlistTitle": pl_title or "Spotify Import",
        "playlistCover": pl_cover,
        "songs": songs[:max_songs],
    }


def _extract_spotify_source(url: str):
    m = re.search(r"open\.spotify\.com/(?:intl-[^/]+/)?(playlist|album|track)/([A-Za-z0-9]+)", url)
    if not m:
        raise ValueError("Please paste a valid Spotify playlist, album, or track link.")
    kind, sp_id = m.group(1), m.group(2)
    embed_url = f"https://open.spotify.com/embed/{kind}/{sp_id}"
    page = _fetch_url_text(embed_url, timeout=14)
    nm = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', page, re.S)
    if not nm:
        raise ValueError("Could not read Spotify playlist. Make sure the playlist is Public.")
    nd = json.loads(nm.group(1))
    state_obj = (((nd.get("props") or {}).get("pageProps") or {}).get("state") or {})
    ent = (state_obj.get("data") or {}).get("entity", {})
    anon_token = (((state_obj.get("settings") or {}).get("session") or {}).get("accessToken") or "").strip()
    pl_title = (ent.get("name") or ent.get("title") or "Spotify Import").strip()

    cover_sources = ((ent.get("coverArt") or {}).get("sources") or [])
    vi_imgs = ((ent.get("visualIdentity") or {}).get("image") or [])
    pl_cover = ""
    if cover_sources and isinstance(cover_sources[0], dict):
        pl_cover = (cover_sources[0].get("url") or "").strip()
    elif vi_imgs and isinstance(vi_imgs[-1], dict):
        pl_cover = (vi_imgs[-1].get("url") or "").strip()

    # For Spotify public playlists (especially >100 songs like 178+), paginate Pathfinder to get ALL exact songs + covers!
    if kind == "playlist" and anon_token:
        try:
            pf_res = _spotify_pathfinder_playlist(sp_id, anon_token, max_songs=1000)
            if pf_res and pf_res.get("songs"):
                if not pf_res.get("playlistCover") and pl_cover:
                    pf_res["playlistCover"] = pl_cover
                if pl_title and pf_res.get("playlistTitle") == "Spotify Import":
                    pf_res["playlistTitle"] = pl_title
                return pf_res
        except Exception:
            pass

    songs = []
    if kind == "track":
        artists = ", ".join(a.get("name", "") for a in (ent.get("artists") or []) if a.get("name")) or ent.get("subtitle") or ""
        if ent.get("title") or ent.get("name"):
            songs.append({
                "title": (ent.get("name") or ent.get("title") or "").strip(),
                "artist": artists.replace("\xa0", " ").strip(),
                "duration": int((ent.get("duration") or 0) / 1000) or 190,
                "thumbnail": pl_cover or _spotify_track_cover(ent.get("uri") or f"spotify:track:{sp_id}"),
            })
    else:
        raw_tracks = (ent.get("trackList") or [])[:1000]
        uris = [tr.get("uri") or "" for tr in raw_tracks]
        # Fetch exact Spotify album cover art in parallel (fast oEmbed, preserved across JioSaavn/YT streams)
        covers = [""] * len(uris)
        try:
            with ThreadPoolExecutor(max_workers=12) as ex:
                covers = list(ex.map(_spotify_track_cover, uris))
        except Exception:
            pass
        for tr, cov in zip(raw_tracks, covers):
            t_title = (tr.get("title") or "").strip()
            t_artist = (tr.get("subtitle") or "").replace("\xa0", " ").strip()
            t_dur = int((tr.get("duration") or 0) / 1000) or 190
            if t_title:
                songs.append({
                    "title": t_title,
                    "artist": t_artist,
                    "duration": t_dur,
                    "thumbnail": cov,
                })
    return {
        "platform": "Spotify",
        "playlistTitle": pl_title,
        "playlistCover": pl_cover,
        "songs": songs[:1000],
    }


def _extract_youtube_playlist_source(url: str):
    parsed = urllib.parse.urlparse(url)
    qs = urllib.parse.parse_qs(parsed.query)
    list_id = (qs.get("list") or [""])[0].strip()
    if list_id:
        pl_url = f"https://www.youtube.com/playlist?list={urllib.parse.quote(list_id)}"
        page = _fetch_url_text(pl_url, timeout=14)
        ym = re.search(r"var ytInitialData\s*=\s*(\{.*?\});\s*</script>", page)
        if not ym:
            raise ValueError("Could not read YouTube playlist. Make sure it is Public or Unlisted.")
        data = json.loads(ym.group(1))
        pl_title = ((data.get("metadata") or {}).get("playlistMetadataRenderer") or {}).get("title") or "YouTube Import"
        songs = []
        seen = set()

        def walk_pl(node):
            if isinstance(node, dict):
                if "playlistVideoRenderer" in node:
                    pv = node["playlistVideoRenderer"]
                    vid = pv.get("videoId")
                    if vid and vid not in seen:
                        title = "".join(r.get("text", "") for r in (pv.get("title") or {}).get("runs") or []).strip()
                        artist = "".join(r.get("text", "") for r in (pv.get("shortBylineText") or {}).get("runs") or []).strip()
                        dur = int(pv.get("lengthSeconds") or 0) or parse_duration_sec((pv.get("lengthText") or {}).get("simpleText", "")) or 190
                        if title and "[Deleted video]" not in title and "[Private video]" not in title:
                            seen.add(vid)
                            songs.append({"title": title, "artist": artist, "duration": dur, "videoId": vid})
                elif "lockupViewModel" in node:
                    lv = node["lockupViewModel"]
                    vid = lv.get("contentId")
                    if vid and len(vid) == 11 and vid not in seen:
                        meta = lv.get("metadata", {}).get("lockupMetadataViewModel", {})
                        title = (meta.get("title") or {}).get("content", "").strip()
                        rows = ((meta.get("metadata") or {}).get("contentMetadataViewModel") or {}).get("metadataRows") or []
                        artist = ""
                        if rows and (rows[0].get("metadataParts") or []):
                            artist = (rows[0]["metadataParts"][0].get("text") or {}).get("content", "").strip()
                        if title:
                            seen.add(vid)
                            songs.append({"title": title, "artist": artist, "duration": 190, "videoId": vid})
                for v in node.values():
                    if len(songs) >= 1000:
                        return
                    walk_pl(v)
            elif isinstance(node, list):
                for item in node:
                    if len(songs) >= 1000:
                        return
                    walk_pl(item)

        walk_pl(data)
        return {"platform": "YouTube Music", "playlistTitle": pl_title.strip(), "songs": songs[:1000]}

    # Single YouTube / YouTube Music track link
    info = resolve_youtube_oembed(url)
    title = (info.get("title") or "").strip()
    artist = (info.get("author_name") or "").strip()
    vid_m = re.search(r"(?:v=|youtu\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{11})", url)
    song = {"title": title or "YouTube Song", "artist": artist, "duration": 190}
    if vid_m:
        song["videoId"] = vid_m.group(1)
    return {"platform": "YouTube Music", "playlistTitle": "YouTube Import", "songs": [song]}


def _extract_ldjson_playlist(page: str, platform_name: str):
    pl_title = f"{platform_name} Import"
    songs = []
    for raw in re.findall(r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', page, re.S | re.I):
        try:
            obj = json.loads(raw.strip())
        except Exception:
            continue
        objs = obj if isinstance(obj, list) else [obj]
        for item in objs:
            if not isinstance(item, dict):
                continue
            tracks = item.get("track") or item.get("tracks")
            if isinstance(tracks, list) and tracks:
                if item.get("name"):
                    pl_title = html_lib.unescape(str(item["name"])).strip()
                for tr in tracks[:1000]:
                    if not isinstance(tr, dict):
                        continue
                    t_title = html_lib.unescape(str(tr.get("name") or "")).strip()
                    by_art = tr.get("byArtist") or tr.get("author")
                    t_artist = ""
                    if isinstance(by_art, list):
                        t_artist = ", ".join(a.get("name", "") for a in by_art if isinstance(a, dict) and a.get("name"))
                    elif isinstance(by_art, dict):
                        t_artist = by_art.get("name", "")
                    elif isinstance(tr.get("inAlbum"), dict):
                        t_artist = tr["inAlbum"].get("name", "")
                    t_dur = _parse_iso_duration(tr.get("duration", "")) or 190
                    if t_title:
                        songs.append({"title": t_title, "artist": html_lib.unescape(t_artist).strip(), "duration": t_dur})
    return pl_title, songs


def _extract_gaana_source(url: str):
    page = _fetch_url_text(url, timeout=14)
    pl_title, songs = _extract_ldjson_playlist(page, "Gaana")
    if not songs:
        seen = set()
        for href, raw_t in re.findall(r'href="/song/[^"]+"[^>]*>([^<]+)<', page):
            t = html_lib.unescape(raw_t).strip()
            if t and t.lower() not in seen:
                seen.add(t.lower())
                songs.append({"title": t, "artist": "", "duration": 190})
    return {"platform": "Gaana", "playlistTitle": pl_title, "songs": songs[:1000]}


def _extract_apple_music_source(url: str):
    page = _fetch_url_text(url, timeout=14)
    pl_title, songs = _extract_ldjson_playlist(page, "Apple Music")
    return {"platform": "Apple Music", "playlistTitle": pl_title, "songs": songs[:1000]}


def _extract_jiosaavn_source(url: str):
    page = _fetch_url_text(url, timeout=14)
    pl_title, songs = _extract_ldjson_playlist(page, "JioSaavn")
    if not songs:
        tm = re.search(r"<title>(.*?)</title>", page, re.S | re.I)
        if tm:
            pl_title = html_lib.unescape(tm.group(1)).split("-")[0].strip() or "JioSaavn Import"
        seen = set()
        for slug, tok in re.findall(r'/song/([a-z0-9-]+)/([A-Za-z0-9_-]+)', page):
            clean = re.sub(r"-from-.*$", "", slug).replace("-", " ").title().strip()
            if clean and clean.lower() not in seen:
                seen.add(clean.lower())
                songs.append({"title": clean, "artist": "", "duration": 190})
    return {"platform": "JioSaavn", "playlistTitle": pl_title, "songs": songs[:1000]}


def _parse_song_list_text(raw_text: str):
    txt = (raw_text or "").strip()
    if not txt:
        return []
    lines = [ln.strip() for ln in txt.splitlines() if ln.strip()]
    # CSV detection (Spotify Exportify / TuneMyMusic)
    first_low = lines[0].lower() if lines else ""
    if "," in first_low and any(k in first_low for k in ("track name", "song", "title", "artist")):
        reader = csv.DictReader(io.StringIO(txt))
        out = []
        for row in reader:
            norm = {str(k).strip().lower(): str(v or "").strip() for k, v in row.items() if k}
            t_title = norm.get("track name") or norm.get("title") or norm.get("song") or norm.get("name") or ""
            t_artist = norm.get("artist name(s)") or norm.get("artist") or norm.get("artists") or ""
            dur_ms = norm.get("duration (ms)") or ""
            t_dur = int(int(dur_ms) / 1000) if dur_ms.isdigit() else 190
            if t_title:
                out.append({"title": t_title, "artist": t_artist.replace(";", ", "), "duration": t_dur})
        if out:
            return out[:1000]

    # M3U / Plain line-by-line song list
    songs = []
    for ln in lines:
        if ln.startswith("#EXTM3U"):
            continue
        if ln.startswith("#EXTINF:"):
            part = ln.split(",", 1)[1].strip() if "," in ln else ""
            if not part:
                continue
            ln = part
        elif ln.startswith("#") or re.match(r"^[a-zA-Z]:\\", ln) or ln.endswith((".mp3", ".wav", ".flac", ".m4a")):
            continue
        ln = re.sub(r"^\d+[\.\)]\s+", "", ln).strip()
        if not ln:
            continue
        if " - " in ln:
            parts = ln.split(" - ", 1)
            songs.append({"title": parts[0].strip(), "artist": parts[1].strip(), "duration": 190})
        elif " — " in ln:
            parts = ln.split(" — ", 1)
            songs.append({"title": parts[0].strip(), "artist": parts[1].strip(), "duration": 190})
        elif " by " in ln.lower():
            idx = ln.lower().rfind(" by ")
            songs.append({"title": ln[:idx].strip(), "artist": ln[idx + 4:].strip(), "duration": 190})
        else:
            songs.append({"title": ln, "artist": "", "duration": 190})
    return songs[:1000]


def parse_transfer_source(url: str = "", raw_text: str = ""):
    u = (url or "").strip()
    if u:
        low = u.lower()
        if "spotify.com" in low or low.startswith("spotify:"):
            if low.startswith("spotify:"):
                parts = u.split(":")
                if len(parts) >= 3:
                    u = f"https://open.spotify.com/{parts[1]}/{parts[2]}"
            res = _extract_spotify_source(u)
        elif "youtube.com" in low or "youtu.be" in low:
            res = _extract_youtube_playlist_source(u)
        elif "gaana.com" in low:
            res = _extract_gaana_source(u)
        elif "music.apple.com" in low:
            res = _extract_apple_music_source(u)
        elif "jiosaavn.com" in low or "saavn.com" in low:
            res = _extract_jiosaavn_source(u)
        else:
            page = _fetch_url_text(u, timeout=14)
            pl_title, songs = _extract_ldjson_playlist(page, "Playlist")
            res = {"platform": "Web Playlist", "playlistTitle": pl_title, "songs": songs}
        if not res.get("songs"):
            raise ValueError("No songs found at that link. Make sure the playlist is Public, or paste the song list manually.")
        return res

    songs = _parse_song_list_text(raw_text)
    if not songs:
        raise ValueError("Paste at least one song name or upload a playlist CSV/TXT file.")
    return {"platform": "Song List", "playlistTitle": "Imported Mix", "songs": songs}


def _match_one_transfer_song(item: dict):
    title = (item.get("title") or "").strip()
    artist = (item.get("artist") or "").strip()
    vid = (item.get("videoId") or "").strip()
    sp_thumb = (item.get("thumbnail") or "").strip()
    dur = int(item.get("duration") or 190) or 190
    if not title and not vid:
        return {"matched": False, "title": title, "artist": artist}


def _fix_one_track_cover(item: dict):
    tid = (item.get("id") or "").strip()
    title = (item.get("title") or "").strip()
    artist = (item.get("artist") or "").strip()
    exclude_thumb = (item.get("excludeThumb") or "").strip()
    if not tid or not title:
        return {"id": tid, "thumbnail": ""}
    first_artist = artist.split(",")[0].strip() if artist else ""
    query = f"{title} {first_artist}".strip() if first_artist else title
    try:
        for hit in search_jiosaavn(query, limit=2) or []:
            thumb = (hit.get("thumbnail") or "").strip()
            if thumb and thumb != exclude_thumb:
                return {"id": tid, "thumbnail": thumb}
    except Exception:
        pass
    try:
        alt = find_embeddable_alternative(query)
        if alt:
            thumb = (alt.get("thumbnail") or "").strip() or (
                f"https://i.ytimg.com/vi/{alt['videoId']}/hqdefault.jpg" if alt.get("videoId") else ""
            )
            if thumb and thumb != exclude_thumb:
                return {"id": tid, "thumbnail": thumb}
    except Exception:
        pass
    return {"id": tid, "thumbnail": ""}


def fix_tracks_covers_batch(items: list):
    clean = [it for it in (items or []) if isinstance(it, dict)][:60]
    if not clean:
        return []
    with ThreadPoolExecutor(max_workers=10) as ex:
        return list(ex.map(_fix_one_track_cover, clean))

    if vid and is_video_embeddable(vid):
        return {
            "matched": True,
            "videoId": vid,
            "title": title,
            "artist": artist or "YouTube",
            "duration": dur,
            "thumbnail": sp_thumb or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        }

    # Prefer JioSaavn 320kbps AAC direct audio stream first (high quality + smooth CarPlay)
    first_artist = artist.split(",")[0].strip() if artist else ""
    query = f"{title} {first_artist}".strip() if first_artist else title
    try:
        saavn_hits = search_jiosaavn(query, limit=3)
        if saavn_hits:
            best = saavn_hits[0]
            return {
                "matched": True,
                "videoId": best["videoId"],
                "saavnId": best.get("saavnId") or "",
                "url": best["url"],
                "sourceType": "audio",
                "streamSource": "jiosaavn",
                "title": title or best["title"],
                "artist": artist or best.get("artist") or "JioSaavn",
                "duration": dur or best.get("duration") or 190,
                "thumbnail": sp_thumb or best.get("thumbnail") or "",
            }
    except Exception:
        pass

    alt = find_embeddable_alternative(query, exclude_vid=vid)
    if alt:
        return {
            "matched": True,
            "videoId": alt["videoId"],
            "title": title or alt["title"],
            "artist": artist or alt.get("artist") or "YouTube",
            "duration": alt.get("duration") or dur,
            "thumbnail": sp_thumb or alt.get("thumbnail") or f"https://i.ytimg.com/vi/{alt['videoId']}/hqdefault.jpg",
        }
    return {"matched": False, "title": title, "artist": artist}


def _fix_one_track_cover(item: dict):
    tid = (item.get("id") or "").strip()
    title = (item.get("title") or "").strip()
    artist = (item.get("artist") or "").strip()
    exclude_thumb = (item.get("excludeThumb") or "").strip()
    if not tid or not title:
        return {"id": tid, "thumbnail": ""}
    first_artist = artist.split(",")[0].strip() if artist else ""
    query = f"{title} {first_artist}".strip() if first_artist else title
    try:
        for hit in search_jiosaavn(query, limit=2) or []:
            thumb = (hit.get("thumbnail") or "").strip()
            if thumb and thumb != exclude_thumb:
                return {"id": tid, "thumbnail": thumb}
    except Exception:
        pass
    try:
        alt = find_embeddable_alternative(query)
        if alt:
            thumb = (alt.get("thumbnail") or "").strip() or (
                f"https://i.ytimg.com/vi/{alt['videoId']}/hqdefault.jpg" if alt.get("videoId") else ""
            )
            if thumb and thumb != exclude_thumb:
                return {"id": tid, "thumbnail": thumb}
    except Exception:
        pass
    return {"id": tid, "thumbnail": ""}


def fix_tracks_covers_batch(items: list):
    clean = [it for it in (items or []) if isinstance(it, dict)][:60]
    if not clean:
        return []
    with ThreadPoolExecutor(max_workers=10) as ex:
        return list(ex.map(_fix_one_track_cover, clean))


_LYRICS_CACHE = {}
_LYRICS_LOCK = threading.Lock()


def fetch_synced_lyrics(title: str, artist: str = "", duration: int = 0):
    clean_title = re.sub(r"\s*[\(\[].*?[\)\]]", "", (title or "")).strip() or (title or "").strip()
    clean_artist = (artist or "").split(",")[0].split("•")[0].strip()
    if clean_artist.lower() in ("custom song", "youtube", "jiosaavn", "pick any song"):
        clean_artist = ""
    cache_key = f"{clean_title.lower()}|{clean_artist.lower()}"
    now = time.time()
    with _LYRICS_LOCK:
        cached = _LYRICS_CACHE.get(cache_key)
        if cached and (now - cached[1]) < 3600:
            return cached[0]

    candidates = []
    queries = []
    if clean_title and clean_artist:
        queries.append(f"track_name={urllib.parse.quote(clean_title)}&artist_name={urllib.parse.quote(clean_artist)}")
    if clean_title:
        queries.append(f"q={urllib.parse.quote((clean_title + ' ' + clean_artist).strip())}")
        if clean_artist:
            queries.append(f"q={urllib.parse.quote(clean_title)}")

    for qs_part in queries:
        try:
            u = f"https://lrclib.net/api/search?{qs_part}"
            req = urllib.request.Request(u, headers={"User-Agent": "PartyByAkshit/3.2"})
            with urllib.request.urlopen(req, timeout=6) as resp:
                rows = json.loads(resp.read().decode("utf-8", "ignore"))
            if isinstance(rows, list) and rows:
                candidates = rows
                break
        except Exception:
            pass

    picked = None
    best_score = -999
    for row in candidates[:8]:
        if not isinstance(row, dict):
            continue
        has_sync = bool((row.get("syncedLyrics") or "").strip())
        has_plain = bool((row.get("plainLyrics") or "").strip())
        if not has_sync and not has_plain:
            continue
        sc = (100 if has_sync else 30)
        if duration and row.get("duration"):
            sc -= min(40, abs(int(row["duration"]) - int(duration)) * 0.5)
        if sc > best_score:
            best_score = sc
            picked = row

    result = {
        "syncedLyrics": (picked.get("syncedLyrics") or "").strip() if picked else "",
        "plainLyrics": (picked.get("plainLyrics") or "").strip() if picked else "",
        "trackName": picked.get("trackName") if picked else clean_title,
        "artistName": picked.get("artistName") if picked else clean_artist,
        "source": "lrclib" if picked else "none",
    }
    with _LYRICS_LOCK:
        _LYRICS_CACHE[cache_key] = (result, now)
    return result


def match_transfer_batch(items: list):
    clean = [it for it in (items or [])[:15] if isinstance(it, dict)]
    if not clean:
        return []
    with ThreadPoolExecutor(max_workers=10) as ex:
        return list(ex.map(_match_one_transfer_song, clean))


def resolve_youtube_oembed(video_url: str):
    oembed_url = "https://www.youtube.com/oembed?format=json&url=" + urllib.parse.quote(video_url, safe="")
    req = urllib.request.Request(oembed_url, headers={"User-Agent": "Mozilla/5.0"})
    raw = urllib.request.urlopen(req, timeout=8).read().decode("utf-8", "ignore")
    return json.loads(raw)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        kwargs.setdefault("directory", ROOT)
        super().__init__(*args, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def _is_local_owner_request(self):
        client_ip = self.client_address[0]
        # Must be direct loopback on the owner's PC (not proxied by a cloud reverse proxy)
        forwarded = self.headers.get("X-Forwarded-For", "")
        return client_ip in ("127.0.0.1", "::1") and not forwarded

    def _bearer_token(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        return ""

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
        return json.loads(raw)

    def _send_json(self, status: int, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/auth/info":
            info = get_public_auth_info()
            info["isLocalOwner"] = False
            self._send_json(200, info)
            return

        if parsed.path == "/api/me":
            token = self._bearer_token()
            user, sess = _get_session_for_token(token)
            if not user or not sess:
                self._send_json(401, {"error": "Unauthorized"})
                return
            _maybe_touch_last_seen(sess.get("uid", ""), sess.get("idToken", ""), force=True)
            resp = {"user": user, **get_public_auth_info()}
            if user["role"] == "owner":
                resp.update(get_owner_meta())
            self._send_json(200, resp)
            return

        if parsed.path == "/api/accounts":
            token = self._bearer_token()
            user = _get_user_for_token(token)
            if not user or user.get("role") != "owner":
                self._send_json(403, {"error": "Owner permission required"})
                return
            self._send_json(200, list_public_accounts(token))
            return

        if parsed.path == "/api/state":
            token = self._bearer_token()
            user = _get_user_for_token(token)
            if not user:
                self._send_json(401, {"error": "Unauthorized"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            since = int((qs.get("since") or ["0"])[0] or 0)
            state = load_user_state(token, since=since)
            self._send_json(200, state)
            return

        if parsed.path == "/api/suggest":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            query = (qs.get("q") or [""])[0].strip()
            source = (qs.get("source") or ["jiosaavn"])[0].strip().lower()
            try:
                res = get_search_suggestions(query, source=source)
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(500, {"error": str(exc), "queries": [], "songs": []})
            return

        if parsed.path == "/api/search":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            query = (qs.get("q") or [""])[0].strip()
            source = (qs.get("source") or ["jiosaavn"])[0].strip().lower()
            if not query:
                self._send_json(400, {"error": "Missing query parameter q"})
                return
            try:
                items = search_by_source(query, source=source, limit=8)
                self._send_json(200, {"items": items, "source": source})
            except Exception as exc:
                self._send_json(500, {"error": str(exc), "items": [], "source": source})
            return

        if parsed.path == "/api/lyrics":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            title = (qs.get("title") or [""])[0].strip()
            artist = (qs.get("artist") or [""])[0].strip()
            dur = int((qs.get("duration") or ["0"])[0] or 0)
            if not title:
                self._send_json(400, {"error": "Missing title"})
                return
            try:
                self._send_json(200, fetch_synced_lyrics(title, artist=artist, duration=dur))
            except Exception as exc:
                self._send_json(500, {"error": str(exc), "syncedLyrics": "", "plainLyrics": ""})
            return

        if parsed.path == "/api/find-embed":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            query = (qs.get("q") or [""])[0].strip()
            exclude_vid = (qs.get("exclude") or [""])[0].strip()
            if not query:
                self._send_json(400, {"error": "Missing query parameter q"})
                return
            try:
                item = find_embeddable_alternative(query, exclude_vid=exclude_vid)
                self._send_json(200, {"item": item})
            except Exception as exc:
                self._send_json(500, {"error": str(exc), "item": None})
            return

        if parsed.path == "/api/resolve":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            video_url = (qs.get("url") or [""])[0].strip()
            if not video_url:
                self._send_json(400, {"error": "Missing url"})
                return
            try:
                info = resolve_youtube_oembed(video_url)
                self._send_json(200, info)
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/auth/owner-auto":
            self._send_json(403, {"error": "Sign in required on first launch."})
            return

        if parsed.path == "/api/auth/owner-key":
            try:
                body = self._read_json_body()
                result, err = login_with_owner_key(body.get("ownerKey", ""))
                if err:
                    self._send_json(401, {"error": err})
                    return
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/owner/config":
            token = self._bearer_token()
            user = _get_user_for_token(token)
            if not user or user.get("role") != "owner":
                self._send_json(403, {"error": "Owner permission required"})
                return
            try:
                body = self._read_json_body()
                updated, err = update_owner_config(
                    token,
                    owner_only=body.get("ownerOnly"),
                    new_owner_key=body.get("ownerKey"),
                )
                if err:
                    self._send_json(400, {"error": err})
                    return
                self._send_json(200, updated)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/owner/account/delete":
            token = self._bearer_token()
            try:
                body = self._read_json_body()
                target_uid = (body.get("uid") or "").strip()
                ok, err = delete_account_as_owner(token, target_uid)
                if not ok:
                    status = 403 if "Owner" in (err or "") else 400
                    self._send_json(status, {"error": err or "Could not delete user account."})
                    return
                self._send_json(200, {"ok": True, "uid": target_uid})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/auth/signup":
            try:
                body = self._read_json_body()
                result, err = signup_user(body.get("username", ""), body.get("password", ""))
                if err:
                    self._send_json(403 if "Owner" in err else 400, {"error": err})
                    return
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/auth/login":
            try:
                body = self._read_json_body()
                result, err = login_user(body.get("username", ""), body.get("password", ""))
                if err:
                    self._send_json(401, {"error": err})
                    return
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/auth/logout":
            logout_token(self._bearer_token())
            self._send_json(200, {"ok": True})
            return

        if parsed.path == "/api/account/profile":
            token = self._bearer_token()
            user = _get_user_for_token(token)
            if not user:
                self._send_json(401, {"error": "Unauthorized"})
                return
            try:
                body = self._read_json_body()
                updated, err = update_user_profile(
                    token,
                    display_name=body.get("displayName"),
                    bio=body.get("bio"),
                    avatar=body.get("avatar"),
                )
                if err:
                    self._send_json(400, {"error": err})
                    return
                self._send_json(200, {"user": updated})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/account/delete":
            token = self._bearer_token()
            ok, err = delete_user_account(token)
            if not ok:
                status = 401 if err == "Unauthorized" else 403 if "Owner" in (err or "") else 400
                self._send_json(status, {"error": err or "Could not delete account."})
                return
            self._send_json(200, {"ok": True})
            return

        if parsed.path == "/api/state":
            token = self._bearer_token()
            user = _get_user_for_token(token)
            if not user:
                self._send_json(401, {"error": "Unauthorized"})
                return
            try:
                payload = self._read_json_body()
                saved = save_user_state(token, payload)
                self._send_json(200, {"ok": True, "updatedAt": saved["updatedAt"]})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/transfer/parse":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            try:
                body = self._read_json_body()
                res = parse_transfer_source(body.get("url", ""), body.get("text", ""))
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/transfer/match":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            try:
                body = self._read_json_body()
                results = match_transfer_batch(body.get("items") or [])
                self._send_json(200, {"results": results})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if parsed.path == "/api/tracks/fix-covers":
            user = _get_user_for_token(self._bearer_token())
            if not user:
                self._send_json(401, {"error": "Sign in required"})
                return
            try:
                body = self._read_json_body()
                results = fix_tracks_covers_batch(body.get("items") or [])
                self._send_json(200, {"results": results})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Not found"})


if __name__ == "__main__":
    with STATE_LOCK:
        init_db = _load_accounts_db()
        print(f"OWNER PASSCODE: {init_db['config']['ownerKey']}  (Owner-Only Lock: {init_db['config']['ownerOnly']})")
    lan_ip = get_lan_ip()
    print(f"PC URL        : http://127.0.0.1:{PORT}")
    print(f"MOBILE / APK  : http://{lan_ip}:{PORT}")
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("0.0.0.0", PORT), Handler) as httpd:
        print(f"PARTY BY AKSHIT serving at http://0.0.0.0:{PORT}")
        httpd.serve_forever()
