"""Shared practice rooms: several people watch the same shared market and compare how they read it.

A room is a name for a market that everybody can already open (the shared markets), plus drawings
and written answers. It has no market engine, no account and no order of its own: each person keeps
trading on their own practice account, and nothing here touches the broker. Answers stay hidden
until you have written yours or the host shows all of them, so people think for themselves first.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import VISIBLE, Viewer, role_can
from soba.community.db import Row, dumps, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx
from soba.market.candles import Timeframe

if TYPE_CHECKING:
    from soba.community.service import Community

VIEWS = {
    "up": "Rising structure",
    "down": "Falling structure",
    "sideways": "Sideways",
    "unclear": "Unclear, I would wait",
}


class Rooms:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def create(self, user: str, b: dict[str, Any], key: str | None = None) -> dict[str, Any]:
        self.svc.access.writer(user)
        if (ref := self.svc.guard.done(user, key, "room")) is not None:
            return self.view(user, ref)
        w = self.svc.access.viewer(user)
        self.svc.integrity.check_room(w.limits)
        gid = b.get("group_id") or None
        if gid is not None:
            self.svc.access.need(user, gid, "event")
        if b["market"] not in self.svc.public_markets:
            raise forbidden("not_shared", "A room needs one of the shared practice markets")
        rt = self.svc.registry.get(b["market"])
        if rt is None or b["symbol"] not in rt.specs:
            raise not_found("market")
        if b["tf"] not in {x.code for x in Timeframe}:
            raise invalid("unknown_timeframe", "Unknown timeframe")
        title = tx.line(b.get("title"), "Title", cat.LIMITS["title"], True)
        question = tx.text(b.get("question"), "Task", 1000)
        if self.svc.guard.text(w, [title, question], b["symbol"], links=0).hold is not None:
            raise invalid("not_allowed", "Rooms can't offer signals, services or profits")
        self.svc.guard.rate(user, "event")
        pid, now = new_id("post"), self.svc.wall()
        with self.db.tx():
            self.db.run(
                "INSERT INTO posts (id, author_id, type, title, body, data, audience, group_id, "
                "status, symbol, tf, created_at) VALUES (?,?,'room',?,?,'{}',?,?,'published',?,?,"
                "?)",
                pid, user, title, question, "group" if gid else "public", gid, b["symbol"],
                b["tf"], now,
            )  # fmt: skip
            self.db.run(
                "INSERT INTO rooms VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL,?)",
                pid, user, b["market"], rt.instance, b["symbol"], b["tf"], question, now,
            )  # fmt: skip
            self.svc.guard.remember(user, key, "room", pid)
            if gid is not None:
                self.svc.groups.log(gid, user, "room", pid, title=title)
            if b.get("event_id"):
                self.db.run(
                    "UPDATE events SET room_id = ? WHERE id = ? AND group_id IS ? AND "
                    "organizer_id = ?", pid, b["event_id"], gid, user,
                )  # fmt: skip
        self.svc.changed(pid)
        return self.view(user, pid)

    def _open(self, user: str, rid: str, write: bool = False) -> tuple[Viewer, Row, Row]:
        w = self.svc.access.viewer(user)
        self.svc.integrity.check_room(w.limits)
        p = self.svc.access.post(w, rid)
        r = self.db.row("SELECT * FROM rooms WHERE id = ?", rid)
        if r is None:
            raise not_found("room")
        if write:
            self.svc.access.writer(user)
            if p["group_id"] is not None:
                self.svc.access.need(user, p["group_id"], "post")
            if r["closed_at"] is not None or not self._alive(r):
                raise conflict("closed", "This room is closed")
        return w, p, r

    def _alive(self, r: Row) -> bool:
        """Shared markets start anew with the server. An old room then has no market any more."""
        rt = self.svc.registry.get(r["market_id"])
        return rt is not None and rt.instance == r["instance"]

    def _host(self, user: str, p: Row, r: Row) -> bool:
        return r["host_id"] == user or (
            p["group_id"] is not None
            and role_can(self.svc.access.role(p["group_id"], user), "moderate")
        )

    def _sim(self, r: Row) -> int:
        rt = self.svc.registry.get(r["market_id"])
        return rt.sim_now_ms if rt is not None else 0

    def view(self, user: str, rid: str, enter: bool = False) -> dict[str, Any]:
        _w, p, r = self._open(user, rid)
        now = self.svc.wall()
        if enter and self.svc.people.row(user) is not None and r["closed_at"] is None:
            self.db.run(
                "INSERT INTO room_people VALUES (?,?,?) ON CONFLICT DO UPDATE SET seen_at = "
                "excluded.seen_at", rid, user, now,
            )  # fmt: skip
        host = self._host(user, p, r)
        answers = self.db.rows(
            "SELECT * FROM room_answers WHERE room_id = ? ORDER BY created_at", rid
        )
        mine = next((a for a in answers if a["user_id"] == user), None)
        shown = [a for a in answers if mine is not None or r["revealed_at"] is not None]
        notes = self.db.rows(
            "SELECT * FROM room_notes n WHERE n.room_id = :r AND n.removed_by IS NULL AND NOT "
            "EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = :v AND b.other_id = n.author_id) OR "
            "(b.user_id = n.author_id AND b.other_id = :v)) ORDER BY n.created_at",
            r=rid, v=user,
        )  # fmt: skip
        here = self.db.rows(
            "SELECT user_id FROM room_people WHERE room_id = ? AND seen_at > ? ORDER BY seen_at "
            "DESC LIMIT 50", rid, now - 2 * cat.MINUTE,
        )  # fmt: skip
        blocked = {x["other_id"] for x in self.db.rows(
            "SELECT other_id FROM blocks WHERE user_id = ? UNION SELECT user_id FROM blocks WHERE "
            "other_id = ?", user, user)}  # fmt: skip
        cards = self.svc.people.cards(
            [r["host_id"], *(a["user_id"] for a in shown), *(n["author_id"] for n in notes),
             *(h["user_id"] for h in here)]
        )  # fmt: skip
        return {
            "id": rid,
            "title": p["title"],
            "question": r["question"],
            "host": cards[r["host_id"]],
            "group": p["group_id"],
            "market": r["market_id"],
            "market_name": self.svc.market_label(r["market_id"]),
            "symbol": r["symbol"],
            "tf": r["tf"],
            "created_at": r["created_at"],
            "open": r["closed_at"] is None and self._alive(r),
            "revealed_at": r["revealed_at"],
            "revealed_sim": r["revealed_sim"],
            "can_manage": host,
            "here": [cards[h["user_id"]] for h in here if h["user_id"] not in blocked],
            "answered": len(answers),
            "my_answer": self._answer(mine, cards) if mine else None,
            "answers": [self._answer(a, cards) for a in shown if a["user_id"] not in blocked],
            "notes": [
                {
                    "id": n["id"], "author": cards[n["author_id"]], "label": n["label"],
                    "drawing": json.loads(n["drawing"]), "sim_t": n["sim_t"],
                    "at": n["created_at"], "mine": n["author_id"] == user,
                    "can_remove": n["author_id"] == user or host,
                }
                for n in notes
            ],
            "views": VIEWS,
            "note": "Everybody watches the same simulated market and keeps their own practice "
            "account. Nobody sees your orders, positions or balance.",
        }  # fmt: skip

    def _answer(self, a: Row, cards: dict[str, Any]) -> dict[str, Any]:
        return {
            "author": cards.get(a["user_id"]) or self.svc.people.card(a["user_id"]),
            "view": a["view"], "reasoning": a["reasoning"], "invalidation": a["invalidation"],
            "sim_t": a["sim_t"], "at": a["created_at"],
        }  # fmt: skip

    def open_rooms(self, w: Viewer, group: str | None = None) -> list[dict[str, Any]]:
        rows = self.db.rows(
            "SELECT p.*, r.market_id, r.instance FROM rooms r JOIN posts p ON p.id = r.id WHERE "
            f"r.closed_at IS NULL AND {VISIBLE} AND (:g IS NULL OR p.group_id = :g) ORDER BY "
            "p.created_at DESC LIMIT 20", g=group, **w.args,
        )  # fmt: skip
        rows = [r for r in rows if self._alive(r)]
        cards = self.svc.people.cards(r["author_id"] for r in rows)
        return [
            {"id": r["id"], "title": r["title"], "symbol": r["symbol"], "tf": r["tf"],
             "market": r["market_id"], "host": cards[r["author_id"]], "group": r["group_id"],
             "here": self.db.one("SELECT COUNT(*) FROM room_people WHERE room_id = ? AND seen_at > "
                                 "?", r["id"], self.svc.wall() - 2 * cat.MINUTE)}
            for r in rows
        ]  # fmt: skip

    def add_note(self, user: str, rid: str, label: str, drawing: dict[str, Any]) -> dict[str, Any]:
        w, _, r = self._open(user, rid, write=True)
        label = tx.line(label, "What it shows", 200, True)
        clean = self.svc.shares.drawings([drawing])[0]
        if self.svc.guard.text(w, [label, dumps(clean)], links=0).hold is not None:
            raise invalid("not_allowed", "Annotations can't contain offers or promises")
        n = self.db.one("SELECT COUNT(*) FROM room_notes WHERE room_id = ? AND author_id = ? AND "
                        "removed_by IS NULL", rid, user)  # fmt: skip
        if n >= cat.LIMITS["room_notes"]:
            raise invalid("too_many", "You shared 40 drawings here. Remove one first.")
        self.svc.guard.rate(user, "note")
        nid = new_id("note")
        self.db.run(
            "INSERT INTO room_notes VALUES (?,?,?,?,?,?,NULL,?)",
            nid, rid, user, label, dumps(clean), self._sim(r), self.svc.wall(),
        )  # fmt: skip
        self.svc.changed(rid, {"note": nid})
        return self.view(user, rid)

    def remove_note(self, user: str, rid: str, nid: str) -> dict[str, Any]:
        """Your own, or any as the host or a moderator of the group."""
        _, p, r = self._open(user, rid)
        n = self.db.row(
            "SELECT * FROM room_notes WHERE id = ? AND room_id = ? AND removed_by IS NULL", nid, rid
        )
        if n is None:
            raise not_found("annotation")
        if n["author_id"] != user and not self._host(user, p, r):
            raise forbidden("not_permitted", "Only its author or the host can remove a drawing")
        self.db.run("UPDATE room_notes SET removed_by = ? WHERE id = ?", user, nid)
        if n["author_id"] != user and p["group_id"] is not None:
            self.svc.groups.log(p["group_id"], user, "note_removed", n["author_id"], room=rid)
        self.svc.changed(rid, {"note": nid})
        return self.view(user, rid)

    def answer(self, user: str, rid: str, b: dict[str, Any]) -> dict[str, Any]:
        """One answer per person, fixed once given: it is the record you compare with later."""
        w, _, r = self._open(user, rid, write=True)
        if b["view"] not in VIEWS:
            raise invalid("unknown_view", "Choose how you read the chart")
        why = tx.text(b.get("reasoning"), "Reasoning", 2000, True)
        wrong = tx.text(b.get("invalidation"), "What would prove it wrong", 1000)
        if self.svc.guard.text(w, [why, wrong], links=0).hold is not None:
            raise invalid("not_allowed", "Answers can't contain offers or promises of profit")
        if r["revealed_at"] is not None:
            raise conflict("revealed", "The answers are already open")
        got = self.db.run(
            "INSERT OR IGNORE INTO room_answers VALUES (?,?,?,?,?,?,?)",
            rid, user, b["view"], why, wrong, self._sim(r), self.svc.wall(),
        )  # fmt: skip
        if not got.rowcount:
            raise conflict("answered", "You already answered. It stays as it was for comparison.")
        self.svc.changed(rid, {"answer": True})
        return self.view(user, rid)

    def reveal(self, user: str, rid: str) -> dict[str, Any]:
        _, p, r = self._open(user, rid)
        if not self._host(user, p, r):
            raise forbidden("not_permitted", "Only the host can show all answers")
        self.db.run(
            "UPDATE rooms SET revealed_at = ?, revealed_sim = ? WHERE id = ? AND revealed_at IS "
            "NULL", self.svc.wall(), self._sim(r), rid,
        )  # fmt: skip
        self.svc.changed(rid, {"revealed": True})
        return self.view(user, rid)

    def close(self, user: str, rid: str) -> dict[str, Any]:
        _, p, r = self._open(user, rid)
        if not self._host(user, p, r):
            raise forbidden("not_permitted", "Only the host can close the room")
        self.db.run(
            "UPDATE rooms SET closed_at = ?, revealed_at = COALESCE(revealed_at, ?), revealed_sim "
            "= COALESCE(revealed_sim, ?) WHERE id = ? AND closed_at IS NULL",
            self.svc.wall(), self.svc.wall(), self._sim(r), rid,
        )  # fmt: skip
        self.svc.changed(rid, {"closed": True})
        return self.view(user, rid)
