"""Social & Community REST API (``/v1/community``).

Every route needs ``Authorization: Bearer <token>``. Something you may not see answers 404, like
something that doesn't exist. Routes that create something accept an ``Idempotency-Key``.

These routes are plain functions, so they run in worker threads: a slow community query never
delays the markets or an order. When the community database fails they answer 503 and the rest of
SOBA doesn't notice.
"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Header, Path, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from soba.academy.service import AcademyError
from soba.api.broker import Auth, _user
from soba.api.journal import _read_body
from soba.api.problems import Problem
from soba.broker.errors import BrokerError
from soba.community import catalog as cat
from soba.community.media import MAX_BYTES
from soba.community.service import Community
from soba.journal.text import JournalError

router = APIRouter(prefix="/v1/community", tags=["community"])
Out = dict[str, Any]
Id = Annotated[str, Path(max_length=60, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$")]
Key = Annotated[str | None, Header(alias="Idempotency-Key", max_length=80)]
Offset = Annotated[int, Query(ge=0, le=5000)]
Word = Annotated[str, Field(max_length=60, pattern=r"^[A-Za-z0-9][A-Za-z0-9_:-]*$")]
Text = Annotated[str, Field(max_length=20_000)]
Line = Annotated[str, Field(max_length=300)]


def _svc(request: Request) -> Community:
    c: Community | None = request.app.state.community
    if c is None:
        raise _down()
    return c


def _down() -> Problem:
    return Problem(
        503, "community_unavailable",
        "The community is not available right now. Charts, trading and learning work as usual.",
    )  # fmt: skip


def _run[T](fn: Callable[..., T], *args: Any, **kw: Any) -> T:
    try:
        try:
            return fn(*args, **kw)
        except sqlite3.IntegrityError:
            # Somebody else took it (a name, a place) between our look and our write. The whole
            # transaction was rolled back, and running it again gives the proper answer.
            return fn(*args, **kw)
    except (JournalError, BrokerError, AcademyError) as e:
        raise Problem(e.status, e.code, e.message) from None
    except sqlite3.Error:
        raise _down() from None


# Two requests with the same Idempotency-Key wait for each other: the second one finds the first
# one's result. Always the outermost lock, so it can't take part in a deadlock.
_TURNS = tuple(threading.Lock() for _ in range(64))


def _once[T](fn: Callable[..., T], user: str, *args: Any, key: str | None) -> T:
    if key is None:
        return _run(fn, user, *args, key)
    with _TURNS[hash((user, key)) % len(_TURNS)]:
        return _run(fn, user, *args, key)


def _w(request: Request, authorization: str | None) -> tuple[Community, Any]:
    svc = _svc(request)
    return svc, _run(svc.access.viewer, _user(request, authorization))


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


# =================================================================================== me, people
class JoinIn(_In):
    username: Line = ""
    guidelines: int
    beginner: bool = False


class MeIn(_In):
    username: Line | None = None
    display_name: Line | None = None
    avatar: Line | None = None
    avatar_media: Word | Literal[""] | None = None
    cover_media: Word | Literal[""] | None = None
    bio: Text | None = None
    level: Line | None = None
    instruments: Annotated[list[Line], Field(max_length=12)] | None = None
    styles: Annotated[list[Line], Field(max_length=10)] | None = None
    interests: Annotated[list[Line], Field(max_length=20)] | None = None
    peer: Annotated[list[Line], Field(max_length=10)] | None = None
    beginner: bool | None = None
    restricted: bool | None = None
    privacy: Annotated[dict[str, bool | str], Field(max_length=12)] | None = None


class OnIn(_In):
    on: bool


class MuteIn(_In):
    kind: Literal["user", "post", "group", "tag"]
    ref: Word
    on: bool


class ReadIn(_In):
    ids: Annotated[list[int], Field(max_length=100)] | None = None


@router.get("/catalog")
def catalog(request: Request) -> Out:
    """Post types, topics, limits, roles, guidelines. The same for everybody."""
    svc = _svc(request)
    return cat.spec() | {
        "lessons": list(svc.lessons.values()),
        "instruments": [{"symbol": k, "name": v} for k, v in svc.instruments.items()],
        "prompts": svc.prompts(),
    }


@router.get("/me")
def me(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    out = _run(svc.people.me, w.user)
    if out["joined"]:
        out["unread"] = {
            "notifications": _run(svc.notes.unread, w),
            "messages": _run(svc.messages.unread, w.user),
        }
    return out


@router.post("/me")
def join(body: JoinIn, request: Request, authorization: Auth = None) -> Out:
    """Creates the community profile. Nobody has one before that."""
    svc, w = _w(request, authorization)
    return _run(svc.people.join, w.user, body.model_dump())


@router.patch("/me")
def update_me(body: MeIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.people.update, w.user, body.model_dump(exclude_none=True))


@router.put("/me/messages")
def allow_messages(body: OnIn, request: Request, authorization: Auth = None) -> Out:
    """``on`` states that the caller is 18 or older and wants private messages."""
    svc, w = _w(request, authorization)
    return _run(svc.people.allow_messages, w.user, body.on)


@router.get("/me/preview")
def preview_me(request: Request, authorization: Auth = None) -> Out:
    """My profile exactly as a stranger gets it."""
    svc, w = _w(request, authorization)
    return _run(lambda: svc.people.profile(w, svc.people.card(w.user)["handle"], as_other=True))


@router.get("/me/mutes")
def mutes(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.people.mutes, w.user)}


@router.put("/me/mutes")
def mute(body: MuteIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.people.mute, w.user, body.kind, body.ref, body.on)
    return {"items": _run(svc.people.mutes, w.user)}


@router.put("/me/notifications")
def notify_prefs(
    body: Annotated[dict[str, bool], Body(max_length=12)], request: Request,
    authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return dict(_run(svc.notes.set_prefs, w.user, body))


@router.get("/notifications")
def notifications(request: Request, offset: Offset = 0, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.notes.page, w, offset)


@router.post("/notifications/read")
def read_notifications(body: ReadIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.notes.read, w.user, body.ids)
    return {"unread": _run(svc.notes.unread, w)}


@router.get("/people/suggest")
def suggest(
    request: Request, q: Annotated[str, Query(max_length=30)], authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.feeds.suggest, w, q)}


@router.get("/people/{handle}")
def profile(handle: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.people.profile, w, handle)


@router.get("/people/{handle}/{which}")
def follows(
    handle: Id, which: Literal["followers", "following", "requests", "blocked"], request: Request,
    offset: Offset = 0, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.people.list_follows, w, handle, which, offset)


@router.put("/people/{handle}/follow")
def follow(handle: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.people.follow if body.on else svc.people.unfollow, w.user, handle)


@router.put("/people/{handle}/block")
def block(handle: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.people.block if body.on else svc.people.unblock, w.user, handle)
    return {"blocked": body.on}


@router.put("/people/{handle}/follower")
def follower(handle: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    """Accept (``on``) or refuse a follow request; ``off`` also removes a follower."""
    svc, w = _w(request, authorization)
    if body.on:
        _run(svc.people.answer_request, w.user, handle, True)
    else:
        _run(svc.people.remove_follower, w.user, handle)
    return {"ok": True}


# ======================================================================================= feeds
@router.get("/feed/{name}")
def feed(
    name: Id, request: Request,
    order: Literal["ranked", "latest"] = "ranked",
    cursor: Annotated[str | None, Query(max_length=60)] = None,
    type: Annotated[str | None, Query(max_length=20)] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    group: Annotated[str | None, Query(max_length=60)] = None,
    author: Annotated[str | None, Query(max_length=60)] = None,
    symbol: Annotated[str | None, Query(max_length=12)] = None,
    lesson: Annotated[str | None, Query(max_length=60)] = None,
    limit: Annotated[int, Query(ge=1, le=30)] = 15,
    authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    if lesson is not None:
        _run(svc.integrity.check_lesson, w.limits, lesson)
    return _run(svc.feeds.feed, w, name, order, cursor, type, tag, group, author, symbol, lesson,
                limit)  # fmt: skip


@router.get("/explore")
def explore(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.feeds.explore, w)


@router.get("/side")
def side(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.feeds.side, w)


@router.get("/search")
def search(
    request: Request, q: Annotated[str, Query(max_length=100)] = "",
    kind: Annotated[str | None, Query(max_length=20)] = None,
    type: Annotated[str | None, Query(max_length=20)] = None,
    symbol: Annotated[str | None, Query(max_length=12)] = None,
    tf: Annotated[str | None, Query(max_length=5)] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    author: Annotated[str | None, Query(max_length=60)] = None,
    group: Annotated[str | None, Query(max_length=60)] = None,
    since: Annotated[int | None, Query(ge=0)] = None,
    verified: bool = False, offset: Offset = 0, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    f = {"kind": kind, "type": type, "symbol": symbol, "tf": tf, "tag": tag, "author": author,
         "group": group, "since": since, "verified": verified, "offset": offset}  # fmt: skip
    return _run(svc.feeds.search, w, q, f)


# ======================================================================================= posts
class PostIn(_In):
    type: Word
    title: Text
    body: Text = ""
    fields: Annotated[dict[str, Text], Field(max_length=10)] = {}
    options: Annotated[list[Line], Field(max_length=6)] = []
    tags: Annotated[list[Word], Field(max_length=10)] = []
    symbol: Annotated[str, Field(max_length=12)] | None = None
    tf: Annotated[str, Field(max_length=5)] | None = None
    lesson_id: Word | None = None
    beginner: bool = False
    ai: bool = False
    audience: Literal["public", "followers", "group", "private"] = "public"
    group_id: Word | None = None
    announcement: bool = False
    attachments: Annotated[list[Word], Field(max_length=10)] = []
    draft_id: Word | None = None


class EditIn(_In):
    title: Text
    body: Text = ""
    fields: Annotated[dict[str, Text], Field(max_length=10)] = {}
    tags: Annotated[list[Word], Field(max_length=10)] = []
    beginner: bool = False
    ai: bool = False


class AudienceIn(_In):
    audience: Literal["public", "followers", "private"]


class UpdateIn(_In):
    kind: Word
    body: Text
    attachment: Word | None = None


class VoteIn(_In):
    option: Annotated[int, Field(ge=0, le=5)]


class ReactIn(_In):
    reaction: Word | None


class CommentIn(_In):
    body: Text
    parent_id: Word | None = None
    review: Word | None = None
    note_id: Word | None = None


class BodyIn(_In):
    body: Text


class AcceptIn(_In):
    comment_id: Word | None


class SaveIn(_In):
    on: bool
    collection: Word | None = None


class NameIn(_In):
    name: Line


class ReasonIn(_In):
    reason: Text


class DraftIn(_In):
    id: Word | None = None
    data: Annotated[dict[str, Any], Field(max_length=30)]
    ai: bool = False


@router.post("/posts", status_code=201)
def create_post(body: PostIn, request: Request, authorization: Auth = None, key: Key = None) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.posts.create, w.user, body.model_dump(), key=key)


@router.get("/posts/{pid}")
def post(pid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.detail, w, pid)


@router.patch("/posts/{pid}")
def edit_post(pid: Id, body: EditIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.edit, w.user, pid, body.model_dump())


@router.delete("/posts/{pid}", status_code=204)
def delete_post(pid: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.posts.delete, w.user, pid)


@router.put("/posts/{pid}/audience")
def audience(pid: Id, body: AudienceIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.set_audience, w.user, pid, body.audience)


@router.put("/posts/{pid}/archive")
def archive_post(pid: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.archive, w.user, pid, body.on)


@router.post("/posts/{pid}/updates", status_code=201)
def follow_up(pid: Id, body: UpdateIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.follow_up, w.user, pid, body.model_dump())


@router.delete("/posts/{pid}/attachments/{aid}")
def drop_attachment(pid: Id, aid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.remove_attachment, w.user, pid, aid)


@router.put("/posts/{pid}/vote")
def vote(pid: Id, body: VoteIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.vote, w.user, pid, body.option)


@router.put("/posts/{pid}/reaction")
def react_post(pid: Id, body: ReactIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.react, w.user, "post", pid, body.reaction)


@router.put("/posts/{pid}/accepted")
def accept(pid: Id, body: AcceptIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.accept, w.user, pid, body.comment_id)


@router.put("/posts/{pid}/resolved")
def resolve(pid: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.resolve, w.user, pid, body.on)


@router.put("/posts/{pid}/pin")
def pin(pid: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.groups.pin, w.user, pid, body.on)


@router.post("/posts/{pid}/group-removal", status_code=204)
def group_remove_post(
    pid: Id, body: ReasonIn, request: Request, authorization: Auth = None
) -> None:
    svc, w = _w(request, authorization)
    _run(svc.groups.remove_post, w.user, pid, body.reason)


@router.get("/posts/{pid}/comments")
def comments(
    pid: Id, request: Request, sort: Literal["helpful", "latest", "oldest"] = "helpful",
    cursor: Annotated[str | None, Query(max_length=10)] = None, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.talk.page, w, pid, sort, cursor)


@router.post("/posts/{pid}/comments", status_code=201)
def comment(
    pid: Id, body: CommentIn, request: Request, authorization: Auth = None, key: Key = None
) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.talk.add, w.user, pid, body.model_dump(), key=key)


@router.get("/comments/{cid}/thread")
def thread(cid: Id, request: Request, after: Offset = 0, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.thread, w, cid, after)


@router.patch("/comments/{cid}")
def edit_comment(cid: Id, body: BodyIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.edit, w.user, cid, body.body)


@router.delete("/comments/{cid}", status_code=204)
def delete_comment(cid: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.talk.delete, w.user, cid)


@router.put("/comments/{cid}/reaction")
def react_comment(cid: Id, body: ReactIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.talk.react, w.user, "comment", cid, body.reaction)


@router.post("/comments/{cid}/group-removal", status_code=204)
def group_remove_comment(
    cid: Id, body: ReasonIn, request: Request, authorization: Auth = None
) -> None:
    svc, w = _w(request, authorization)
    _run(svc.talk.group_remove, w.user, cid, body.reason)


# ---------------------------------------------------------------------------------- drafts, saved
@router.get("/drafts")
def drafts(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.posts.drafts, w.user)}


@router.put("/drafts")
def save_draft(body: DraftIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.save_draft, w.user, body.data, body.id, body.ai)


@router.delete("/drafts/{did}", status_code=204)
def delete_draft(did: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.posts.delete_draft, w.user, did)


@router.put("/posts/{pid}/saved")
def save(pid: Id, body: SaveIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    if body.on:
        _run(svc.library.save, w, pid, body.collection)
    else:
        _run(svc.library.unsave, w.user, pid)
    return {"saved": body.on}


@router.get("/saved")
def saved(
    request: Request, collection: Annotated[str | None, Query(max_length=60)] = None,
    offset: Offset = 0, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.library.saved, w, collection, offset)


@router.post("/collections", status_code=201)
def add_collection(body: NameIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.library.add_collection, w.user, body.name)


@router.patch("/collections/{cid}")
def rename_collection(cid: Id, body: NameIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.library.rename_collection, w.user, cid, body.name)
    return {"items": _run(svc.library.collections, w.user)}


@router.delete("/collections/{cid}", status_code=204)
def delete_collection(cid: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.library.delete_collection, w.user, cid)


# ================================================================================ sharing records
class NoteIn(_In):
    t: Annotated[int, Field(ge=0)]
    text: Line


class ChartIn(_In):
    """What to show. There is no field for prices: SOBA reads the candles itself."""

    market: Word
    symbol: Annotated[str, Field(max_length=12)]
    tf: Annotated[str, Field(max_length=5)]
    from_: Annotated[int | None, Field(alias="from", ge=0)] = None
    to: Annotated[int | None, Field(ge=0)] = None
    chart_type: Annotated[str, Field(max_length=30)] = "candles"
    chart_options: Annotated[dict[str, Any], Field(max_length=20)] = {}
    indicators: Annotated[list[dict[str, Any]], Field(max_length=20)] = []
    panes: Annotated[list[dict[str, Any]], Field(max_length=20)] = []
    drawings: Annotated[list[dict[str, Any]], Field(max_length=60)] = []
    annotations: Annotated[list[NoteIn], Field(max_length=20)] = []


class RecordIn(_In):
    ref: Word
    fields: Annotated[list[Annotated[str, Field(max_length=40)]], Field(max_length=40)] = []
    allow_copy: bool = False
    period: Literal["current", "all"] = "current"


class ImageIn(_In):
    ref: Word
    alt: Line


@router.post("/attachments/chart", status_code=201)
def share_chart(body: ChartIn, request: Request, authorization: Auth = None) -> Out:
    """A frozen copy of a chart. The answer is exactly what readers will get."""
    svc, w = _w(request, authorization)
    return _run(svc.shares.create, w, "chart", body.model_dump(by_alias=True))


@router.post("/attachments/image", status_code=201)
def share_image(body: ImageIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.shares.create, w, "image", body.model_dump())


@router.post("/attachments/{kind}", status_code=201)
def share_record(
    kind: Literal["trade", "strategy", "performance", "challenge", "competition", "achievement"],
    body: RecordIn, request: Request, authorization: Auth = None,
) -> Out:  # fmt: skip
    """A public copy of one of your records with the parts you picked."""
    svc, w = _w(request, authorization)
    return _run(svc.shares.create, w, kind, body.model_dump())


@router.get("/attachments/{aid}")
def attachment(aid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.posts.attachment, w, aid)


@router.get("/shareable/{kind}")
def shareable(kind: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.shares.shareable, w.user, kind)


@router.get("/journal-texts/{entry_id}")
def journal_texts(entry_id: Id, request: Request, authorization: Auth = None) -> Out:
    """My own notes on one trade, to choose from. Publishes nothing."""
    svc, w = _w(request, authorization)
    return {"items": _run(svc.shares.journal_texts, w.user, entry_id)}


@router.post("/posts/{pid}/strategy-copy", status_code=201)
def copy_strategy(pid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.library.copy_strategy, w, pid)


@router.get("/strategy-copies")
def strategy_copies(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.library.copies, w.user)}


@router.get("/strategy-copies/{setup_id}")
def compare_strategy(setup_id: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.library.compare, w.user, setup_id)


@router.post("/media", status_code=201)
async def upload(
    request: Request, purpose: Literal["post", "avatar", "cover", "group"] = "post",
    authorization: Auth = None,
) -> Out:  # fmt: skip
    """A picture as the raw request body. Its bytes decide what it is, not its name or type."""
    svc, user = _svc(request), _user(request, authorization)
    raw = await _read_body(request, MAX_BYTES)
    return await asyncio.to_thread(_run, svc.media.add, user, purpose, raw)


@router.get("/media/{mid}")
def media(mid: Id, request: Request, thumb: bool = False, authorization: Auth = None) -> Response:
    svc, w = _w(request, authorization)
    data, mime = _run(svc.media.get, w, mid, thumb)
    return Response(data, media_type=mime, headers={
        # Not even the browser keeps it: access can end at any time.
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline; filename=picture.webp"})  # fmt: skip


# ======================================================================================= groups
class GroupIn(_In):
    name: Line
    description: Text
    rules: Text = ""
    objective: Text = ""
    topics: Annotated[list[Word], Field(max_length=10)] = []
    lessons: Annotated[list[Word], Field(max_length=30)] = []
    visibility: Literal["public", "private", "invite"] = "public"
    cover: Word | None = None


class GroupEditIn(_In):
    name: Line | None = None
    description: Text | None = None
    rules: Text | None = None
    objective: Text | None = None
    topics: Annotated[list[Word], Field(max_length=10)] | None = None
    lessons: Annotated[list[Word], Field(max_length=30)] | None = None
    visibility: Literal["public", "private", "invite"] | None = None
    cover: Word | None = None


class HandleIn(_In):
    handle: Word


class RoleIn(_In):
    role: Literal["member", "moderator", "admin"]


@router.get("/groups")
def groups(
    request: Request, topic: Annotated[str | None, Query(max_length=40)] = None,
    offset: Offset = 0, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return {"mine": _run(svc.groups.mine, w.user),
            "items": _run(svc.groups.discover, w, topic, offset)}  # fmt: skip


@router.post("/groups", status_code=201)
def create_group(
    body: GroupIn, request: Request, authorization: Auth = None, key: Key = None
) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.groups.create, w.user, body.model_dump(), key=key)


@router.get("/groups/{gid}")
def group(gid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.groups.view, w.user, gid)


@router.patch("/groups/{gid}")
def edit_group(gid: Id, body: GroupEditIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.groups.edit, w.user, gid, body.model_dump(exclude_unset=True))


@router.put("/groups/{gid}/archive")
def archive_group(gid: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.groups.archive, w.user, gid, body.on)


@router.put("/groups/{gid}/membership")
def membership(gid: Id, body: OnIn, request: Request, authorization: Auth = None) -> Out:
    """``on``: join, ask to join or accept an invitation. Off: leave, or decline it."""
    svc, w = _w(request, authorization)
    if body.on:
        return _run(svc.groups.join, w.user, gid)
    if _run(svc.access.role, gid, w.user) is None:
        _run(svc.groups.decline, w.user, gid)
    else:
        _run(svc.groups.leave, w.user, gid)
    return {"left": True}


@router.get("/groups/{gid}/members")
def members(
    gid: Id, request: Request,
    status: Literal["active", "requested", "invited", "banned"] = "active",
    offset: Offset = 0, authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.groups.members, w.user, gid, status, offset)


@router.post("/groups/{gid}/invitations", status_code=204)
def invite(gid: Id, body: HandleIn, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.groups.invite, w.user, gid, body.handle)


@router.put("/groups/{gid}/members/{handle}/request")
def answer_request(
    gid: Id, handle: Id, body: OnIn, request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.groups.answer, w.user, gid, handle, body.on)
    return _run(svc.groups.members, w.user, gid, "requested", 0)


@router.put("/groups/{gid}/members/{handle}/role")
def set_role(
    gid: Id, handle: Id, body: RoleIn, request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    _run(svc.groups.set_role, w.user, gid, handle, body.role)
    return _run(svc.groups.members, w.user, gid, "active", 0)


@router.delete("/groups/{gid}/members/{handle}", status_code=204)
def remove_member(
    gid: Id, handle: Id, request: Request, ban: bool = False, authorization: Auth = None
) -> None:
    svc, w = _w(request, authorization)
    _run(svc.groups.remove, w.user, gid, handle, ban)


@router.delete("/groups/{gid}/bans/{handle}", status_code=204)
def unban(gid: Id, handle: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.groups.unban, w.user, gid, handle)


@router.post("/groups/{gid}/owner")
def transfer(gid: Id, body: HandleIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.groups.transfer, w.user, gid, body.handle)


@router.get("/groups/{gid}/history")
def group_history(gid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.groups.audit, w.user, gid)}


# ================================================================================ events, rooms
class EventIn(_In):
    group_id: Word | None = None
    kind: Word
    title: Line
    description: Text = ""
    starts_at: Annotated[int, Field(ge=0)]
    minutes: Annotated[int, Field(ge=10, le=10_080)] = 60
    tz: Annotated[str, Field(max_length=60, pattern=r"^[A-Za-z0-9_+/-]+$")]
    capacity: Annotated[int | None, Field(ge=2, le=1000)] = None
    lesson_id: Word | None = None


class RegisterIn(_In):
    on: bool
    remind: bool = True


class RoomIn(_In):
    group_id: Word | None = None
    event_id: Word | None = None
    market: Word
    symbol: Annotated[str, Field(max_length=12)]
    tf: Annotated[str, Field(max_length=5)]
    title: Line
    question: Text = ""


class RoomNoteIn(_In):
    label: Line
    drawing: Annotated[dict[str, Any], Field(max_length=30)]


class RoomAnswerIn(_In):
    view: Word
    reasoning: Text
    invalidation: Text = ""


@router.get("/events")
def events(request: Request, going: bool = False, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.events.upcoming, w, going=going),
            "rooms": [] if w.limits.active else _run(svc.rooms.open_rooms, w)}  # fmt: skip


@router.post("/events", status_code=201)
def create_event(
    body: EventIn, request: Request, authorization: Auth = None, key: Key = None
) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.events.create, w.user, body.model_dump(), key=key)


@router.get("/events/{eid}")
def event(eid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.events.view, w, eid)


@router.put("/events/{eid}/registration")
def register(eid: Id, body: RegisterIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.events.register, w.user, eid, body.on, body.remind)


@router.post("/events/{eid}/cancel")
def cancel_event(eid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.events.cancel, w.user, eid)


@router.post("/rooms", status_code=201)
def create_room(body: RoomIn, request: Request, authorization: Auth = None, key: Key = None) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.rooms.create, w.user, body.model_dump(), key=key)


@router.get("/rooms/{rid}")
def room(rid: Id, request: Request, enter: bool = False, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.rooms.view, w.user, rid, enter)


@router.post("/rooms/{rid}/notes", status_code=201)
def room_note(rid: Id, body: RoomNoteIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.rooms.add_note, w.user, rid, body.label, body.drawing)


@router.delete("/rooms/{rid}/notes/{nid}")
def remove_room_note(rid: Id, nid: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.rooms.remove_note, w.user, rid, nid)


@router.post("/rooms/{rid}/answer", status_code=201)
def room_answer(rid: Id, body: RoomAnswerIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.rooms.answer, w.user, rid, body.model_dump())


@router.post("/rooms/{rid}/{action}")
def room_action(
    rid: Id, action: Literal["reveal", "close"], request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.rooms.reveal if action == "reveal" else svc.rooms.close, w.user, rid)


# ===================================================================================== messages
class MessageIn(_In):
    body: Text
    post_id: Word | None = None


@router.get("/conversations")
def conversations(request: Request, offset: Offset = 0, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.messages.page, w.user, offset)


@router.post("/people/{handle}/messages", status_code=201)
def write_to(
    handle: Id, body: MessageIn, request: Request, authorization: Auth = None, key: Key = None
) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.messages.start, w.user, handle, body.model_dump(), key=key)


@router.get("/conversations/{cid}")
def conversation(
    cid: Id, request: Request, before: Annotated[int | None, Query(ge=1)] = None,
    authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.messages.view, w, cid, before)


@router.post("/conversations/{cid}/messages", status_code=201)
def send(
    cid: Id, body: MessageIn, request: Request, authorization: Auth = None, key: Key = None
) -> Out:
    svc, w = _w(request, authorization)
    return _once(svc.messages.send, w.user, cid, body.model_dump(), key=key)


@router.put("/conversations/{cid}/request")
def answer_message_request(
    cid: Id, body: OnIn, request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.messages.answer, w.user, cid, body.on)


@router.put("/conversations/{cid}/mute", status_code=204)
def mute_conversation(cid: Id, body: OnIn, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.messages.mute, w.user, cid, body.on)


@router.post("/conversations/{cid}/read", status_code=204)
def read_conversation(cid: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.messages.read, w.user, cid)


@router.delete("/messages/{mid}", status_code=204)
def delete_message(mid: Id, request: Request, authorization: Auth = None) -> None:
    svc, w = _w(request, authorization)
    _run(svc.messages.delete, w.user, mid)


# =================================================================================== moderation
class ReportIn(_In):
    kind: Word
    id: Word
    category: Word
    text: Text = ""


class ActIn(_In):
    action: Word
    category: Word | None = None
    reason: Text = ""
    note: Text = ""
    days: Annotated[int | None, Field(ge=1, le=90)] = None


class AppealIn(_In):
    text: Text


class DecideIn(_In):
    accept: bool
    note: Text


@router.post("/reports", status_code=201)
def report(body: ReportIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.report, w.user, body.kind, body.id, body.category, body.text)


@router.get("/decisions")
def decisions(request: Request, authorization: Auth = None) -> Out:
    """My reports and the decisions about me."""
    svc, w = _w(request, authorization)
    return _run(svc.mod.mine, w.user)


@router.post("/decisions/{aid}/appeal", status_code=201)
def appeal(
    aid: Annotated[int, Path(ge=1)], body: AppealIn, request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.appeal, w.user, aid, body.text)


@router.get("/moderation/queue")
def queue(
    request: Request, status: Literal["open", "acted", "dismissed"] = "open",
    authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return _run(svc.mod.queue, w.user, status)


@router.get("/moderation/log")
def mod_log(
    request: Request, before: Annotated[int | None, Query(ge=1)] = None, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.log, w.user, before)


@router.get("/moderation/health")
def health(request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.health, w.user)


@router.get("/moderation/appeals")
def appeals(
    request: Request, status: Literal["open", "accepted", "rejected"] = "open",
    authorization: Auth = None,
) -> Out:  # fmt: skip
    svc, w = _w(request, authorization)
    return {"items": _run(svc.mod.appeals, w.user, status)}


@router.post("/moderation/appeals/{aid}")
def decide_appeal(
    aid: Annotated[int, Path(ge=1)], body: DecideIn, request: Request, authorization: Auth = None
) -> Out:
    svc, w = _w(request, authorization)
    return {"items": _run(svc.mod.decide, w.user, aid, body.accept, body.note)}


CaseKind = Literal["post", "comment", "profile", "group", "event", "message", "note"]


@router.get("/moderation/cases/{kind}/{ref}")
def case(kind: CaseKind, ref: Id, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.case, w.user, kind, ref)


@router.post("/moderation/cases/{kind}/{ref}")
def act(kind: CaseKind, ref: Id, body: ActIn, request: Request, authorization: Auth = None) -> Out:
    svc, w = _w(request, authorization)
    return _run(svc.mod.act, w.user, kind, ref, body.model_dump())
