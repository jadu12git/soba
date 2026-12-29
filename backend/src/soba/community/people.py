"""Community profiles, privacy, the follow graph, blocking and muting.

The public name, handle and preset picture stay in the competitions' identity, so a person has one
name on all of SOBA. The community adds what people write about themselves. Nothing is created until
somebody joins, and nothing private (accounts, trades, journal) is read to fill in a profile.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from typing import TYPE_CHECKING, Any

from soba.community import catalog as cat
from soba.community.db import Row, dumps
from soba.community.errors import conflict, forbidden, invalid, not_found
from soba.community.safety import check
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.community.access import Viewer
    from soba.community.service import Community

OFFICIAL = "official"  # the author of SOBA's own posts; not a user that can sign in
OFFICIAL_HANDLE = "soba"
WHO = ("everyone", "following", "nobody")  # following: only people I follow
# Hidden until somebody turns it on: anything about trading results.
PRIVACY: dict[str, Any] = {
    "performance": False,
    "achievements": True,
    "contributions": True,
    "competitions": False,
    "messages": "everyone",  # who may send a message request
    "invites": "everyone",
    "mentions": "everyone",
    "lists": True,  # others may open my follower lists
}
DATA: dict[str, Any] = {
    "level": "", "instruments": [], "styles": [], "interests": [], "peer": [], "beginner": False,
}  # fmt: skip


class People:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    # -------------------------------------------------------------------------------- identity
    def user_of(self, handle: str) -> str:
        if handle == OFFICIAL_HANDLE:
            return OFFICIAL
        user: str = self.svc.identity.by_handle(handle)
        if self.row(user) is None:
            raise not_found("person")
        return user

    def row(self, user: str) -> Row | None:
        return self.db.row("SELECT * FROM profiles WHERE user_id = ?", user)

    def cards(self, users: Iterable[str]) -> dict[str, dict[str, Any]]:
        """What stands next to a post: name, picture, handle. Never the user id."""
        ids = list(dict.fromkeys(users))
        own = {
            r["user_id"]: r
            for r in self.db.rows(
                "SELECT user_id, display_name, avatar_media, official FROM profiles WHERE "
                "user_id IN (SELECT value FROM json_each(?))",
                dumps(ids),
            )
        }
        names = self.svc.identity.publics([u for u in ids if u != OFFICIAL])
        out: dict[str, dict[str, Any]] = {}
        for u in ids:
            if u == OFFICIAL:
                out[u] = {
                    "handle": OFFICIAL_HANDLE, "username": "SOBA", "name": "SOBA",
                    "avatar": "official", "picture": None, "official": True,
                }  # fmt: skip
                continue
            n, p = names[u], own.get(u)
            out[u] = {
                "handle": n["handle"],
                "username": n["name"],
                "name": (p["display_name"] if p else "") or n["name"],
                "avatar": n["avatar"],
                "picture": p["avatar_media"] if p else None,
                "official": False,
            }
        return out

    def card(self, user: str) -> dict[str, Any]:
        return self.cards([user])[user]

    # --------------------------------------------------------------------------------- my side
    def join(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        if body.get("guidelines") != cat.GUIDELINES_VERSION:
            raise invalid("guidelines", "Read and accept the community guidelines first")
        if self.row(user) is not None:
            self.db.run(
                "UPDATE profiles SET guidelines = ? WHERE user_id = ?", cat.GUIDELINES_VERSION, user
            )
            return self.me(user)
        self.svc.mod.check_suspended(user)
        mine = self.svc.identity.mine(user)
        if name := (body.get("username") or "").strip():
            if name != mine["username"]:
                self.svc.identity.update(user, {"username": name})
        elif not mine["username"]:
            raise invalid("username", "Choose a user name. It doesn't have to be your real name.")
        self.db.run(
            "INSERT OR IGNORE INTO profiles (user_id, data, guidelines, joined_at) VALUES "
            "(?,?,?,?)",
            user, dumps(DATA | {"beginner": bool(body.get("beginner"))}), cat.GUIDELINES_VERSION,
            self.svc.wall(),
        )  # fmt: skip
        return self.me(user)

    def privacy(self, r: Row) -> dict[str, Any]:
        return {**PRIVACY, **json.loads(r["privacy"])}

    def privacy_of(self, user: str) -> dict[str, Any]:
        r = self.row(user)
        return dict(PRIVACY) if r is None else self.privacy(r)

    def data(self, r: Row) -> dict[str, Any]:
        return {**DATA, **json.loads(r["data"])}

    def me(self, user: str) -> dict[str, Any]:
        """Everything the page needs about the caller."""
        r = self.row(user)
        mine = self.svc.identity.mine(user)
        base = {
            "joined": r is not None,
            "username": mine["username"],
            "avatars": mine["avatars"],
            "can_rename": mine["can_rename"],
            "rename_at": mine["rename_at"],
            "moderator": self.svc.mod.is_moderator(user),
            "suspension": self.svc.mod.suspension(user),
            "limits": self.svc.integrity.limits(user).to_json(),
        }
        if r is None:
            return base | {"card": self.card(user)}
        return base | {
            "card": self.card(user),
            "display_name": r["display_name"],
            "bio": r["bio"],
            "data": self.data(r),
            "restricted": bool(r["restricted"]),
            "privacy": self.privacy(r),
            "notify": self.svc.notes.prefs(user),
            "cover": r["cover_media"],
            "messages_enabled": r["adult_at"] is not None,
            "guidelines_accepted": r["guidelines"] == cat.GUIDELINES_VERSION,
            "requests": self.db.one(
                "SELECT COUNT(*) FROM follows WHERE followee_id = ? AND status = 'requested'", user
            ),
            "joined_at": r["joined_at"],
        }

    def update(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        r = self.svc.access.writer(user)
        data, privacy = self.data(r), self.privacy(r)
        for k, allowed in (("styles", cat.STYLES), ("interests", cat.TAGS), ("peer", cat.PEER)):
            if (v := body.get(k)) is not None:
                if set(v) - set(allowed):
                    raise invalid("unknown_choice", f"Unknown choice in {k}")
                data[k] = list(dict.fromkeys(v))
        if (v := body.get("instruments")) is not None:
            if set(v) - set(self.svc.instruments):
                raise invalid("unknown_instrument", "Unknown instrument")
            data["instruments"] = list(dict.fromkeys(v))[:12]
        if (v := body.get("level")) is not None:
            if v not in cat.LEVELS:
                raise invalid("unknown_choice", "Unknown experience level")
            data["level"] = v
        if (v := body.get("beginner")) is not None:
            data["beginner"] = bool(v)
        for k, v in (body.get("privacy") or {}).items():
            if k not in PRIVACY:
                raise invalid("unknown_choice", "Unknown privacy setting")
            ok = v in WHO if isinstance(PRIVACY[k], str) else isinstance(v, bool)
            if not ok:
                raise invalid("unknown_choice", f"Not a valid value for {k}")
            privacy[k] = v
        name = r["display_name"]
        if (v := body.get("display_name")) is not None:
            name = tx.line(v, "Display name", cat.LIMITS["display_name"])
            self._name_ok(name)
        bio = r["bio"]
        if (v := body.get("bio")) is not None:
            bio = tx.text(v, "About me", cat.LIMITS["bio"])
        if check(f"{name}\n{bio}", 1).hold is not None:
            raise invalid(
                "not_allowed", "Profiles can't contain offers, signals or promises of profit"
            )
        restricted = int(body.get("restricted", r["restricted"]))
        pictures = {
            k: self.svc.media.own(user, body[k], p) if body.get(k) else body.get(k, r[c])
            for k, c, p in (("avatar_media", "avatar_media", "avatar"),
                            ("cover_media", "cover_media", "cover"))
        }  # fmt: skip
        if (v := body.get("avatar")) is not None or body.get("username"):
            self.svc.identity.update(
                user, {k: body[k] for k in ("avatar", "username") if body.get(k)}
            )
        with self.db.tx():
            self.db.run(
                "UPDATE profiles SET display_name = ?, bio = ?, data = ?, restricted = ?, "
                "privacy = ?, avatar_media = ?, cover_media = ? WHERE user_id = ?",
                name, bio, dumps(data), restricted, dumps(privacy),
                pictures["avatar_media"] or None, pictures["cover_media"] or None, user,
            )  # fmt: skip
            if r["restricted"] and not restricted:  # everybody who asked may follow now
                self.db.run("UPDATE follows SET status = 'active' WHERE followee_id = ?", user)
        if restricted and not r["restricted"]:
            self.svc.revoke_author(user)
        return self.me(user)

    @staticmethod
    def _name_ok(name: str) -> None:
        low = "".join(c for c in name.lower() if c.isalnum())
        if any(x in low for x in ("soba", "official", "moderator", "admin", "support")):
            raise invalid("reserved_name", "This name could be mistaken for SOBA staff")

    def allow_messages(self, user: str, adult: bool) -> dict[str, Any]:
        """SOBA has no age check, so private messages stay off until somebody confirms this."""
        self.svc.access.writer(user)
        self.db.run(
            "UPDATE profiles SET adult_at = ? WHERE user_id = ?",
            self.svc.wall() if adult else None, user,
        )  # fmt: skip
        return self.me(user)

    # -------------------------------------------------------------------------------- profiles
    def profile(self, w: Viewer, handle: str, as_other: bool = False) -> dict[str, Any]:
        """A profile as ``w`` sees it. ``as_other`` shows your own as strangers see it, through
        the same code, so the preview can't differ from the truth."""
        user = self.user_of(handle)
        me = user == w.user and not as_other
        if user != w.user and self.svc.access.blocked(user, w.user):
            raise not_found("person")
        r = self.row(user)
        assert r is not None
        follows = user != w.user and self.svc.access.follows(w.user, user)
        open_ = me or follows or not r["restricted"]
        out: dict[str, Any] = self.card(user) | {
            "me": user == w.user,
            "restricted": bool(r["restricted"]),
            "open": open_,
            "joined_at": r["joined_at"],
            "followers": self._count(user, "followee_id"),
            "following": self._count(user, "follower_id"),
            "relation": self.relation(w.user, user),
        }
        if not open_:
            return out | {"sections": []}
        pv, data = self.privacy(r), self.data(r)
        seen = w.user if not as_other else "nobody"
        posts = self.svc.feeds.author_counts(self.svc.access.viewer(seen), user)
        rep = self.svc.rep.of(user) if user != OFFICIAL and pv["contributions"] else None
        awards = self.svc.rep.achievements(user) if user != OFFICIAL and pv["achievements"] else []
        results = self.svc.rep.competitions(user) if user != OFFICIAL and pv["competitions"] else []
        performance = (
            self.svc.feeds.performance_posts(self.svc.access.viewer(seen), user)
            if pv["performance"]
            else []
        )
        sections = ["overview"]
        if sum(posts.values()):
            sections.append("posts")
        if posts.get("idea"):
            sections.append("ideas")
        if posts.get("strategy"):
            sections.append("strategies")
        if awards or results:
            sections.append("achievements")
        if performance:
            sections.append("performance")
        if rep and rep["total"]:
            sections.append("contributions")
        return out | {
            "bio": r["bio"],
            "cover": r["cover_media"],
            "level": data["level"],
            "instruments": data["instruments"],
            "styles": data["styles"],
            "interests": data["interests"],
            "peer": data["peer"],
            "counts": posts,
            "sections": sections,
            "reputation": rep,
            "achievements": awards,
            "competitions": results,
            "performance": performance,
            "lists": user == w.user or pv["lists"],
        }

    def _count(self, user: str, column: str) -> int:
        n: int = self.db.one(
            f"SELECT COUNT(*) FROM follows WHERE {column} = ? AND status = 'active'", user
        )
        return n

    def relation(self, me: str, other: str) -> dict[str, Any]:
        out: dict[str, Any] = {"follow": None, "follows_me": False, "muted": False}
        if me == other:
            return out
        out["follow"] = self.db.one(
            "SELECT status FROM follows WHERE follower_id = ? AND followee_id = ?", me, other
        )
        out["follows_me"] = self.svc.access.follows(other, me)
        out["muted"] = (
            self.db.row(
                "SELECT 1 FROM mutes WHERE user_id = ? AND kind = 'user' AND ref = ?", me, other
            )
            is not None
        )
        return out

    # ---------------------------------------------------------------------------------- follow
    def _other(self, me: str, handle: str) -> str:
        other = self.user_of(handle)
        if other == me:
            raise invalid("yourself", "That is you")
        if self.svc.access.blocked(me, other):
            raise not_found("person")
        return other

    def follow(self, me: str, handle: str) -> dict[str, Any]:
        self.svc.access.writer(me)
        other = self._other(me, handle)
        if self.relation(me, other)["follow"] is None:
            self.svc.guard.rate(me, "follow")
            r = self.row(other)
            assert r is not None
            status = "requested" if r["restricted"] else "active"
            with self.db.tx():
                got = self.db.run(
                    "INSERT OR IGNORE INTO follows VALUES (?,?,?,?)",
                    me, other, status, self.svc.wall(),
                )  # fmt: skip
                if got.rowcount and other != OFFICIAL:
                    self.svc.notes.add(other, "follow", status, me, {"request": bool(
                        r["restricted"])})  # fmt: skip
        return self.relation(me, other)

    def unfollow(self, me: str, handle: str) -> dict[str, Any]:
        other = self._other(me, handle)
        self.db.run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", me, other)
        self.svc.revoke_user(me)
        return self.relation(me, other)

    def remove_follower(self, me: str, handle: str) -> None:
        other = self.user_of(handle)
        self.db.run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", other, me)
        self.svc.revoke_user(other)

    def answer_request(self, me: str, handle: str, accept: bool) -> None:
        other = self.user_of(handle)
        if not accept:
            self.db.run(
                "DELETE FROM follows WHERE follower_id = ? AND followee_id = ? AND "
                "status = 'requested'",
                other, me,
            )  # fmt: skip
            return
        with self.db.tx():
            got = self.db.run(
                "UPDATE follows SET status = 'active' WHERE follower_id = ? AND followee_id = ? "
                "AND status = 'requested'",
                other, me,
            )  # fmt: skip
            if not got.rowcount:
                raise not_found("request")
            self.svc.notes.add(other, "follow", "accepted", me, {"accepted": True})

    def list_follows(self, w: Viewer, handle: str, which: str, offset: int) -> dict[str, Any]:
        user = self.user_of(handle)
        if user != w.user:
            p = self.profile(w, handle)
            if not p["open"] or not p["lists"]:
                raise forbidden("private_list", "This list is private")
        elif which == "blocked":
            return self._page(
                [r["other_id"] for r in self.db.rows(
                    "SELECT other_id FROM blocks WHERE user_id = ? ORDER BY created_at DESC "
                    "LIMIT 31 OFFSET ?", user, offset)], offset)  # fmt: skip
        if which not in ("followers", "following", "requests") or (
            which == "requests" and user != w.user
        ):
            raise not_found("list")
        mine, theirs = (
            ("follower_id", "followee_id") if which == "following" else
            ("followee_id", "follower_id")
        )  # fmt: skip
        rows = self.db.rows(
            f"SELECT f.{theirs} AS id FROM follows f WHERE f.{mine} = :u AND f.status = :s AND "
            "NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = :v AND b.other_id = "
            f"f.{theirs}) OR (b.user_id = f.{theirs} AND b.other_id = :v)) ORDER BY "
            "f.created_at DESC LIMIT 31 OFFSET :o",
            u=user, s="requested" if which == "requests" else "active", v=w.user, o=offset,
        )  # fmt: skip
        return self._page([r["id"] for r in rows], offset)

    def _page(self, ids: list[str], offset: int) -> dict[str, Any]:
        cards = self.cards(ids[:30])
        return {
            "items": [cards[u] for u in ids[:30]],
            "next": offset + 30 if len(ids) > 30 else None,
        }

    def similar(self, w: Viewer, limit: int = 6) -> list[dict[str, Any]]:
        """People with the same educational interests. Never sorted by results or followers."""
        r = self.row(w.user)
        mine = set(self.data(r)["interests"]) if r else set()
        rows = self.db.rows(
            "SELECT p.user_id, p.data FROM profiles p WHERE p.user_id != :v AND NOT p.restricted "
            "AND NOT p.official AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = :v "
            "AND f.followee_id = p.user_id) AND NOT EXISTS (SELECT 1 FROM mutes u WHERE "
            "u.user_id = :v AND u.kind = 'user' AND u.ref = p.user_id) AND NOT EXISTS (SELECT 1 "
            "FROM blocks b WHERE (b.user_id = :v AND b.other_id = p.user_id) OR (b.user_id = "
            "p.user_id AND b.other_id = :v)) ORDER BY p.joined_at DESC LIMIT 500",
            v=w.user,
        )
        found = []
        for x in rows:
            d = DATA | json.loads(x["data"])
            both = [i for i in d["interests"] if i in mine]
            if both:
                found.append((len(both), x["user_id"], both, d["peer"]))
        found.sort(key=lambda f: -f[0])
        cards = self.cards([f[1] for f in found[:limit]])
        return [cards[u] | {"shared": both, "peer": peer} for _, u, both, peer in found[:limit]]

    # --------------------------------------------------------------------------- block and mute
    def block(self, me: str, handle: str) -> None:
        """Ends every relation in both directions. The other person isn't told."""
        other = self.user_of(handle)
        if other in (me, OFFICIAL):
            raise invalid("not_possible", "You can't block this account. You can mute it.")
        with self.db.tx():
            self.db.run("INSERT OR IGNORE INTO blocks VALUES (?,?,?)", me, other, self.svc.wall())
            self.db.run(
                "DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR "
                "(follower_id = ? AND followee_id = ?)",
                me, other, other, me,
            )  # fmt: skip
            self.db.run(
                "DELETE FROM group_members WHERE status = 'invited' AND ((user_id = ? AND "
                "invited_by = ?) OR (user_id = ? AND invited_by = ?))",
                me, other, other, me,
            )  # fmt: skip
        self.svc.revoke_user(me)
        self.svc.revoke_user(other)

    def unblock(self, me: str, handle: str) -> None:
        user = self.svc.identity.by_handle(handle)
        self.db.run("DELETE FROM blocks WHERE user_id = ? AND other_id = ?", me, user)

    def mute(self, me: str, kind: str, ref: str, on: bool) -> None:
        if kind == "user":
            ref = self.user_of(ref)
        elif kind == "tag":
            if ref not in cat.TAGS:
                raise not_found("topic")
        elif kind == "group":
            if on:
                self.svc.access.group(me, ref)
        elif kind == "post":
            if on:
                self.svc.access.post(self.svc.access.viewer(me), ref)
        else:
            raise not_found("kind")
        if kind == "user" and ref == me:
            raise conflict("yourself", "You can't mute yourself")
        if on:
            self.db.run("INSERT OR IGNORE INTO mutes VALUES (?,?,?,?)", me, kind, ref,
                        self.svc.wall())  # fmt: skip
        else:
            self.db.run("DELETE FROM mutes WHERE user_id = ? AND kind = ? AND ref = ?", me, kind,
                        ref)  # fmt: skip

    def mutes(self, me: str) -> list[dict[str, Any]]:
        rows = self.db.rows("SELECT * FROM mutes WHERE user_id = ? ORDER BY created_at DESC", me)
        cards = self.cards([r["ref"] for r in rows if r["kind"] == "user"])
        out = []
        for r in rows:
            name: str | None
            ref = r["ref"]
            if r["kind"] == "user":
                name, ref = cards[ref]["name"], cards[ref]["handle"]
            elif r["kind"] == "tag":
                name = cat.TAGS[ref][0]
            else:
                table, col = ("groups", "name") if r["kind"] == "group" else ("posts", "title")
                name = self.db.one(f"SELECT {col} FROM {table} WHERE id = ?", ref)
            out.append({"kind": r["kind"], "ref": ref, "name": name or "No longer available"})
        return out
