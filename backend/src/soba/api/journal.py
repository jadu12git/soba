"""Trading journal REST API.

Every route needs ``Authorization: Bearer <token>`` and only touches the caller's own journal;
another user's entry, note, plan or image answers 404 like a missing one. Nothing here can
change an order, a position, a trade, a price or a balance: journal routes write journal tables
only, and brokerage facts in their answers are read from the broker's records.

Review, plan, session and day bodies are checked field by field by the journal service (unknown
fields are refused), so a typo can't silently drop an answer.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from soba.api.broker import Auth, _user
from soba.api.problems import Problem
from soba.journal import assess, catalog
from soba.journal.service import MAX_ATTACHMENT, MAX_THUMB, Journal
from soba.journal.text import JournalError

router = APIRouter(prefix="/v1/journal")

Id = Annotated[str, Field(max_length=40)]
Small = dict[str, Any]


def _small(v: dict[str, Any]) -> dict[str, Any]:
    if len(str(v)) > 60_000:
        raise ValueError("too large")
    return v


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReviewIn(_In):
    review: Small
    complete: bool = False
    _v = field_validator("review")(_small)


class DraftIn(_In):
    draft: Small
    _v = field_validator("draft")(_small)


class TagIn(_In):
    kind: Literal["mistake", "positive"]
    category: Annotated[str, Field(max_length=60)] = "Custom"
    label: Annotated[str, Field(max_length=100)]


class TagPatch(_In):
    label: Annotated[str, Field(max_length=100)] | None = None
    category: Annotated[str, Field(max_length=60)] | None = None
    archived: bool | None = None


class PlanIn(_In):
    account_id: Id
    symbol: Annotated[str, Field(max_length=12)]
    side: Literal["buy", "sell"]
    plan: Small
    _v = field_validator("plan")(_small)


class PlanRevisionIn(_In):
    plan: Small
    reason: Annotated[str, Field(max_length=1000)] = ""
    _v = field_validator("plan")(_small)


class NoteIn(_In):
    kind: Literal["position", "session", "quick", "replay", "emotion"] = "quick"
    body: Annotated[str, Field(max_length=8000)] = ""
    emotion: Annotated[str, Field(max_length=20)] | None = None
    intensity: int | None = None
    account_id: Id | None = None
    position_id: Id | None = None
    symbol: Annotated[str, Field(max_length=12)] | None = None
    sim_t: int | None = None


class NotePatch(_In):
    body: Annotated[str, Field(max_length=8000)]


class SessionIn(_In):
    account_id: Id
    data: Small = {}


class SessionPatch(_In):
    data: Small = {}


class DayIn(_In):
    data: Small
    _v = field_validator("data")(_small)


class TemplateIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    kind: Literal["plan", "setup"]
    name: Annotated[str, Field(max_length=100)]


class DuplicateIn(_In):
    kind: Literal["plan", "setup"]
    source: Annotated[str, Field(max_length=40)]


class ObjectiveIn(_In):
    description: Annotated[str, Field(max_length=300)]
    tag_id: Id | None = None
    criterion: Annotated[str, Field(max_length=500)] = ""
    evidence: Annotated[str, Field(max_length=500)] = ""
    source: Literal["manual", "suggested"] = "manual"
    make_current: bool = True


class ObjectivePatch(_In):
    description: Annotated[str, Field(max_length=300)] | None = None
    status: Literal["active", "completed", "dismissed"] | None = None
    reflection: Annotated[str, Field(max_length=2000)] | None = None
    criterion: Annotated[str, Field(max_length=500)] | None = None
    make_current: bool = False


class WeekIn(_In):
    data: Small


class LegacyItem(_In):
    trade_id: Id
    note: Annotated[str, Field(max_length=4000)] = ""
    rating: Annotated[str, Field(max_length=20)] = ""


class LegacyIn(_In):
    items: Annotated[list[LegacyItem], Field(max_length=2000)]


def _svc(request: Request) -> Journal:
    j: Journal = request.app.state.journal
    return j


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except JournalError as e:
        raise Problem(e.status, e.code, e.message) from None


def _w(request: Request, authorization: str | None) -> str:
    """A write: signed in and within the request rate limit."""
    return _user(request, authorization, limited=True)


# ------------------------------------------------------------------ reference data
@router.get("/catalog")
async def get_catalog() -> dict[str, object]:
    """Emotions, suggested checklist, reflection prompts and the published review rubric."""
    return {
        "emotions": catalog.EMOTIONS,
        "plan_adherence": catalog.PLAN_ADHERENCE,
        "checklist": catalog.DEFAULT_CHECKLIST,
        "prompts": catalog.REFLECTION_PROMPTS,
        "rubric": assess.RUBRIC,
        "subjective": assess.SUBJECTIVE,
        "limits": {"attachment_bytes": MAX_ATTACHMENT, "thumbnail_bytes": MAX_THUMB},
    }


@router.get("/prefs")
async def get_prefs(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).prefs, user)
    return result


@router.patch("/prefs")
async def patch_prefs(
    request: Request, body: Small, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    if len(str(body)) > 8000:
        raise Problem(422, "invalid", "Too large")
    result: dict[str, object] = _run(_svc(request).update_prefs, user, body)
    return result


# ------------------------------------------------------------------------- entries
@router.post("/sync")
async def sync(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Create any missing journal entries from your closed positions (safe to repeat)."""
    user = _w(request, authorization)
    return {"created": _run(_svc(request).sync, user)}


@router.get("/entries")
async def list_entries(
    request: Request,
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
    period_id: Annotated[str | None, Query(max_length=40)] = None,
    sort: Annotated[str, Query(max_length=10)] = "closed",
    dir: Literal["asc", "desc"] = "desc",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query(max_length=100)] = None,
    symbol: Annotated[str | None, Query(max_length=12)] = None,
    asset_class: Annotated[str | None, Query(max_length=12)] = None,
    direction: Literal["long", "short"] | None = None,
    outcome: Literal["profit", "loss", "breakeven"] | None = None,
    status: Annotated[str | None, Query(max_length=60)] = None,
    setup_id: Annotated[str | None, Query(max_length=40)] = None,
    strategy: Annotated[str | None, Query(max_length=100)] = None,
    tag_id: Annotated[str | None, Query(max_length=200)] = None,
    emotion: Annotated[str | None, Query(max_length=20)] = None,
    exit_reason: Annotated[str | None, Query(max_length=20)] = None,
    r_min: Annotated[str | None, Query(max_length=12)] = None,
    r_max: Annotated[str | None, Query(max_length=12)] = None,
    hold_min: Annotated[int | None, Query(ge=0)] = None,
    hold_max: Annotated[int | None, Query(ge=0)] = None,
    from_: Annotated[str | None, Query(alias="from", max_length=10)] = None,
    to: Annotated[str | None, Query(max_length=10)] = None,
    sim_from: Annotated[int | None, Query(ge=0)] = None,
    sim_to: Annotated[int | None, Query(ge=0)] = None,
) -> dict[str, object]:
    """Your journaled trades (one per closed position), filtered, sorted and paged. Practice
    dates (from/to) are in your journal time zone; sim_from/sim_to are simulated ms."""
    user = _user(request, authorization)
    q_ = {
        "account_id": account_id, "period_id": period_id, "sort": sort, "dir": dir,
        "limit": limit, "offset": offset, "q": q, "symbol": symbol, "asset_class": asset_class,
        "direction": direction, "outcome": outcome, "status": status, "setup_id": setup_id,
        "strategy": strategy, "tag_id": tag_id, "emotion": emotion, "exit_reason": exit_reason,
        "r_min": r_min, "r_max": r_max, "hold_min": hold_min, "hold_max": hold_max,
        "from": from_, "to": to, "sim_from": sim_from, "sim_to": sim_to,
    }  # fmt: skip
    result: dict[str, object] = _run(_svc(request).list_entries, user, q_)
    return result


@router.get("/entries/{entry_id}")
async def get_entry(
    request: Request, entry_id: str, authorization: Auth = None
) -> dict[str, object]:
    """One trade as a case study: broker facts, your plan, the timeline, your review, the
    process checks (kept apart from the financial outcome) and observations."""
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).entry, user, entry_id)
    return result


@router.put("/entries/{entry_id}/draft")
async def put_draft(
    request: Request, entry_id: str, body: DraftIn, authorization: Auth = None
) -> dict[str, object]:
    """Autosave of review answers (doesn't complete the review)."""
    user = _user(request, authorization)  # autosave: not rate limited like trading writes
    result: dict[str, object] = _run(_svc(request).save_draft, user, entry_id, body.draft)
    return result


@router.delete("/entries/{entry_id}/draft")
async def delete_draft(
    request: Request, entry_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).discard_draft, user, entry_id)
    return result


@router.put("/entries/{entry_id}/review")
async def put_review(
    request: Request, entry_id: str, body: ReviewIn, authorization: Auth = None
) -> dict[str, object]:
    """Save your review (``complete`` true = Reviewed, false = In progress). Only your own
    words, tags and setup change; the trade's financial record can't."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).save_review, user, entry_id, body.review, body.complete
    )
    return result


@router.get("/entries/{entry_id}/revisions")
async def entry_revisions(
    request: Request, entry_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    svc = _svc(request)
    _run(svc._entry_row, user, entry_id)
    return {"revisions": _run(svc.revisions, user, "review", entry_id)}


@router.get("/entries/{entry_id}/chart")
async def entry_chart(
    request: Request, entry_id: str, authorization: Auth = None
) -> dict[str, object]:
    """Read-only historical chart of the trade's own market instance, with execution markers.
    Nothing here can place an order."""
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).chart, user, entry_id)
    return result


# ---------------------------------------------------------------------------- tags
@router.get("/tags")
async def list_tags(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"tags": _run(_svc(request).tags, user)}


@router.post("/tags", status_code=201)
async def create_tag(
    request: Request, body: TagIn, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).create_tag, user, body.kind, body.category, body.label
    )
    return result


@router.patch("/tags/{tag_id}")
async def patch_tag(
    request: Request, tag_id: str, body: TagPatch, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).update_tag, user, tag_id, body.model_dump(exclude_none=True)
    )
    return result


# --------------------------------------------------------------------------- plans
@router.get("/plans")
async def list_plans(
    request: Request,
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"plans": _run(_svc(request).plans, user, account_id)}


@router.post("/plans", status_code=201)
async def create_plan(
    request: Request, body: PlanIn, authorization: Auth = None
) -> dict[str, object]:
    """A pre-trade plan. Send its id as ``plan.journal_plan_id`` with the order to link them."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).create_plan, user, body.account_id, body.model_dump()
    )
    return result


@router.get("/plans/{plan_id}")
async def get_plan(request: Request, plan_id: str, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).plan, user, plan_id)
    return result


@router.post("/plans/{plan_id}/revisions", status_code=201)
async def revise_plan(
    request: Request, plan_id: str, body: PlanRevisionIn, authorization: Auth = None
) -> dict[str, object]:
    """Change a plan: the original is kept as it was; this becomes a new revision."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).revise_plan, user, plan_id, body.model_dump())
    return result


@router.get("/positions/{position_id}")
async def open_position(
    request: Request, position_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).open_position, user, position_id)
    return result


# --------------------------------------------------------------------------- notes
@router.get("/notes")
async def list_notes(
    request: Request,
    authorization: Auth = None,
    session_id: Annotated[str | None, Query(max_length=40)] = None,
    position_id: Annotated[str | None, Query(max_length=40)] = None,
    kind: Annotated[str | None, Query(max_length=10)] = None,
    day: Annotated[str | None, Query(max_length=10)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
) -> dict[str, object]:
    user = _user(request, authorization)
    q = {"session_id": session_id, "position_id": position_id, "kind": kind, "day": day,
         "limit": limit}  # fmt: skip
    return {"notes": _run(_svc(request).notes, user, q)}


@router.post("/notes", status_code=201)
async def add_note(request: Request, body: NoteIn, authorization: Auth = None) -> dict[str, object]:
    """A note, timestamped with the simulated time (and the price, for an open position)."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).add_note, user, body.model_dump())
    return result


@router.patch("/notes/{note_id}")
async def patch_note(
    request: Request, note_id: str, body: NotePatch, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).update_note, user, note_id, body.model_dump())
    return result


@router.delete("/notes/{note_id}", status_code=204)
async def delete_note(request: Request, note_id: str, authorization: Auth = None) -> Response:
    user = _w(request, authorization)
    _run(_svc(request).delete_note, user, note_id)
    return Response(status_code=204)


# ------------------------------------------------------------------------ sessions
@router.get("/sessions")
async def list_sessions(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    svc = _svc(request)
    return {"sessions": _run(svc.sessions, user), "active": _run(svc.active_session, user)}


@router.post("/sessions", status_code=201)
async def start_session(
    request: Request, body: SessionIn, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).start_session, user, body.account_id, body.data)
    return result


@router.get("/sessions/{sid}")
async def get_session(request: Request, sid: str, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).session, user, sid)
    return result


@router.patch("/sessions/{sid}")
async def patch_session(
    request: Request, sid: str, body: SessionPatch, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).update_session, user, sid, body.data)
    return result


@router.post("/sessions/{sid}/finish")
async def finish_session(
    request: Request, sid: str, body: SessionPatch, authorization: Auth = None
) -> dict[str, object]:
    """Finish the practice session. Orders and positions are NOT touched."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).finish_session, user, sid, body.data)
    return result


# --------------------------------------------------------------- days and calendar
@router.get("/days/{day}")
async def get_day(
    request: Request,
    day: str,
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).day, user, day, account_id)
    return result


@router.put("/days/{day}")
async def put_day(
    request: Request, day: str, body: DayIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)  # autosaved
    result: dict[str, object] = _run(_svc(request).save_day, user, day, body.data)
    return result


@router.get("/calendar")
async def calendar(
    request: Request,
    month: Annotated[str, Query(max_length=7, pattern=r"^\d{4}-\d{2}$")],
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
    period_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).calendar, user, month, account_id, period_id)
    return result


# ------------------------------------------------------------ templates and setups
@router.get("/templates")
async def list_templates(
    request: Request,
    kind: Literal["plan", "setup"],
    authorization: Auth = None,
    archived: bool = False,
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).templates, user, kind, archived)
    return result


@router.post("/templates", status_code=201)
async def create_template(
    request: Request, body: TemplateIn, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    data = body.model_dump()
    kind = data.pop("kind")
    result: dict[str, object] = _run(_svc(request).save_template, user, kind, data)
    return result


@router.post("/templates/duplicate", status_code=201)
async def duplicate_template(
    request: Request, body: DuplicateIn, authorization: Auth = None
) -> dict[str, object]:
    """Copy a starter (by key) or one of yours (by id) into a new editable template/setup."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).duplicate_template, user, body.kind, body.source)
    return result


@router.put("/templates/{tid}")
async def put_template(
    request: Request, tid: str, body: TemplateIn, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    data = body.model_dump()
    kind = data.pop("kind")
    result: dict[str, object] = _run(_svc(request).save_template, user, kind, data, tid)
    return result


class ArchiveIn(_In):
    kind: Literal["plan", "setup"]
    archived: bool


@router.post("/templates/{tid}/archive")
async def archive_template(
    request: Request, tid: str, body: ArchiveIn, authorization: Auth = None
) -> dict[str, object]:
    """Archive (or restore) one of your templates or setups. Nothing is deleted."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).archive_template, user, body.kind, tid, body.archived
    )
    return result


@router.get("/setups/{tid}")
async def get_setup(request: Request, tid: str, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).setup_detail, user, tid)
    return result


@router.get("/setups-compare")
async def compare_setups(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"setups": _run(_svc(request).compare_setups, user)}


# ------------------------------------------------------------ analysis and progress
@router.get("/overview")
async def overview(
    request: Request,
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
    period_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).overview, user, account_id, period_id)
    return result


@router.get("/analysis")
async def analysis(
    request: Request,
    authorization: Auth = None,
    account_id: Annotated[str | None, Query(max_length=40)] = None,
    period_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    """How often each tag appears in your REVIEWED trades (the denominator is stated)."""
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).analysis, user, account_id, period_id)
    return result


@router.get("/objectives")
async def list_objectives(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"objectives": _run(_svc(request).objectives, user)}


@router.post("/objectives", status_code=201)
async def create_objective(
    request: Request, body: ObjectiveIn, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(_svc(request).create_objective, user, body.model_dump())
    return result


@router.patch("/objectives/{oid}")
async def patch_objective(
    request: Request, oid: str, body: ObjectivePatch, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).update_objective, user, oid, body.model_dump(exclude_none=True)
    )
    return result


@router.get("/weeks/{week}")
async def get_week(request: Request, week: str, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).week, user, week)
    return result


@router.put("/weeks/{week}")
async def put_week(
    request: Request, week: str, body: WeekIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).save_week, user, week, body.data)
    return result


# ---------------------------------------------------------------------- attachments
async def _read_body(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise Problem(413, "too_large", f"At most {limit // 1024} KB")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise Problem(413, "too_large", f"At most {limit // 1024} KB")
    return bytes(buf)


@router.post("/attachments", status_code=201)
async def upload(
    request: Request,
    authorization: Auth = None,
    position_id: Annotated[str | None, Query(max_length=40)] = None,
    entry_id: Annotated[str | None, Query(max_length=40)] = None,
    day: Annotated[str | None, Query(max_length=10)] = None,
    setup_id: Annotated[str | None, Query(max_length=40)] = None,
    phase: Annotated[str, Query(max_length=10)] = "manual",
    source: Annotated[str, Query(max_length=12)] = "upload",
    meta: Annotated[str, Query(max_length=4000)] = "{}",
) -> dict[str, object]:
    """Upload an image as the raw request body (Content-Type image/png, image/jpeg or
    image/webp, at most 3 MB). The file's bytes are checked against its declared type."""
    user = _w(request, authorization)
    data = await _read_body(request, MAX_ATTACHMENT)
    params = {"position_id": position_id, "entry_id": entry_id, "day": day,
              "setup_id": setup_id, "phase": phase, "source": source, "meta": meta}  # fmt: skip
    result: dict[str, object] = _run(
        _svc(request).upload, user, data, request.headers.get("content-type", ""), params
    )
    return result


@router.put("/attachments/{aid}/thumbnail")
async def put_thumbnail(
    request: Request, aid: str, authorization: Auth = None
) -> dict[str, object]:
    user = _w(request, authorization)
    data = await _read_body(request, MAX_THUMB)
    result: dict[str, object] = _run(
        _svc(request).set_thumb, user, aid, data, request.headers.get("content-type", "")
    )
    return result


def _image(data: bytes, mime: str) -> Response:
    return Response(
        content=data,
        media_type=mime,
        headers={
            # never sniffed as something else, never run as a page, never cached publicly
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "private, max-age=3600",
            "Content-Disposition": "inline",
        },
    )


@router.get("/attachments")
async def list_attachments(
    request: Request,
    authorization: Auth = None,
    position_id: Annotated[str | None, Query(max_length=40)] = None,
    day: Annotated[str | None, Query(max_length=10)] = None,
    setup_id: Annotated[str | None, Query(max_length=40)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    if not (position_id or day or setup_id):
        raise Problem(422, "invalid", "Give position_id, day or setup_id")
    return {"attachments": _run(_svc(request).attachments, user, position_id, day, setup_id)}


@router.get("/attachments/{aid}")
async def get_attachment(request: Request, aid: str, authorization: Auth = None) -> Response:
    user = _user(request, authorization)
    data, mime = _run(_svc(request).attachment_bytes, user, aid)
    return _image(data, mime)


@router.get("/attachments/{aid}/thumbnail")
async def get_thumbnail(request: Request, aid: str, authorization: Auth = None) -> Response:
    user = _user(request, authorization)
    data, mime = _run(_svc(request).attachment_bytes, user, aid, True)
    return _image(data, mime)


@router.delete("/attachments/{aid}", status_code=204)
async def delete_attachment(request: Request, aid: str, authorization: Auth = None) -> Response:
    user = _w(request, authorization)
    _run(_svc(request).delete_attachment, user, aid)
    return Response(status_code=204)


# --------------------------------------------------------------------------- export
@router.get("/export")
async def export(
    request: Request,
    authorization: Auth = None,
    format: Literal["json", "csv", "md"] = "json",
    account_id: Annotated[str | None, Query(max_length=40)] = None,
    period_id: Annotated[str | None, Query(max_length=40)] = None,
) -> Response:
    user = _user(request, authorization)
    body, mime = _run(_svc(request).export, user, format, account_id, period_id)
    ext = {"json": "json", "csv": "csv", "md": "md"}[format]
    return Response(
        content=body,
        media_type=mime,
        headers={
            "Content-Disposition": f'attachment; filename="soba-journal.{ext}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/import-legacy")
async def import_legacy(
    request: Request, body: LegacyIn, authorization: Auth = None
) -> dict[str, object]:
    """Bring in notes from the earlier journal that lived only in this browser."""
    user = _w(request, authorization)
    result: dict[str, object] = _run(
        _svc(request).import_legacy, user, [i.model_dump() for i in body.items]
    )
    return result
