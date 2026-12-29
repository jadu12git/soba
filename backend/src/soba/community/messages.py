"""Private messages between two people.

Not end-to-end encrypted, and the page says so: the server stores the text, and a moderator can
read a message that one of the two people reported. Text and links to community posts only; files
can't be sent. SOBA doesn't know anybody's age, so messages stay off until a person states that
they are 18 or older.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import Viewer
from soba.community.db import Row, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community

PAGE = 40


class Messages:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def _on(self, user: str) -> None:
        p = self.svc.access.writer(user)
        if p["adult_at"] is None:
            raise forbidden("messages_off", "Turn private messages on in your settings first")

    def _mine(self, user: str, cid: str) -> Row:
        r = self.db.row("SELECT * FROM conversations WHERE id = ? AND ? IN (a_id, b_id)", cid, user)
        if r is None:
            raise not_found("conversation")
        return r

    @staticmethod
    def _other(c: Row, user: str) -> str:
        other: str = c["b_id"] if c["a_id"] == user else c["a_id"]
        return other

    # --------------------------------------------------------------------------------- sending
    def _text(self, w: Viewer, raw: Any, links: int) -> str:
        body = tx.text(raw, "Message", cat.LIMITS["message"], True)
        if self.svc.guard.text(w, [body], links=links).hold is not None:
            raise invalid(
                "not_allowed",
                "This looks like an offer, a signal service or a promise of profit. Messages like "
                "that can't be sent on SOBA.",
            )
        return body

    def _post(self, w: Viewer, pid: str | None) -> str | None:
        if pid is not None:
            self.svc.access.post(w, pid)
        return pid

    def start(
        self, user: str, handle: str, b: dict[str, Any], key: str | None = None
    ) -> dict[str, Any]:
        """The first message to somebody. Unless they already follow the sender it is a request:
        one message without links, and nothing more until they accept."""
        self._on(user)
        w = self.svc.access.viewer(user)
        if (ref := self.svc.guard.done(user, key, "conversation")) is not None:
            return self.view(w, ref)
        other = self.svc.people.user_of(handle)
        if other in (user, "official"):
            raise invalid("not_possible", "You can't write to this account")
        if self.svc.access.blocked(user, other):
            raise not_found("person")
        a, z = sorted((user, other))
        c = self.db.row("SELECT * FROM conversations WHERE a_id = ? AND b_id = ?", a, z)
        if c is not None:
            return self.send(user, c["id"], b, key)
        row = self.svc.people.row(other)
        assert row is not None
        who = self.svc.people.privacy(row)["messages"]
        known = self.svc.access.follows(other, user)
        if row["adult_at"] is None or who == "nobody" or (who == "following" and not known):
            raise forbidden("not_accepting", "This person doesn't accept messages from you")
        body = self._text(w, b.get("body"), cat.LIMITS["links"] if known else 0)
        pid = self._post(w, b.get("post_id"))
        self.svc.guard.rate(user, "message")
        if not known:
            self.svc.guard.rate(user, "request")
        cid, now = new_id("cnv"), self.svc.wall()
        with self.db.tx():
            self.db.run(
                "INSERT INTO conversations VALUES (?,?,?,?,?,?,?)",
                cid, a, z, "open" if known else "requested", user, now, now,
            )  # fmt: skip
            for u in (a, z):
                self.db.run("INSERT INTO conversation_state VALUES (?,?,0,0)", cid, u)
            self._add(cid, user, body, pid)
            self.svc.guard.remember(user, key, "conversation", cid)
            self.svc.notes.add(
                other, "message", f"conversation:{cid}", user,
                {"what": "message" if known else "request"}, ("conversation", cid),
            )  # fmt: skip
        self._push(cid, user, other)
        return self.view(w, cid)

    def _add(self, cid: str, user: str, body: str, pid: str | None) -> str:
        mid, now = new_id("msg"), self.svc.wall()
        self.db.run(
            "INSERT INTO messages SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, 'sent', ? FROM "
            "messages WHERE conversation_id = ?", mid, cid, user, body, pid, now, cid,
        )  # fmt: skip
        self.db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", now, cid)
        self.db.run(
            "UPDATE conversation_state SET read_seq = (SELECT MAX(seq) FROM messages WHERE "
            "conversation_id = ?) WHERE conversation_id = ? AND user_id = ?", cid, cid, user,
        )  # fmt: skip
        return mid

    def _push(self, cid: str, *users: str) -> None:
        for u in users:
            self.svc.to_user(u, {"type": "message", "conversation": cid})

    def send(
        self, user: str, cid: str, b: dict[str, Any], key: str | None = None
    ) -> dict[str, Any]:
        self._on(user)
        w = self.svc.access.viewer(user)
        c = self._mine(user, cid)
        if self.svc.guard.done(user, key, "message") is not None:
            return self.view(w, cid)
        other = self._other(c, user)
        if self.svc.access.blocked(user, other):
            raise forbidden("closed", "You can't write in this conversation any more")
        if c["status"] != "open":
            if c["requester_id"] == user:
                raise forbidden("waiting", "Your request hasn't been accepted yet")
            raise conflict("accept_first", "Accept the request first")
        if self.svc.people.privacy_of(other)["messages"] == "nobody":
            raise forbidden("not_accepting", "This person doesn't accept messages now")
        body = self._text(w, b.get("body"), cat.LIMITS["links"])
        pid = self._post(w, b.get("post_id"))
        self.svc.guard.rate(user, "message")
        with self.db.tx():
            mid = self._add(cid, user, body, pid)
            self.svc.guard.remember(user, key, "message", mid)
            muted = self.db.one(
                "SELECT muted FROM conversation_state WHERE conversation_id = ? AND user_id = ?",
                cid, other,
            )  # fmt: skip
            if not muted:
                self.svc.notes.add(other, "message", f"conversation:{cid}", user,
                                   {"what": "message"}, ("conversation", cid))  # fmt: skip
        self._push(cid, user, other)
        return self.view(w, cid)

    def answer(self, user: str, cid: str, accept: bool) -> dict[str, Any]:
        self._on(user)
        c = self._mine(user, cid)
        if c["status"] == "open" or c["requester_id"] == user:
            raise conflict("not_a_request", "There is no request to answer")
        self.db.run("UPDATE conversations SET status = ? WHERE id = ?",
                    "open" if accept else "declined", cid)  # fmt: skip
        self._push(cid, user, *([c["requester_id"]] if accept else []))
        return self.view(self.svc.access.viewer(user), cid)

    def delete(self, user: str, mid: str) -> None:
        """Taking back an own message empties it for both people."""
        r = self.db.row("SELECT * FROM messages WHERE id = ? AND sender_id = ?", mid, user)
        if r is None:
            raise not_found("message")
        self.db.run(
            "UPDATE messages SET status = 'deleted', body = '', post_id = NULL WHERE id = ?", mid
        )
        c = self._mine(user, r["conversation_id"])
        self._push(c["id"], c["a_id"], c["b_id"])

    def mute(self, user: str, cid: str, on: bool) -> None:
        self._mine(user, cid)
        self.db.run(
            "UPDATE conversation_state SET muted = ? WHERE conversation_id = ? AND user_id = ?",
            int(on), cid, user,
        )  # fmt: skip

    def read(self, user: str, cid: str) -> None:
        self._mine(user, cid)
        self.db.run(
            "UPDATE conversation_state SET read_seq = COALESCE((SELECT MAX(seq) FROM messages "
            "WHERE conversation_id = ?), 0) WHERE conversation_id = ? AND user_id = ?",
            cid, cid, user,
        )  # fmt: skip
        self.db.run(
            "UPDATE notifications SET read_at = ? WHERE user_id = ? AND target_kind = "
            "'conversation' AND target_id = ? AND read_at IS NULL", self.svc.wall(), user, cid,
        )  # fmt: skip

    # --------------------------------------------------------------------------------- reading
    _LIST = (
        "SELECT c.*, s.muted, s.read_seq, (SELECT MAX(seq) FROM messages m WHERE "
        "m.conversation_id = c.id) AS last, (SELECT COUNT(*) FROM messages m WHERE "
        "m.conversation_id = c.id AND m.seq > s.read_seq AND m.sender_id != :v AND m.status = "
        "'sent') AS unread FROM conversations c JOIN conversation_state s ON s.conversation_id = "
        "c.id AND s.user_id = :v WHERE :v IN (c.a_id, c.b_id)"
    )

    def _state(self, c: Row, user: str) -> str:
        """A declined request looks like a waiting one to the person who sent it."""
        if self.svc.access.blocked(c["a_id"], c["b_id"]):
            return "closed"
        if c["status"] == "declined":
            return "waiting" if c["requester_id"] == user else "declined"
        if c["status"] == "requested":
            return "waiting" if c["requester_id"] == user else "request"
        return "open"

    def page(self, user: str, offset: int = 0) -> dict[str, Any]:
        rows = self.db.rows(
            f"{self._LIST} ORDER BY c.updated_at DESC LIMIT 31 OFFSET :o", v=user, o=max(0, offset)
        )
        cards = self.svc.people.cards(self._other(c, user) for c in rows)
        out = []
        for c in rows[:30]:
            m = self.db.row(
                "SELECT * FROM messages WHERE conversation_id = ? AND seq = ?", c["id"], c["last"]
            )
            state = self._state(c, user)
            if state == "declined":
                continue
            out.append({
                "id": c["id"], "person": cards[self._other(c, user)], "state": state,
                "muted": bool(c["muted"]), "unread": c["unread"], "at": c["updated_at"],
                "last": None if m is None else {
                    "mine": m["sender_id"] == user,
                    "text": m["body"][:120] if m["status"] == "sent" else "Message deleted"},
            })  # fmt: skip
        return {"items": out, "next": offset + 30 if len(rows) > 30 else None,
                "unread": self.unread(user)}  # fmt: skip

    def unread(self, user: str) -> int:
        n: int = self.db.one(
            f"SELECT COUNT(*) FROM ({self._LIST}) x WHERE x.unread > 0 AND NOT x.muted AND "
            "x.status != 'declined'", v=user,
        )  # fmt: skip
        return n

    def view(self, w: Viewer, cid: str, before: int | None = None) -> dict[str, Any]:
        c = self._mine(w.user, cid)
        other = self._other(c, w.user)
        rows = self.db.rows(
            "SELECT * FROM messages WHERE conversation_id = ? AND (? IS NULL OR seq < ?) ORDER BY "
            "seq DESC LIMIT ?", cid, before, before, PAGE + 1,
        )  # fmt: skip
        page = list(reversed(rows[:PAGE]))
        muted = self.db.one(
            "SELECT muted FROM conversation_state WHERE conversation_id = ? AND user_id = ?",
            cid, w.user,
        )  # fmt: skip
        items = []
        for m in page:
            post = None
            if m["post_id"]:  # each reader's own access decides
                seen = self.svc.access.sees(w, m["post_id"])
                title = self.db.one("SELECT title FROM posts WHERE id = ?", m["post_id"])
                post = {"id": m["post_id"], "title": title} if seen else {"id": None}
            items.append({
                "id": m["id"], "seq": m["seq"], "mine": m["sender_id"] == w.user,
                "body": m["body"] if m["status"] == "sent" else "", "status": m["status"],
                "post": post, "at": m["created_at"],
            })  # fmt: skip
        return {
            "id": cid, "person": self.svc.people.card(other), "state": self._state(c, w.user),
            "muted": bool(muted), "items": items,
            "before": page[0]["seq"] if len(rows) > PAGE else None,
        }  # fmt: skip
