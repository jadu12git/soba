"""Study groups: membership, roles and history.

Group posts are ordinary posts with ``group_id``; there is no second social system. Who may do what
is one table (``catalog.PERMISSIONS``), checked by ``Access.need`` in every call.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import GROUP_FOUND, VISIBLE, Viewer, role_can
from soba.community.db import Row, dumps, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.competitions.people import name_key
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community


class Groups:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    # --------------------------------------------------------------------------------- reading
    def cards(self, user: str, rows: list[Row]) -> list[dict[str, Any]]:
        ids = dumps([r["id"] for r in rows])
        n = {
            r["group_id"]: r["n"]
            for r in self.db.rows(
                "SELECT group_id, COUNT(*) AS n FROM group_members WHERE status = 'active' AND "
                "group_id IN (SELECT value FROM json_each(?)) GROUP BY 1", ids,
            )
        }  # fmt: skip
        mine = {
            r["group_id"]: r
            for r in self.db.rows(
                "SELECT * FROM group_members WHERE user_id = ? AND group_id IN (SELECT value FROM "
                "json_each(?))", user, ids,
            )
        }  # fmt: skip
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "topics": json.loads(r["topics"]),
                "visibility": r["visibility"],
                "cover": r["cover_media"],
                "official": bool(r["official"]),
                "status": r["status"],
                "members": n.get(r["id"], 0),
                "role": mine[r["id"]]["role"]
                if r["id"] in mine and mine[r["id"]]["status"] == "active" else None,
                "membership": mine[r["id"]]["status"] if r["id"] in mine else None,
            }
            for r in rows
        ]  # fmt: skip

    def discover(
        self, w: Viewer, topic: str | None = None, offset: int = 0, limit: int = 20
    ) -> list[dict[str, Any]]:
        r = self.svc.people.row(w.user)
        mine = self.svc.people.data(r)["interests"] if r else []
        rows = self.db.rows(
            f"SELECT g.* FROM groups g WHERE {GROUP_FOUND} AND g.status = 'active' AND (:t IS NULL "
            "OR EXISTS (SELECT 1 FROM json_each(g.topics) j WHERE j.value = :t)) AND NOT EXISTS ("
            "SELECT 1 FROM mutes u WHERE u.user_id = :v AND u.kind = 'group' AND u.ref = g.id) "
            "ORDER BY (SELECT COUNT(*) FROM json_each(g.topics) j WHERE j.value IN (SELECT value "
            "FROM json_each(:mine))) DESC, g.official DESC, (SELECT MAX(created_at) FROM posts p "
            "WHERE p.group_id = g.id AND p.status = 'published') DESC, g.name LIMIT :n OFFSET :o",
            v=w.user, t=topic, mine=dumps(mine), n=limit, o=offset,
        )  # fmt: skip
        return self.cards(w.user, rows)

    def mine(self, user: str) -> dict[str, Any]:
        rows = self.db.rows(
            "SELECT g.* FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.user_id = "
            "? AND m.status IN ('active', 'invited', 'requested') AND g.status != 'removed' ORDER "
            "BY g.name COLLATE NOCASE", user,
        )  # fmt: skip
        cards = self.cards(user, rows)
        return {
            "member": [c for c in cards if c["membership"] == "active"],
            "invited": [c for c in cards if c["membership"] == "invited"],
            "requested": [c for c in cards if c["membership"] == "requested"],
        }

    def view(self, user: str, gid: str) -> dict[str, Any]:
        g = self.svc.access.group(user, gid)
        out = self.cards(user, [g])[0]
        role = out["role"]
        inside = g["visibility"] == "public" or role is not None
        out |= {"content": inside, "created_at": g["created_at"], "rules": g["rules"],
                "objective": g["objective"] if inside else "",
                "can": [p for p in cat.PERMISSIONS if role_can(role, p)]}  # fmt: skip
        if not inside:
            return out
        w = self.svc.access.viewer(user)
        staff = self.db.rows(
            "SELECT user_id, role FROM group_members WHERE group_id = ? AND status = 'active' AND "
            "role != 'member'", gid,
        )  # fmt: skip
        cards = self.svc.people.cards(r["user_id"] for r in staff)
        pinned = self.db.rows(
            "SELECT p.* FROM posts p WHERE p.group_id = :g AND p.pinned_at IS NOT NULL AND "
            f"{VISIBLE} ORDER BY p.pinned_at DESC LIMIT 5", g=gid, **w.args,
        )  # fmt: skip
        out |= {
            "staff": sorted((cards[r["user_id"]] | {"role": r["role"]} for r in staff),
                            key=lambda c: -cat.ROLES.index(c["role"])),
            "lessons": [x for i in json.loads(g["lessons"]) if (x := self.svc.lesson(i))],
            "pinned": self.svc.posts.many(w, pinned),
            "events": self.svc.events.upcoming(w, group=gid, limit=10),
            "rooms": self.svc.rooms.open_rooms(w, gid),
        }  # fmt: skip
        if role_can(role, "approve"):
            out["requests"] = self.db.one(
                "SELECT COUNT(*) FROM group_members WHERE group_id = ? AND status = 'requested'",
                gid,
            )
        return out

    def members(self, user: str, gid: str, status: str, offset: int) -> dict[str, Any]:
        self.svc.access.group_content(user, gid)
        if status != "active":
            self.svc.access.need(user, gid, "approve")
        rows = self.db.rows(
            "SELECT m.* FROM group_members m WHERE m.group_id = :g AND m.status = :s AND NOT "
            "EXISTS (SELECT 1 FROM blocks b WHERE b.user_id = m.user_id AND b.other_id = :v) ORDER "
            "BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 "
            "END, m.created_at LIMIT 51 OFFSET :o", g=gid, s=status, v=user, o=max(0, offset),
        )  # fmt: skip
        cards = self.svc.people.cards(r["user_id"] for r in rows[:50])
        return {
            "items": [cards[r["user_id"]] | {"role": r["role"], "since": r["created_at"],
                                            "me": r["user_id"] == user} for r in rows[:50]],
            "next": offset + 50 if len(rows) > 50 else None,
        }  # fmt: skip

    def audit(self, user: str, gid: str) -> list[dict[str, Any]]:
        self.svc.access.need(user, gid, "audit")
        rows = self.db.rows(
            "SELECT * FROM group_audit WHERE group_id = ? ORDER BY id DESC LIMIT 200", gid
        )
        people = {r["actor_id"] for r in rows} | {
            r["target"] for r in rows if r["target"].startswith("usr_")
        }
        cards = self.svc.people.cards(people)
        return [
            {"id": r["id"], "actor": cards[r["actor_id"]], "action": r["action"],
             "person": cards.get(r["target"]), "data": json.loads(r["data"]),
             "at": r["created_at"]}
            for r in rows
        ]  # fmt: skip

    def log(self, gid: str, actor: str, action: str, target: str = "", **data: Any) -> None:
        self.db.run(
            "INSERT INTO group_audit (group_id, actor_id, action, target, data, created_at) VALUES "
            "(?,?,?,?,?,?)", gid, actor, action, target, dumps(data), self.svc.wall(),
        )  # fmt: skip

    # -------------------------------------------------------------------------------- settings
    def _clean(self, w: Viewer, b: dict[str, Any], old: Row | None) -> dict[str, Any]:
        def get(k: str, limit: int, line: bool = False, need: bool = False) -> str:
            raw = b[k] if b.get(k) is not None else old[k] if old is not None else ""
            fn = tx.line if line else tx.text
            return fn(raw, k.capitalize(), limit, need)

        n = cat.LIMITS["group_text"]
        out: dict[str, Any] = {
            "name": get("name", cat.LIMITS["group_name"], True, True),
            "description": get("description", n, need=True),
            "rules": get("rules", n),
            "objective": get("objective", 500),
        }
        topics = b.get("topics")
        if topics is None:
            topics = json.loads(old["topics"]) if old is not None else []
        if set(topics) - set(cat.TAGS) or len(topics) > 5:
            raise invalid("unknown_tag", "Choose up to 5 topics from the list")
        lessons = b.get("lessons")
        if lessons is None:
            lessons = json.loads(old["lessons"]) if old is not None else []
        if any(self.svc.lesson(x) is None for x in lessons) or len(lessons) > 20:
            raise invalid("unknown_lesson", "Choose lessons that exist in the Academy")
        vis = b.get("visibility") or (old["visibility"] if old is not None else "public")
        if vis not in ("public", "private", "invite"):
            raise invalid("visibility", "Choose who can see the group")
        texts = [out["name"], out["description"], out["rules"], out["objective"]]
        if self.svc.guard.text(w, texts, links=2).hold is not None:
            raise invalid("not_allowed", "Groups can't offer signals, services or profits")
        key = name_key(out["name"].replace(" ", ""))
        if key.startswith(name_key("soba")) or "official" in out["name"].lower():
            raise invalid("reserved_name", "This name could be mistaken for an official group")
        taken = self.db.one("SELECT id FROM groups WHERE name_key = ?", key)
        if taken is not None and (old is None or taken != old["id"]):
            raise conflict("name_taken", "A group with this or a very similar name exists")
        return out | {"topics": topics, "lessons": lessons, "visibility": vis, "key": key}

    def create(self, user: str, b: dict[str, Any], key: str | None = None) -> dict[str, Any]:
        self.svc.access.writer(user)
        if (ref := self.svc.guard.done(user, key, "group")) is not None:
            return self.view(user, ref)
        w = self.svc.access.viewer(user)
        x = self._clean(w, b, None)
        owned = self.db.one(
            "SELECT COUNT(*) FROM group_members m JOIN groups g ON g.id = m.group_id WHERE "
            "m.user_id = ? AND m.role = 'owner' AND g.status = 'active'", user,
        )  # fmt: skip
        if owned >= cat.LIMITS["groups_owned"]:
            raise invalid("too_many", "You own 10 groups. Archive or hand over one first.")
        self.svc.guard.rate(user, "group")
        gid, now = new_id("grp"), self.svc.wall()
        cover = self.svc.media.own(user, b["cover"], "group") if b.get("cover") else None
        with self.db.tx():
            self.db.run(
                "INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,0,'active',?)",
                gid, x["name"], x["key"], x["description"], x["rules"], x["objective"],
                dumps(x["topics"]), dumps(x["lessons"]), x["visibility"], cover, now,
            )  # fmt: skip
            self.db.run("INSERT INTO group_members VALUES (?,?,'owner','active',NULL,?)", gid,
                        user, now)  # fmt: skip
            self.log(gid, user, "created")
            self.svc.guard.remember(user, key, "group", gid)
        return self.view(user, gid)

    def edit(self, user: str, gid: str, b: dict[str, Any]) -> dict[str, Any]:
        self.svc.access.writer(user)
        g = self.svc.access.need(user, gid, "edit")
        if g["official"]:
            raise forbidden("official", "Official groups are changed by SOBA only")
        x = self._clean(self.svc.access.viewer(user), b, g)
        cover = g["cover_media"]
        if "cover" in b:
            cover = self.svc.media.own(user, b["cover"], "group") if b["cover"] else None
        changed = [k for k in ("name", "description", "rules", "objective", "visibility")
                   if x[k] != g[k]]  # fmt: skip
        changed += [k for k in ("topics", "lessons") if x[k] != json.loads(g[k])]
        with self.db.tx():
            self.db.run(
                "UPDATE groups SET name = ?, name_key = ?, description = ?, rules = ?, objective "
                "= ?, topics = ?, lessons = ?, visibility = ?, cover_media = ? WHERE id = ?",
                x["name"], x["key"], x["description"], x["rules"], x["objective"],
                dumps(x["topics"]), dumps(x["lessons"]), x["visibility"], cover, gid,
            )  # fmt: skip
            self.log(gid, user, "edited", fields=changed)
        if "visibility" in changed:
            self.svc.revoke_group(gid)
        return self.view(user, gid)

    def archive(self, user: str, gid: str, on: bool) -> dict[str, Any]:
        self.svc.access.need(user, gid, "archive")
        self.db.run("UPDATE groups SET status = ? WHERE id = ?", "archived" if on else "active",
                    gid)  # fmt: skip
        self.log(gid, user, "archived" if on else "reopened")
        return self.view(user, gid)

    # ------------------------------------------------------------------------------- membership
    def _member(self, gid: str, user: str) -> Row | None:
        return self.db.row(
            "SELECT * FROM group_members WHERE group_id = ? AND user_id = ?", gid, user
        )

    def _staff(self, gid: str, permission: str) -> list[str]:
        return [
            r["user_id"]
            for r in self.db.rows(
                "SELECT user_id, role FROM group_members WHERE group_id = ? AND status = 'active'",
                gid,
            )
            if role_can(r["role"], permission)
        ]

    def _full(self, gid: str) -> None:
        n = self.db.one(
            "SELECT COUNT(*) FROM group_members WHERE group_id = ? AND status = 'active'", gid
        )
        if n >= cat.LIMITS["group_members"] and not self.db.one(
                "SELECT official FROM groups WHERE id = ?", gid):  # fmt: skip
            raise conflict("full", "This group is full")

    def join(self, user: str, gid: str) -> dict[str, Any]:
        self.svc.access.writer(user)
        g = self.svc.access.group(user, gid)
        if g["status"] != "active":
            raise conflict("archived", "This group is archived")
        m = self._member(gid, user)
        if m is not None and m["status"] == "banned":
            raise forbidden("banned", "You can't join this group")
        if m is not None and m["status"] == "active":
            return self.view(user, gid)
        invited = m is not None and m["status"] == "invited"
        if g["visibility"] == "invite" and not invited:
            raise forbidden("invitation_only", "This group needs an invitation")
        status = "active" if invited or g["visibility"] == "public" else "requested"
        if status == "active":
            self._full(gid)
        if m is None:
            self.svc.guard.rate(user, "follow")
        with self.db.tx():
            self.db.run(
                "INSERT INTO group_members VALUES (?,?,'member',?,NULL,?) ON CONFLICT DO UPDATE "
                "SET status = excluded.status, created_at = excluded.created_at",
                gid, user, status, self.svc.wall(),
            )  # fmt: skip
            if status == "requested":
                for u in self._staff(gid, "approve"):
                    self.svc.notes.add(u, "group", f"request:{gid}", user, {
                        "what": "request", "title": g["name"]}, ("group", gid))  # fmt: skip
        return self.view(user, gid)

    def leave(self, user: str, gid: str) -> None:
        m = self._member(gid, user)
        if m is None or m["status"] == "banned":
            raise not_found("membership")
        if m["role"] == "owner":
            raise conflict("owner", "Hand the group over or archive it before you leave")
        self.db.run("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", gid, user)
        self._out(gid, user)

    def _out(self, gid: str, user: str) -> None:
        """Everything that hangs on a membership ends with it."""
        self.db.run(
            "DELETE FROM event_registrations WHERE user_id = ? AND event_id IN (SELECT id FROM "
            "events WHERE group_id = ?)", user, gid,
        )  # fmt: skip
        g = self.db.row("SELECT visibility FROM groups WHERE id = ?", gid)
        if g is not None and g["visibility"] != "public":
            self.db.run(
                "DELETE FROM notifications WHERE user_id = ? AND ((target_kind = 'group' AND "
                "target_id = ?) OR (target_kind = 'post' AND target_id IN (SELECT id FROM posts "
                "WHERE group_id = ?)))", user, gid, gid,
            )  # fmt: skip
        self.svc.revoke_user(user)

    def invite(self, user: str, gid: str, handle: str) -> None:
        self.svc.access.writer(user)
        g = self.svc.access.need(user, gid, "invite")
        other = self.svc.people.user_of(handle)
        if self.svc.access.blocked(user, other):
            raise not_found("person")
        m = self._member(gid, other)
        if m is not None and m["status"] in ("active", "invited"):
            return
        if m is not None and m["status"] == "banned":
            raise conflict("banned", "This person was removed from the group for good")
        who = self.svc.people.privacy_of(other)["invites"]
        if who == "nobody" or (who == "following" and not self.svc.access.follows(other, user)):
            raise forbidden("no_invites", "This person doesn't accept invitations from you")
        self.svc.guard.rate(user, "invite")
        with self.db.tx():
            self.db.run(
                "INSERT INTO group_members VALUES (?,?,'member','invited',?,?) ON CONFLICT DO "
                "UPDATE SET status = 'invited', invited_by = excluded.invited_by",
                gid, other, user, self.svc.wall(),
            )  # fmt: skip
            self.svc.notes.add(other, "group", f"invite:{gid}", user,
                               {"what": "invite", "title": g["name"]}, ("group", gid))  # fmt: skip
            self.log(gid, user, "invited", other)

    def answer(self, user: str, gid: str, handle: str, accept: bool) -> None:
        """A moderator decides about a join request."""
        g = self.svc.access.need(user, gid, "approve")
        other = self.svc.people.user_of(handle)
        m = self._member(gid, other)
        if m is None or m["status"] != "requested":
            raise not_found("request")
        with self.db.tx():
            if accept:
                self._full(gid)
                self.db.run(
                    "UPDATE group_members SET status = 'active', created_at = ? WHERE group_id = ? "
                    "AND user_id = ?", self.svc.wall(), gid, other,
                )  # fmt: skip
                self.svc.notes.add(other, "group", f"approved:{gid}", user, {
                    "what": "approved", "title": g["name"]}, ("group", gid))  # fmt: skip
            else:
                self.db.run("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", gid,
                            other)  # fmt: skip
            self.log(gid, user, "approved" if accept else "declined", other)
        self.svc.revoke_user(other)

    def decline(self, user: str, gid: str) -> None:
        """An invitation or an own request that isn't wanted any more."""
        self.db.run(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ? AND status IN "
            "('invited', 'requested')", gid, user,
        )  # fmt: skip

    def _target(self, user: str, gid: str, handle: str, permission: str) -> tuple[str, Row, str]:
        """Somebody with a lower role than the caller; equals and seniors are out of reach."""
        self.svc.access.need(user, gid, permission)
        other = self.svc.people.user_of(handle)
        m = self._member(gid, other)
        if m is None or m["status"] == "banned":
            raise not_found("member")
        role = self.svc.access.role(gid, user)
        assert role is not None
        if other == user or cat.ROLES.index(m["role"]) >= cat.ROLES.index(role):
            raise forbidden("not_permitted", "You can only do this to people with a lower role")
        return other, m, role

    def remove(self, user: str, gid: str, handle: str, ban: bool) -> None:
        other, _, _ = self._target(user, gid, handle, "remove")
        with self.db.tx():
            if ban:
                self.db.run(
                    "UPDATE group_members SET status = 'banned', role = 'member' WHERE group_id = "
                    "? AND user_id = ?", gid, other,
                )  # fmt: skip
            else:
                self.db.run("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", gid,
                            other)  # fmt: skip
            self.log(gid, user, "banned" if ban else "removed", other)
        self._out(gid, other)

    def unban(self, user: str, gid: str, handle: str) -> None:
        self.svc.access.need(user, gid, "remove")
        other = self.svc.people.user_of(handle)
        got = self.db.run(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'banned'",
            gid, other,
        )  # fmt: skip
        if got.rowcount:
            self.log(gid, user, "unbanned", other)

    def set_role(self, user: str, gid: str, handle: str, role: str) -> None:
        if role not in ("member", "moderator", "admin"):
            raise invalid("unknown_role", "Unknown role")
        other, m, _ = self._target(user, gid, handle, "roles")
        if "admin" in (role, m["role"]):
            self.svc.access.need(user, gid, "admins")
        if m["status"] != "active":
            raise conflict("not_member", "This person is not a member yet")
        with self.db.tx():
            self.db.run("UPDATE group_members SET role = ? WHERE group_id = ? AND user_id = ?",
                        role, gid, other)  # fmt: skip
            self.log(gid, user, "role", other, before=m["role"], after=role)

    def transfer(self, user: str, gid: str, handle: str) -> dict[str, Any]:
        other, m, _ = self._target(user, gid, handle, "transfer")
        if m["status"] != "active":
            raise conflict("not_member", "This person is not a member yet")
        with self.db.tx():
            self.db.run("UPDATE group_members SET role = 'admin' WHERE group_id = ? AND "
                        "user_id = ?", gid, user)  # fmt: skip
            self.db.run("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND "
                        "user_id = ?", gid, other)  # fmt: skip
            self.log(gid, user, "transferred", other)
        return self.view(user, gid)

    def pin(self, user: str, pid: str, on: bool) -> dict[str, Any]:
        w = self.svc.access.viewer(user)
        p = self.svc.access.post(w, pid)
        if p["group_id"] is None:
            raise invalid("not_in_group", "Only posts in a group can be pinned")
        self.svc.access.need(user, p["group_id"], "pin")
        n = self.db.one("SELECT COUNT(*) FROM posts WHERE group_id = ? AND pinned_at IS NOT NULL",
                        p["group_id"])  # fmt: skip
        if on and n >= 5 and p["pinned_at"] is None:
            raise conflict("too_many", "A group can pin 5 posts")
        with self.db.tx():
            self.db.run("UPDATE posts SET pinned_at = ? WHERE id = ?",
                        self.svc.wall() if on else None, pid)  # fmt: skip
            self.log(p["group_id"], user, "pinned" if on else "unpinned", pid, title=p["title"])
        return self.svc.posts.detail(w, pid)

    def remove_post(self, user: str, pid: str, reason: str) -> None:
        p = self.svc.access.post(self.svc.access.viewer(user), pid)
        if p["group_id"] is None:
            raise invalid("not_in_group", "Only moderators of a group can do this")
        self.svc.access.need(user, p["group_id"], "moderate")
        if p["author_id"] == user:
            raise invalid("own", "Delete your own post instead")
        self.svc.mod.group_removal(user, p["group_id"], "post", pid, reason)
