"""Feeds, Explore and search.

The Discover order is a short sum that anybody can check (``score``); every post carries the
reasons it stands where it does. Likes, profits, followers and views are not part of it. All other
feeds are simply newest first.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from math import log2
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.access import GROUP_FOUND, MEMBER, NOT_MUTED, VISIBLE, Viewer
from soba.community.db import Row, dumps
from soba.community.errors import invalid, not_found
from soba.community.talk import GOOD

if TYPE_CHECKING:
    from soba.community.service import Community

PAGE = 15
CANDIDATES = 500
WINDOW = 60 * cat.DAY
HALF_LIFE = 72 * cat.HOUR
FEEDS = ("discover", "following", "latest", "educational", "ideas", "groups", "discussions")
KINDS = {
    "educational": ("education", "question", "lesson"),
    "ideas": ("idea",),
    "discussions": ("discussion", "question", "poll", "education", "challenge"),
}
WHERE = {
    "following": "(p.author_id != :v AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = :v "
    "AND f.followee_id = p.author_id AND f.status = 'active'))",
    "groups": f"(p.group_id IS NOT NULL AND {MEMBER.format(g='p.group_id')})",
}
SECTIONS = ("post", "person", "group", "tag", "event", "lesson")


def score(x: dict[str, Any]) -> tuple[float, list[str]]:
    """The documented formula. ``x`` holds only the facts named in docs/community/METHOD.md."""
    why: list[tuple[float, str]] = []
    total = 40 * 0.5 ** (x["age"] / HALF_LIFE)
    why.append((total, "New"))
    if x["followed"]:
        why.append((12, "You follow the author"))
    if n := min(12, 6 * len(x["tags"])):
        why.append((n, f"Your interest: {x['tags'][0]}"))
    if x["instrument"]:
        why.append((4, "An instrument you follow"))
    if x["good"]:
        who = "person" if x["good"] == 1 else "people"
        why.append((min(30.0, 10 * log2(1 + x["good"])), f"{x['good']} {who} found it helpful"))
    if x["talkers"]:
        why.append((min(12.0, 4 * log2(1 + x["talkers"])), "People are discussing it"))
    if x["quality"]:
        why.append((6, "Explains its reasoning"))
    if x["unanswered"]:
        why.append((6, "A question without an accepted answer"))
    if x["beginner"]:
        why.append((15, "Good for beginners"))
    why.sort(key=lambda w: -w[0])
    return sum(w[0] for w in why), [w[1] for w in why[:3] if w[0] >= 2]


class Feeds:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def feed(
        self, w: Viewer, name: str, order: str = "ranked", cursor: str | None = None,
        type_: str | None = None, tag: str | None = None, group: str | None = None,
        author: str | None = None, symbol: str | None = None, lesson: str | None = None,
        limit: int = PAGE,
    ) -> dict[str, Any]:  # fmt: skip
        if name not in FEEDS:
            raise not_found("feed")
        cond, args = [VISIBLE], dict(w.args)
        if name in WHERE:
            cond.append(WHERE[name])
        if name in KINDS:
            cond.append(f"p.type IN {_sql(KINDS[name])}")
        if group is not None:
            self.svc.access.group_content(w.user, group)
            cond.append("p.group_id = :group")
            args["group"] = group
        if author is not None:
            cond.append("p.author_id = :author")
            args["author"] = self.svc.people.user_of(author)
        else:
            cond += [NOT_MUTED, "(p.status = 'published' OR p.group_id IS NOT NULL)"]
        if name != "groups" and group is None and author is None:
            # Posts of groups you aren't in stay in those groups, except for official ones.
            cond.append(
                "(p.group_id IS NULL OR EXISTS (SELECT 1 FROM groups o WHERE o.id = p.group_id "
                f"AND o.official) OR {MEMBER.format(g='p.group_id')})"
            )
        for col, v in (("type", type_), ("symbol", symbol), ("lesson_id", lesson)):
            if v:
                cond.append(f"p.{col} = :{col}")
                args[col] = v
        if tag:
            cond.append("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND "
                        "t.tag = :tag)")  # fmt: skip
            args["tag"] = tag
        if name == "discover" and order == "ranked":
            return self._ranked(w, cond, args, cursor, limit)
        if cursor:
            m = re.fullmatch(r"(\d{1,16})\.(\w{1,40})", cursor)
            if m is None:
                raise invalid("bad_cursor", "The list has changed. Load it again.")
            args |= {"ct": int(m[1]), "ci": m[2]}
            cond.append("(p.created_at, p.id) < (:ct, :ci)")
        rows = self.db.rows(
            f"SELECT p.* FROM posts p WHERE {' AND '.join(cond)} ORDER BY p.created_at DESC, "
            "p.id DESC LIMIT :n",
            n=limit + 1, **args,
        )  # fmt: skip
        page = rows[:limit]
        last = page[-1] if len(rows) > limit else None
        return {
            "items": self.svc.posts.many(w, page),
            "next": last and f"{last['created_at']}.{last['id']}",
            "order": "latest",
        }

    def _ranked(
        self, w: Viewer, cond: list[str], args: dict[str, Any], cursor: str | None, limit: int
    ) -> dict[str, Any]:
        """The newest 500 posts of the last 60 days, sorted by ``score``. The cursor keeps the
        moment of the first page, so the pages fit together."""
        at, offset = self.svc.wall(), 0
        if cursor:
            m = re.fullmatch(r"r(\d{1,16})\.(\d{1,4})", cursor)
            if m is None:
                raise invalid("bad_cursor", "The list has changed. Load it again.")
            at, offset = int(m[1]), int(m[2])
        me = self.svc.people.row(w.user)
        mine = self.svc.people.data(me) if me else {}
        interests, instruments = set(mine.get("interests", ())), set(mine.get("instruments", ()))
        rows = self.db.rows(
            "SELECT p.id, p.author_id, p.type, p.data, p.symbol, p.beginner, p.resolved, "
            "p.accepted_id, p.created_at, length(p.body) AS size, "
            "(SELECT group_concat(tag) FROM post_tags t WHERE t.post_id = p.id) AS tags, "
            "(SELECT COUNT(*) FROM reactions r WHERE r.target_kind = 'post' AND r.target_id = p.id "
            f"AND r.reaction IN {GOOD}) AS good, "
            "(SELECT COUNT(DISTINCT author_id) FROM comments c WHERE c.post_id = p.id AND "
            "c.status = 'published' AND c.author_id != p.author_id) AS talkers "
            f"FROM posts p WHERE {' AND '.join(cond)} AND p.created_at BETWEEN :since AND :at "
            "ORDER BY p.created_at DESC, p.id DESC LIMIT :n",
            since=at - WINDOW, at=at, n=CANDIDATES, **args,
        )  # fmt: skip
        followed = {
            r["followee_id"]
            for r in self.db.rows(
                "SELECT followee_id FROM follows WHERE follower_id = ? AND status = 'active'",
                w.user,
            )
        }  # fmt: skip
        ranked = []
        for r in rows:
            tags = (r["tags"] or "").split(",")
            ranked.append((*score({
                "age": at - r["created_at"],
                "followed": r["author_id"] in followed,
                "tags": [cat.TAGS[t][0] for t in tags if t in interests],
                "instrument": r["symbol"] in instruments,
                "good": r["good"],
                "talkers": r["talkers"],
                "quality": self._quality(r),
                "unanswered": r["type"] == "question" and not r["resolved"]
                and r["accepted_id"] is None,
                "beginner": bool(mine.get("beginner")) and (
                    bool(r["beginner"]) or "beginner" in tags),
            }), r["id"], r["author_id"]))  # fmt: skip
        ranked.sort(key=lambda x: (-x[0], x[2]))
        # Variety: each further post of the same author counts 12 points less.
        seen: Counter[str] = Counter()
        varied = []
        for s, why, pid, author in ranked:
            varied.append((s - 12 * seen[author], why, pid))
            seen[author] += 1
        varied.sort(key=lambda x: (-x[0], x[2]))
        page = varied[offset : offset + limit]
        full = {
            r["id"]: r
            for r in self.db.rows(
                "SELECT * FROM posts WHERE id IN (SELECT value FROM json_each(?))",
                dumps([x[2] for x in page]),
            )
        }
        items = self.svc.posts.many(w, [full[x[2]] for x in page if x[2] in full])
        for x, why in zip(items, [x[1] for x in page if x[2] in full], strict=True):
            x["why"] = why
        more = offset + limit < len(varied)
        return {"items": items, "next": f"r{at}.{offset + limit}" if more else None,
                "order": "ranked"}  # fmt: skip

    @staticmethod
    def _quality(r: Row) -> bool:
        f = json.loads(r["data"]).get("fields", {})
        if r["type"] == "idea":
            return len(f) >= 3 and ("invalidation" in f or "alternative" in f)
        if r["type"] == "strategy":
            return "limitations" in f
        if r["type"] in ("lesson", "trade"):
            return "learned" in f
        return bool(r["type"] == "education" and r["size"] >= 400)

    # --------------------------------------------------------------------------------- profiles
    def author_counts(self, w: Viewer, author: str) -> dict[str, int]:
        return {
            r["type"]: r["n"]
            for r in self.db.rows(
                f"SELECT p.type, COUNT(*) AS n FROM posts p WHERE p.author_id = :a AND {VISIBLE} "
                "GROUP BY 1", a=author, **w.args,
            )
        }  # fmt: skip

    def performance_posts(self, w: Viewer, author: str) -> list[dict[str, Any]]:
        """Results somebody chose to publish. Nothing is calculated for a profile by itself."""
        rows = self.db.rows(
            "SELECT a.*, p.title FROM attachments a JOIN posts p ON p.id = a.post_id WHERE "
            f"p.author_id = :a AND a.kind = 'performance' AND {VISIBLE} ORDER BY p.created_at "
            "DESC LIMIT 5",
            a=author, **w.args,
        )  # fmt: skip
        return [self.svc.shares.to_json(r) | {"post": r["post_id"]} for r in rows]

    # ---------------------------------------------------------------------------------- explore
    def explore(self, w: Viewer) -> dict[str, Any]:
        """Sections from real posts only. An empty section stays empty."""
        base = f"SELECT p.* FROM posts p WHERE {VISIBLE} AND {NOT_MUTED} AND p.status = 'published'"
        now = self.svc.wall()
        recent = now - 30 * cat.DAY

        def rows(more: str, order: str, n: int = 4) -> list[dict[str, Any]]:
            got = self.db.rows(
                f"{base} AND {more} ORDER BY {order} LIMIT {n}", since=recent, **w.args
            )
            return self.svc.posts.many(w, got)

        good = (
            "(SELECT COUNT(*) FROM reactions r WHERE r.target_kind = 'post' AND r.target_id = p.id "
            f"AND r.reaction IN {GOOD})"
        )
        return {
            "discussed": rows(
                "p.created_at > :since AND (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id "
                "AND c.status = 'published') > 0",
                "(SELECT COUNT(DISTINCT c.author_id) FROM comments c WHERE c.post_id = p.id AND "
                "c.status = 'published') DESC, p.created_at DESC",
            ),
            "ideas": rows("p.type = 'idea'", "p.created_at DESC"),
            "helpful": rows(
                f"p.created_at > :since AND {good} > 0", f"{good} DESC, p.created_at DESC"
            ),
            "beginner": rows(
                "(p.beginner OR EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND "
                "t.tag = 'beginner'))",
                "p.created_at DESC",
            ),
            "unanswered": rows(
                "p.type = 'question' AND NOT p.resolved AND p.accepted_id IS NULL",
                "p.created_at DESC",
            ),
            "strategies": rows("p.type = 'strategy'", "p.created_at DESC"),
            "academy": rows("p.lesson_id IS NOT NULL", "p.created_at DESC"),
            "groups": self.svc.groups.discover(w, limit=4),
            "events": self.svc.events.upcoming(w, limit=4),
            "people": self.svc.people.similar(w),
            "tags": self.tags(w),
            "prompts": self.svc.prompts(),
        }

    def side(self, w: Viewer) -> dict[str, Any]:
        """The right-hand column of the workspace."""
        return {
            "unanswered": [
                {"id": r["id"], "title": r["title"]}
                for r in self.db.rows(
                    f"SELECT p.id, p.title FROM posts p WHERE {VISIBLE} AND {NOT_MUTED} AND "
                    "p.type = 'question' AND NOT p.resolved AND p.accepted_id IS NULL AND "
                    "p.status = 'published' ORDER BY p.created_at DESC LIMIT 4",
                    **w.args,
                )
            ],
            "groups": self.svc.groups.discover(w, limit=3),
            "events": self.svc.events.upcoming(w, limit=3),
            "people": self.svc.people.similar(w, 3),
            "tags": self.tags(w)[:8],
        }

    def tags(self, w: Viewer) -> list[dict[str, Any]]:
        n = {
            r["tag"]: r["n"]
            for r in self.db.rows(
                "SELECT t.tag, COUNT(*) AS n FROM post_tags t JOIN posts p ON p.id = t.post_id "
                f"WHERE {VISIBLE} AND p.status = 'published' GROUP BY 1", **w.args,
            )
        }  # fmt: skip
        out = [{"id": k, "name": v[0], "about": v[1], "posts": n.get(k, 0)}
               for k, v in cat.TAGS.items()]  # fmt: skip
        return sorted(out, key=lambda t: (-t["posts"], t["name"]))

    # ----------------------------------------------------------------------------------- search
    def search(self, w: Viewer, q: str, f: dict[str, Any]) -> dict[str, Any]:
        """One search for everything. Each result passes the same access check as its own page;
        the index alone never decides what is shown."""
        words = re.findall(r"\w+", q.lower())[:8]
        kind = f.get("kind")
        if kind and kind not in SECTIONS:
            raise invalid("unknown_kind", "Unknown kind of result")
        offset = int(f.get("offset") or 0)
        out: dict[str, Any] = {"q": q}
        if kind in (None, "post"):
            out["posts"], out["next"] = self._posts(w, words, f, offset)
        filtered = any(f.get(k) for k in ("type", "symbol", "tf", "tag", "author", "group",
                                          "since", "verified"))  # fmt: skip
        if filtered or not words:
            return out
        if kind in (None, "person"):
            out["people"] = self._people(w, q.strip().lstrip("@"))
        like = f"%{_like(' '.join(words))}%"
        if kind in (None, "group"):
            rows = self.db.rows(
                f"SELECT g.* FROM groups g WHERE {GROUP_FOUND} AND (g.name LIKE :q ESCAPE '\\' OR "
                "g.description LIKE :q ESCAPE '\\') ORDER BY g.official DESC, g.name LIMIT 10",
                v=w.user, q=like,
            )  # fmt: skip
            out["groups"] = self.svc.groups.cards(w.user, rows)
        if kind in (None, "tag"):
            whole = " ".join(words)
            out["tags"] = [
                {"id": k, "name": v[0], "about": v[1]}
                for k, v in cat.TAGS.items()
                if whole in f"{v[0]} {v[1]}".lower()
            ]
        if kind in (None, "event"):
            out["events"] = self.svc.events.upcoming(w, limit=10, like=like)
        if kind in (None, "lesson"):
            out["lessons"] = [
                x for x in self.svc.lessons.values()
                if all(t in f"{x['title']} {x['summary']}".lower() for t in words)
            ][:8]  # fmt: skip
        return out

    def _posts(
        self, w: Viewer, words: list[str], f: dict[str, Any], offset: int
    ) -> tuple[list[dict[str, Any]], int | None]:
        cond, args = [VISIBLE, "p.status = 'published'"], dict(w.args)
        source, order = "posts p", "p.created_at DESC, p.id"
        if words:
            source = "search JOIN posts p ON p.id = search.ref"
            cond.append("search MATCH :q AND search.kind = 'post'")
            args["q"] = " ".join(f'"{x}"*' for x in words)
            order = "bm25(search, 0, 0, 4.0, 1.0), p.created_at DESC"
        for k in ("type", "symbol", "tf"):
            if f.get(k):
                cond.append(f"p.{k} = :{k}")
                args[k] = f[k]
        if f.get("tag"):
            cond.append("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND "
                        "t.tag = :tag)")  # fmt: skip
            args["tag"] = f["tag"]
        if f.get("author"):
            cond.append("p.author_id = :author")
            args["author"] = self.svc.people.user_of(f["author"])
        if f.get("group"):
            self.svc.access.group_content(w.user, f["group"])
            cond.append("p.group_id = :group")
            args["group"] = f["group"]
        if f.get("since"):
            cond.append("p.created_at >= :since")
            args["since"] = f["since"]
        if f.get("verified"):
            cond.append("EXISTS (SELECT 1 FROM attachments a WHERE a.post_id = p.id AND "
                        "a.verified AND a.kind != 'chart')")  # fmt: skip
        if len(cond) == 2:
            return [], None
        rows = self.db.rows(
            f"SELECT p.* FROM {source} WHERE {' AND '.join(cond)} ORDER BY {order} LIMIT "
            f"{PAGE + 1} OFFSET :o", o=max(0, offset), **args,
        )  # fmt: skip
        return (self.svc.posts.many(w, rows[:PAGE]),
                offset + PAGE if len(rows) > PAGE else None)  # fmt: skip

    def _people(self, w: Viewer, q: str, limit: int = 10) -> list[dict[str, Any]]:
        like = f"{_like(q)}%"
        named = [
            r["user_id"]
            for r in self.svc.store.rows(
                "SELECT user_id FROM competition_profiles WHERE username LIKE ? ESCAPE '\\' LIMIT "
                "200", (like,),
            )
        ]  # fmt: skip
        rows = self.db.rows(
            "SELECT p.user_id FROM profiles p WHERE NOT p.official AND (p.user_id IN (SELECT value "
            "FROM json_each(:named)) OR p.display_name LIKE :q ESCAPE '\\') AND NOT EXISTS (SELECT "
            "1 FROM blocks b WHERE (b.user_id = :v AND b.other_id = p.user_id) OR (b.user_id = "
            "p.user_id AND b.other_id = :v)) LIMIT :n",
            named=dumps(named), q=like, v=w.user, n=limit,
        )  # fmt: skip
        cards = self.svc.people.cards(r["user_id"] for r in rows)
        return list(cards.values())

    def suggest(self, w: Viewer, q: str) -> list[dict[str, Any]]:
        """Names for an @mention."""
        return self._people(w, q, 6) if q else []


def _like(s: str) -> str:
    return re.sub(r"([\\%_])", r"\\\1", s)


def _sql(xs: tuple[str, ...]) -> str:
    return "(" + ", ".join(f"'{x}'" for x in xs) + ")"
