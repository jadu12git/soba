"""Posts: write, publish, edit, follow up, archive, delete.

A published post keeps its history: an edit stores the earlier wording where every reader can open
it, attachments never change, and what an author thinks later about a chart idea is added as an
update with its own time. So nobody can rewrite a prediction after the market moved.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Sequence
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community import safety
from soba.community.access import Viewer, role_can
from soba.community.db import Row, dumps, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx
from soba.market.candles import Timeframe

if TYPE_CHECKING:
    from soba.community.service import Community

RECORDS = ("achievement", "challenge", "competition", "performance")
MONEY_NOTE = "Amounts in this text were written by the author. SOBA has not checked them."


class Posts:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    # -------------------------------------------------------------------------------- checking
    def _clean(self, w: Viewer, b: dict[str, Any], old: Row | None = None) -> dict[str, Any]:
        """Validates the text part of a post (new or edited)."""
        kind = old["type"] if old is not None else b["type"]
        t = cat.TYPES.get(kind)
        if t is None:
            raise invalid("unknown_type", "Unknown kind of post")
        title = tx.line(b.get("title"), "Title", cat.LIMITS["title"], True)
        body = tx.text(b.get("body"), "Text", cat.LIMITS["body"])
        raw = b.get("fields") or {}
        if set(raw) - set(t["fields"]):
            raise invalid("unknown_field", "Unknown field for this kind of post")
        fields = {
            k: v
            for k, (label, _) in t["fields"].items()
            if (v := tx.text(raw.get(k), label, cat.LIMITS["field"]))
        }
        tags = list(dict.fromkeys(b.get("tags") or []))
        if set(tags) - set(cat.TAGS):
            raise invalid("unknown_tag", "Unknown topic")
        if len(tags) > cat.LIMITS["tags"]:
            raise invalid("too_many_tags", f"Choose at most {cat.LIMITS['tags']} topics")
        symbol, tf = b.get("symbol") or None, b.get("tf") or None
        if symbol is not None and symbol not in self.svc.instruments:
            raise invalid("unknown_instrument", "Unknown instrument")
        if tf is not None and tf not in {x.code for x in Timeframe}:
            raise invalid("unknown_timeframe", "Unknown timeframe")
        lesson = b.get("lesson_id") or None
        if lesson is not None and not self.svc.lesson(lesson):
            raise invalid("unknown_lesson", "This lesson doesn't exist")
        data: dict[str, Any] = {"fields": fields} if fields else {}
        if kind == "poll":
            if old is None:
                options = [tx.line(x, "Answer", 120, True) for x in b.get("options") or []]
                if not 2 <= len(options) <= cat.LIMITS["poll_options"]:
                    raise invalid("poll_options", "A poll needs 2 to 6 answers")
                if len({o.lower() for o in options}) != len(options):
                    raise invalid("poll_options", "Every answer must be different")
                data["options"] = options
            else:
                data["options"] = json.loads(old["data"])["options"]
        if kind == "challenge" and old is None and w.limits.active:
            pass  # allowed, but not about the running one: check_text sees to that
        return {
            "type": kind, "title": title, "body": body, "data": data, "tags": tags,
            "symbol": symbol, "tf": tf, "lesson_id": lesson, "beginner": bool(b.get("beginner")),
            "ai": bool(b.get("ai")) or bool(old and old["ai"]),
        }  # fmt: skip

    @staticmethod
    def texts(p: dict[str, Any]) -> list[str]:
        d = p["data"]
        return [p["title"], p["body"], *d.get("fields", {}).values(), *d.get("options", [])]

    # ---------------------------------------------------------------------------------- create
    def create(self, user: str, b: dict[str, Any], key: str | None = None) -> dict[str, Any]:
        self.svc.access.writer(user)
        if (ref := self.svc.guard.done(user, key, "post")) is not None:
            return self.detail(self.svc.access.viewer(user), ref)
        w = self.svc.access.viewer(user)
        self.svc.integrity.check_type(w.limits, b.get("type", ""))
        p = self._clean(w, b)
        if b.get("draft_id"):  # a draft the coach prepared keeps its label, whatever the page sends
            sql = "SELECT ai FROM drafts WHERE id = ? AND user_id = ?"
            p["ai"] = p["ai"] or bool(self.db.one(sql, b["draft_id"], user))
        self.svc.integrity.check_lesson(w.limits, p["lesson_id"])
        audience, gid = b.get("audience") or "public", b.get("group_id") or None
        if (audience == "group") != (gid is not None):
            raise invalid("audience", "Choose who can read it")
        if audience not in ("public", "followers", "group", "private"):
            raise invalid("audience", "Choose who can read it")
        announcement = bool(b.get("announcement"))
        if gid is not None:
            self.svc.access.need(user, gid, "announce" if announcement else "post")
        elif announcement:
            raise invalid("announcement", "Announcements belong to a group")
        atts = self.svc.shares.unbound(user, b.get("attachments") or [])
        self._check_attachments(w, p, atts)
        if not p["body"] and not p["data"].get("fields") and not atts and p["type"] not in (
                "question", "poll"):  # fmt: skip
            raise invalid("empty", "Write something first")
        symbol = p["symbol"] or next(
            (json.loads(a["data"]).get("symbol") for a in atts if a["kind"] in ("chart", "trade")),
            None,
        )
        tf = p["tf"] or next(
            (json.loads(a["data"]).get("tf") for a in atts if a["kind"] == "chart"), None
        )
        verdict = self.svc.guard.text(w, self.texts(p), symbol)
        digest = safety.text_hash(*self.texts(p))
        self.svc.guard.duplicate(user, "posts", digest)
        self.svc.guard.rate(user, "post")
        names = self._mentions(w, " ".join(self.texts(p)))
        pid, now = new_id("post"), self.svc.wall()
        data = p["data"] | ({"money": True} if verdict.money else {})
        with self.db.tx():
            self.db.run(
                "INSERT INTO posts (id, author_id, type, title, body, data, audience, group_id, "
                "status, symbol, tf, lesson_id, beginner, ai, announcement, text_hash, "
                "created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                pid, user, p["type"], p["title"], p["body"], dumps(data), audience, gid,
                "pending" if verdict.hold else "published", symbol, tf, p["lesson_id"],
                int(p["beginner"]), int(p["ai"]), int(announcement), digest, now,
            )  # fmt: skip
            for i, a in enumerate(atts):
                got = self.db.run(
                    "UPDATE attachments SET post_id = ?, position = ? WHERE id = ? AND "
                    "post_id IS NULL",
                    pid, i, a["id"],
                )  # fmt: skip
                if not got.rowcount:
                    raise conflict("used", "An attachment was already published")
            self._tags(pid, p["tags"])
            self._index(pid)
            self.svc.guard.remember(user, key, "post", pid)
            if b.get("draft_id"):
                self.db.run("DELETE FROM drafts WHERE id = ? AND user_id = ?", b["draft_id"], user)
            if verdict.hold:
                self.svc.mod.hold("post", pid, user, verdict.hold)
            else:
                self._announce(pid, user, gid, announcement, names, p["title"])
        self.svc.changed(pid)
        return self.detail(w, pid)

    def _announce(
        self, pid: str, user: str, gid: str | None, announcement: bool, names: list[str],
        title: str,
    ) -> None:  # fmt: skip
        for u in names:
            self.svc.notes.add(u, "mention", pid, user, {"title": title}, ("post", pid))
        if announcement and gid is not None:
            for r in self.db.rows(
                "SELECT user_id FROM group_members WHERE group_id = ? AND status = 'active' AND "
                "user_id != ?",
                gid, user,
            ):  # fmt: skip
                self.svc.notes.add(
                    r["user_id"], "group", f"announcement:{pid}", user,
                    {"what": "announcement", "title": title}, ("post", pid),
                )  # fmt: skip

    def _check_attachments(self, w: Viewer, p: dict[str, Any], atts: list[Row]) -> None:
        t = cat.TYPES[p["type"]]
        if len(atts) > cat.LIMITS["attachments"]:
            raise invalid("too_many", f"At most {cat.LIMITS['attachments']} attachments")
        kinds = [a["kind"] for a in atts]
        if set(kinds) - set(t["attach"]):
            raise invalid("wrong_attachment", f"This can't be attached to a {t['name'].lower()}")
        need = t.get("needs")
        ok = any(k in RECORDS for k in kinds) if need == "record" else need in kinds
        if need and not ok:
            raise invalid(
                "needs_attachment",
                {"chart": "Add a chart to your idea", "trade": "Choose a finished trade first",
                 "record": "Choose the achievement or result first"}[need],
            )  # fmt: skip
        for a in atts:
            self.svc.shares.recheck(w, a)

    def _mentions(self, w: Viewer, text: str) -> list[str]:
        return self.svc.notes.mentioned(w, safety.mentions(text))

    def _tags(self, pid: str, tags: Iterable[str]) -> None:
        self.db.run("DELETE FROM post_tags WHERE post_id = ?", pid)
        for t in tags:
            self.db.run("INSERT INTO post_tags VALUES (?,?)", pid, t)

    def _index(self, pid: str) -> None:
        """The search index holds published text only; access is checked at every search."""
        self.db.run("DELETE FROM search WHERE kind = 'post' AND ref = ?", pid)
        r = self.db.row("SELECT * FROM posts WHERE id = ?", pid)
        if r is None or r["status"] not in ("published",):
            return
        tags = [cat.TAGS[x["tag"]][0] for x in self.db.rows(
            "SELECT tag FROM post_tags WHERE post_id = ?", pid)]  # fmt: skip
        d = json.loads(r["data"])
        body = "\n".join([r["body"], *d.get("fields", {}).values(), *d.get("options", []), *tags,
                          r["symbol"] or ""])  # fmt: skip
        self.db.run("INSERT INTO search VALUES ('post', ?, ?, ?)", pid, r["title"], body)

    # ------------------------------------------------------------------------------- lifecycle
    def edit(self, user: str, pid: str, b: dict[str, Any]) -> dict[str, Any]:
        self.svc.access.writer(user)
        r = self.svc.access.own_post(user, pid)
        w = self.svc.access.viewer(user)
        self.svc.access.post(w, pid)  # e.g. no longer a member of its group
        if r["status"] == "removed":
            raise forbidden("removed", "A removed post can't be edited. You can appeal instead.")
        if r["type"] == "room":
            raise conflict("room", "A practice room can't be edited here")
        p = self._clean(w, b, r)
        verdict = self.svc.guard.text(w, self.texts(p), r["symbol"])
        data = p["data"] | ({"money": True} if verdict.money else {})
        old = json.loads(r["data"])
        now = self.svc.wall()
        same = (p["title"], p["body"], data) == (r["title"], r["body"], old)
        status = r["status"]
        if verdict.hold:
            status = "pending"
        elif status == "restricted":
            status = "pending"  # a moderator asked for a change and looks at the result
        with self.db.tx():
            if not same:
                n = self.db.one("SELECT COUNT(*) FROM post_revisions WHERE post_id = ?", pid)
                self.db.run(
                    "INSERT INTO post_revisions VALUES (?,?,?,?,?,?)",
                    pid, n + 1, r["title"], r["body"], r["data"], now,
                )  # fmt: skip
            self.db.run(
                "UPDATE posts SET title = ?, body = ?, data = ?, beginner = ?, ai = ?, status = ?, "
                "text_hash = ?, edited_at = ? WHERE id = ?",
                p["title"], p["body"], dumps(data), int(p["beginner"]), int(p["ai"]), status,
                safety.text_hash(*self.texts(p)), r["edited_at"] if same else now, pid,
            )  # fmt: skip
            self._tags(pid, p["tags"])
            self._index(pid)
            if status == "pending" and (verdict.hold or r["status"] == "restricted"):
                self.svc.mod.hold("post", pid, user, verdict.hold)
        self.svc.changed(pid)
        return self.detail(w, pid)

    def set_audience(self, user: str, pid: str, audience: str) -> dict[str, Any]:
        self.svc.access.writer(user)
        r = self.svc.access.own_post(user, pid)
        if r["audience"] == "group":
            raise conflict("group_post", "A group post stays in its group")
        if audience not in ("public", "followers", "private"):
            raise invalid("audience", "Choose who can read it")
        self.db.run("UPDATE posts SET audience = ? WHERE id = ?", audience, pid)
        self.svc.revoke_post(pid)
        return self.detail(self.svc.access.viewer(user), pid)

    def archive(self, user: str, pid: str, on: bool) -> dict[str, Any]:
        """Out of sight for everybody else, with everything on it, until it is brought back."""
        self.svc.access.writer(user)
        r = self.svc.access.own_post(user, pid)
        want, new = ("published", "archived") if on else ("archived", "published")
        if r["status"] != want:
            raise conflict("not_possible", "That isn't possible for this post now")
        with self.db.tx():
            self.db.run("UPDATE posts SET status = ? WHERE id = ?", new, pid)
            self._index(pid)
        self.svc.revoke_post(pid)
        return self.detail(self.svc.access.viewer(user), pid)

    def delete(self, user: str, pid: str) -> None:
        r = self.svc.access.own_post(user, pid)
        if r["type"] == "room":
            self.db.run("UPDATE rooms SET closed_at = COALESCE(closed_at, ?) WHERE id = ?",
                        self.svc.wall(), pid)  # fmt: skip
        self.wipe(pid)

    def wipe(self, pid: str) -> None:
        """The text, versions, attachments, comments and notifications go; an empty row stays so
        that ids are never used again. Reports keep the copy that was made when they came in."""
        with self.db.tx():
            media = [x["media_id"] for x in self.db.rows(
                "SELECT media_id FROM attachments WHERE post_id = ? AND media_id IS NOT NULL",
                pid)]  # fmt: skip
            for table in ("post_revisions", "post_updates", "attachments", "post_tags",
                          "poll_votes", "saved"):  # fmt: skip
                self.db.run(f"DELETE FROM {table} WHERE post_id = ?", pid)
            self.db.run(
                "DELETE FROM reactions WHERE (target_kind = 'post' AND target_id = ?) OR "
                "(target_kind = 'comment' AND target_id IN (SELECT id FROM comments WHERE "
                "post_id = ?))",
                pid, pid,
            )  # fmt: skip
            self.db.run("UPDATE comments SET status = 'deleted', body = '' WHERE post_id = ?", pid)
            self.db.run(
                "UPDATE posts SET status = 'deleted', title = '', body = '', data = '{}', "
                "accepted_id = NULL, text_hash = '' WHERE id = ?", pid,
            )  # fmt: skip
            self.db.run("DELETE FROM search WHERE kind = 'post' AND ref = ?", pid)
            self.svc.notes.forget("post", pid)
            for m in media:
                if not self.db.row("SELECT 1 FROM attachments WHERE media_id = ?", m):
                    self.db.run("DELETE FROM media WHERE id = ?", m)
        self.svc.revoke_post(pid)

    def remove_attachment(self, user: str, pid: str, aid: str) -> dict[str, Any]:
        """Taking something back is always possible; changing it is not."""
        r = self.svc.access.own_post(user, pid)
        need = cat.TYPES.get(r["type"], {}).get("needs")
        a = self.db.row("SELECT * FROM attachments WHERE id = ? AND post_id = ?", aid, pid)
        if a is None:
            raise not_found("attachment")
        others = [x["kind"] for x in self.db.rows(
            "SELECT kind FROM attachments WHERE post_id = ? AND id != ?", pid, aid)]  # fmt: skip
        if need and (a["kind"] == need or need == "record") and need not in others and not (
                need == "record" and any(k in RECORDS for k in others)):  # fmt: skip
            raise conflict("needs_attachment", "This post is about it. Delete the post instead.")
        with self.db.tx():
            self.db.run("DELETE FROM attachments WHERE id = ?", aid)
            if a["media_id"] and not self.db.row(
                "SELECT 1 FROM attachments WHERE media_id = ?", a["media_id"]
            ):
                self.db.run("DELETE FROM media WHERE id = ?", a["media_id"])
            self.db.run("UPDATE posts SET edited_at = ? WHERE id = ?", self.svc.wall(), pid)
        self.svc.changed(pid)
        return self.detail(self.svc.access.viewer(user), pid)

    def follow_up(self, user: str, pid: str, b: dict[str, Any]) -> dict[str, Any]:
        """A later view of a chart idea, next to the untouched original."""
        self.svc.access.writer(user)
        r = self.svc.access.own_post(user, pid)
        w = self.svc.access.viewer(user)
        self.svc.access.post(w, pid)
        if r["type"] not in ("idea", "trade", "strategy") or r["status"] != "published":
            raise conflict("not_possible", "Only published ideas and reviews get updates")
        self.svc.integrity.check_type(w.limits, r["type"])
        if b["kind"] not in cat.UPDATE_KINDS:
            raise invalid("unknown_kind", "Unknown kind of update")
        body = tx.text(b.get("body"), "Update", cat.LIMITS["field"], True)
        if self.svc.guard.text(w, [body], r["symbol"]).hold is not None:
            raise invalid("not_allowed", "Updates can't contain offers or promises of profit")
        n = self.db.one("SELECT COUNT(*) FROM post_updates WHERE post_id = ?", pid)
        if n >= 30:
            raise invalid("too_many", "A post can have 30 updates")
        self.svc.guard.rate(user, "comment")
        aid = None
        with self.db.tx():
            if b.get("attachment"):
                a = self.svc.shares.unbound(user, [b["attachment"]])[0]
                if a["kind"] != "chart":
                    raise invalid("wrong_attachment", "Only a chart can be added to an update")
                self.svc.shares.recheck(w, a)
                aid = a["id"]
                self.db.run(
                    "UPDATE attachments SET post_id = ?, position = ? WHERE id = ?", pid, 100 + n,
                    aid,
                )  # fmt: skip
            self.db.run(
                "INSERT INTO post_updates VALUES (?,?,?,?,?,?)",
                new_id("upd"), pid, b["kind"], body, aid, self.svc.wall(),
            )  # fmt: skip
        self.svc.changed(pid)
        return self.detail(w, pid)

    def vote(self, user: str, pid: str, option: int) -> dict[str, Any]:
        self.svc.access.writer(user)
        w = self.svc.access.viewer(user)
        r = self.svc.access.post(w, pid)
        if r["type"] != "poll" or not 0 <= option < len(json.loads(r["data"])["options"]):
            raise invalid("unknown_option", "Unknown answer")
        self.db.run(
            "INSERT INTO poll_votes VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET option = "
            "excluded.option", pid, user, option, self.svc.wall(),
        )  # fmt: skip
        return self.detail(w, pid)

    # --------------------------------------------------------------------------------- reading
    def detail(self, w: Viewer, pid: str) -> dict[str, Any]:
        r = self.svc.access.post(w, pid)
        out = self.many(w, [r], full=True)[0]
        out["revisions"] = [
            {"title": x["title"], "body": x["body"], "fields": json.loads(x["data"]).get(
                "fields", {}), "until": x["replaced_at"]}
            for x in self.db.rows("SELECT * FROM post_revisions WHERE post_id = ? ORDER BY n", pid)
        ]  # fmt: skip
        return out

    def attachment(self, w: Viewer, aid: str) -> dict[str, Any]:
        """One attachment with its candles, for the interactive chart."""
        r = self.db.row("SELECT * FROM attachments WHERE id = ?", aid)
        if r is None or not (
            (r["post_id"] is not None and self.svc.access.sees(w, r["post_id"]))
            or (r["post_id"] is None and r["owner_id"] == w.user)
        ):
            raise not_found("attachment")
        return self.svc.shares.to_json(r)

    def many(self, w: Viewer, rows: Sequence[Row], full: bool = False) -> list[dict[str, Any]]:
        """Posts with everything a card shows, in a fixed number of queries whatever the length
        of the list. ``rows`` must already have passed the access condition."""
        if not rows:
            return []
        ids = dumps([r["id"] for r in rows])
        within = "(SELECT value FROM json_each(:ids))"
        a = {"ids": ids, "v": w.user}

        def grouped(sql: str, key: str) -> dict[str, list[Row]]:
            out: dict[str, list[Row]] = {}
            for x in self.db.rows(sql, **({k: a[k] for k in a if f":{k}" in sql})):
                out.setdefault(x[key], []).append(x)
            return out

        cards = self.svc.people.cards(r["author_id"] for r in rows)
        tags = grouped(f"SELECT * FROM post_tags WHERE post_id IN {within} ORDER BY tag", "post_id")
        atts = grouped(
            f"SELECT * FROM attachments WHERE post_id IN {within} ORDER BY position", "post_id"
        )
        ups = grouped(
            f"SELECT * FROM post_updates WHERE post_id IN {within} ORDER BY created_at, rowid",
            "post_id",
        )
        reacts = grouped(
            "SELECT target_id, reaction, COUNT(*) AS n FROM reactions WHERE target_kind = 'post' "
            f"AND target_id IN {within} GROUP BY 1, 2", "target_id",
        )  # fmt: skip
        mine = grouped(
            "SELECT target_id, reaction FROM reactions WHERE user_id = :v AND target_kind = "
            f"'post' AND target_id IN {within}", "target_id",
        )  # fmt: skip
        talk = grouped(
            "SELECT post_id, COUNT(*) AS n FROM comments c WHERE status = 'published' AND post_id "
            f"IN {within} AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = :v AND "
            "b.other_id = c.author_id) OR (b.user_id = c.author_id AND b.other_id = :v)) "
            "GROUP BY 1", "post_id",
        )  # fmt: skip
        saved = grouped(
            f"SELECT * FROM saved WHERE user_id = :v AND post_id IN {within}", "post_id"
        )
        votes = grouped(
            f"SELECT post_id, option, COUNT(*) AS n, MAX(user_id = :v) AS me FROM poll_votes WHERE "
            f"post_id IN {within} GROUP BY 1, 2", "post_id",
        )  # fmt: skip
        muted = grouped(
            f"SELECT ref FROM mutes WHERE user_id = :v AND kind = 'post' AND ref IN {within}", "ref"
        )
        gids = dumps(list({r["group_id"] for r in rows if r["group_id"]}))
        groups = {
            g["id"]: g
            for g in self.db.rows(
                "SELECT g.id, g.name, g.visibility, g.official, (SELECT role FROM group_members m "
                "WHERE m.group_id = g.id AND m.user_id = ? AND m.status = 'active') AS role FROM "
                "groups g WHERE g.id IN (SELECT value FROM json_each(?))",
                w.user,
                gids,
            )
        }
        followed = {x["followee_id"] for x in self.db.rows(
            "SELECT followee_id FROM follows WHERE follower_id = ? AND status = 'active'",
            w.user)} if len(rows) else set()  # fmt: skip
        out = []
        for r in rows:
            pid = r["id"]
            d = json.loads(r["data"])
            g = groups.get(r["group_id"])
            body = r["body"]
            cut = not full and len(body) > 700
            by_id = {x["id"]: self.svc.shares.to_json(x, full=False) for x in atts.get(pid, [])}
            late = {u["attachment_id"] for u in ups.get(pid, [])}
            me = r["author_id"] == w.user
            total = sum(v["n"] for v in votes.get(pid, []))
            voted = next((v["option"] for v in votes.get(pid, []) if v["me"]), None)
            post: dict[str, Any] = {
                "id": pid,
                "type": r["type"],
                "title": r["title"],
                "body": body[:700].rsplit(" ", 1)[0] + "…" if cut else body,
                "cut": cut,
                "fields": d.get("fields", {}),
                "author": cards[r["author_id"]]
                | {"followed": r["author_id"] in followed, "me": me},
                "audience": r["audience"],
                "group": g and {"id": g["id"], "name": g["name"], "official": bool(g["official"])},
                "status": r["status"],
                "symbol": r["symbol"],
                "tf": r["tf"],
                "lesson": self.svc.lesson(r["lesson_id"]) if r["lesson_id"] else None,
                "tags": [t["tag"] for t in tags.get(pid, [])],
                "beginner": bool(r["beginner"]),
                "ai": bool(r["ai"]),
                "announcement": bool(r["announcement"]),
                "pinned": r["pinned_at"] is not None,
                "accepted": r["accepted_id"],
                "resolved": bool(r["resolved"]),
                "money_note": MONEY_NOTE if d.get("money") else None,
                "created_at": r["created_at"],
                "edited_at": r["edited_at"],
                "attachments": [x for i, x in by_id.items() if i not in late],
                "updates": [
                    {
                        "id": u["id"], "kind": u["kind"], "body": u["body"],
                        "at": u["created_at"], "chart": by_id.get(u["attachment_id"]),
                    }
                    for u in ups.get(pid, [])
                ],
                "reactions": {x["reaction"]: x["n"] for x in reacts.get(pid, [])},
                "my_reaction": mine[pid][0]["reaction"] if pid in mine else None,
                "comments": talk[pid][0]["n"] if pid in talk else 0,
                "saved": pid in saved,
                "collection": saved[pid][0]["collection_id"] if pid in saved else None,
                "muted": pid in muted,
                "can": {
                    "edit": me and r["status"] not in ("removed",) and r["type"] != "room",
                    "moderate": bool(g and not me and role_can(g["role"], "moderate")),
                    "pin": bool(g and role_can(g["role"], "pin")),
                },
            }  # fmt: skip
            if r["type"] == "poll":
                n = {v["option"]: v["n"] for v in votes.get(pid, [])}
                show = voted is not None or me
                post["poll"] = {
                    "options": [
                        {"text": o, "votes": n.get(i, 0) if show else None}
                        for i, o in enumerate(d.get("options", []))
                    ],
                    "total": total, "voted": voted,
                }  # fmt: skip
            out.append(post)
        return out

    # ---------------------------------------------------------------------------------- drafts
    def drafts(self, user: str) -> list[dict[str, Any]]:
        out = []
        for r in self.db.rows(
            "SELECT * FROM drafts WHERE user_id = ? ORDER BY updated_at DESC", user
        ):
            d = json.loads(r["data"])
            ids = d.get("attachments", [])
            d["attachment_data"] = [
                self.svc.shares.to_json(a, full=False)
                for a in self.db.rows(
                    "SELECT * FROM attachments WHERE owner_id = ? AND post_id IS NULL AND id IN "
                    "(SELECT value FROM json_each(?))", user, dumps(ids),
                )
            ]  # fmt: skip
            d["attachments"] = [a["id"] for a in d["attachment_data"]]
            out.append({"id": r["id"], "ai": bool(r["ai"]), "updated_at": r["updated_at"],
                        "data": d})  # fmt: skip
        return out

    def save_draft(
        self, user: str, data: dict[str, Any], did: str | None = None, ai: bool = False
    ) -> dict[str, Any]:
        """Unfinished posts. Only their author can ever read them; nothing is checked yet except
        the size, because everything is checked when it is published."""
        self.svc.access.writer(user)
        if len(dumps(data)) > 40_000:
            raise invalid("too_large", "The draft is too long")
        now = self.svc.wall()
        with self.db.tx():
            if did is None:
                n = self.db.one("SELECT COUNT(*) FROM drafts WHERE user_id = ?", user)
                if n >= cat.LIMITS["drafts"]:
                    raise invalid("too_many", "You have 30 drafts. Delete one first.")
                did = new_id("drf")
                self.db.run("INSERT INTO drafts VALUES (?,?,?,?,?,?)", did, user, dumps(data),
                            int(ai), now, now)  # fmt: skip
            elif not self.db.run(
                "UPDATE drafts SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                dumps(data), now, did, user,
            ).rowcount:  # fmt: skip
                raise not_found("draft")
        return {"id": did, "saved_at": now}

    def delete_draft(self, user: str, did: str) -> None:
        self.db.run("DELETE FROM drafts WHERE id = ? AND user_id = ?", did, user)
