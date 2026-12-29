"""Reports, decisions, suspensions and appeals.

A program never removes anything and never punishes anybody: it can only hold a new text back until
a person has read it. The number of reports changes the place in the queue, not the outcome. Every
decision is written to a log that the database refuses to change, with a reason the person gets to
read. Who reported something is never told to them.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import Viewer
from soba.community.db import Row, dumps
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.community.safety import Rule
from soba.community.talk import GOOD
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.service import Community

KINDS = ("post", "comment", "profile", "group", "event", "message", "note")
HARMFUL = ("scam", "harassment", "privacy", "impersonation")  # these stand first in the queue
CONTENT = {
    "post": ("restrict", "remove", "restore", "approve"),
    "comment": ("remove", "restore", "approve"),
    "group": ("remove", "restore"),
    "event": ("remove",),
    "message": ("remove",),
    "note": ("remove",),
    "profile": ("clear_profile", "clear_name"),
}
PEOPLE = ("warn", "suspend", "ban", "lift")
KEEP_EVIDENCE = 180 * cat.DAY


class Moderation:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def is_moderator(self, user: str) -> bool:
        return user in self.svc.moderators

    def _need(self, user: str) -> None:
        # The same answer as for a page that doesn't exist.
        if not self.is_moderator(user):
            raise not_found("page")

    # ----------------------------------------------------------------------------- suspensions
    def suspension(self, user: str) -> dict[str, Any] | None:
        r = self.db.row(
            "SELECT s.until, s.action_id, a.reason FROM suspensions s JOIN mod_actions a ON a.id = "
            "s.action_id WHERE s.user_id = ? AND (s.until IS NULL OR s.until > ?)",
            user, self.svc.wall(),
        )  # fmt: skip
        return None if r is None else {
            "until": r["until"], "reason": r["reason"], "action": r["action_id"]}  # fmt: skip

    def check_suspended(self, user: str) -> None:
        if self.suspension(user) is not None:
            raise forbidden(
                "suspended", "You can read, but not write, while your community access is suspended"
            )

    # --------------------------------------------------------------------------------- reports
    def _target(self, kind: str, ref: str) -> tuple[str, dict[str, Any]]:
        """Whose it is, and a copy of what it says now."""
        if kind == "post":
            r = self.db.row("SELECT * FROM posts WHERE id = ? AND status != 'deleted'", ref)
            if r is not None:
                atts = self.db.rows("SELECT * FROM attachments WHERE post_id = ?", ref)
                return r["author_id"], {
                    "title": r["title"], "text": r["body"], "type": r["type"],
                    "fields": json.loads(r["data"]).get("fields", {}), "group": r["group_id"],
                    "attachments": [
                        {"id": a["id"], "kind": a["kind"], "verified": bool(a["verified"]),
                         "title": json.loads(a["data"]).get("title"), "media": a["media_id"]}
                        for a in atts
                    ],
                }  # fmt: skip
        elif kind == "comment":
            r = self.db.row("SELECT * FROM comments WHERE id = ? AND status != 'deleted'", ref)
            if r is not None:
                return r["author_id"], {"text": r["body"], "post": r["post_id"]}
        elif kind == "profile":
            r = self.svc.people.row(ref)
            if r is not None:
                c = self.svc.people.card(ref)
                return ref, {"title": f"{c['name']} (@{c['username']})", "text": r["bio"]}
        elif kind == "group":
            r = self.db.row("SELECT * FROM groups WHERE id = ?", ref)
            if r is not None:
                owner = self.db.one(
                    "SELECT user_id FROM group_members WHERE group_id = ? AND role = 'owner'", ref
                )
                return owner or "official", {
                    "title": r["name"], "text": f"{r['description']}\n\n{r['rules']}"}  # fmt: skip
        elif kind == "event":
            r = self.db.row("SELECT * FROM events WHERE id = ?", ref)
            if r is not None:
                return r["organizer_id"], {"title": r["title"], "text": r["description"]}
        elif kind == "note":
            r = self.db.row("SELECT * FROM room_notes WHERE id = ?", ref)
            if r is not None:
                return r["author_id"], {"text": r["label"], "post": r["room_id"]}
        elif kind == "message":
            r = self.db.row("SELECT * FROM messages WHERE id = ? AND status = 'sent'", ref)
            if r is not None:
                # The reported message and up to 4 before it; nothing else of the conversation.
                near = self.db.rows(
                    "SELECT * FROM messages WHERE conversation_id = ? AND seq BETWEEN ? AND ? "
                    "ORDER BY seq", r["conversation_id"], r["seq"] - 4, r["seq"],
                )  # fmt: skip
                return r["sender_id"], {"text": r["body"], "context": [
                    {"from": "reported person" if m["sender_id"] == r["sender_id"] else "reporter",
                     "text": m["body"]} for m in near]}  # fmt: skip
        raise not_found(kind)

    def _may_see(self, w: Viewer, kind: str, ref: str) -> None:
        """People report what they can see, so a report can't be used to look for hidden ids."""
        if kind == "post":
            self.svc.access.post(w, ref)
        elif kind in ("comment", "note"):
            table, col = ("comments", "post_id") if kind == "comment" else ("room_notes", "room_id")
            pid = self.db.one(f"SELECT {col} FROM {table} WHERE id = ?", ref)
            self.svc.access.post(w, pid or "")
        elif kind == "group":
            self.svc.access.group(w.user, ref)
        elif kind == "event":
            self.svc.events.view(w, ref)
        elif kind == "message":
            cid = self.db.one("SELECT conversation_id FROM messages WHERE id = ?", ref)
            if not self.db.row("SELECT 1 FROM conversations WHERE id = ? AND ? IN (a_id, b_id)",
                               cid, w.user):  # fmt: skip
                raise not_found("message")

    def report(
        self, user: str, kind: str, ref: str, category: str, text: str = ""
    ) -> dict[str, Any]:
        """One per person and thing. The answer is the same whether it is new or repeated."""
        self.svc.access.writer(user)
        if kind not in KINDS or category not in cat.REPORTS:
            raise invalid("unknown_category", "Choose what is wrong")
        w = self.svc.access.viewer(user)
        if kind == "profile":
            ref = self.svc.people.user_of(ref)
        self._may_see(w, kind, ref)
        owner, evidence = self._target(kind, ref)
        if owner == user:
            raise invalid("own", "This is yours. You can edit or delete it.")
        body = tx.text(text, "Explanation", cat.LIMITS["report"])
        if self.db.row(
            "SELECT 1 FROM reports WHERE reporter_id = ? AND target_kind = ? AND target_id = ?",
            user, kind, ref,
        ) is None:  # fmt: skip
            self.svc.guard.rate(user, "report")
            self.db.run(
                "INSERT OR IGNORE INTO reports (reporter_id, target_kind, target_id, target_user, "
                "category, text, evidence, status, created_at) VALUES (?,?,?,?,?,?,?,'open',?)",
                user, kind, ref, owner, category, body, dumps(evidence), self.svc.wall(),
            )  # fmt: skip
        return {"received": True, "text": "Thank you. A moderator will look at it. The person you "
                "reported is not told who reported them."}  # fmt: skip

    def hold(self, kind: str, ref: str, user: str, rule: Rule | None) -> None:
        """SOBA's own check asks a moderator to read something before others see it."""
        _, evidence = self._target(kind, ref)
        if self.db.row(
            "SELECT 1 FROM reports WHERE reporter_id IS NULL AND target_kind = ? AND target_id = ? "
            "AND status = 'open'", kind, ref,
        ):  # fmt: skip
            return
        text = (
            f"Held back by the automatic check ({rule.id})." if rule
            else "Changed by the author after a moderator had hidden it."
        )  # fmt: skip
        self.db.run(
            "INSERT INTO reports (reporter_id, target_kind, target_id, target_user, category, "
            "text, evidence, status, created_at) VALUES (NULL,?,?,?,?,?,?,'open',?)",
            kind, ref, user, rule.category if rule else "other", text, dumps(evidence),
            self.svc.wall(),
        )  # fmt: skip

    def mine(self, user: str) -> dict[str, Any]:
        """What I reported (with the outcome) and what was decided about me."""
        sent = [
            {"id": r["id"], "kind": r["target_kind"], "category": r["category"],
             "status": r["status"], "at": r["created_at"]}
            for r in self.db.rows(
                "SELECT * FROM reports WHERE reporter_id = ? ORDER BY id DESC LIMIT 50", user)
        ]  # fmt: skip
        decisions = [
            {"id": r["id"], "action": r["action"], "title": cat.ACTIONS[r["action"]],
             "category": r["category"], "reason": r["reason"], "kind": r["target_kind"],
             "at": r["created_at"], "until": r["until"], "appeal": r["status"],
             "answer": r["answer"],
             "can_appeal": r["status"] is None and r["action"] in (
                 "remove", "restrict", "warn", "suspend", "ban", "clear_profile", "clear_name")}
            for r in self.db.rows(
                "SELECT a.*, p.status, p.note AS answer FROM mod_actions a LEFT JOIN appeals p ON "
                "p.action_id = a.id WHERE a.target_user = ? AND a.action NOT IN ('dismiss', "
                "'view') ORDER BY a.id DESC LIMIT 50", user)
        ]  # fmt: skip
        return {"reports": sent, "decisions": decisions}

    # ----------------------------------------------------------------------------------- queue
    def queue(self, user: str, status: str = "open") -> dict[str, Any]:
        """Reports about the same thing are one case."""
        self._need(user)
        if status not in ("open", "acted", "dismissed"):
            raise invalid("unknown_status", "Unknown status")
        harmful = ", ".join(f"'{x}'" for x in HARMFUL)
        rows = self.db.rows(
            "SELECT target_kind, target_id, target_user, COUNT(*) AS n, COUNT(reporter_id) AS "
            "people, MIN(created_at) AS first, group_concat(DISTINCT category) AS categories, "
            f"MAX(category IN ({harmful})) AS urgent, MAX(id) AS last FROM reports WHERE status = "
            "? GROUP BY 1, 2 ORDER BY urgent DESC, first LIMIT 100", status,
        )  # fmt: skip
        cards = self.svc.people.cards(r["target_user"] for r in rows)
        out = []
        for r in rows:
            e = json.loads(self.db.one("SELECT evidence FROM reports WHERE id = ?", r["last"]))
            out.append({
                "kind": r["target_kind"], "id": self._public(r["target_kind"], r["target_id"]),
                "person": cards[r["target_user"]], "reports": r["n"], "people": r["people"],
                "automatic": r["people"] < r["n"], "categories": r["categories"].split(","),
                "first": r["first"], "urgent": bool(r["urgent"]),
                "excerpt": (e.get("title") or e.get("text") or "")[:160],
                "own": r["target_user"] == user,
            })  # fmt: skip
        return {
            "items": out,
            "open": self.db.one(
                "SELECT COUNT(*) FROM (SELECT 1 FROM reports WHERE status = 'open' GROUP BY "
                "target_kind, target_id)"
            ),
            "appeals": self.db.one("SELECT COUNT(*) FROM appeals WHERE status = 'open'"),
        }

    def _public(self, kind: str, ref: str) -> str:
        """Profiles are addressed by handle outside the server."""
        return self.svc.people.card(ref)["handle"] if kind == "profile" else ref

    def _private(self, kind: str, ref: str) -> str:
        return self.svc.people.user_of(ref) if kind == "profile" else ref

    def case(self, user: str, kind: str, ref: str) -> dict[str, Any]:
        """Everything for one decision, and nothing else: no accounts, no trades, no other
        messages. Opening it is written to the log."""
        self._need(user)
        ref = self._private(kind, ref)
        rows = self.db.rows(
            "SELECT * FROM reports WHERE target_kind = ? AND target_id = ? ORDER BY id", kind, ref
        )
        if not rows:
            raise not_found("case")  # moderators can't browse things nobody reported
        owner = rows[0]["target_user"]
        status: str | None = None
        now_: dict[str, Any] | None = None
        try:
            _, now_ = self._target(kind, ref)
            table = {"post": "posts", "comment": "comments", "group": "groups", "event": "events",
                     "message": "messages"}.get(kind)  # fmt: skip
            if table:
                status = self.db.one(f"SELECT status FROM {table} WHERE id = ?", ref)
        except Exception:
            status = "deleted"
        people = self.svc.people.cards([owner, *(r["reporter_id"] for r in rows
                                                 if r["reporter_id"])])  # fmt: skip
        self._log(user, "view", kind, ref, owner, "other", "", "")
        return {
            "kind": kind, "id": self._public(kind, ref), "person": people[owner],
            "own": owner == user, "status": status, "now": now_,
            "evidence": json.loads(rows[-1]["evidence"]),
            "reports": [
                {"id": r["id"], "category": r["category"], "text": r["text"],
                 "by": people[r["reporter_id"]] if r["reporter_id"] else None,
                 "at": r["created_at"], "status": r["status"]}
                for r in rows
            ],
            "history": self.history(user, owner),
            "suspension": self.suspension(owner),
            "actions": ["dismiss", *CONTENT[kind], *(PEOPLE if owner != "official" else ())],
        }  # fmt: skip

    def history(self, user: str, of: str) -> list[dict[str, Any]]:
        self._need(user)
        rows = self.db.rows(
            "SELECT * FROM mod_actions WHERE target_user = ? AND action != 'view' ORDER BY id DESC "
            "LIMIT 50", of,
        )  # fmt: skip
        return self._actions(rows)

    def _actions(self, rows: list[Row]) -> list[dict[str, Any]]:
        cards = self.svc.people.cards([x for r in rows for x in (r["moderator_id"],
                                                                r["target_user"])])  # fmt: skip
        return [
            {"id": r["id"], "action": r["action"], "kind": r["target_kind"],
             "person": cards[r["target_user"]], "by": cards[r["moderator_id"]],
             "category": r["category"], "reason": r["reason"], "note": r["note"],
             "until": r["until"], "at": r["created_at"]}
            for r in rows
        ]  # fmt: skip

    def log(self, user: str, before: int | None = None) -> dict[str, Any]:
        self._need(user)
        rows = self.db.rows(
            "SELECT * FROM mod_actions WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT 51",
            before, before,
        )  # fmt: skip
        return {"items": self._actions(rows[:50]),
                "before": rows[49]["id"] if len(rows) > 50 else None}  # fmt: skip

    # ------------------------------------------------------------------------------- decisions
    def _log(
        self, moderator: str, action: str, kind: str, ref: str, owner: str, category: str,
        reason: str, note: str, before: str = "", until: int | None = None,
    ) -> int:  # fmt: skip
        got = self.db.run(
            "INSERT INTO mod_actions (moderator_id, action, target_kind, target_id, target_user, "
            "category, reason, note, before, until, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            moderator, action, kind, ref, owner, category, reason, note, before, until,
            self.svc.wall(),
        )  # fmt: skip
        assert got.lastrowid is not None
        return got.lastrowid

    def act(self, user: str, kind: str, ref: str, b: dict[str, Any]) -> dict[str, Any]:
        self._need(user)
        ref = self._private(kind, ref)
        action = b["action"]
        case = self.db.rows(
            "SELECT * FROM reports WHERE target_kind = ? AND target_id = ?", kind, ref
        )
        if not case:
            raise not_found("case")
        owner = case[0]["target_user"]
        if owner == user:
            raise forbidden("own_case", "Another moderator has to decide about you")
        if action not in ("dismiss", *CONTENT[kind], *PEOPLE) or (
            owner == "official" and action in PEOPLE
        ):
            raise invalid("unknown_action", "This isn't possible here")
        category = b.get("category") or case[0]["category"]
        if category not in cat.REPORTS:
            raise invalid("unknown_category", "Choose a reason from the list")
        quiet = action in ("dismiss", "restore", "approve", "lift")
        reason = tx.text(b.get("reason"), "Reason for the person", 1000, not quiet)
        note = tx.text(b.get("note"), "Note for moderators", 2000)
        until = None
        if action == "suspend":
            days = b.get("days")
            if not isinstance(days, int) or not 1 <= days <= 90:
                raise invalid("days", "A suspension lasts 1 to 90 days")
            until = self.svc.wall() + days * cat.DAY
        with self.db.tx():
            before = self._apply(kind, ref, owner, action)
            aid = self._log(user, action, kind, ref, owner, category, reason, note, before, until)
            if action in ("suspend", "ban"):
                self.db.run("INSERT OR REPLACE INTO suspensions VALUES (?,?,?)", owner, until, aid)
            elif action == "lift":
                self.db.run("DELETE FROM suspensions WHERE user_id = ?", owner)
            self.db.run(
                "UPDATE reports SET status = ?, action_id = ?, decided_at = ? WHERE target_kind = "
                "? AND target_id = ? AND status = 'open'",
                "dismissed" if action in ("dismiss", "approve") else "acted", aid,
                self.svc.wall(), kind, ref,
            )  # fmt: skip
            if action != "dismiss":
                self.svc.notes.add(
                    owner, "moderation", f"action:{aid}", "",
                    {"action": action, "title": cat.ACTIONS[action], "reason": reason,
                     "category": cat.REPORTS[category], "kind": kind, "until": until},
                )  # fmt: skip
        if kind == "post":
            self.svc.revoke_post(ref)
        self.svc.to_user(owner, {"type": "moderation"})
        return self.case(user, kind, self._public(kind, ref))

    def _apply(self, kind: str, ref: str, owner: str, action: str) -> str:
        """Changes the thing itself and returns its earlier state for the log."""
        new = {"remove": "removed", "restrict": "restricted", "restore": "published",
               "approve": "published"}.get(action)  # fmt: skip
        if kind in ("post", "comment") and new is not None:
            table = "posts" if kind == "post" else "comments"
            r = self.db.row(f"SELECT * FROM {table} WHERE id = ?", ref)
            if r is None or r["status"] == "deleted":
                raise conflict("gone", "It was deleted in the meantime")
            if kind == "post":
                self.db.run("UPDATE posts SET status = ? WHERE id = ?", new, ref)
                self.svc.posts._index(ref)
                if new != "published":
                    self.svc.notes.forget("post", ref)
            elif new == "removed":
                self.svc.talk.take_out(r, "removed")
            else:
                self.db.run("UPDATE comments SET status = ? WHERE id = ?", new, ref)
                self.svc.changed(r["post_id"], {"comment": ref})
            return str(r["status"])
        if kind == "group" and new is not None:
            before = self.db.one("SELECT status FROM groups WHERE id = ?", ref)
            self.db.run("UPDATE groups SET status = ? WHERE id = ?",
                        "removed" if new == "removed" else "active", ref)  # fmt: skip
            self.svc.revoke_group(ref)
            return str(before)
        if kind == "event" and action == "remove":
            self.db.run("UPDATE events SET status = 'removed' WHERE id = ?", ref)
        elif kind == "message" and action == "remove":
            self.db.run("UPDATE messages SET status = 'removed', body = '' WHERE id = ?", ref)
        elif kind == "note" and action == "remove":
            self.db.run("UPDATE room_notes SET removed_by = 'moderator' WHERE id = ?", ref)
        elif action == "clear_profile":
            self.db.run(
                "UPDATE profiles SET bio = '', display_name = '', avatar_media = NULL, cover_media "
                "= NULL WHERE user_id = ?", owner,
            )  # fmt: skip
        elif action == "clear_name":
            self.svc.identity.clear_name(owner)
        return ""

    def group_removal(self, user: str, gid: str, kind: str, ref: str, reason: str) -> None:
        """A moderator of a study group, inside that group. The author can appeal to SOBA."""
        why = tx.text(reason, "Reason", 500, True)
        owner, _ = self._target(kind, ref)
        with self.db.tx():
            before = self._apply(kind, ref, owner, "remove")
            aid = self._log(user, "remove", kind, ref, owner, "other", why, f"group:{gid}", before)
            self.svc.groups.log(gid, user, f"{kind}_removed", owner, reason=why)
            self.svc.notes.add(
                owner, "moderation", f"action:{aid}", "",
                {"action": "remove", "title": "Removed by a group moderator", "reason": why,
                 "category": "Group rules", "kind": kind, "until": None},
            )  # fmt: skip
        if kind == "post":
            self.svc.revoke_post(ref)

    # --------------------------------------------------------------------------------- appeals
    def appeal(self, user: str, action_id: int, text: str) -> dict[str, Any]:
        """Open to suspended people too."""
        a = self.db.row("SELECT * FROM mod_actions WHERE id = ? AND target_user = ?", action_id,
                        user)  # fmt: skip
        if a is None or a["action"] in ("dismiss", "view", "approve", "restore", "lift"):
            raise not_found("decision")
        if self.svc.wall() - a["created_at"] > 90 * cat.DAY:
            raise conflict("too_late", "Appeals are possible for 90 days")
        body = tx.text(text, "Explanation", cat.LIMITS["appeal"], True)
        got = self.db.run(
            "INSERT OR IGNORE INTO appeals (action_id, user_id, text, status, created_at) VALUES "
            "(?,?,?,'open',?)", action_id, user, body, self.svc.wall(),
        )  # fmt: skip
        if not got.rowcount:
            raise conflict("appealed", "You already appealed this decision")
        return self.mine(user)

    def appeals(self, user: str, status: str = "open") -> list[dict[str, Any]]:
        self._need(user)
        rows = self.db.rows(
            "SELECT p.*, a.action, a.reason, a.category, a.moderator_id, a.target_kind, "
            "a.target_id, a.note AS mod_note, a.created_at AS acted_at, a.target_user FROM appeals "
            "p JOIN mod_actions a ON a.id = p.action_id WHERE p.status = ? ORDER BY p.id LIMIT 100",
            status,
        )  # fmt: skip
        cards = self.svc.people.cards([x for r in rows for x in (r["user_id"],
                                                                r["moderator_id"])])  # fmt: skip
        out = []
        for r in rows:
            seen = self.db.one(
                "SELECT evidence FROM reports WHERE target_kind = ? AND target_id = ? ORDER BY id "
                "DESC LIMIT 1", r["target_kind"], r["target_id"],
            )  # fmt: skip
            if seen is None:  # a group moderator's removal has no report; show the thing itself
                try:
                    seen = dumps(self._target(r["target_kind"], r["target_id"])[1])
                except Exception:
                    seen = "{}"
            out.append({
                "id": r["id"], "person": cards[r["user_id"]], "text": r["text"],
                "action": r["action"], "reason": r["reason"], "category": r["category"],
                "by": cards[r["moderator_id"]], "acted_at": r["acted_at"], "at": r["created_at"],
                "kind": r["target_kind"], "evidence": json.loads(seen), "status": r["status"],
                "note": r["mod_note"], "answer": r["note"],
                "can_decide": self._may_decide(user, r),
            })  # fmt: skip
        return out

    def _may_decide(self, user: str, r: Row) -> bool:
        """Not the person who made the decision, as long as there is somebody else."""
        if r["target_user"] == user:
            return False
        others = self.svc.moderators - {r["moderator_id"], r["target_user"]}
        return r["moderator_id"] != user or not others

    def decide(self, user: str, appeal_id: int, accept: bool, note: str) -> list[dict[str, Any]]:
        self._need(user)
        r = self.db.row(
            "SELECT p.*, a.action, a.moderator_id, a.target_user, a.target_kind, a.target_id, "
            "a.category, a.before FROM appeals p JOIN mod_actions a ON a.id = p.action_id WHERE "
            "p.id = ?", appeal_id,
        )  # fmt: skip
        if r is None:
            raise not_found("appeal")
        if r["status"] != "open":
            raise conflict("decided", "This appeal is already decided")
        if not self._may_decide(user, r):
            raise forbidden("same_moderator", "Another moderator has to look at this appeal")
        text = tx.text(note, "Answer", 1000, True)
        kind, ref, owner = r["target_kind"], r["target_id"], r["target_user"]
        with self.db.tx():
            self.db.run(
                "UPDATE appeals SET status = ?, decided_at = ?, decided_by = ?, note = ?, "
                "same_moderator = ? WHERE id = ?",
                "accepted" if accept else "rejected", self.svc.wall(), user, text,
                int(user == r["moderator_id"]), appeal_id,
            )  # fmt: skip
            if accept:
                if r["action"] in ("suspend", "ban"):
                    self.db.run("DELETE FROM suspensions WHERE user_id = ? AND action_id = ?",
                                owner, r["action_id"])  # fmt: skip
                    self._log(user, "lift", kind, ref, owner, r["category"], text, "Appeal")
                elif r["action"] in ("remove", "restrict") and "restore" in CONTENT[kind]:
                    gone = self.db.one(
                        "SELECT status FROM " + {"post": "posts", "comment": "comments",
                                                 "group": "groups"}[kind] + " WHERE id = ?", ref,
                    )  # fmt: skip
                    if gone != "deleted":
                        before = self._apply(kind, ref, owner, "restore")
                        self._log(user, "restore", kind, ref, owner, r["category"], text,
                                  "Appeal", before)  # fmt: skip
            self.svc.notes.add(
                owner, "moderation", f"appeal:{appeal_id}", "",
                {"action": "appeal", "title": "Appeal accepted" if accept else "Appeal rejected",
                 "reason": text, "category": "", "kind": kind, "until": None},
            )  # fmt: skip
        if kind == "post":
            self.svc.revoke_post(ref)
        self.svc.to_user(owner, {"type": "moderation"})
        return self.appeals(user)

    def may_inspect_media(self, user: str, mid: str) -> bool:
        """Pictures on reported posts only."""
        return self.is_moderator(user) and self.db.row(
            "SELECT 1 FROM attachments a JOIN reports r ON r.target_kind = 'post' AND r.target_id "
            "= a.post_id WHERE a.media_id = ?", mid,
        ) is not None  # fmt: skip

    def clean(self) -> None:
        """Copies of reported text are emptied 180 days after the decision. The decision stays."""
        self.db.run(
            "UPDATE reports SET evidence = '{}', text = '' WHERE status != 'open' AND decided_at < "
            "? AND evidence != '{}'", self.svc.wall() - KEEP_EVIDENCE,
        )  # fmt: skip

    # ---------------------------------------------------------------------------------- health
    def health(self, user: str) -> dict[str, Any]:
        """Totals only. No names, no texts, no trading data, and no time spent on the page."""
        self._need(user)
        now = self.svc.wall()
        a = {"since": now - 30 * cat.DAY}
        one = self.db.one
        edu = ", ".join(f"'{x}'" for x in cat.EDUCATIONAL)
        mine = "author_id != 'official' AND created_at > :since"
        answered = (
            "(p.resolved OR p.accepted_id IS NOT NULL OR EXISTS (SELECT 1 FROM comments c WHERE "
            "c.post_id = p.id AND c.author_id != p.author_id AND c.status = 'published'))"
        )
        times = [
            r["t"] for r in self.db.rows(
                "SELECT decided_at - created_at AS t FROM reports WHERE decided_at > :since ORDER "
                "BY 1", **a)
        ]  # fmt: skip
        asked = "FROM posts p WHERE p.type = 'question' AND p.status = 'published' AND p."
        rows = [
            ("profiles", "Community profiles", one("SELECT COUNT(*) FROM profiles WHERE NOT "
                                                   "official")),
            ("active", "People who wrote something", one(
                f"SELECT COUNT(*) FROM (SELECT author_id FROM posts WHERE {mine} UNION SELECT "
                f"author_id FROM comments WHERE {mine})", **a)),
            ("educational", "Educational posts", one(
                f"SELECT COUNT(*) FROM posts WHERE {mine} AND type IN ({edu}) AND status = "
                "'published'", **a)),
            ("answered", "Questions with an answer", one(
                f"SELECT COUNT(*) {asked}{mine} AND {answered}", **a)),
            ("unanswered", "Questions without an answer", one(
                f"SELECT COUNT(*) {asked}{mine} AND NOT {answered}", **a)),
            ("helpful", "Contributions somebody found helpful", one(
                "SELECT COUNT(DISTINCT target_id) FROM reactions WHERE created_at > :since AND "
                f"reaction IN {GOOD}", **a)),
            ("groups", "Study groups", one("SELECT COUNT(*) FROM groups WHERE status = 'active' "
                                           "AND NOT official")),
            ("group_people", "People in study groups", one(
                "SELECT COUNT(DISTINCT user_id) FROM group_members WHERE status = 'active' AND "
                "user_id != 'official'")),
            ("reports", "Reports by people", one("SELECT COUNT(*) FROM reports WHERE created_at > "
                                                 ":since AND reporter_id IS NOT NULL", **a)),
            ("held", "Texts held back by the automatic check", one(
                "SELECT COUNT(*) FROM reports WHERE created_at > :since AND reporter_id IS NULL",
                **a)),
            ("held_right", "of which a moderator removed or hid", one(
                "SELECT COUNT(*) FROM reports WHERE created_at > :since AND reporter_id IS NULL AND"
                " status = 'acted'", **a)),
            ("open", "Open cases", self.queue(user)["open"]),
        ]  # fmt: skip
        return {
            "days": 30,
            "rows": [{"id": i, "label": t, "value": n} for i, t, n in rows],
            "median_response_ms": times[len(times) // 2] if times else None,
        }
