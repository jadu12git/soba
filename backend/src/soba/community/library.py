"""Private bookmarks and copies of strategies into one's own playbook."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import VISIBLE, Viewer
from soba.community.db import dumps, new_id
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community


class Library:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    # ----------------------------------------------------------------------------------- saved
    def _collection(self, user: str, cid: str | None) -> None:
        if cid is not None and not self.db.row(
            "SELECT 1 FROM collections WHERE id = ? AND user_id = ?", cid, user
        ):
            raise not_found("collection")

    def save(self, w: Viewer, pid: str, collection: str | None) -> None:
        self.svc.access.writer(w.user)
        self.svc.access.post(w, pid)
        self._collection(w.user, collection)
        self.db.run(
            "INSERT INTO saved VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET collection_id = "
            "excluded.collection_id",
            w.user, pid, collection, self.svc.wall(),
        )  # fmt: skip

    def unsave(self, user: str, pid: str) -> None:
        self.db.run("DELETE FROM saved WHERE user_id = ? AND post_id = ?", user, pid)

    def saved(self, w: Viewer, collection: str | None, offset: int) -> dict[str, Any]:
        """A saved post that is no longer yours to see is counted, not shown."""
        self._collection(w.user, None if collection == "none" else collection)
        cond = {None: "1", "none": "s.collection_id IS NULL"}.get(
            collection, "s.collection_id = :c"
        )
        a = dict(w.args) | {"c": collection}
        rows = self.db.rows(
            "SELECT p.* FROM saved s JOIN posts p ON p.id = s.post_id WHERE s.user_id = :v AND "
            f"{cond} AND {VISIBLE} ORDER BY s.created_at DESC LIMIT 16 OFFSET :o",
            o=max(0, offset), **a,
        )  # fmt: skip
        hidden = self.db.one(
            "SELECT COUNT(*) FROM saved s JOIN posts p ON p.id = s.post_id WHERE s.user_id = :v "
            f"AND {cond} AND NOT {VISIBLE}", **a,
        )  # fmt: skip
        return {
            "items": self.svc.posts.many(w, rows[:15]),
            "next": offset + 15 if len(rows) > 15 else None,
            "unavailable": hidden,
            "collections": self.collections(w.user),
        }

    def collections(self, user: str) -> list[dict[str, Any]]:
        return [
            {"id": r["id"], "name": r["name"], "posts": r["n"]}
            for r in self.db.rows(
                "SELECT c.id, c.name, (SELECT COUNT(*) FROM saved s WHERE s.collection_id = c.id) "
                "AS n FROM collections c WHERE c.user_id = ? ORDER BY c.name COLLATE NOCASE", user,
            )
        ]  # fmt: skip

    def add_collection(self, user: str, name: str) -> dict[str, Any]:
        self.svc.access.writer(user)
        name = tx.line(name, "Name", 60, True)
        if len(self.collections(user)) >= cat.LIMITS["collections"]:
            raise invalid("too_many", "You have 50 collections")
        self._free(user, name)
        cid = new_id("col")
        self.db.run("INSERT INTO collections VALUES (?,?,?,?)", cid, user, name, self.svc.wall())
        return {"id": cid, "name": name, "posts": 0}

    def _free(self, user: str, name: str) -> None:
        if self.db.row("SELECT 1 FROM collections WHERE user_id = ? AND name = ?", user, name):
            raise conflict("exists", "You already have a collection with this name")

    def rename_collection(self, user: str, cid: str, name: str) -> None:
        self._collection(user, cid)
        name = tx.line(name, "Name", 60, True)
        self._free(user, name)
        self.db.run("UPDATE collections SET name = ? WHERE id = ?", name, cid)

    def delete_collection(self, user: str, cid: str) -> None:
        """The posts stay saved, without a collection."""
        self._collection(user, cid)
        self.db.run("DELETE FROM collections WHERE id = ?", cid)

    # ------------------------------------------------------------------------------ strategies
    def copy_strategy(self, w: Viewer, pid: str) -> dict[str, Any]:
        """A private, editable copy in the reader's playbook. Text only: no order, no account."""
        self.svc.access.writer(w.user)
        p = self.svc.access.post(w, pid)
        a = self.db.row(
            "SELECT * FROM attachments WHERE post_id = ? AND kind = 'strategy' ORDER BY position",
            pid,
        )
        if a is None:
            raise not_found("strategy")
        d = json.loads(a["data"])
        if a["owner_id"] == w.user:
            raise conflict("own", "This is your own strategy. It is already in your playbook.")
        if not d["allow_copy"]:
            raise forbidden("no_copy", "The author doesn't allow copies. You can save the post.")
        done = self.db.row(
            "SELECT setup_id FROM strategy_copies WHERE user_id = ? AND post_id = ?", w.user, pid
        )
        mine = {x["id"] for x in self.svc.journal.templates(w.user, "setup", True)["mine"]}
        if done is not None and done["setup_id"] in mine:
            return {"setup_id": done["setup_id"], "existing": True}
        author = self.svc.people.card(p["author_id"])
        body = {x["id"]: x["value"] for x in d["parts"]}
        setup = self.svc.journal.save_template(
            w.user, "setup",
            {"name": d["title"][:60], **body,
             "note": f"Copied from {author['username']} (SOBA community)."},
        )  # fmt: skip
        self.db.run(
            "INSERT OR REPLACE INTO strategy_copies VALUES (?,?,?,?,?,?)",
            w.user, setup["id"], pid, p["author_id"], dumps({"name": d["title"], **body}),
            self.svc.wall(),
        )  # fmt: skip
        return {"setup_id": setup["id"], "existing": False}

    def compare(self, user: str, setup_id: str) -> dict[str, Any]:
        """My version next to the one I copied."""
        from soba.community.shares import STRATEGY_FIELDS

        r = self.db.row(
            "SELECT * FROM strategy_copies WHERE user_id = ? AND setup_id = ?", user, setup_id
        )
        mine = next(
            (x for x in self.svc.journal.templates(user, "setup", True)["mine"]
             if x["id"] == setup_id), None,
        )  # fmt: skip
        if r is None or mine is None:
            raise not_found("copied strategy")
        o = json.loads(r["original"])
        w = self.svc.access.viewer(user)
        rows = [
            {"id": k, "label": label, "original": o.get(k), "mine": mine.get(k),
             "changed": (o.get(k) or None) != (mine.get(k) or None)}
            for k, (label, _) in [("name", ("Name", "text")), *STRATEGY_FIELDS.items()]
            if o.get(k) or mine.get(k)
        ]  # fmt: skip
        return {
            "setup_id": setup_id,
            "name": mine["name"],
            "author": self.svc.people.card(r["author_id"]),
            "post": r["post_id"] if self.svc.access.sees(w, r["post_id"]) else None,
            "copied_at": r["created_at"],
            "rows": rows,
        }

    def copies(self, user: str) -> list[dict[str, Any]]:
        rows = self.db.rows(
            "SELECT * FROM strategy_copies WHERE user_id = ? ORDER BY created_at DESC", user
        )
        names = {x["id"]: x["name"] for x in self.svc.journal.templates(user, "setup", True)[
            "mine"]}  # fmt: skip
        cards = self.svc.people.cards(r["author_id"] for r in rows)
        return [
            {"setup_id": r["setup_id"], "name": names[r["setup_id"]],
             "author": cards[r["author_id"]], "copied_at": r["created_at"]}
            for r in rows if r["setup_id"] in names
        ]  # fmt: skip
