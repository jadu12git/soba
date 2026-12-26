"""Who the others see: public names, avatars, privacy and notifications.

A competitor is shown with a handle, a name and an avatar from a fixed set. The user id, accounts,
trades, journal and learning records never leave through this module. Until somebody picks a name
they appear under a neutral one ("Trader 48215"); nothing is taken from anywhere else.
"""

from __future__ import annotations

import json
import re
import secrets
import sqlite3
import unicodedata
from typing import TYPE_CHECKING, Any

from soba.broker.errors import conflict, invalid, not_found
from soba.competitions.guard import dumps

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{2,19}$")
RESERVED = (
    "admin", "administrator", "moderator", "mod", "support", "staff", "official", "system", "soba",
    "team", "help", "security", "root", "bot", "anonymous", "deleted", "null", "everyone",
)  # fmt: skip
PREFIXES = ("soba", "admin", "official", "moderator", "support")
AVATARS = (
    "wave", "peak", "comet", "leaf", "anchor", "bolt", "compass", "lantern", "prism", "shield",
    "orbit", "kite",
)  # fmt: skip
RENAME_MS = 30 * 86_400_000
LOOKS = str.maketrans({"0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b"})
KINDS: dict[str, str] = {
    "schedule": "Check-in and start of competitions you registered for",
    "results": "Final results, eliminations and cancellations",
    "matches": "Head-to-head matches",
    "rating": "Division changes",
    "season": "The end of a season",
    "integrity": "Reviews and appeals (always on)",
}
DEFAULT_PREFS: dict[str, Any] = {"notify": {k: True for k in KINDS}, "toasts": True, "assist": True}


def name_key(name: str) -> str:
    """Names that look alike share one key, so they can't both exist: Trader_1 and trader1,
    S0ba and soba."""
    return name.lower().replace("_", "").translate(LOOKS).replace("i", "l")


class People:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store

    # ------------------------------------------------------------------------------- profiles
    def row(self, user: str) -> sqlite3.Row:
        r = self.store.row("SELECT * FROM competition_profiles WHERE user_id = ?", (user,))
        if r is None:
            self.store.execute(
                "INSERT OR IGNORE INTO competition_profiles (user_id, handle, avatar, visibility, "
                "created_at) VALUES (?,?,?,?,?)",
                (user, f"t{secrets.token_hex(5)}", secrets.choice(AVATARS), "public",
                 self.svc.wall()),
            )  # fmt: skip
            r = self.store.row("SELECT * FROM competition_profiles WHERE user_id = ?", (user,))
            assert r is not None
        return r

    @staticmethod
    def _name(r: sqlite3.Row) -> str:
        return str(r["username"] or f"Trader {10_000 + int(r['handle'][1:], 16) % 90_000}")

    def public(self, user: str) -> dict[str, Any]:
        """What appears on a leaderboard."""
        r = self.row(user)
        return {"handle": r["handle"], "name": self._name(r), "avatar": r["avatar"]}

    def publics(self, users: list[str]) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for i in range(0, len(users), 500):
            part = users[i : i + 500]
            for r in self.store.rows(
                "SELECT * FROM competition_profiles WHERE user_id IN "
                f"({','.join('?' * len(part))})",
                tuple(part),
            ):
                out[r["user_id"]] = {
                    "handle": r["handle"],
                    "name": self._name(r),
                    "avatar": r["avatar"],
                }
        return out | {u: self.public(u) for u in users if u not in out}

    def by_handle(self, handle: str) -> str:
        r = self.store.row("SELECT user_id FROM competition_profiles WHERE handle = ?", (handle,))
        if r is None:
            raise not_found("trader")
        return str(r["user_id"])

    def prefs(self, user: str) -> dict[str, Any]:
        saved = json.loads(self.row(user)["prefs"])
        out: dict[str, Any] = (
            DEFAULT_PREFS | saved | {"notify": DEFAULT_PREFS["notify"] | saved.get("notify", {})}
        )
        return out

    def mine(self, user: str) -> dict[str, Any]:
        r = self.row(user)
        free = r["renamed_at"] is None or self.svc.wall() - r["renamed_at"] >= RENAME_MS
        return self.public(user) | {
            "username": r["username"],
            "visibility": r["visibility"],
            "prefs": self.prefs(user),
            "avatars": list(AVATARS),
            "notification_kinds": KINDS,
            "can_rename": free,
            "rename_at": None if free else r["renamed_at"] + RENAME_MS,
        }

    def update(self, user: str, change: dict[str, Any]) -> dict[str, Any]:
        r = self.row(user)
        with self.store.tx():
            if (name := change.get("username")) is not None and name != r["username"]:
                self._rename(user, r, name)
            if (av := change.get("avatar")) is not None:
                if av not in AVATARS:
                    raise invalid("unknown_avatar", "Pick one of the offered pictures")
                self.store.execute(
                    "UPDATE competition_profiles SET avatar = ? WHERE user_id = ?", (av, user)
                )
            if (vis := change.get("visibility")) is not None:
                if vis not in ("public", "limited"):
                    raise invalid("unknown_visibility", "Visibility is public or limited")
                self.store.execute(
                    "UPDATE competition_profiles SET visibility = ? WHERE user_id = ?", (vis, user)
                )
            if (prefs := change.get("prefs")) is not None:
                cur = self.prefs(user)
                notify = {k: bool(v) for k, v in prefs.get("notify", {}).items() if k in KINDS} | {
                    "integrity": True
                }
                new = {
                    "notify": cur["notify"] | notify,
                    "toasts": bool(prefs.get("toasts", cur["toasts"])),
                    "assist": bool(prefs.get("assist", cur["assist"])),
                }
                self.store.execute(
                    "UPDATE competition_profiles SET prefs = ? WHERE user_id = ?",
                    (dumps(new), user),
                )
        self.svc.boards.changed()
        return self.mine(user)

    def _rename(self, user: str, r: sqlite3.Row, name: str) -> None:
        now = self.svc.wall()
        if r["renamed_at"] is not None and now - r["renamed_at"] < RENAME_MS:
            raise conflict("renamed_recently", "You can change your name once every 30 days")
        if unicodedata.normalize("NFKC", name) != name or not NAME.match(name):
            raise invalid(
                "invalid_name",
                "Use 3 to 20 letters, digits or underscores, starting with a letter",
            )
        key = name_key(name)
        if key in {name_key(x) for x in RESERVED} or key.startswith(
            tuple(name_key(x) for x in PREFIXES)
        ):
            raise invalid("reserved_name", "That name is reserved")
        taken = self.store.row(
            "SELECT 1 FROM competition_profiles WHERE username_key = ? AND user_id != ?",
            (key, user),
        )
        if taken is not None:
            raise conflict("name_taken", "That name, or one that looks the same, is taken")
        self.store.execute(
            "UPDATE competition_profiles SET username = ?, username_key = ?, renamed_at = ? "
            "WHERE user_id = ?",
            (name, key, now, user),
        )

    def clear_name(self, user: str) -> None:
        """An upheld impersonation report: back to the neutral name."""
        self.store.execute(
            "UPDATE competition_profiles SET username = NULL, username_key = NULL WHERE "
            "user_id = ?",
            (user,),
        )
        self.svc.boards.changed()

    # -------------------------------------------------------------------------- notifications
    def notify(self, user: str, key: str, kind: str, data: dict[str, Any]) -> bool:
        """At most one per fact (``key``), however often the fact is reported."""
        if not self.prefs(user)["notify"].get(kind, True):
            return False
        now = self.svc.wall()
        cur = self.store.execute(
            "INSERT OR IGNORE INTO competition_notifications (user_id, key, kind, data, "
            "created_at) VALUES (?,?,?,?,?)",
            (user, key, kind, dumps(data), now),
        )
        if cur.rowcount == 0:
            return False
        note = {"id": cur.lastrowid, "kind": kind, "data": data, "at": now, "read": False}
        self.svc.push_user(user, "notification", note)
        return True

    def notifications(self, user: str, limit: int = 50) -> dict[str, Any]:
        rows = self.store.rows(
            "SELECT * FROM competition_notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user, limit),
        )
        unread = self.store.row(
            "SELECT COUNT(*) AS n FROM competition_notifications WHERE user_id = ? AND "
            "read_at IS NULL",
            (user,),
        )
        return {
            "unread": int(unread["n"]) if unread else 0,
            "items": [
                {
                    "id": r["id"],
                    "kind": r["kind"],
                    "data": json.loads(r["data"]),
                    "at": r["created_at"],
                    "read": r["read_at"] is not None,
                }
                for r in rows
            ],
        }

    def read_all(self, user: str) -> dict[str, Any]:
        self.store.execute(
            "UPDATE competition_notifications SET read_at = ? WHERE user_id = ? AND "
            "read_at IS NULL",
            (self.svc.wall(), user),
        )
        return self.notifications(user)
