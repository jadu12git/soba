"""Practice identities: anonymous guest users with a bearer token per signed-in device.

SOBA has no sign-up yet (accounts with e-mail and passwords come with the user system). Until
then each browser gets a guest identity: a random 256-bit token it keeps in localStorage and
sends as ``Authorization: Bearer <token>``. Only a SHA-256 hash of the token is stored, so a
copy of the database can't be used to sign in. Every account belongs to exactly one user, and
every brokerage request is checked against that owner.

A second device signs in with a one-time code made on a device that is already signed in; it gets
a token of its own. Every token is one row in ``sessions``, so a device can be signed out by
itself. A signed-out token stops working for the next request and its live subscriptions end at
once (:meth:`Identity.on_end`). What the person owns isn't touched.
"""

from __future__ import annotations

import hashlib
import logging
import secrets
from collections.abc import Callable
from typing import Any

from soba.broker.errors import BrokerError, invalid, not_found
from soba.broker.store import Store
from soba.market.clock import wall_ms

log = logging.getLogger(__name__)
TOKEN_PREFIX = "soba_"
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O, 1/I
CODE_MS = 10 * 60_000
SEEN_MS = 60_000  # "last active" is written at most once a minute per device
MAX_SESSIONS = 20


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def describe(user_agent: str) -> tuple[str, str]:
    """(browser, device) in plain words. The full user agent is never stored."""
    ua = user_agent[:400]
    browser = next(
        (
            name
            for mark, name in (
                ("Edg", "Edge"), ("OPR", "Opera"), ("Firefox", "Firefox"), ("FxiOS", "Firefox"),
                ("CriOS", "Chrome"), ("Chrome", "Chrome"), ("Safari", "Safari"),
            )
            if mark in ua
        ),
        "Unknown browser",
    )  # fmt: skip
    device = next(
        (
            name
            for mark, name in (
                ("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android device"),
                ("Macintosh", "Mac"), ("Windows", "Windows computer"), ("Linux", "Linux computer"),
            )
            if mark in ua
        ),
        "Unknown device",
    )  # fmt: skip
    return browser, device


class Identity:
    def __init__(self, store: Store, wall: Callable[[], int] = wall_ms) -> None:
        self.store = store
        self.wall = wall
        self._seen: dict[str, int] = {}
        self._ended: list[Callable[[str], None]] = []  # called with the token hash

    def on_end(self, fn: Callable[[str], None]) -> Callable[[], None]:
        """``fn(token_hash)`` when a token stops working. Returns the way to stop listening."""
        self._ended.append(fn)
        return lambda: self._ended.remove(fn) if fn in self._ended else None

    def _tell(self, token_hash: str) -> None:
        self._seen.pop(token_hash, None)
        for fn in list(self._ended):
            try:
                fn(token_hash)
            except Exception:
                log.exception("a listener of ended sessions failed")

    # ------------------------------------------------------------------------------- signing in
    def _session(self, token_hash: str, user: str, user_agent: str, created: int) -> None:
        browser, device = describe(user_agent)
        self.store.execute(
            "INSERT OR IGNORE INTO sessions VALUES (?,?,?,?,?,'',?,?)",
            (f"ses_{secrets.token_hex(8)}", token_hash, user, browser, device, created,
             self.wall()),
        )  # fmt: skip

    def create_guest(self, user_agent: str = "") -> tuple[str, str]:
        user_id = f"usr_{secrets.token_hex(8)}"
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        with self.store.tx():
            self.store.add_user(user_id, hash_token(token), self.wall())
            self._session(hash_token(token), user_id, user_agent, self.wall())
        return user_id, token

    def user_for(self, token: str | None, user_agent: str = "") -> str | None:
        if not token or not token.startswith(TOKEN_PREFIX) or len(token) > 100:
            return None
        h = hash_token(token)
        user = self.store.user_for_token(h)
        now = self.wall()
        if user is not None and now - self._seen.get(h, -SEEN_MS) >= SEEN_MS:
            self._seen[h] = now
            n = self.store.execute("UPDATE sessions SET last_seen=? WHERE token_hash=?", (now, h))
            if n.rowcount == 0:  # a token from before devices were listed
                self._session(h, user, user_agent, now)
        return user

    def ended_reason(self, token: str | None) -> str | None:
        """Why a token that used to work doesn't any more."""
        if not token or len(token) > 100:
            return None
        r = self.store.row(
            "SELECT reason FROM ended_tokens WHERE token_hash=?", (hash_token(token),)
        )
        return None if r is None else str(r[0])

    # ---------------------------------------------------------------------------------- devices
    def sessions(self, user: str, token: str) -> list[dict[str, Any]]:
        h = hash_token(token)
        return [
            {
                "id": r["id"], "browser": r["browser"], "device": r["device"], "name": r["name"],
                "created_at": r["created_at"], "last_seen": r["last_seen"],
                "current": r["token_hash"] == h,
            }
            for r in self.store.rows(
                "SELECT * FROM sessions WHERE user_id=? ORDER BY last_seen DESC", (user,)
            )
        ]  # fmt: skip

    def device_name(self, token: str) -> str:
        r = self.store.row("SELECT * FROM sessions WHERE token_hash=?", (hash_token(token),))
        return "" if r is None else str(r["name"] or f"{r['browser']} on {r['device']}")

    def rename_session(self, user: str, sid: str, name: str) -> None:
        clean = " ".join(name.split())[:40]
        n = self.store.execute(
            "UPDATE sessions SET name=? WHERE id=? AND user_id=?", (clean, sid, user)
        )
        if n.rowcount == 0:
            raise not_found("device")

    def end_session(self, user: str, sid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM sessions WHERE id=? AND user_id=?", (sid, user))
        if r is None:
            raise not_found("device")
        self._end([r["token_hash"]], "signed_out")
        return {"browser": r["browser"], "device": r["device"], "name": r["name"]}

    def end_others(self, user: str, token: str) -> int:
        rows = self.store.rows(
            "SELECT token_hash FROM tokens WHERE user_id=? AND token_hash != ?",
            (user, hash_token(token)),
        )
        self._end([r[0] for r in rows], "signed_out")
        return len(rows)

    def end_all(self, user: str, reason: str) -> None:
        """Inside the caller's transaction, if there is one; see :meth:`tell_ended`."""
        rows = self.store.rows("SELECT token_hash FROM tokens WHERE user_id=?", (user,))
        self._end([r[0] for r in rows], reason)

    def _end(self, hashes: list[str], reason: str) -> None:
        with self.store.tx():
            for h in hashes:
                self.store.execute(
                    "INSERT OR REPLACE INTO ended_tokens VALUES (?,?,?)", (h, reason, self.wall())
                )
                self.store.execute("DELETE FROM tokens WHERE token_hash=?", (h,))
        for h in hashes:
            self._tell(h)

    # --------------------------------------------------------------------------- one-time codes
    def issue_code(self, user: str, purpose: str) -> tuple[str, int]:
        """A code that works once, for ten minutes. A new one replaces the last."""
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(10))
        until = self.wall() + CODE_MS
        with self.store.tx():
            self.store.execute(
                "DELETE FROM one_time_codes WHERE (user_id=? AND purpose=?) OR expires_at < ?",
                (user, purpose, self.wall()),
            )
            self.store.execute(
                "INSERT INTO one_time_codes VALUES (?,?,?,?)",
                (hash_token(code), user, purpose, until),
            )
        return f"{code[:5]}-{code[5:]}", until

    def use_code(self, code: str, purpose: str, user: str | None = None) -> str:
        clean = "".join(c for c in code.upper() if c.isalnum())[:20]
        with self.store.tx():
            r = self.store.row(
                "SELECT * FROM one_time_codes WHERE code_hash=? AND purpose=?",
                (hash_token(clean), purpose),
            )
            if r is None or r["expires_at"] < self.wall() or (user and r["user_id"] != user):
                raise invalid("invalid_code", "This code is wrong or no longer valid")
            self.store.execute("DELETE FROM one_time_codes WHERE code_hash=?", (r["code_hash"],))
        return str(r["user_id"])

    def link(self, code: str, user_agent: str = "") -> tuple[str, str]:
        """Sign in another device with a code made on a signed-in one."""
        with self.store.tx():
            user = self.use_code(code, "link")
            n = self.store.row("SELECT count(*) FROM tokens WHERE user_id=?", (user,))
            if n is not None and n[0] >= MAX_SESSIONS:
                raise BrokerError(409, "too_many_devices", "Sign out a device first")
            token = TOKEN_PREFIX + secrets.token_urlsafe(32)
            h, now = hash_token(token), self.wall()
            self.store.execute("INSERT INTO tokens VALUES (?,?,?)", (h, user, now))
            self._session(h, user, user_agent, now)
        return user, token


class RateLimiter:
    """Token bucket per user: ``rate`` requests per second, bursts up to ``burst``."""

    def __init__(self, rate: float = 10.0, burst: int = 30, wall: Callable[[], int] = wall_ms):
        self.rate = rate
        self.burst = burst
        self.wall = wall
        self._buckets: dict[str, tuple[float, int]] = {}

    def allow(self, key: str) -> bool:
        now = self.wall()
        tokens, last = self._buckets.get(key, (float(self.burst), now))
        tokens = min(self.burst, tokens + (now - last) / 1000 * self.rate)
        if tokens < 1:
            self._buckets[key] = (tokens, now)
            return False
        self._buckets[key] = (tokens - 1, now)
        return True
