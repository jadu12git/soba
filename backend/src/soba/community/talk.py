"""Comments, structured reviews, answers and reactions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community import safety
from soba.community.access import NO_BLOCK, Viewer, role_can
from soba.community.db import Row, dumps, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community

PAGE = 20
THREAD = 60  # replies loaded with a page of top-level comments
SORTS = ("helpful", "latest", "oldest")
GOOD = "('helpful', 'insightful')"


class Talk:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    # --------------------------------------------------------------------------------- writing
    def add(self, user: str, pid: str, b: dict[str, Any], key: str | None = None) -> dict[str, Any]:
        self.svc.access.writer(user)
        w = self.svc.access.viewer(user)
        if (ref := self.svc.guard.done(user, key, "comment")) is not None:
            return self.one(w, ref)
        p = self.svc.access.post(w, pid)
        if p["status"] != "published":
            raise conflict("closed", "This post can't be commented on now")
        if p["group_id"] is not None:
            self.svc.access.need(user, p["group_id"], "post")
        body = tx.text(b.get("body"), "Comment", cat.LIMITS["comment"], True)
        review = b.get("review") or None
        if review is not None and (p["type"] != "idea" or review not in cat.REVIEW_TOPICS):
            raise invalid("not_a_review", "Structured reviews belong to chart ideas")
        if review is not None and p["author_id"] == user:
            raise invalid("own_idea", "Use an update to add to your own idea")
        if review is not None and len(body) < 40:
            raise invalid("too_short", "Explain your point in a sentence or two (40 characters)")
        parent = None
        if b.get("parent_id"):
            parent = self.db.row(
                "SELECT * FROM comments WHERE id = ? AND post_id = ?", b["parent_id"], pid
            )
            if parent is None or parent["status"] != "published":
                raise conflict("gone", "The comment you are answering is no longer there")
            if self.svc.access.blocked(user, parent["author_id"]):
                raise not_found("comment")
        note = b.get("note_id") or None
        if note is not None and not self.db.row(
            "SELECT 1 FROM room_notes WHERE id = ? AND room_id = ? AND removed_by IS NULL", note,
            pid,
        ):  # fmt: skip
            raise not_found("annotation")
        verdict = self.svc.guard.text(w, [body], p["symbol"])
        digest = safety.text_hash(body)
        self.svc.guard.duplicate(user, "comments", digest, cat.HOUR)
        self.svc.guard.rate(user, "comment")
        names = self.svc.notes.mentioned(w, safety.mentions(body))
        cid, now = new_id("com"), self.svc.wall()
        up = parent
        if parent is not None and parent["depth"] >= cat.LIMITS["depth"]:
            up = self.db.row("SELECT * FROM comments WHERE id = ?", parent["parent_id"])
        with self.db.tx():
            self.db.run(
                "INSERT INTO comments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                cid, pid, up["id"] if up else None, up["root_id"] if up else cid,
                up["depth"] + 1 if up else 0, user, body, review, note,
                "pending" if verdict.hold else "published", digest, now,
            )  # fmt: skip
            self.svc.guard.remember(user, key, "comment", cid)
            if verdict.hold:
                self.svc.mod.hold("comment", cid, user, verdict.hold)
            else:
                told = {user}
                data = {"title": p["title"], "comment": cid}
                if parent is not None and parent["author_id"] not in told:
                    told.add(parent["author_id"])
                    self.svc.notes.add(parent["author_id"], "comment", f"reply:{pid}", user,
                                       data | {"what": "reply"}, ("post", pid))  # fmt: skip
                if p["author_id"] not in told:
                    told.add(p["author_id"])
                    self.svc.notes.add(p["author_id"], "comment", f"post:{pid}", user,
                                       data | {"what": "review" if review else "comment"},
                                       ("post", pid))  # fmt: skip
                for u in names:
                    if u not in told and self.svc.access.sees(self.svc.access.viewer(u), pid):
                        self.svc.notes.add(u, "mention", pid, user, data, ("post", pid))
        self.svc.changed(pid, {"comment": cid})
        self.svc.rep.check(user)
        return self.one(w, cid)

    def _mine(self, user: str, cid: str) -> Row:
        r = self.db.row(
            "SELECT * FROM comments WHERE id = ? AND author_id = ? AND status IN ('published', "
            "'pending')",
            cid, user,
        )  # fmt: skip
        if r is None:
            raise not_found("comment")
        return r

    def edit(self, user: str, cid: str, raw: str) -> dict[str, Any]:
        self.svc.access.writer(user)
        r = self._mine(user, cid)
        w = self.svc.access.viewer(user)
        p = self.svc.access.post(w, r["post_id"])
        body = tx.text(raw, "Comment", cat.LIMITS["comment"], True)
        verdict = self.svc.guard.text(w, [body], p["symbol"])
        with self.db.tx():
            self.db.run(
                "UPDATE comments SET body = ?, text_hash = ?, edited_at = ?, status = ? WHERE "
                "id = ?",
                body, safety.text_hash(body), self.svc.wall(),
                "pending" if verdict.hold else r["status"], cid,
            )  # fmt: skip
            if verdict.hold:
                self.svc.mod.hold("comment", cid, user, verdict.hold)
        self.svc.changed(r["post_id"], {"comment": cid})
        return self.one(w, cid)

    def delete(self, user: str, cid: str) -> None:
        """The words go at once. The place stays when there are replies under it."""
        r = self._mine(user, cid)
        self.take_out(r, "deleted")

    def take_out(self, r: Row, status: str) -> None:
        with self.db.tx():
            self.db.run(
                "UPDATE comments SET status = ?, body = CASE WHEN ? = 'deleted' THEN '' ELSE body "
                "END WHERE id = ?",
                status, status, r["id"],
            )  # fmt: skip
            self.db.run(
                "UPDATE posts SET accepted_id = NULL, resolved = 0 WHERE id = ? AND "
                "accepted_id = ?",
                r["post_id"], r["id"],
            )  # fmt: skip
            if status == "deleted":
                self.db.run(
                    "DELETE FROM reactions WHERE target_kind = 'comment' AND target_id = ?", r["id"]
                )
        self.svc.changed(r["post_id"], {"comment": r["id"]})

    # --------------------------------------------------------------------------------- answers
    def accept(self, user: str, pid: str, cid: str | None) -> dict[str, Any]:
        """The choice of the person who asked. It says that it helped them, not that it is right."""
        self.svc.access.writer(user)
        p = self.svc.access.own_post(user, pid)
        w = self.svc.access.viewer(user)
        self.svc.access.post(w, pid)
        if p["type"] != "question":
            raise invalid("not_a_question", "Only questions have an accepted answer")
        helper = None
        if cid is not None:
            c = self.db.row(
                "SELECT * FROM comments WHERE id = ? AND post_id = ? AND status = 'published'",
                cid, pid,
            )  # fmt: skip
            if c is None:
                raise not_found("comment")
            if c["author_id"] == user:
                raise invalid("own_answer", "Mark the question as solved instead")
            helper = c["author_id"]
            self.svc.notes.add(
                helper, "reaction", f"accepted:{cid}", user,
                {"what": "accepted", "title": p["title"]}, ("post", pid),
            )  # fmt: skip
        self.db.run(
            "UPDATE posts SET accepted_id = ?, resolved = ? WHERE id = ?", cid,
            1 if cid else p["resolved"], pid,
        )  # fmt: skip
        self.svc.changed(pid)
        if helper is not None:
            self.svc.rep.check(helper)
        return self.svc.posts.detail(w, pid)

    def resolve(self, user: str, pid: str, on: bool) -> dict[str, Any]:
        self.svc.access.writer(user)
        p = self.svc.access.own_post(user, pid)
        if p["type"] != "question":
            raise invalid("not_a_question", "Only questions can be solved")
        self.db.run("UPDATE posts SET resolved = ? WHERE id = ?", int(on), pid)
        self.svc.changed(pid)
        return self.svc.posts.detail(self.svc.access.viewer(user), pid)

    # ------------------------------------------------------------------------------- reactions
    def react(self, user: str, kind: str, ref: str, reaction: str | None) -> dict[str, Any]:
        """One reaction per person and target. Sending the same one again changes nothing."""
        self.svc.access.writer(user)
        w = self.svc.access.viewer(user)
        if reaction is not None and reaction not in cat.REACTIONS:
            raise invalid("unknown_reaction", "Unknown reaction")
        if kind == "post":
            p = self.svc.access.post(w, ref)
            pid, author, title = ref, p["author_id"], p["title"]
        else:
            c = self.db.row("SELECT * FROM comments WHERE id = ? AND status = 'published'", ref)
            if c is None or self.svc.access.blocked(user, c["author_id"]):
                raise not_found("comment")
            p = self.svc.access.post(w, c["post_id"])
            pid, author, title = c["post_id"], c["author_id"], p["title"]
        if author == user and reaction is not None:
            raise invalid("own", "You can't react to your own contribution")
        old = self.db.one(
            "SELECT reaction FROM reactions WHERE user_id = ? AND target_kind = ? AND "
            "target_id = ?", user, kind, ref,
        )  # fmt: skip
        if old != reaction:
            if reaction is None:
                self.db.run(
                    "DELETE FROM reactions WHERE user_id = ? AND target_kind = ? AND "
                    "target_id = ?", user, kind, ref,
                )  # fmt: skip
            else:
                self.svc.guard.rate(user, "reaction")
                with self.db.tx():
                    self.db.run(
                        "INSERT INTO reactions VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET "
                        "reaction = excluded.reaction, created_at = excluded.created_at",
                        user, kind, ref, author, reaction, self.svc.wall(),
                    )  # fmt: skip
                    if reaction in ("helpful", "insightful") and author != "official":
                        self.svc.notes.add(
                            author, "reaction", f"{kind}:{ref}", user,
                            {"what": reaction, "title": title}, ("post", pid),
                        )  # fmt: skip
                self.svc.rep.check(author)
            self.svc.changed(pid, {"reaction": ref})
        rows = self.db.rows(
            "SELECT reaction, COUNT(*) AS n FROM reactions WHERE target_kind = ? AND "
            "target_id = ? GROUP BY 1", kind, ref,
        )  # fmt: skip
        return {"reactions": {r["reaction"]: r["n"] for r in rows}, "my_reaction": reaction}

    # --------------------------------------------------------------------------------- reading
    def one(self, w: Viewer, cid: str) -> dict[str, Any]:
        r = self.db.row("SELECT * FROM comments WHERE id = ?", cid)
        if r is None:
            raise not_found("comment")
        p = self.svc.access.post(w, r["post_id"])
        return self._json(w, p, [r])[0]

    def page(
        self, w: Viewer, pid: str, sort: str = "helpful", cursor: str | None = None
    ) -> dict[str, Any]:
        """Top-level comments by page, each with its replies (oldest first)."""
        p = self.svc.access.post(w, pid)
        if sort not in SORTS:
            raise invalid("unknown_sort", "Unknown order")
        try:
            offset = int(cursor or 0)
        except ValueError:
            raise invalid("bad_cursor", "The list has changed. Load it again.") from None
        order = {
            "helpful": "(c.id = :accepted) DESC, good DESC, c.created_at, c.rowid",
            "latest": "c.created_at DESC, c.rowid DESC",
            "oldest": "c.created_at, c.rowid",
        }[sort]
        seen = self._seen()
        good = (
            "(SELECT COUNT(*) FROM reactions r WHERE r.target_kind = 'comment' AND r.target_id = "
            f"c.id AND r.reaction IN {GOOD}) AS good"
        )
        a = {"p": pid, "v": w.user, "o": max(0, offset), "n": PAGE + 1}
        if sort == "helpful":
            a["accepted"] = p["accepted_id"] or ""
        roots = self.db.rows(
            f"SELECT c.*, {good} FROM comments c WHERE c.post_id = :p AND c.depth = 0 AND ({seen} "
            "OR EXISTS (SELECT 1 FROM comments k WHERE k.root_id = c.id AND k.id != c.id AND "
            f"k.status = 'published')) ORDER BY {order} LIMIT :n OFFSET :o",
            **a,
        )
        page = roots[:PAGE]
        replies = self.db.rows(
            f"SELECT c.*, {good}, ROW_NUMBER() OVER (PARTITION BY c.root_id ORDER BY c.created_at, "
            "c.rowid) AS nr FROM comments c WHERE c.depth > 0 AND c.root_id IN (SELECT value FROM "
            "json_each(:roots)) ORDER BY c.created_at, c.rowid LIMIT 2000",
            roots=dumps([r["id"] for r in page]),
        )
        shown = [r for r in replies if r["nr"] <= THREAD]
        items = self._json(w, p, [*page, *shown])
        more = {r["root_id"] for r in replies if r["nr"] > THREAD}
        for x in items:
            if x["id"] in more:
                x["more"] = True
        return {"items": items, "next": str(offset + PAGE) if len(roots) > PAGE else None,
                "sort": sort}  # fmt: skip

    def thread(self, w: Viewer, cid: str, after: int) -> dict[str, Any]:
        """The rest of one long thread."""
        root = self.db.row("SELECT * FROM comments WHERE id = ? AND depth = 0", cid)
        if root is None:
            raise not_found("comment")
        p = self.svc.access.post(w, root["post_id"])
        rows = self.db.rows(
            "SELECT * FROM comments WHERE root_id = ? AND depth > 0 ORDER BY created_at, rowid "
            "LIMIT 101 OFFSET ?", cid, max(0, after),
        )  # fmt: skip
        return {"items": self._json(w, p, rows[:100]),
                "next": after + 100 if len(rows) > 100 else None}  # fmt: skip

    @staticmethod
    def _seen() -> str:
        return (
            "((c.status = 'published' OR (c.status = 'pending' AND c.author_id = :v)) AND "
            + NO_BLOCK.format(x="c.author_id")
            + ")"
        )

    def _json(self, w: Viewer, p: Row, rows: list[Row]) -> list[dict[str, Any]]:
        ids = dumps([r["id"] for r in rows])
        blocked = {
            r["id"]
            for r in self.db.rows(
                "SELECT c.id FROM comments c WHERE c.id IN (SELECT value FROM json_each(:ids)) "
                f"AND NOT {NO_BLOCK.format(x='c.author_id')}", ids=ids, v=w.user,
            )
        }  # fmt: skip
        muted = {
            r["ref"] for r in self.db.rows(
                "SELECT ref FROM mutes WHERE user_id = ? AND kind = 'user'", w.user)
        }  # fmt: skip
        cards = self.svc.people.cards(r["author_id"] for r in rows)
        counts: dict[str, dict[str, int]] = {}
        for r in self.db.rows(
            "SELECT target_id, reaction, COUNT(*) AS n FROM reactions WHERE target_kind = "
            "'comment' AND target_id IN (SELECT value FROM json_each(?)) GROUP BY 1, 2", ids,
        ):  # fmt: skip
            counts.setdefault(r["target_id"], {})[r["reaction"]] = r["n"]
        mine = {
            r["target_id"]: r["reaction"]
            for r in self.db.rows(
                "SELECT target_id, reaction FROM reactions WHERE user_id = ? AND target_kind = "
                "'comment' AND target_id IN (SELECT value FROM json_each(?))", w.user, ids,
            )
        }  # fmt: skip
        role = self.svc.access.role(p["group_id"], w.user) if p["group_id"] else None
        out: list[dict[str, Any]] = []
        for r in rows:
            me = r["author_id"] == w.user
            open_ = (r["status"] == "published" or (r["status"] == "pending" and me)) and (
                r["id"] not in blocked
            )
            base: dict[str, Any] = {
                "id": r["id"], "post_id": r["post_id"], "parent_id": r["parent_id"],
                "root_id": r["root_id"], "depth": r["depth"], "created_at": r["created_at"],
            }  # fmt: skip
            if not open_:
                # Why a place is empty is not told apart for blocks, or a block could be noticed.
                gone = "removed" if r["status"] == "removed" else "deleted"
                if r["status"] == "published" or r["status"] == "pending":
                    gone = "unavailable"
                out.append(base | {"gone": gone})
                continue
            out.append(base | {
                "gone": None,
                "author": cards[r["author_id"]] | {"me": me},
                "by_author": r["author_id"] == p["author_id"],
                "body": r["body"],
                "review": r["review"],
                "note_id": r["note_id"],
                "status": r["status"],
                "edited_at": r["edited_at"],
                "accepted": p["accepted_id"] == r["id"],
                "muted": r["author_id"] in muted,
                "reactions": counts.get(r["id"], {}),
                "my_reaction": mine.get(r["id"]),
                "can": {
                    "edit": me,
                    "accept": p["type"] == "question" and p["author_id"] == w.user and not me,
                    "moderate": not me and role_can(role, "moderate"),
                },
            })  # fmt: skip
        return out

    def group_remove(self, user: str, cid: str, reason: str) -> None:
        """A moderator of the group takes a comment out of the group's discussion."""
        r = self.db.row("SELECT * FROM comments WHERE id = ? AND status != 'deleted'", cid)
        if r is None:
            raise not_found("comment")
        p = self.svc.access.post(self.svc.access.viewer(user), r["post_id"])
        if p["group_id"] is None:
            raise forbidden("not_permitted", "Only moderators of a group can do this")
        self.svc.access.need(user, p["group_id"], "moderate")
        self.svc.mod.group_removal(user, p["group_id"], "comment", cid, reason)
