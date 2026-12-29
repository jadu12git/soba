"""Speed limits, duplicates and retries.

Limits are counted in the database, so a restart doesn't reset them. They only slow somebody down:
no program suspends or hides a person because of a number.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from soba.community import catalog as cat
from soba.community import safety
from soba.community.errors import conflict, invalid, too_many

if TYPE_CHECKING:
    from collections.abc import Iterable

    from soba.community.access import Viewer
    from soba.community.service import Community


class Guard:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def is_new(self, user: str) -> bool:
        at = self.db.one("SELECT joined_at FROM profiles WHERE user_id = ?", user)
        return at is None or self.svc.wall() - int(at) < cat.NEW_MS

    def rate(self, user: str, kind: str) -> None:
        now = self.svc.wall()
        rules = cat.RATES[kind]["new" if self.is_new(user) else "normal"]
        for count, window in rules:
            n = self.db.one(
                "SELECT COUNT(*) FROM actions WHERE user_id = ? AND kind = ? AND created_at > ?",
                user, kind, now - window,
            )  # fmt: skip
            if n >= count * self.svc.rate_factor:
                span = (
                    "minute" if window == cat.MINUTE
                    else f"{window // cat.MINUTE} minutes" if window < cat.HOUR
                    else "hour" if window == cat.HOUR
                    else "day"
                )  # fmt: skip
                raise too_many(f"That is a lot at once. The limit is {count} per {span}.")
        self.db.run("INSERT INTO actions VALUES (?,?,?)", user, kind, now)

    def text(
        self, w: Viewer, texts: Iterable[str], symbol: str | None = None, links: int | None = None
    ) -> safety.Verdict:
        """Fair play first, then the safety rules. The verdict says if a moderator must look."""
        whole = "\n".join(t for t in texts if t)
        self.svc.integrity.check_text(w.limits, [safety.fold(whole)], symbol)
        allowed = cat.LIMITS["links_new" if self.is_new(w.user) else "links"]
        return safety.check(whole, allowed if links is None else min(links, allowed))

    def duplicate(self, user: str, table: str, digest: str, window: int = cat.DAY) -> None:
        if not digest:
            return
        n = self.db.one(
            f"SELECT COUNT(*) FROM {table} WHERE author_id = ? AND text_hash = ? AND "
            "created_at > ?",
            user, digest, self.svc.wall() - window,
        )  # fmt: skip
        if n:
            raise conflict("duplicate", "You already wrote exactly this today")

    # --------------------------------------------------------------------------------- retries
    def done(self, user: str, key: str | None, what: str) -> str | None:
        """The result of an earlier request with the same ``Idempotency-Key``."""
        if key is None:
            return None
        if not key or len(key) > 80:
            raise invalid("bad_key", "The Idempotency-Key is not valid")
        r = self.db.row("SELECT * FROM idempotency WHERE user_id = ? AND key = ?", user, key)
        if r is None:
            return None
        if r["what"] != what:
            raise conflict("key_reused", "This Idempotency-Key was used for something else")
        ref: str = r["ref"]
        return ref

    def remember(self, user: str, key: str | None, what: str, ref: str) -> None:
        if key is not None:
            self.db.run(
                "INSERT INTO idempotency VALUES (?,?,?,?,?)", user, key, what, ref, self.svc.wall()
            )
