"""AI coach REST API (``/v1/coach``).

Every route needs ``Authorization: Bearer <token>`` and works only with the caller's own records;
an id of somebody else gets the same 404 as one that doesn't exist.

An answer is written by the server, not by the request: ``POST .../messages`` returns at once with
a run id, and ``GET /runs/{id}/events`` streams what happens (Server-Sent Events: ``start``,
``step``, ``text``, ``card``, ``done``). The stream can be opened again with ``?after=n``; after the
run ``GET /conversations/{id}`` is the truth. The tools of the language model are not reachable
from here and nothing here accepts a tool result.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from soba.academy.service import AcademyError
from soba.api.broker import Auth, _user
from soba.api.problems import Problem
from soba.broker.errors import BrokerError
from soba.coach.attachments import Kind, resolve
from soba.coach.measures import MEASURES
from soba.coach.service import Coach
from soba.journal.text import JournalError

router = APIRouter(prefix="/v1/coach", tags=["coach"])
Out = dict[str, object]
Id = Annotated[str, Path(max_length=60, pattern=r"^[A-Za-z0-9][A-Za-z0-9_:-]*$")]
Fail = (JournalError, BrokerError, AcademyError)


def _svc(request: Request) -> Coach:
    c: Coach = request.app.state.coach
    return c


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except Fail as e:
        raise Problem(e.status, e.code, e.message) from None


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


Page = Annotated[dict[str, Any], Field(max_length=8)]


class NewIn(_In):
    mode: Annotated[str, Field(max_length=20)] = "general"


class ConversationIn(_In):
    title: Annotated[str, Field(max_length=200)] | None = None
    mode: Annotated[str, Field(max_length=20)] | None = None
    archived: bool | None = None


class AttachmentIn(_In):
    kind: Kind
    ref: Annotated[str, Field(max_length=100)] = ""
    data: dict[str, Any] = {}


class MessageIn(_In):
    text: Annotated[str, Field(max_length=20_000)]
    attachments: Annotated[list[AttachmentIn], Field(max_length=20)] = []
    page: Page = {}


class RetryIn(_In):
    page: Page = {}


class SaveIn(_In):
    saved: bool


class FeedbackIn(_In):
    kind: Annotated[str, Field(max_length=20)]
    text: Annotated[str, Field(max_length=1000)] = ""


class DecideIn(_In):
    accept: bool
    changes: Annotated[dict[str, Any], Field(max_length=20)] = {}


class AnswerIn(_In):
    value: Annotated[str, Field(min_length=1, max_length=40)]


class ChangesIn(_In):
    changes: Annotated[dict[str, Any], Field(max_length=20)]


class MemoryIn(_In):
    category: Annotated[str, Field(max_length=20)]
    content: Annotated[str, Field(max_length=1000)]


class PlanIn(_In):
    plan: Annotated[dict[str, Any], Field(max_length=12)]
    primary: bool | None = None


class PlanEditIn(_In):
    changes: Annotated[dict[str, Any], Field(max_length=12)] | None = None
    primary: Literal[True] | None = None
    end: Literal["completed", "abandoned"] | None = None


class ReviewIn(_In):
    kind: Literal["day", "session", "week"]
    ref: Annotated[str, Field(max_length=60)]


# ================================================================================= overview
@router.get("/overview")
async def overview(request: Request, authorization: Auth = None) -> Out:
    """Is the coach available, how much may it help now, modes, permissions, usage, reminders."""
    out: Out = _run(_svc(request).overview, _user(request, authorization))
    return out


@router.get("/utilities")
async def utilities(request: Request, authorization: Auth = None) -> Out:
    """Checklists and explanations that work without AI."""
    _user(request, authorization)
    return _svc(request).utilities()


@router.get("/attachable")
async def attachable(request: Request, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).attachable, _user(request, authorization))
    return out


@router.post("/attachments/describe")
async def describe(request: Request, body: AttachmentIn, authorization: Auth = None) -> Out:
    """What an attachment would share, before anything is sent."""
    user = _user(request, authorization)
    out: Out = _run(resolve, _svc(request), user, body.kind, body.ref, body.data)
    return out


# ============================================================================ conversations
@router.get("/conversations")
async def conversations(
    request: Request,
    authorization: Auth = None,
    q: Annotated[str, Query(max_length=100)] = "",
    archived: bool = False,
) -> Out:
    user = _user(request, authorization)
    return {"conversations": _svc(request).conversations(user, q, archived)}


@router.post("/conversations", status_code=201)
async def create(request: Request, body: NewIn, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).create, _user(request, authorization), body.mode)
    return out


@router.get("/conversations/{cid}")
async def conversation(request: Request, cid: Id, authorization: Auth = None) -> Out:
    """All messages. ``run`` is set while an answer is being written."""
    out: Out = _run(_svc(request).conversation, _user(request, authorization), cid)
    return out


@router.patch("/conversations/{cid}")
async def update(
    request: Request, cid: Id, body: ConversationIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization)
    out: Out = _run(_svc(request).update, user, cid, body.model_dump())
    return out


@router.delete("/conversations/{cid}")
async def delete(request: Request, cid: Id, authorization: Auth = None) -> Out:
    return {"deleted": _run(_svc(request).delete, _user(request, authorization), cid)}


@router.delete("/conversations")
async def delete_all(request: Request, authorization: Auth = None) -> Out:
    return {"deleted": _run(_svc(request).delete, _user(request, authorization))}


@router.post("/conversations/{cid}/messages", status_code=202)
async def send(request: Request, cid: Id, body: MessageIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    files = [a.model_dump() for a in body.attachments]
    out: Out = _run(_svc(request).send, user, cid, body.text, files, body.page)
    return out


@router.post("/conversations/{cid}/messages/{mid}/retry", status_code=202)
async def retry(
    request: Request, cid: Id, mid: Id, body: RetryIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization)
    out: Out = _run(_svc(request).retry, user, cid, mid, body.page)
    return out


@router.get("/runs/{rid}/events")
async def events(
    request: Request,
    rid: Id,
    authorization: Auth = None,
    after: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> StreamingResponse:
    run = _run(_svc(request).run_of, _user(request, authorization), rid)

    async def body() -> AsyncIterator[str]:
        async for e in run.follow(after):
            yield f"data: {json.dumps(e, ensure_ascii=False)}\n\n"

    headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
    return StreamingResponse(body(), media_type="text/event-stream", headers=headers)


@router.post("/runs/{rid}/stop")
async def stop(request: Request, rid: Id, authorization: Auth = None) -> Out:
    _run(_svc(request).stop, _user(request, authorization), rid)
    return {"stopping": True}


# ================================================================================= messages
@router.put("/messages/{mid}/saved")
async def save(request: Request, mid: Id, body: SaveIn, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).save, _user(request, authorization), mid, body.saved)
    return out


@router.put("/messages/{mid}/feedback")
async def feedback(request: Request, mid: Id, body: FeedbackIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    out: Out = _run(_svc(request).feedback, user, mid, body.kind, body.text)
    return out


@router.get("/saved")
async def saved(request: Request, authorization: Auth = None) -> Out:
    return {"messages": _svc(request).saved(_user(request, authorization))}


@router.get("/history")
async def history(request: Request, authorization: Auth = None) -> Out:
    """What the coach proposed, what you decided, and the saved reviews."""
    return _svc(request).history(_user(request, authorization))


# ================================================================================ proposals
@router.post("/cards/{cid}/decision")
async def decide(request: Request, cid: Id, body: DecideIn, authorization: Auth = None) -> Out:
    """Your yes or no to a proposal. Only this makes a proposal do something."""
    user = _user(request, authorization)
    out: Out = _run(_svc(request).cards.decide, user, cid, body.accept, body.changes)
    return out


@router.post("/cards/{cid}/answer")
async def answer(request: Request, cid: Id, body: AnswerIn, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).cards.answer, _user(request, authorization), cid, body.value)
    return out


# ==================================================================== permissions and memory
@router.post("/notice")
async def notice(request: Request, authorization: Auth = None) -> Out:
    return {"prefs": _svc(request).privacy.accept_notice(_user(request, authorization))}


@router.put("/onboarding")
async def onboarding(request: Request, body: ChangesIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    return {"prefs": _run(_svc(request).privacy.onboard, user, body.changes)}


@router.patch("/prefs")
async def prefs(request: Request, body: ChangesIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    return {"prefs": _run(_svc(request).privacy.update_prefs, user, body.changes)}


@router.patch("/consents")
async def consents(request: Request, body: ChangesIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    return {"consents": _run(_svc(request).privacy.set_consents, user, body.changes)}


@router.get("/memory")
async def memory(request: Request, authorization: Auth = None) -> Out:
    return {"memories": _svc(request).privacy.memories(_user(request, authorization))}


@router.post("/memory", status_code=201)
async def add_memory(request: Request, body: MemoryIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    out: Out = _run(_svc(request).privacy.add_memory, user, body.category, body.content)
    return out


@router.patch("/memory/{mid}")
async def edit_memory(
    request: Request, mid: Id, body: ChangesIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization)
    out: Out = _run(_svc(request).privacy.update_memory, user, mid, body.changes)
    return out


@router.delete("/memory/{mid}")
async def delete_memory(request: Request, mid: Id, authorization: Auth = None) -> Out:
    return {
        "deleted": _run(_svc(request).privacy.delete_memory, _user(request, authorization), mid)
    }


@router.delete("/memory")
async def clear_memory(request: Request, authorization: Auth = None) -> Out:
    return {"deleted": _run(_svc(request).privacy.delete_memory, _user(request, authorization))}


# ======================================================================== plans and reviews
@router.get("/plans")
async def plans(request: Request, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    return {
        "plans": _run(_svc(request).plans.all, user),
        "measures": [{"id": k, **{x: v[x] for x in ("title", "kind", "practice")}}
                     for k, v in MEASURES.items()],
    }  # fmt: skip


@router.post("/plans", status_code=201)
async def add_plan(request: Request, body: PlanIn, authorization: Auth = None) -> Out:
    """A plan of your own, without the coach."""
    svc, user = _svc(request), _user(request, authorization)
    pid = _run(svc.plans.accept, user, body.plan, body.primary)
    return svc.plans.view(user, pid)


@router.patch("/plans/{pid}")
async def edit_plan(request: Request, pid: Id, body: PlanEditIn, authorization: Auth = None) -> Out:
    p, user = _svc(request).plans, _user(request, authorization)
    out: Out = _run(p.view, user, pid)
    if body.changes:
        out = _run(p.change, user, pid, body.changes)
    if body.primary:
        out = _run(p.primary, user, pid)
    if body.end:
        out = _run(p.finish, user, pid, body.end == "completed")
    return out


@router.get("/development")
async def development(request: Request, authorization: Auth = None) -> Out:
    """Strengths, weak spots and progress by fixed rules. No AI."""
    out: Out = _run(_svc(request).development, _user(request, authorization))
    return out


@router.post("/reviews")
async def review(request: Request, body: ReviewIn, authorization: Auth = None) -> Out:
    """Makes (or refreshes) the review of a day, a session or a week. No AI."""
    user = _user(request, authorization)
    out: Out = _run(_svc(request).reviews.save, user, body.kind, body.ref)
    return out


@router.delete("/reviews/{kind}/{ref}")
async def delete_review(request: Request, kind: Id, ref: Id, authorization: Auth = None) -> Out:
    _svc(request).reviews.delete(_user(request, authorization), kind, ref)
    return {"deleted": 1}


@router.get("/admin/usage")
async def admin_usage(
    request: Request,
    authorization: Auth = None,
    days: Annotated[int, Query(ge=1, le=180)] = 30,
) -> Out:
    """Totals for administrators (``SOBA_ADMIN_USERS``). No users and no texts."""
    out: Out = _run(_svc(request).admin_usage, _user(request, authorization), days)
    return out
