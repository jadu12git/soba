"""Trading Challenges REST API (``/v1/challenges``).

Every route needs ``Authorization: Bearer <token>`` and only ever reads or writes the caller's own
attempts and templates; somebody else's attempt answers 404, like one that doesn't exist.

What the routes keep:

* Nothing here changes a rule, a balance, a peak or a result: those exist only inside the server's
  rule engine. Trading happens through the normal ``/v1/broker`` routes with the challenge's
  account, where the same engine reviews every order.
* Starting an attempt, or its next phase, builds a private market (a few seconds of work in a
  worker thread). ``client_key`` makes a start repeatable: the same key always means one attempt.
* Live values arrive on the account channel of the existing WebSocket (``account.updated`` carries
  a ``challenge`` block). ``GET /attempts/{id}`` is the authoritative snapshot after a reconnect.
* Private challenge settings are validated by the same schema as official challenges. A rejected
  configuration answers 422 with ``errors``: ``[{path, code, message}]``.
"""

from __future__ import annotations

import asyncio
from decimal import Decimal, InvalidOperation
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from soba.api.broker import Auth, _user
from soba.api.problems import Problem
from soba.broker.errors import BrokerError
from soba.challenges.service import Challenges, ConfigRejected

router = APIRouter(prefix="/v1/challenges", tags=["challenges"])
Ref = Annotated[str, Path(max_length=60, pattern=r"^[a-z0-9][a-z0-9_-]*$")]
Phase = Annotated[int, Path(ge=1, le=10)]
Word = Annotated[str, Query(max_length=60)]
MAX_CONFIG = 20_000


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StartIn(_In):
    challenge_id: Annotated[str, Field(max_length=60)]
    version: Annotated[int, Field(ge=1)]  # the version whose rules were read
    accept_rules: bool = False
    accept_plan: bool = False
    client_key: Annotated[str, Field(min_length=8, max_length=64)]


class SpeedIn(_In):
    speed: Annotated[int, Field(ge=1, le=600)]


class WithdrawIn(_In):
    confirm: bool = False


class SessionReviewIn(_In):
    session: Annotated[int, Field(ge=1, le=400)]
    text: Annotated[str, Field(max_length=2000)]


class ReflectionIn(_In):
    answers: list[Annotated[str, Field(max_length=2000)]] = Field(min_length=1, max_length=5)


class DrillIn(_In):
    n: Annotated[int, Field(ge=1, le=50)]
    quantity: Annotated[str, Field(max_length=32)]


class ReviewIn(_In):
    worked: Annotated[str, Field(max_length=2000)] = ""
    change: Annotated[str, Field(max_length=2000)] = ""
    lessons: Annotated[str, Field(max_length=2000)] = ""


class ConfigIn(_In):
    config: dict[str, Any]


class ValidateIn(_In):
    config: dict[str, Any]
    # A made-up equity path for the threshold preview; "session" ends a session.
    path: list[Annotated[str, Field(max_length=20)]] = Field(default_factory=list, max_length=60)


class NameIn(_In):
    name: Annotated[str, Field(min_length=3, max_length=60)]


class ArchiveIn(_In):
    archived: bool = True


class PrefsIn(_In):
    approaching: bool | None = None
    thresholds: bool | None = None
    objectives: bool | None = None
    sessions: bool | None = None
    toasts: bool | None = None


def _svc(request: Request) -> Challenges:
    c: Challenges = request.app.state.challenges
    return c


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except ConfigRejected as e:
        raise Problem(e.status, e.code, e.message, errors=e.errors) from None
    except BrokerError as e:
        raise Problem(e.status, e.code, e.message) from None


def _config(body: ConfigIn | ValidateIn) -> dict[str, Any]:
    if len(str(body.config)) > MAX_CONFIG:
        raise Problem(422, "invalid", "The configuration is too large")
    return body.config


async def _build(request: Request, d: Any, index: int) -> Any:
    async with request.app.state.challenge_builds:
        return await asyncio.to_thread(_svc(request).prepare, d, index)


def _lock(request: Request, user: str) -> asyncio.Lock:
    """One start at a time per user, so a double click can't build two markets."""
    locks: dict[str, asyncio.Lock] = request.app.state.challenge_locks
    if len(locks) > 1000:
        for k in [k for k, v in locks.items() if not v.locked()]:
            del locks[k]
    return locks.setdefault(user, asyncio.Lock())


# ==================================================================== catalog
@router.get("/catalog")
async def catalog(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Official challenges with your history on each."""
    out: dict[str, object] = _run(_svc(request).catalog, _user(request, authorization))
    return out


@router.get("/catalog/{ref}")
async def detail(request: Request, ref: Ref, authorization: Auth = None) -> dict[str, object]:
    """Everything about one challenge before starting: every rule, objective and policy, with
    money amounts and worked examples. Also answers for your own private challenges."""
    out: dict[str, object] = _run(_svc(request).detail, _user(request, authorization), ref)
    return out


# =================================================================== attempts
@router.post("/attempts", status_code=201)
async def start(request: Request, body: StartIn, authorization: Auth = None) -> dict[str, object]:
    """Create an attempt with its own account and market. The market stands still until
    ``begin``."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    args = (user, body.challenge_id, body.version, body.accept_rules)
    async with _lock(request, user):
        prior, d = _run(svc.check_start, *args, body.accept_plan, body.client_key)
        rt = None if prior is not None else await _build(request, d, 0)
        out: dict[str, object] = _run(svc.start, *args, body.client_key, body.accept_plan, rt)
    return out


@router.get("/attempts/active")
async def active(request: Request, authorization: Auth = None) -> dict[str, object]:
    return {"attempts": _run(_svc(request).active, _user(request, authorization))}


@router.get("/attempts")
async def history(
    request: Request,
    category: Word = "",
    difficulty: Word = "",
    outcome: Annotated[Literal["", "passed", "failed", "expired", "withdrawn"], Query()] = "",
    challenge: Word = "",
    symbol: Annotated[str, Query(max_length=12)] = "",
    since: Annotated[int | None, Query(ge=0)] = None,
    until: Annotated[int | None, Query(ge=0)] = None,
    archived: bool = False,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    authorization: Auth = None,
) -> dict[str, object]:
    """Ended attempts, newest first."""
    out: dict[str, object] = _run(
        _svc(request).history,
        _user(request, authorization),
        category=category,
        difficulty=difficulty,
        outcome=outcome,
        challenge=challenge,
        symbol=symbol,
        since=since,
        until=until,
        archived=archived,
        limit=limit,
        offset=offset,
    )
    return out


@router.get("/attempts/{aid}")
async def attempt(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    """The authoritative snapshot of an attempt: status, thresholds, objectives, phases."""
    out: dict[str, object] = _run(_svc(request).view, _user(request, authorization), aid)
    return out


@router.post("/attempts/{aid}/begin")
async def begin(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).begin, user, aid)
    return out


@router.post("/attempts/{aid}/suspend")
async def suspend(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).suspend, user, aid)
    return out


@router.post("/attempts/{aid}/resume")
async def resume(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).resume, user, aid)
    return out


@router.post("/attempts/{aid}/speed")
async def speed(
    request: Request, aid: Ref, body: SpeedIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).set_speed, user, aid, body.speed)
    return out


@router.post("/attempts/{aid}/withdraw")
async def withdraw(
    request: Request, aid: Ref, body: WithdrawIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).withdraw, user, aid, body.confirm)
    return out


@router.post("/attempts/{aid}/next-phase")
async def next_phase(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    """Prepare the next phase: a new account and a new market. Earlier phases don't change."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    async with _lock(request, user):
        a, index = _run(svc.check_next, user, aid)
        rt = await _build(request, a.definition, index) if index >= 0 else None
        out: dict[str, object] = _run(svc.next_phase, user, aid, rt)
    return out


@router.post("/attempts/{aid}/archive")
async def archive(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).archive, user, aid)
    return out


# ================================================================== paperwork
@router.post("/attempts/{aid}/session-review")
async def session_review(
    request: Request, aid: Ref, body: SessionReviewIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    fn = _svc(request).review_session
    out: dict[str, object] = _run(fn, user, aid, body.session, body.text)
    return out


@router.post("/attempts/{aid}/reflection")
async def reflection(
    request: Request, aid: Ref, body: ReflectionIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).reflect, user, aid, body.answers)
    return out


@router.get("/attempts/{aid}/drill")
async def drill(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    """The next position size calculation, without its answer."""
    out: dict[str, object] = _run(_svc(request).drill, _user(request, authorization), aid)
    return out


@router.post("/attempts/{aid}/drill")
async def answer_drill(
    request: Request, aid: Ref, body: DrillIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    try:
        quantity = Decimal(body.quantity.strip())
    except InvalidOperation:
        raise Problem(422, "invalid_quantity", "Enter a number") from None
    if not quantity.is_finite():
        raise Problem(422, "invalid_quantity", "Enter a number")
    out: dict[str, object] = _run(_svc(request).answer_drill, user, aid, body.n, quantity)
    return out


@router.get("/attempts/{aid}/review")
async def review(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).attempt_review, _user(request, authorization), aid)
    return out


@router.put("/attempts/{aid}/review")
async def save_review(
    request: Request, aid: Ref, body: ReviewIn, authorization: Auth = None
) -> dict[str, object]:
    """Your own words about a finished attempt. They never change its result."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).save_review, user, aid, body.model_dump())
    return out


# ==================================================================== results
@router.get("/attempts/{aid}/report")
async def report(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).report, _user(request, authorization), aid)
    return out


@router.get("/attempts/{aid}/breaches")
async def breaches(request: Request, aid: Ref, authorization: Auth = None) -> dict[str, object]:
    """Audit records of every rule break and refused order."""
    return {"breaches": _run(_svc(request).breaches, _user(request, authorization), aid)}


@router.get("/attempts/{aid}/phases/{n}/equity")
async def equity(
    request: Request, aid: Ref, n: Phase, authorization: Auth = None
) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).equity, _user(request, authorization), aid, n)
    return out


@router.get("/attempts/{aid}/phases/{n}/timeline")
async def timeline(
    request: Request,
    aid: Ref,
    n: Phase,
    kind: Annotated[Literal["", "challenge", "orders", "positions", "rules"], Query()] = "",
    after: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    authorization: Auth = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).timeline, user, aid, n, kind, after, limit)
    return out


@router.get("/attempts/{aid}/phases/{n}/trades")
async def trades(
    request: Request, aid: Ref, n: Phase, authorization: Auth = None
) -> dict[str, object]:
    return {"trades": _run(_svc(request).trades, _user(request, authorization), aid, n)}


@router.get("/attempts/{aid}/phases/{n}/candles")
async def candles(
    request: Request,
    aid: Ref,
    n: Phase,
    symbol: Annotated[str, Query(max_length=12)],
    tf: Annotated[Literal["1m", "5m", "15m", "1h"], Query()] = "5m",
    authorization: Auth = None,
) -> dict[str, object]:
    """Read-only history of a finished phase, ending where the phase ended."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).candles, user, aid, n, symbol, tf)
    return out


@router.get("/statistics")
async def statistics(request: Request, authorization: Auth = None) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).statistics, _user(request, authorization))
    return out


@router.get("/achievements")
async def achievements(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Academy achievements that official challenges can earn, and what earns XP."""
    user = _user(request, authorization)
    out: dict[str, object] = request.app.state.academy.challenge_rewards(user)
    return out


@router.get("/compare")
async def compare(
    request: Request,
    ids: Annotated[str, Query(max_length=200)],
    authorization: Auth = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).compare, user, [x for x in ids.split(",") if x])
    return out


@router.get("/links")
async def links(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Which attempt and phase each challenge account belongs to (journal, analytics)."""
    return {"accounts": _run(_svc(request).links, _user(request, authorization))}


# =========================================================== private challenges
@router.get("/builder")
async def builder(request: Request, base: Word = "", authorization: Auth = None) -> dict[str, Any]:
    """Defaults and options for the builder, or a private copy of an existing challenge."""
    out: dict[str, Any] = _run(_svc(request).builder, _user(request, authorization), base)
    return out


@router.post("/validate")
async def validate(
    request: Request, body: ValidateIn, authorization: Auth = None
) -> dict[str, object]:
    """Check settings without saving, and preview the thresholds along an equity path."""
    _user(request, authorization, limited=True)
    try:
        path = [Decimal(-1) if x == "session" else Decimal(x) for x in body.path]
    except InvalidOperation:
        raise Problem(422, "invalid", "The equity path needs numbers") from None
    if any(not x.is_finite() or x > 10**9 for x in path):
        raise Problem(422, "invalid", "The equity path needs ordinary amounts")
    out: dict[str, object] = _run(_svc(request).validate, _config(body), path)
    return out


@router.get("/templates")
async def templates(
    request: Request, archived: bool = False, authorization: Auth = None
) -> dict[str, object]:
    return {"templates": _run(_svc(request).templates, _user(request, authorization), archived)}


@router.post("/templates", status_code=201)
async def create_template(
    request: Request, body: ConfigIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).create_template, user, _config(body))
    return out


@router.get("/templates/{tid}")
async def template(request: Request, tid: Ref, authorization: Auth = None) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).template, _user(request, authorization), tid)
    return out


@router.put("/templates/{tid}")
async def update_template(
    request: Request, tid: Ref, body: ConfigIn, authorization: Auth = None
) -> dict[str, object]:
    """Saves a new version. Attempts keep the version they started with."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).update_template, user, tid, _config(body))
    return out


@router.post("/templates/{tid}/rename")
async def rename_template(
    request: Request, tid: Ref, body: NameIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).rename_template, user, tid, body.name)
    return out


@router.post("/templates/{tid}/duplicate", status_code=201)
async def duplicate_template(
    request: Request, tid: Ref, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).duplicate_template, user, tid)
    return out


@router.post("/templates/{tid}/archive")
async def archive_template(
    request: Request, tid: Ref, body: ArchiveIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).archive_template, user, tid, body.archived)
    return out


# ================================================================= preferences
@router.get("/prefs")
async def prefs(request: Request, authorization: Auth = None) -> dict[str, object]:
    out: dict[str, object] = _run(_svc(request).prefs, _user(request, authorization))
    return out


@router.put("/prefs")
async def set_prefs(
    request: Request, body: PrefsIn, authorization: Auth = None
) -> dict[str, object]:
    """Which optional messages you see. Breaches and the end of a challenge are always shown,
    and rules are enforced whatever is chosen here."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    new = _run(svc.prefs, user) | body.model_dump(exclude_none=True)
    out: dict[str, object] = _run(svc.set_prefs, user, new)
    return out
