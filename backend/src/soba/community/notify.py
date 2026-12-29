"""Notifications of the community. In the page only: no push and no e-mail.

Things about the same subject become one unread line ("Ana and 3 others commented"). They tell what
happened to your posts, groups and messages. There is no notification that asks anybody to come
back, to trade more or to win something back.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import VISIBLE, Viewer
from soba.community.db import dumps
from soba.competitions.people import name_key

if TYPE_CHECKING:
    from soba.community.service import Community

# A line about a post counts only while the reader may still see the post.
SEEN = (
    "(n.kind = 'moderation' OR n.target_kind IS NULL OR n.target_kind != 'post' OR EXISTS (SELECT "
    f"1 FROM posts p WHERE p.id = n.target_id AND {VISIBLE}))"
)


class Notes:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def prefs(self, user: str) -> dict[str, bool]:
        raw = self.db.one("SELECT notify FROM profiles WHERE user_id = ?", user)
        return {k: True for k in cat.NOTIFY} | (json.loads(raw) if raw else {})

    def set_prefs(self, user: str, change: dict[str, bool]) -> dict[str, bool]:
        self.svc.access.writer(user)
        new = self.prefs(user) | {k: bool(v) for k, v in change.items() if k in cat.NOTIFY}
        new["moderation"] = True
        self.db.run("UPDATE profiles SET notify = ? WHERE user_id = ?", dumps(new), user)
        return new

    def _wanted(self, user: str, kind: str, actor: str, target: tuple[str, str] | None) -> bool:
        if kind == "moderation":
            return True
        if user == actor or self.svc.people.row(user) is None:
            return False
        if not self.prefs(user).get(kind, True):
            return False
        if actor and self.svc.access.blocked(user, actor):
            return False
        refs = [("user", actor)]
        if target is not None and target[0] in ("post", "group"):
            refs.append(target)
            if target[0] == "post":
                gid = self.db.one("SELECT group_id FROM posts WHERE id = ?", target[1])
                if gid:
                    refs.append(("group", gid))
        return not any(
            self.db.row(
                "SELECT 1 FROM mutes WHERE user_id = ? AND kind = ? AND ref = ?", user, k, ref
            )
            for k, ref in refs
        )

    def add(
        self, user: str, kind: str, topic: str, actor: str, data: dict[str, Any],
        target: tuple[str, str] | None = None,
    ) -> None:  # fmt: skip
        if user == "official" or not self._wanted(user, kind, actor, target):
            return
        now = self.svc.wall()
        old = self.db.row(
            "SELECT * FROM notifications WHERE user_id = ? AND kind = ? AND topic = ? AND read_at "
            "IS NULL", user, kind, topic,
        )  # fmt: skip
        people = [actor] if actor and kind != "moderation" else []
        if old is not None:
            people += [a for a in json.loads(old["actors"]) if a not in people]
            self.db.run(
                "UPDATE notifications SET actors = ?, data = ?, updated_at = ? WHERE id = ?",
                dumps(people[:50]), dumps(data), now, old["id"],
            )  # fmt: skip
        else:
            self.db.run(
                "INSERT INTO notifications (user_id, kind, topic, actors, data, target_kind, "
                "target_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                user, kind, topic, dumps(people), dumps(data), target and target[0],
                target and target[1], now, now,
            )  # fmt: skip
        self.svc.to_user(user, {"type": "notification", "kind": kind})

    def forget(self, kind: str, ref: str) -> None:
        self.db.run(
            "DELETE FROM notifications WHERE target_kind = ? AND target_id = ? AND kind != "
            "'moderation'", kind, ref,
        )  # fmt: skip

    def mentioned(self, w: Viewer, names: list[str]) -> list[str]:
        """The people behind @names who accept mentions from this writer."""
        out = []
        for n in names:
            r = self.svc.store.row(
                "SELECT user_id FROM competition_profiles WHERE username_key = ?", (name_key(n),)
            )
            if r is None or r["user_id"] == w.user:
                continue
            u = r["user_id"]
            if self.svc.people.row(u) is None or self.svc.access.blocked(u, w.user):
                continue
            who = self.svc.people.privacy_of(u)["mentions"]
            if who == "nobody" or (who == "following" and not self.svc.access.follows(u, w.user)):
                continue
            out.append(u)
        return out

    def unread(self, w: Viewer) -> int:
        n: int = self.db.one(
            f"SELECT COUNT(*) FROM notifications n WHERE n.user_id = :v AND n.read_at IS NULL AND "
            f"{SEEN}", **w.args,
        )  # fmt: skip
        return n

    def page(self, w: Viewer, offset: int = 0) -> dict[str, Any]:
        rows = self.db.rows(
            f"SELECT n.* FROM notifications n WHERE n.user_id = :v AND {SEEN} ORDER BY "
            "n.updated_at DESC, n.id DESC LIMIT 31 OFFSET :o", o=max(0, offset), **w.args,
        )  # fmt: skip
        actors = {r["id"]: json.loads(r["actors"]) for r in rows}
        cards = self.svc.people.cards({a for x in actors.values() for a in x[:3]})
        return {
            "unread": self.unread(w),
            "items": [
                {
                    "id": r["id"], "kind": r["kind"], "data": json.loads(r["data"]),
                    "people": [cards[a] for a in actors[r["id"]][:3]],
                    "count": len(actors[r["id"]]),
                    "target": r["target_kind"] and {"kind": r["target_kind"],
                                                    "id": r["target_id"]},
                    "at": r["updated_at"], "read": r["read_at"] is not None,
                }
                for r in rows[:30]
            ],
            "next": offset + 30 if len(rows) > 30 else None,
        }  # fmt: skip

    def read(self, user: str, ids: list[int] | None) -> None:
        now = self.svc.wall()
        if ids is None:
            self.db.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS "
                        "NULL", now, user)  # fmt: skip
        else:
            self.db.run(
                "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id "
                "IN (SELECT value FROM json_each(?))", now, user, dumps(ids),
            )  # fmt: skip
        self.svc.to_user(user, {"type": "notification", "kind": "read"})
