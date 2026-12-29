"""Educational reputation and community achievements.

Both are counted from the records at the moment somebody looks, so nothing can be added to them by
sending a request twice, and removing a post removes what it earned. Profit, volume, number of
trades, followers and likes are not read here at all.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.talk import GOOD

if TYPE_CHECKING:
    from soba.community.service import Community

# Reactions of brand-new profiles don't count, and neither do those on removed contributions.
_LIVE = (
    "((r.target_kind = 'post' AND EXISTS (SELECT 1 FROM posts p WHERE p.id = r.target_id AND "
    "p.status IN ('published', 'archived'))) OR (r.target_kind = 'comment' AND EXISTS (SELECT 1 "
    "FROM comments c WHERE c.id = r.target_id AND c.status = 'published')))"
)
_OLD = (
    "EXISTS (SELECT 1 FROM profiles o WHERE o.user_id = r.user_id AND o.joined_at <= r.created_at "
    f"- {cat.DAY})"
)
HELPED = f"r.author_id = :u AND r.user_id != :u AND r.reaction IN {GOOD} AND {_LIVE} AND {_OLD}"
REVIEWED = (
    "SELECT COUNT(DISTINCT p.author_id) FROM comments c JOIN posts p ON p.id = c.post_id WHERE "
    "c.author_id = :u AND c.review IS NOT NULL AND c.status = 'published' AND p.author_id != :u "
    "AND EXISTS (SELECT 1 FROM reactions r WHERE r.target_kind = 'comment' AND r.target_id = c.id "
    f"AND {HELPED})"
)


class Reputation:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def of(self, user: str) -> dict[str, Any]:
        db = self.db
        since = db.one("SELECT joined_at FROM profiles WHERE user_id = ?", user) or 0
        counts = {
            "helpful": db.one(
                f"SELECT COUNT(DISTINCT r.user_id) FROM reactions r WHERE {HELPED}", u=user
            ),
            "accepted": db.one(
                "SELECT COALESCE(SUM(MIN(n, 2)), 0) FROM (SELECT p.author_id, COUNT(*) AS n FROM "
                "posts p JOIN comments c ON c.id = p.accepted_id WHERE c.author_id = :u AND "
                "p.author_id != :u AND p.status IN ('published', 'archived') AND c.status = "
                "'published' GROUP BY 1)", u=user,
            ),
            "review": db.one(REVIEWED, u=user),
            "lesson": len(self.svc.academy.lessons_completed(user)),
        }  # fmt: skip
        upheld = db.one(
            "SELECT COUNT(*) FROM mod_actions WHERE target_user = ? AND action IN ('remove', "
            "'warn', 'suspend', 'ban') AND id NOT IN (SELECT action_id FROM appeals WHERE status "
            "= 'accepted')", user,
        )  # fmt: skip
        wrote = db.one(
            "SELECT EXISTS (SELECT 1 FROM posts WHERE author_id = :u AND status = 'published') OR "
            "EXISTS (SELECT 1 FROM comments WHERE author_id = :u AND status = 'published')", u=user,
        )  # fmt: skip
        counts["standing"] = int(
            bool(wrote) and not upheld and self.svc.wall() - since >= 30 * cat.DAY
        )
        rows = []
        for k, (points, cap, text) in cat.REPUTATION.items():
            rows.append({"id": k, "count": counts[k], "points": min(cap, points * counts[k]),
                         "text": text})  # fmt: skip
        total = sum(r["points"] for r in rows)
        level = next(name for n, name in reversed(cat.REPUTATION_LEVELS) if total >= n)
        return {"total": total, "level": level, "sources": rows}

    def check(self, user: str) -> None:
        """Gives the achievements whose documented condition is now met. Safe to repeat."""
        if self.svc.people.row(user) is None:
            return
        have = {
            r["id"] for r in self.db.rows("SELECT id FROM achievements WHERE user_id = ?", user)
        }
        missing = set(cat.ACHIEVEMENTS) - have
        if not missing:
            return
        helped = (
            "EXISTS (SELECT 1 FROM reactions r WHERE r.target_kind = '{k}' AND r.target_id = "
            "{x}.id AND " + HELPED + ")"
        )
        tests = {
            "first-explanation": "SELECT EXISTS (SELECT 1 FROM posts x WHERE x.author_id = :u AND "
            "x.type IN ('education', 'lesson') AND x.status = 'published' AND "
            + helped.format(k="post", x="x") + ")",
            "first-answer": "SELECT EXISTS (SELECT 1 FROM comments x JOIN posts q ON q.id = "
            "x.post_id WHERE x.author_id = :u AND q.type = 'question' AND q.author_id != :u AND "
            "x.status = 'published' AND (q.accepted_id = x.id OR "
            + helped.format(k="comment", x="x") + "))",
            "reviewer": f"SELECT ({REVIEWED}) >= 3",
            "knowledge": "SELECT (SELECT COUNT(DISTINCT r.user_id) FROM reactions r WHERE "
            f"{HELPED}) >= 10",
            "study-group": "SELECT COUNT(DISTINCT day) >= 3 FROM (SELECT created_at / 86400000 AS "
            "day FROM posts WHERE author_id = :u AND group_id IS NOT NULL AND status = "
            "'published' UNION ALL SELECT c.created_at / 86400000 FROM comments c JOIN posts p ON "
            "p.id = c.post_id WHERE c.author_id = :u AND p.group_id IS NOT NULL AND c.status = "
            "'published')",
            "strategy-research": "SELECT EXISTS (SELECT 1 FROM posts x WHERE x.author_id = :u AND "
            "x.type = 'strategy' AND x.status = 'published' AND json_extract(x.data, "
            "'$.fields.limitations') IS NOT NULL AND " + helped.format(k="post", x="x") + ")",
        }  # fmt: skip
        for i in sorted(missing):
            if self.db.one(tests[i], u=user):
                got = self.db.run("INSERT OR IGNORE INTO achievements VALUES (?,?,?)", user, i,
                                  self.svc.wall())  # fmt: skip
                if got.rowcount:
                    self.svc.notes.add(
                        user, "reaction", f"achievement:{i}", "",
                        {"what": "achievement", "title": cat.ACHIEVEMENTS[i][0]},
                    )  # fmt: skip

    def achievements(self, user: str) -> list[dict[str, Any]]:
        """Community achievements and those earned elsewhere on SOBA, newest first."""
        out = [
            {"id": r["id"], "title": cat.ACHIEVEMENTS[r["id"]][0],
             "text": cat.ACHIEVEMENTS[r["id"]][1], "at": r["earned_at"], "from": "Community"}
            for r in self.db.rows("SELECT * FROM achievements WHERE user_id = ?", user)
            if r["id"] in cat.ACHIEVEMENTS
        ]  # fmt: skip
        out += [
            {"id": a["id"], "title": a["title"], "text": a["description"], "at": a["earned_at"],
             "from": "Competitions" if a["rule"] == "competition" else "Academy"}
            for a in self.svc.academy.achievements(user)["achievements"]
            if a["earned_at"] is not None
        ]  # fmt: skip
        return sorted(out, key=lambda a: -a["at"])

    def competitions(self, user: str) -> list[dict[str, Any]]:
        """Final places in ranked competitions, if the person shows them here and there."""
        if self.svc.identity.row(user)["visibility"] == "limited":
            return []
        return [
            {k: x[k] for k in ("name", "at", "place", "of", "mode")}
            for x in self.svc.competitions.views.history(user, {"ranked": True, "limit": 50})[
                "items"
            ]
            if x["status"] == "finalized" and x["outcome"] == "completed" and x["place"]
        ][:8]
