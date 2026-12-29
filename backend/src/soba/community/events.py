"""Learning events of groups. Times are real calendar times, never simulated market times."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from soba.community import catalog as cat
from soba.community.access import GROUP_FOUND, MEMBER, Viewer, role_can
from soba.community.db import Row, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community

REMIND_MS = 30 * cat.MINUTE
SEEN = (
    f"(e.status != 'removed' AND (e.group_id IS NULL OR EXISTS (SELECT 1 FROM groups g WHERE g.id "
    f"= e.group_id AND {GROUP_FOUND} AND (g.visibility = 'public' OR {MEMBER.format(g='g.id')}))))"
)


class Events:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def _row(self, w: Viewer, eid: str) -> Row:
        r = self.db.row(f"SELECT e.* FROM events e WHERE e.id = :id AND {SEEN}", id=eid, v=w.user)
        if r is None:
            raise not_found("event")
        return r

    def create(self, user: str, b: dict[str, Any], key: str | None = None) -> dict[str, Any]:
        self.svc.access.writer(user)
        w = self.svc.access.viewer(user)
        if (ref := self.svc.guard.done(user, key, "event")) is not None:
            return self.view(w, ref)
        gid = b.get("group_id")
        if gid is not None:
            self.svc.access.need(user, gid, "event")
        elif not self.svc.mod.is_moderator(user):
            raise invalid("group_needed", "Events belong to a study group")
        if b["kind"] not in cat.EVENT_KINDS:
            raise invalid("unknown_kind", "Unknown kind of event")
        title = tx.line(b.get("title"), "Title", cat.LIMITS["title"], True)
        about = tx.text(b.get("description"), "Description", cat.LIMITS["group_text"])
        now = self.svc.wall()
        if not now + 5 * cat.MINUTE <= b["starts_at"] <= now + 365 * cat.DAY:
            raise invalid("bad_time", "Choose a time from 5 minutes to one year from now")
        try:
            ZoneInfo(b["tz"])
        except (ZoneInfoNotFoundError, ValueError, OSError):
            raise invalid("bad_timezone", "Unknown time zone") from None
        if b.get("lesson_id") and self.svc.lesson(b["lesson_id"]) is None:
            raise invalid("unknown_lesson", "This lesson doesn't exist")
        if self.svc.guard.text(w, [title, about], links=2).hold is not None:
            raise invalid("not_allowed", "Events can't offer signals, services or profits")
        self.svc.guard.rate(user, "event")
        eid = new_id("evt")
        with self.db.tx():
            self.db.run(
                "INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,'scheduled',?)",
                eid, gid, user, b["kind"], title, about, b["starts_at"], b["minutes"], b["tz"],
                b.get("capacity"), b.get("lesson_id"), now,
            )  # fmt: skip
            self.svc.guard.remember(user, key, "event", eid)
            if gid is not None:
                self.svc.groups.log(gid, user, "event", eid, title=title)
        return self.view(w, eid)

    def view(self, w: Viewer, eid: str) -> dict[str, Any]:
        r = self._row(w, eid)
        out = self._json(w, [r])[0]
        out["description"] = r["description"]
        return out

    def _json(self, w: Viewer, rows: list[Row]) -> list[dict[str, Any]]:
        cards = self.svc.people.cards(r["organizer_id"] for r in rows)
        out = []
        for r in rows:
            n = self.db.one("SELECT COUNT(*) FROM event_registrations WHERE event_id = ?", r["id"])
            mine = self.db.row(
                "SELECT remind FROM event_registrations WHERE event_id = ? AND user_id = ?",
                r["id"], w.user,
            )  # fmt: skip
            g = self.db.row("SELECT id, name FROM groups WHERE id = ?", r["group_id"])
            out.append({
                "id": r["id"], "kind": r["kind"], "title": r["title"],
                "description": r["description"][:200], "starts_at": r["starts_at"],
                "minutes": r["minutes"], "tz": r["tz"], "capacity": r["capacity"],
                "registered": n, "going": mine is not None,
                "remind": bool(mine and mine["remind"]), "status": r["status"],
                "over": self.svc.wall() > r["starts_at"] + r["minutes"] * cat.MINUTE,
                "organizer": cards[r["organizer_id"]],
                "group": g and {"id": g["id"], "name": g["name"]},
                "lesson": self.svc.lesson(r["lesson_id"]) if r["lesson_id"] else None,
                "room": r["room_id"],
                "can_cancel": self._staff(w.user, r),
            })  # fmt: skip
        return out

    def _staff(self, user: str, r: Row) -> bool:
        if r["organizer_id"] == user:
            return True
        return r["group_id"] is not None and role_can(
            self.svc.access.role(r["group_id"], user), "event"
        )

    def upcoming(
        self, w: Viewer, group: str | None = None, limit: int = 20, like: str | None = None,
        going: bool = False,
    ) -> list[dict[str, Any]]:  # fmt: skip
        rows = self.db.rows(
            f"SELECT e.* FROM events e WHERE {SEEN} AND e.status = 'scheduled' AND e.starts_at + "
            "e.minutes * 60000 > :now AND (:g IS NULL OR e.group_id = :g) AND (:q IS NULL OR "
            "e.title LIKE :q ESCAPE '\\') AND (NOT :going OR EXISTS (SELECT 1 FROM "
            "event_registrations x WHERE x.event_id = e.id AND x.user_id = :v)) ORDER BY "
            "e.starts_at LIMIT :n",
            v=w.user, now=self.svc.wall(), g=group, q=like, going=int(going), n=limit,
        )  # fmt: skip
        return self._json(w, rows)

    def register(self, user: str, eid: str, on: bool, remind: bool) -> dict[str, Any]:
        self.svc.access.writer(user)
        w = self.svc.access.viewer(user)
        r = self._row(w, eid)
        if not on:
            self.db.run("DELETE FROM event_registrations WHERE event_id = ? AND user_id = ?", eid,
                        user)  # fmt: skip
            return self.view(w, eid)
        if r["status"] != "scheduled" or r["starts_at"] < self.svc.wall():
            raise conflict("closed", "Registration is closed")
        if r["group_id"] is not None and self.svc.access.role(r["group_id"], user) is None:
            raise forbidden("members_only", "Join the group first")
        with self.db.tx():
            n = self.db.one(
                "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND user_id != ?",
                eid, user,
            )  # fmt: skip
            if r["capacity"] is not None and n >= r["capacity"]:
                raise conflict("full", "This event is full")
            self.db.run(
                "INSERT INTO event_registrations VALUES (?,?,?,0,?) ON CONFLICT DO UPDATE SET "
                "remind = excluded.remind", eid, user, int(remind), self.svc.wall(),
            )  # fmt: skip
        return self.view(w, eid)

    def cancel(self, user: str, eid: str) -> dict[str, Any]:
        w = self.svc.access.viewer(user)
        r = self._row(w, eid)
        if not self._staff(user, r):
            raise forbidden("not_permitted", "Only the organizer or a group moderator can do this")
        if r["status"] == "scheduled":
            with self.db.tx():
                self.db.run("UPDATE events SET status = 'canceled' WHERE id = ?", eid)
                self._tell(r, user, "canceled")
        return self.view(w, eid)

    def _tell(self, r: Row, actor: str, what: str, only_reminders: bool = False) -> None:
        for x in self.db.rows(
            "SELECT * FROM event_registrations WHERE event_id = ? AND (NOT ? OR (remind AND NOT "
            "reminded))", r["id"], int(only_reminders),
        ):  # fmt: skip
            self.svc.notes.add(
                x["user_id"], "event", f"{what}:{r['id']}", actor,
                {"what": what, "title": r["title"], "starts_at": r["starts_at"]},
                ("event", r["id"]),
            )  # fmt: skip

    def remind(self) -> int:
        """Called every minute. A reminder goes out once, half an hour before the start."""
        now = self.svc.wall()
        n = 0
        for r in self.db.rows(
            "SELECT * FROM events WHERE status = 'scheduled' AND starts_at BETWEEN ? AND ?",
            now, now + REMIND_MS,
        ):  # fmt: skip
            with self.db.tx():
                self._tell(r, "", "reminder", only_reminders=True)
                n += self.db.run(
                    "UPDATE event_registrations SET reminded = 1 WHERE event_id = ? AND remind AND "
                    "NOT reminded", r["id"],
                ).rowcount  # fmt: skip
        return n
