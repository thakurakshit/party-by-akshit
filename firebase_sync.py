"""Shared Firebase Authentication & Realtime Database REST sync client for PARTY BY AKSHIT."""
import json
import time
import urllib.error
import urllib.parse
import urllib.request

FIREBASE_API_KEY = "AIzaSyCcQXFohRmC8nadd-nYu2MUX7Rqu4LmvPU"
FIREBASE_DB_URL = "https://party-by-akshit-default-rtdb.asia-southeast1.firebasedatabase.app"
FIREBASE_OWNER_UID = "sbqI4hFNBTcNEzIhzYA0spyeyVn1"
FIREBASE_OWNER_EMAIL = "owner@partybyakshit.app"
SYNTHETIC_DOMAIN = "partybyakshit.app"


def username_to_email(username: str) -> str:
    clean = (username or "").strip().lower()
    if clean == "owner":
        return FIREBASE_OWNER_EMAIL
    return f"{clean}@{SYNTHETIC_DOMAIN}"


def _derive_account_id(uid: str, is_owner: bool = False) -> str:
    if is_owner or uid == FIREBASE_OWNER_UID:
        return "PBA-1001"
    h = 0
    for ch in uid:
        h = (h * 31 + ord(ch)) & 0x7FFFFFFF
    return f"PBA-{1002 + (h % 8998)}"


def _http_json(url: str, method: str = "GET", payload=None, timeout: int = 12):
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "ignore")
            return json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", "ignore")
        try:
            err_obj = json.loads(raw)
            msg = ((err_obj.get("error") or {}).get("message") or err_obj.get("error") or str(err))
        except Exception:
            msg = raw or str(err)
        raise RuntimeError(str(msg)) from err


def _friendly_auth_error(raw_msg: str, is_owner: bool = False) -> str:
    upper = (raw_msg or "").upper()
    if "EMAIL_EXISTS" in upper:
        return "Username already exists. Please Sign In."
    if "WEAK_PASSWORD" in upper:
        return "Password must be at least 6 characters."
    if "INVALID_LOGIN_CREDENTIALS" in upper or "EMAIL_NOT_FOUND" in upper or "INVALID_PASSWORD" in upper:
        return "Invalid Owner Passcode." if is_owner else "Invalid username or password."
    if "TOO_MANY_ATTEMPTS" in upper:
        return "Too many login attempts. Please wait a minute and try again."
    if "PERMISSION_DENIED" in upper:
        return "Access denied."
    return raw_msg or "Authentication failed."


def get_owner_only() -> bool:
    try:
        res = _http_json(f"{FIREBASE_DB_URL}/config/ownerOnly.json", timeout=6)
        return bool(res)
    except Exception:
        return False


def set_owner_only(id_token: str, owner_only: bool) -> bool:
    _http_json(
        f"{FIREBASE_DB_URL}/config/ownerOnly.json?auth={urllib.parse.quote(id_token)}",
        method="PUT",
        payload=bool(owner_only),
    )
    return bool(owner_only)


def _normalize_profile(uid: str, username: str, dir_entry: dict | None) -> dict:
    is_owner = (uid == FIREBASE_OWNER_UID)
    entry = dir_entry if isinstance(dir_entry, dict) else {}
    clean_user = "owner" if is_owner else (entry.get("username") or username or "user").strip().lower()
    created_at = int(entry.get("createdAt") or int(time.time() * 1000))
    return {
        "uid": uid,
        "accountId": entry.get("accountId") or _derive_account_id(uid, is_owner),
        "username": clean_user,
        "displayName": entry.get("displayName") or ("Akshit (Owner)" if is_owner else clean_user.title()),
        "bio": entry.get("bio") or "",
        "avatar": entry.get("avatar") or "",
        "role": "owner" if is_owner else "user",
        "platform": entry.get("platform") or "web",
        "createdAt": created_at,
        "lastSeenAt": int(entry.get("lastSeenAt") or created_at),
    }


def is_uid_deleted(uid: str, id_token: str) -> bool:
    if not uid or not id_token or uid == FIREBASE_OWNER_UID:
        return False
    try:
        res = _http_json(
            f"{FIREBASE_DB_URL}/config/deletedUids/{uid}.json?auth={urllib.parse.quote(id_token)}",
            timeout=5,
        )
        return bool(res)
    except Exception:
        return False


def touch_last_seen(uid: str, id_token: str, platform: str = ""):
    if not uid or not id_token:
        return
    try:
        patch = {"lastSeenAt": int(time.time() * 1000)}
        if platform:
            patch["lastPlatform"] = platform
        _http_json(
            f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}",
            method="PATCH",
            payload=patch,
            timeout=5,
        )
    except Exception:
        pass


def signup(username: str, password: str, platform: str = "web"):
    try:
        auth = _http_json(
            f"https://identitytoolkit.googleapis.com/v1/accounts:signUp?key={FIREBASE_API_KEY}",
            method="POST",
            payload={
                "email": username_to_email(username),
                "password": password,
                "returnSecureToken": True,
            },
        )
    except Exception as exc:
        return None, _friendly_auth_error(str(exc), is_owner=False)

    uid = auth["localId"]
    id_token = auth["idToken"]
    refresh_token = auth["refreshToken"]
    expires_at = int(time.time() * 1000) + int(auth.get("expiresIn") or 3600) * 1000
    now_ms = int(time.time() * 1000)
    profile = {
        "uid": uid,
        "accountId": _derive_account_id(uid, is_owner=False),
        "username": username,
        "displayName": username.title(),
        "bio": "",
        "avatar": "",
        "role": "user",
        "platform": platform,
        "createdAt": now_ms,
        "lastSeenAt": now_ms,
    }
    _http_json(
        f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}",
        method="PUT",
        payload=profile,
    )
    return {
        "uid": uid,
        "idToken": id_token,
        "refreshToken": refresh_token,
        "expiresAt": expires_at,
        "user": profile,
    }, None


def login(username: str, password: str, platform: str = "web", is_owner_prompt: bool = False):
    email = FIREBASE_OWNER_EMAIL if is_owner_prompt else username_to_email(username)
    try:
        auth = _http_json(
            f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
            method="POST",
            payload={
                "email": email,
                "password": password,
                "returnSecureToken": True,
            },
        )
    except Exception as exc:
        return None, _friendly_auth_error(str(exc), is_owner=is_owner_prompt)

    uid = auth["localId"]
    id_token = auth["idToken"]
    refresh_token = auth["refreshToken"]
    expires_at = int(time.time() * 1000) + int(auth.get("expiresIn") or 3600) * 1000

    # If the Owner previously deleted this user, purge their Firebase Auth credential cleanly now
    if is_uid_deleted(uid, id_token):
        try:
            _http_json(
                f"{FIREBASE_DB_URL}/config/deletedUids/{uid}.json?auth={urllib.parse.quote(id_token)}",
                method="DELETE",
                timeout=6,
            )
        except Exception:
            pass
        delete_account(uid, id_token)
        return None, "Invalid username or password."

    dir_entry = None
    try:
        dir_entry = _http_json(f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}")
    except Exception:
        dir_entry = None

    profile = _normalize_profile(uid, username, dir_entry)
    now_ms = int(time.time() * 1000)
    profile["lastSeenAt"] = now_ms
    if not isinstance(dir_entry, dict) or not dir_entry.get("username"):
        try:
            to_save = dict(profile)
            to_save["platform"] = profile.get("platform") or platform
            _http_json(
                f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}",
                method="PUT",
                payload=to_save,
            )
        except Exception:
            pass
    else:
        touch_last_seen(uid, id_token, platform=platform)

    return {
        "uid": uid,
        "idToken": id_token,
        "refreshToken": refresh_token,
        "expiresAt": expires_at,
        "user": profile,
    }, None


def refresh_id_token(refresh_token: str):
    body = urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": refresh_token}).encode("utf-8")
    req = urllib.request.Request(
        f"https://securetoken.googleapis.com/v1/token?key={FIREBASE_API_KEY}",
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        res = json.loads(resp.read().decode("utf-8"))
    return {
        "idToken": res["id_token"],
        "refreshToken": res.get("refresh_token") or refresh_token,
        "expiresAt": int(time.time() * 1000) + int(res.get("expires_in") or 3600) * 1000,
    }


def lookup_account(id_token: str):
    """Authoritatively verify a Firebase idToken with Google Identity Toolkit."""
    res = _http_json(
        f"https://identitytoolkit.googleapis.com/v1/accounts:lookup?key={FIREBASE_API_KEY}",
        method="POST",
        payload={"idToken": id_token},
        timeout=8,
    )
    users = (res or {}).get("users") or []
    if not users or not isinstance(users[0], dict):
        return None
    u = users[0]
    uid = u.get("localId") or ""
    if not uid:
        return None
    return {
        "uid": uid,
        "email": (u.get("email") or "").lower(),
    }


def update_password(id_token: str, new_password: str):
    try:
        res = _http_json(
            f"https://identitytoolkit.googleapis.com/v1/accounts:update?key={FIREBASE_API_KEY}",
            method="POST",
            payload={"idToken": id_token, "password": new_password, "returnSecureToken": True},
        )
        return {
            "idToken": res["idToken"],
            "refreshToken": res["refreshToken"],
            "expiresAt": int(time.time() * 1000) + int(res.get("expiresIn") or 3600) * 1000,
        }, None
    except Exception as exc:
        return None, _friendly_auth_error(str(exc), is_owner=True)


def update_profile(uid: str, id_token: str, patch: dict):
    _http_json(
        f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}",
        method="PATCH",
        payload=patch,
    )
    entry = _http_json(f"{FIREBASE_DB_URL}/directory/{uid}.json?auth={urllib.parse.quote(id_token)}")
    return _normalize_profile(uid, "", entry)


def list_directory(id_token: str):
    raw = _http_json(f"{FIREBASE_DB_URL}/directory.json?auth={urllib.parse.quote(id_token)}")
    accounts = []
    if isinstance(raw, dict):
        for uid, entry in raw.items():
            if isinstance(entry, dict):
                prof = _normalize_profile(uid, entry.get("username", ""), entry)
                accounts.append({
                    "uid": uid,
                    "accountId": prof["accountId"],
                    "username": prof["username"],
                    "displayName": prof["displayName"],
                    "avatar": prof["avatar"],
                    "role": prof["role"],
                    "platform": prof.get("platform") or "web",
                    "createdAt": prof["createdAt"],
                    "lastSeenAt": prof["lastSeenAt"],
                })
    accounts.sort(key=lambda a: (0 if a.get("role") == "owner" else 1, -int(a.get("lastSeenAt") or a.get("createdAt") or 0)))
    return {"total": len(accounts), "accounts": accounts}


def load_state_if_newer(uid: str, id_token: str, since: int = 0):
    tok_q = urllib.parse.quote(id_token)
    if since > 0:
        srv_ts = _http_json(f"{FIREBASE_DB_URL}/userStates/{uid}/updatedAt.json?auth={tok_q}", timeout=8)
        ts_val = int(srv_ts) if isinstance(srv_ts, (int, float)) else 0
        if ts_val <= since:
            return {"changed": False, "updatedAt": ts_val}
    st = _http_json(f"{FIREBASE_DB_URL}/userStates/{uid}.json?auth={tok_q}", timeout=15)
    if not isinstance(st, dict):
        return {"changed": True, "updatedAt": 0, "tracks": [], "crates": [], "settings": None}
    return {
        "changed": True,
        "updatedAt": int(st.get("updatedAt") or 0),
        "tracks": st.get("tracks") or [],
        "crates": st.get("crates") or [],
        "settings": st.get("settings"),
    }


def save_state(uid: str, id_token: str, payload: dict):
    state_obj = {
        "updatedAt": int(time.time() * 1000),
        "tracks": payload.get("tracks") or [],
        "crates": payload.get("crates") or [],
        "settings": payload.get("settings"),
    }
    _http_json(
        f"{FIREBASE_DB_URL}/userStates/{uid}.json?auth={urllib.parse.quote(id_token)}",
        method="PATCH",
        payload=state_obj,
        timeout=15,
    )
    return state_obj


def delete_account(uid: str, id_token: str):
    if not uid or uid == FIREBASE_OWNER_UID:
        return False, "Owner account cannot be deleted."
    tok_q = urllib.parse.quote(id_token)
    for path in (f"/userStates/{uid}.json?auth={tok_q}", f"/directory/{uid}.json?auth={tok_q}"):
        try:
            _http_json(f"{FIREBASE_DB_URL}{path}", method="DELETE", timeout=10)
        except Exception:
            pass
    try:
        _http_json(
            f"https://identitytoolkit.googleapis.com/v1/accounts:delete?key={FIREBASE_API_KEY}",
            method="POST",
            payload={"idToken": id_token},
            timeout=10,
        )
        return True, None
    except Exception as exc:
        return False, _friendly_auth_error(str(exc), is_owner=False)


def delete_account_by_owner(owner_id_token: str, target_uid: str):
    clean_uid = (target_uid or "").strip()
    if not clean_uid or clean_uid == FIREBASE_OWNER_UID:
        return False, "Owner account cannot be deleted."
    tok_q = urllib.parse.quote(owner_id_token)
    try:
        _http_json(
            f"{FIREBASE_DB_URL}/config/deletedUids/{clean_uid}.json?auth={tok_q}",
            method="PUT",
            payload=True,
            timeout=10,
        )
        _http_json(f"{FIREBASE_DB_URL}/userStates/{clean_uid}.json?auth={tok_q}", method="DELETE", timeout=10)
        _http_json(f"{FIREBASE_DB_URL}/directory/{clean_uid}.json?auth={tok_q}", method="DELETE", timeout=10)
        return True, None
    except Exception as exc:
        return False, _friendly_auth_error(str(exc), is_owner=True)


def get_spotify_client_id(id_token: str = "") -> str:
    try:
        suffix = f"?auth={urllib.parse.quote(id_token)}" if id_token else ""
        res = _http_json(f"{FIREBASE_DB_URL}/config/spotifyClientId.json{suffix}", timeout=5)
        return str(res).strip() if isinstance(res, str) and res.strip() else ""
    except Exception:
        return ""


def set_spotify_client_id(owner_id_token: str, client_id: str) -> bool:
    try:
        _http_json(
            f"{FIREBASE_DB_URL}/config/spotifyClientId.json?auth={urllib.parse.quote(owner_id_token)}",
            method="PUT",
            payload=(client_id or "").strip(),
            timeout=6,
        )
        return True
    except Exception:
        return False


def get_user_spotify(uid: str, id_token: str):
    if not uid or not id_token:
        return None
    try:
        res = _http_json(
            f"{FIREBASE_DB_URL}/userStates/{uid}/spotify.json?auth={urllib.parse.quote(id_token)}",
            timeout=8,
        )
        return res if isinstance(res, dict) else None
    except Exception:
        return None


def save_user_spotify(uid: str, id_token: str, spotify_data: dict):
    if not uid or not id_token or not isinstance(spotify_data, dict):
        return False
    _http_json(
        f"{FIREBASE_DB_URL}/userStates/{uid}/spotify.json?auth={urllib.parse.quote(id_token)}",
        method="PUT",
        payload=spotify_data,
        timeout=10,
    )
    return True


def clear_user_spotify(uid: str, id_token: str):
    if not uid or not id_token:
        return False
    try:
        _http_json(
            f"{FIREBASE_DB_URL}/userStates/{uid}/spotify.json?auth={urllib.parse.quote(id_token)}",
            method="DELETE",
            timeout=8,
        )
        return True
    except Exception:
        return False
