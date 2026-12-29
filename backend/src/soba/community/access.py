"""Who may see what. The only place that decides it.

Every list, search, profile, saved item, lesson discussion, AI answer and realtime subscription
uses the same condition (``VISIBLE``), so no surface can forget a rule. Nothing is cached: a changed
privacy setting, a block or a lost membership counts from the next query on.

Muting is different: it only thins out lists (``NOT_MUTED``) and never denies access.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from soba.community.catalog import PERMISSIONS, ROLES
from soba.community.db import Row, dumps
from soba.community.errors import forbidden, not_found
from soba.community.integrity import Limits

if TYPE_CHECKING:
    from soba.community.service import Community

NO_BLOCK = (
    "NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = :v AND b.other_id = {x}) OR "
    "(b.user_id = {x} AND b.other_id = :v))"
)
FOLLOWS = (
    "EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = :v AND f.followee_id = {x} AND "
    "f.status = 'active')"
)
MEMBER = (
    "EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = {g} AND m.user_id = :v AND "
    "m.status = 'active')"
)
_AUTHOR = "p.author_id"
# Needs the posts table under the name ``p`` and the arguments of ``Viewer.args``.
VISIBLE = f"""(
  (p.status = 'published' OR (p.author_id = :v AND p.status != 'deleted'))
  AND (p.audience != 'group' OR EXISTS (
    SELECT 1 FROM groups g WHERE g.id = p.group_id AND g.status != 'removed'
    AND (g.visibility = 'public' OR {MEMBER.format(g="g.id")})))
  AND (p.author_id = :v OR (
    p.audience != 'private'
    AND {NO_BLOCK.format(x=_AUTHOR)}
    AND (p.audience = 'group' OR {FOLLOWS.format(x=_AUTHOR)} OR (p.audience = 'public'
      AND NOT EXISTS (SELECT 1 FROM profiles r WHERE r.user_id = p.author_id AND r.restricted)))
    AND (p.symbol IS NULL OR p.symbol NOT IN (SELECT value FROM json_each(:off_symbols)))))
  AND (p.lesson_id IS NULL OR NOT (:off_all OR
    p.lesson_id IN (SELECT value FROM json_each(:off_lessons))))
)"""
NOT_MUTED = """NOT EXISTS (SELECT 1 FROM mutes u WHERE u.user_id = :v AND (
  (u.kind = 'user' AND u.ref = p.author_id) OR (u.kind = 'post' AND u.ref = p.id)
  OR (u.kind = 'group' AND u.ref = p.group_id)
  OR (u.kind = 'tag' AND EXISTS (SELECT 1 FROM post_tags y WHERE y.post_id = p.id AND
      y.tag = u.ref))))"""
# Groups that may be found: invitation-only ones only by people with a membership or invitation.
GROUP_FOUND = """(g.status != 'removed' AND (g.visibility != 'invite' OR EXISTS (
  SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = :v AND
  m.status IN ('active', 'invited'))) AND NOT EXISTS (
  SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = :v AND
  m.status = 'banned' AND g.visibility != 'public'))"""


@dataclass(frozen=True)
class Viewer:
    user: str
    limits: Limits

    @property
    def args(self) -> dict[str, Any]:
        return {
            "v": self.user,
            "off_symbols": dumps(sorted(self.limits.symbols)),
            "off_lessons": dumps(sorted(self.limits.assessment)),
            "off_all": int(self.limits.diagnostic),
        }


def role_can(role: str | None, permission: str) -> bool:
    return role is not None and ROLES.index(role) >= ROLES.index(PERMISSIONS[permission][0])


class Access:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def viewer(self, user: str) -> Viewer:
        return Viewer(user, self.svc.integrity.limits(user))

    # ----------------------------------------------------------------------------------- posts
    def post(self, w: Viewer, post_id: str) -> Row:
        r = self.db.row(
            f"SELECT p.* FROM posts p WHERE p.id = :id AND {VISIBLE}", id=post_id, **w.args
        )
        if r is None:
            raise not_found("post")
        return r

    def sees(self, w: Viewer, post_id: str) -> bool:
        return (
            self.db.row(f"SELECT 1 FROM posts p WHERE p.id = :id AND {VISIBLE}", id=post_id,
                        **w.args) is not None
        )  # fmt: skip

    def own_post(self, user: str, post_id: str) -> Row:
        r = self.db.row(
            "SELECT * FROM posts WHERE id = ? AND author_id = ? AND status != 'deleted'",
            post_id, user,
        )  # fmt: skip
        if r is None:
            raise not_found("post")
        return r

    # ---------------------------------------------------------------------------------- people
    def blocked(self, a: str, b: str) -> bool:
        """In either direction."""
        return (
            self.db.row(
                "SELECT 1 FROM blocks WHERE (user_id = ? AND other_id = ?) OR "
                "(user_id = ? AND other_id = ?)",
                a, b, b, a,
            ) is not None
        )  # fmt: skip

    def follows(self, a: str, b: str) -> bool:
        return (
            self.db.row(
                "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ? AND "
                "status = 'active'",
                a, b,
            ) is not None
        )  # fmt: skip

    def writer(self, user: str) -> Row:
        """Only people who joined, accepted the current guidelines and are not suspended write."""
        p = self.db.row("SELECT * FROM profiles WHERE user_id = ?", user)
        if p is None:
            raise forbidden("not_joined", "Create your community profile first")
        self.svc.mod.check_suspended(user)
        return p

    # ---------------------------------------------------------------------------------- groups
    def group(self, user: str, group_id: str) -> Row:
        """The group's cover page; its content needs ``group_content``."""
        r = self.db.row(
            f"SELECT g.* FROM groups g WHERE g.id = :id AND {GROUP_FOUND}", id=group_id, v=user
        )
        if r is None:
            raise not_found("group")
        return r

    def role(self, group_id: str, user: str) -> str | None:
        r: str | None = self.db.one(
            "SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND "
            "status = 'active'",
            group_id, user,
        )  # fmt: skip
        return r

    def group_content(self, user: str, group_id: str) -> Row:
        g = self.group(user, group_id)
        if g["visibility"] != "public" and self.role(group_id, user) is None:
            raise forbidden("members_only", "Only members can see this")
        return g

    def need(self, user: str, group_id: str, permission: str) -> Row:
        g = self.group(user, group_id)
        role = self.role(group_id, user)
        if role is None:
            raise forbidden("members_only", "Only members can do this")
        if not role_can(role, permission):
            raise forbidden("not_permitted", "Your role in this group doesn't include this")
        if g["status"] != "active" and permission not in ("audit", "archive"):
            raise forbidden("archived", "This group is archived. It can be read, not changed.")
        return g
