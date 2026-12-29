"""Taking a person out of the community when they delete everything.

Their words, pictures, votes, follows and memberships go. Empty rows stay where other people's
replies hang on them, and the moderation log and reports stay, because they are evidence about
events that also concern others. Other people's own messages to them stay theirs.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from soba.community.service import Community

# table -> the columns that name a person; every row that matches goes
OWN_ROWS = {
    "achievements": ("user_id",), "actions": ("user_id",), "blocks": ("user_id", "other_id"),
    "collections": ("user_id",), "conversation_state": ("user_id",), "drafts": ("user_id",),
    "event_registrations": ("user_id",), "follows": ("follower_id", "followee_id"),
    "idempotency": ("user_id",), "mutes": ("user_id",), "notifications": ("user_id",),
    "poll_votes": ("user_id",), "reactions": ("user_id",), "room_answers": ("user_id",),
    "room_notes": ("author_id",), "room_people": ("user_id",), "saved": ("user_id",),
    "strategy_copies": ("user_id",), "group_members": ("user_id",), "media": ("owner_id",),
    "attachments": ("owner_id",), "profiles": ("user_id",),
}  # fmt: skip
# Handled one by one below, or kept on purpose (with the reason).
OTHER = {
    "posts": "emptied", "comments": "emptied", "messages": "emptied",
    "conversations": "belongs to both people", "groups": "handed over or archived",
    "events": "upcoming ones are canceled", "rooms": "closed with their post",
    "post_revisions": "go with their post", "post_updates": "go with their post",
    "post_tags": "go with their post", "group_audit": "log of the group, ids only",
    "reports": "evidence", "mod_actions": "append-only log", "appeals": "evidence",
    "suspensions": "evidence", "meta": "no person",
}  # fmt: skip


def erase(svc: Community, user: str) -> None:
    db = svc.db
    owned = db.rows("SELECT group_id FROM group_members WHERE user_id = ? AND role = 'owner'", user)
    groups = [r["group_id"] for r in owned]
    with db.tx():
        for r in db.rows("SELECT id, type FROM posts WHERE author_id = ?", user):
            if r["type"] == "room":
                db.run("UPDATE rooms SET closed_at = COALESCE(closed_at, ?) WHERE id = ?",
                       svc.wall(), r["id"])  # fmt: skip
            svc.posts.wipe(r["id"])
        for r in db.rows("SELECT * FROM comments WHERE author_id = ? AND status != 'deleted'",
                         user):  # fmt: skip
            svc.talk.take_out(r, "deleted")
        db.run("UPDATE comments SET body = '', review = NULL, text_hash = '' WHERE author_id = ?",
               user)  # fmt: skip
        db.run("UPDATE messages SET status = 'deleted', body = '', post_id = NULL WHERE "
               "sender_id = ?", user)  # fmt: skip
        for gid in groups:
            heir = db.row(
                "SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ? AND "
                "status = 'active' ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'moderator' THEN 1 "
                "ELSE 2 END, created_at LIMIT 1", gid, user,
            )  # fmt: skip
            if heir is None:
                db.run("UPDATE groups SET status = 'archived' WHERE id = ?", gid)
            else:
                db.run("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND "
                       "user_id = ?", gid, heir["user_id"])  # fmt: skip
                svc.groups.log(gid, user, "transferred", heir["user_id"])
        db.run("UPDATE groups SET cover_media = NULL WHERE cover_media IN (SELECT id FROM media "
               "WHERE owner_id = ?)", user)  # fmt: skip
        db.run("UPDATE events SET status = 'canceled' WHERE organizer_id = ? AND starts_at > ? "
               "AND status = 'scheduled'", user, svc.wall())  # fmt: skip
        for table, columns in OWN_ROWS.items():
            for c in columns:
                db.run(f"DELETE FROM {table} WHERE {c} = ?", user)
    svc.revoke_user(user)
    svc.revoke_author(user)
