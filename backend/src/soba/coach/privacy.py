"""Your permissions, preferences and what the coach remembers about you.

Consent is per kind of record and off until you turn it on. It is read again for every tool call,
so turning something off works immediately, also in a conversation that is already open. Sending a
record yourself (an attachment) allows that one record in that conversation.
"""

from __future__ import annotations

import json
import secrets
from collections.abc import Callable
from typing import Any

from soba.broker.store import Store
from soba.journal import text as tx

# scope -> (title, what it lets the coach read)
SCOPES: dict[str, tuple[str, str]] = {
    "chart": ("Charts", "The simulated candles, indicators and drawings of the chart you look at."),
    "accounts": ("Virtual accounts", "Balance, equity, margin, open positions and orders."),
    "trades": (
        "Completed trades",
        "Your closed trades, their orders and your figures.",
    ),
    "journal": ("Trading journal", "Plans, reviews, notes and playbook setups you wrote."),
    "private_notes": (
        "Emotions and private reflections",
        "Feelings you recorded and your emotional reflections. Separate from the journal, because "
        "it is more personal. The coach works without it.",
    ),
    "learning": ("Academy progress", "Finished lessons, answers and skill estimates."),
    "challenges": ("Challenges", "Your attempts and their reports."),
    "competitions": ("Competitions", "Your own finished results."),
    "community": (
        "Community",
        "Public posts and their comments. Never groups, followers-only posts or messages.",
    ),
    "memory": ("Coaching memory", "The list of things you let the coach remember."),
}
NOTICE_VERSION = 2  # raise it when what is sent, or to whom, changes: everybody is asked again

EXPERIENCE = ("new", "some", "regular")
DEPTH = ("beginner", "intermediate", "advanced")
STYLES = ("explain", "socratic")
ONBOARDING: dict[str, Any] = {
    "experience": lambda v, w: tx.choice(v, w, EXPERIENCE),
    "familiarity": lambda v, w: tx.choice(v, w, ("none", "basics", "comfortable")),
    "instruments": lambda v, w: tx.lines(v, w, 12, 20),
    "styles": lambda v, w: tx.lines(v, w, 6, 40),
    "objectives": lambda v, w: tx.lines(v, w, 5, 200),
    "difficult": lambda v, w: tx.lines(v, w, 8, 80),
    "practice_minutes": lambda v, w: tx.rating(v, w, 5, 600),
}


def _bool(v: Any, what: str) -> bool:
    if not isinstance(v, bool):
        raise tx.invalid(f"{what} must be true or false")
    return v


PREFS: dict[str, tuple[Any, Any]] = {
    "depth": ("beginner", lambda v, w: tx.choice(v, w, DEPTH) or "beginner"),
    "style": ("explain", lambda v, w: tx.choice(v, w, STYLES) or "explain"),
    "memory_on": (True, _bool),
    "suggestions": (True, _bool),
    "retention_days": (0, lambda v, w: _retention(v)),  # 0 = until you delete them
    "session_reviews": (True, _bool),  # a note when a finished session can be reviewed
    "weekly_reviews": (False, _bool),
    "plan_reminders": (True, _bool),
    "learning_notes": (False, _bool),
    "announce": ("sentences", lambda v, w: tx.choice(v, w, ("sentences", "end")) or "sentences"),
    "larger_text": (False, _bool),
}
CATEGORIES = {
    "goal": "Learning goal",
    "preference": "How you like to learn",
    "difficulty": "Something you find difficult",
    "strategy": "How you trade",
    "progress": "Progress you made",
}
MAX_MEMORY = 60


def _retention(v: Any) -> int:
    if isinstance(v, bool) or v not in (0, 30, 90, 365):
        raise tx.invalid("retention must be 0, 30, 90 or 365 days")
    return int(v)


class Privacy:
    def __init__(self, store: Store, wall: Callable[[], int], audit: Callable[..., None]) -> None:
        self.store = store
        self.wall = wall
        self.audit = audit

    # ----------------------------------------------------------------------------- preferences
    def _raw(self, user: str) -> dict[str, Any]:
        r = self.store.row("SELECT data FROM coach_prefs WHERE user_id = ?", (user,))
        out: dict[str, Any] = json.loads(r["data"]) if r else {}
        return out

    def _save(self, user: str, data: dict[str, Any]) -> None:
        self.store.execute(
            "INSERT INTO coach_prefs VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET "
            "data = excluded.data, updated_at = excluded.updated_at",
            (user, json.dumps(data), self.wall()),
        )

    def prefs(self, user: str) -> dict[str, Any]:
        raw = self._raw(user)
        return {k: raw.get("prefs", {}).get(k, d) for k, (d, _) in PREFS.items()} | {
            "onboarding": raw.get("onboarding"),  # None = never answered, {} = skipped
            "notice": raw.get("notice") == NOTICE_VERSION,
        }

    def update_prefs(self, user: str, changes: dict[str, Any]) -> dict[str, Any]:
        unknown = set(changes) - set(PREFS)
        if unknown:
            raise tx.invalid(f"Unknown setting: {', '.join(sorted(unknown))}")
        clean = {k: PREFS[k][1](v, k.replace("_", " ")) for k, v in changes.items()}
        with self.store.tx():
            raw = self._raw(user)
            self._save(user, raw | {"prefs": raw.get("prefs", {}) | clean})
        return self.prefs(user)

    def onboard(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        """``{}`` = skipped. Nothing here asks about real money."""
        data = tx.shape(body, ONBOARDING, "Your answers")
        with self.store.tx():
            self._save(user, self._raw(user) | {"onboarding": data})
        return self.prefs(user)

    def accept_notice(self, user: str) -> dict[str, Any]:
        """You have read who receives what you send."""
        with self.store.tx():
            self._save(user, self._raw(user) | {"notice": NOTICE_VERSION})
            self.audit(user, None, "notice", {"version": NOTICE_VERSION})
        return self.prefs(user)

    # --------------------------------------------------------------------------------- consent
    def consents(self, user: str) -> dict[str, bool]:
        rows = self.store.rows("SELECT * FROM coach_consents WHERE user_id = ?", (user,))
        got = {r["scope"]: bool(r["granted"]) for r in rows}
        return {k: got.get(k, False) for k in SCOPES}

    def set_consents(self, user: str, changes: dict[str, Any]) -> dict[str, bool]:
        unknown = set(changes) - set(SCOPES)
        if unknown:
            raise tx.invalid(f"Unknown permission: {', '.join(sorted(unknown))}")
        now = self.wall()
        with self.store.tx():
            for k, v in changes.items():
                self.store.execute(
                    "INSERT INTO coach_consents VALUES (?, ?, ?, ?) ON CONFLICT(user_id, scope) "
                    "DO UPDATE SET granted = excluded.granted, updated_at = excluded.updated_at",
                    (user, k, int(_bool(v, k)), now),
                )
            self.audit(user, None, "consent", {k: bool(v) for k, v in changes.items()})
        return self.consents(user)

    # ---------------------------------------------------------------------------------- memory
    @staticmethod
    def _memory(r: Any) -> dict[str, Any]:
        return {
            "id": r["id"],
            "category": r["category"],
            "category_title": CATEGORIES.get(r["category"], r["category"]),
            "content": r["content"],
            "source": r["source"],
            "basis": r["basis"],
            "confirmed": bool(r["confirmed"]),
            "archived": bool(r["archived"]),
            "refs": json.loads(r["refs"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }

    def memories(self, user: str, archived: bool = True) -> list[dict[str, Any]]:
        where = "" if archived else " AND archived = 0"
        return [
            self._memory(r)
            for r in self.store.rows(
                f"SELECT * FROM coach_memory WHERE user_id = ?{where} ORDER BY created_at DESC",
                (user,),
            )
        ]

    def usable_memories(self, user: str) -> list[dict[str, Any]]:
        """What the coach may use now: memory on, permission given, not archived."""
        if not self.prefs(user)["memory_on"] or not self.consents(user)["memory"]:
            return []
        return self.memories(user, archived=False)

    def add_memory(
        self,
        user: str,
        category: str,
        content: str,
        source: str = "user",
        basis: str = "stated",
        refs: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        cat = tx.choice(category, "category", tuple(CATEGORIES))
        text = tx.line(content, "The note", 300, True)
        if cat is None:
            raise tx.invalid("Pick a category")
        now, mid = self.wall(), f"mem_{secrets.token_hex(8)}"
        with self.store.tx():
            n = self.store.row("SELECT COUNT(*) AS n FROM coach_memory WHERE user_id = ?", (user,))
            if n and n["n"] >= MAX_MEMORY:
                raise tx.invalid(f"The coach can remember {MAX_MEMORY} things. Delete some first.")
            self.store.execute(
                "INSERT INTO coach_memory VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)",
                (mid, user, cat, text, source, basis, json.dumps(refs or []), now, now),
            )
            self.audit(user, None, "memory", {"action": "created", "id": mid})
        return self.memory(user, mid)

    def memory(self, user: str, mid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM coach_memory WHERE id = ? AND user_id = ?", (mid, user))
        if r is None:
            raise tx.not_found("memory")
        return self._memory(r)

    def update_memory(self, user: str, mid: str, body: dict[str, Any]) -> dict[str, Any]:
        cur = self.memory(user, mid)
        unknown = set(body) - {"content", "category", "archived"}
        if unknown:
            raise tx.invalid(f"Unknown field: {', '.join(sorted(unknown))}")
        content = tx.line(body.get("content", cur["content"]), "The note", 300, True)
        cat = tx.choice(body.get("category", cur["category"]), "category", tuple(CATEGORIES))
        archived = _bool(body.get("archived", cur["archived"]), "archived")
        changed = content != cur["content"]
        with self.store.tx():
            self.store.execute(
                "UPDATE coach_memory SET content = ?, category = ?, archived = ?, basis = ?, "
                "updated_at = ? WHERE id = ?",
                # A correction is your own statement now, whatever it was based on before.
                (content, cat, int(archived), "stated" if changed else cur["basis"], self.wall(),
                 mid),
            )  # fmt: skip
            self.audit(user, None, "memory", {"action": "updated", "id": mid})
        return self.memory(user, mid)

    def delete_memory(self, user: str, mid: str | None = None) -> int:
        """One memory, or all of them. Really deleted, not hidden."""
        with self.store.tx():
            if mid is not None:
                self.memory(user, mid)
                self.store.execute("DELETE FROM coach_memory WHERE id = ?", (mid,))
                n = 1
            else:
                n = len(self.memories(user))
                self.store.execute("DELETE FROM coach_memory WHERE user_id = ?", (user,))
            self.audit(user, None, "memory", {"action": "deleted", "id": mid, "count": n})
        return n
