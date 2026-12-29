"""What the coach may read in the community, and the draft it may prepare.

Off until you allow it. Only posts that are public for everybody are ever sent to the AI provider:
nothing from study groups, followers-only posts, messages or profiles, even when you can read
them yourself, because the people who wrote them chose a smaller audience. The community's own
access check runs first, so a deleted, removed or blocked post isn't there for the coach either.

People's words are opinions, not SOBA's figures, so their numbers don't count as checked.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import Field

from soba.broker.errors import BrokerError
from soba.coach.tools import Ctx, Denied, In, Out, ref, tool
from soba.community.service import Community

OPINION = (
    "Written by SOBA users. Opinions, not checked by SOBA; numbers in the text are claims. Only "
    "what is listed under verified_by_soba was read from SOBA's own records."
)
PostId = Annotated[str, Field(min_length=3, max_length=60, pattern=r"^[a-z]+_[a-z0-9_-]+$")]


def _community(ctx: Ctx) -> Community:
    ctx.need("community")
    if ctx.svc.community is None:
        raise Denied("unavailable", "The community isn't available right now.")
    return ctx.svc.community


def _open_post(svc: Community, pid: str) -> bool:
    """Public for everybody: audience and author."""
    return bool(svc.db.row(
        "SELECT 1 FROM posts p JOIN profiles a ON a.user_id = p.author_id WHERE p.id = ? AND "
        "p.audience = 'public' AND p.group_id IS NULL AND NOT a.restricted", pid,
    ))  # fmt: skip


def _brief(p: dict[str, Any], length: int) -> dict[str, Any]:
    checked = [a["data"].get("title") or a["kind"] for a in p["attachments"] if a["verified"]]
    return {
        "id": p["id"], "type": p["type"], "title": p["title"], "text": p["body"][:length],
        "author": p["author"]["name"], "official": p["author"]["official"],
        "tags": [t["id"] if isinstance(t, dict) else t for t in p["tags"]],
        "comments": p["comments"], "solved": p.get("resolved"),
        "verified_by_soba": checked,
    }  # fmt: skip


class SearchIn(In):
    query: Annotated[str, Field(min_length=2, max_length=100)]
    kind: Literal["question", "lesson", "idea", "discussion", "strategy"] | None = None


@tool("records", "Searching community discussions", SearchIn, ("community",))
def search_community(ctx: Ctx, a: SearchIn) -> Out:
    """Find public community posts about a topic. Say that they are other learners' opinions, and
    never present one as a fact or as a recommendation to trade."""
    svc = _community(ctx)
    w = svc.access.viewer(ctx.user)
    got = svc.feeds.search(w, a.query, {"kind": "post", "type": a.kind})["posts"]
    posts = [p for p in got if _open_post(svc, p["id"])][:6]
    return Out(
        {"note": OPINION, "posts": [_brief(p, 400) for p in posts]},
        [ref("post", p["id"], p["title"]) for p in posts], checked=False,
    )  # fmt: skip


class PostIn(In):
    post_id: PostId


@tool("records", "Reading a community discussion", PostIn, ("community",))
def get_community_post(ctx: Ctx, a: PostIn) -> Out:
    """One public post with its first comments, for a summary. Name points people agree on, points
    they disagree on and what stays open. Don't decide who is right about the next price."""
    svc = _community(ctx)
    w = svc.access.viewer(ctx.user)
    try:
        p = svc.posts.detail(w, a.post_id)
    except BrokerError:
        raise Denied("not_found", "This post isn't available.") from None
    if not _open_post(svc, a.post_id):
        raise Denied(
            "permission",
            "This post was written for a smaller audience, so SOBA doesn't send it to the AI. "
            "The user can read it on its page.",
        )
    talk = [
        {"author": c["author"]["name"], "text": c["body"][:500], "reply": c["depth"] > 0,
         "accepted_answer": c["accepted"], "found_helpful": c["reactions"].get("helpful", 0)}
        for c in svc.talk.page(w, a.post_id)["items"] if not c["gone"]
    ][:25]  # fmt: skip
    updates = [{"kind": u["kind"], "text": u["body"][:500]} for u in p["updates"]]
    return Out(
        {"note": OPINION, "post": _brief(p, 4000) | {"fields": p["fields"], "updates": updates},
         "comments": talk, "all_comments": p["comments"]},
        [ref("post", p["id"], p["title"])], checked=False,
    )  # fmt: skip


class CommunityDraftIn(In):
    type: Literal["discussion", "question", "lesson"]
    title: Annotated[str, Field(min_length=4, max_length=140)]
    body: Annotated[str, Field(min_length=20, max_length=3000)]
    left_out: Annotated[list[Annotated[str, Field(max_length=120)]], Field(max_length=6)] = Field(
        default_factory=list
    )


@tool("records", "Preparing a community draft", CommunityDraftIn, ("community",))
def propose_community_draft(ctx: Ctx, a: CommunityDraftIn) -> Out:
    """A draft the user can put into the community editor. It is never published by you. Use their
    own words and meaning. Leave out money amounts, balances, feelings and private notes unless
    they asked for them, and list in ``left_out`` what you left out."""
    svc = _community(ctx)
    if svc.people.row(ctx.user) is None:
        raise Denied("unavailable", "The user has to create a community profile first.")
    card = ctx.svc.cards.create(ctx, "community", a.model_dump())
    return Out({"shown": True, "published": False}, card=card)
