"""Competitions REST API (``/v1/competitions``).

Every route needs ``Authorization: Bearer <token>``. Reading shows public results of everybody and
the private parts of the caller only; whoever isn't allowed to see something gets the same 404 as
for something that doesn't exist.

What the routes keep:

* Registering, checking in and withdrawing are the only things a participant can send. Scores,
  places, ratings, points and achievements are calculated on the server from its own records;
  there is no route that accepts one.
* Trading happens through the normal ``/v1/broker`` routes with the competition's account, where
  the same rule engine as in Trading Challenges reviews every order.
* Live values arrive on the WebSocket: the ``account`` channel carries a ``competition`` block for
  your own account and the ``competitions`` channel standings, life-cycle events and notifications.
  After a reconnect ``GET /{id}`` and ``/{id}/standings`` are the truth, and
  ``/{id}/events?after=`` fills in the events in between.
* ``/admin`` needs an administrator (``SOBA_ADMIN_USERS``) and answers 404 to everybody else.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from soba.api.broker import Auth, _run, _user
from soba.api.problems import Problem
from soba.competitions import repo
from soba.competitions.service import Competitions

router = APIRouter(prefix="/v1/competitions", tags=["competitions"])
Ref = Annotated[str, Path(max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9_:.-]*$")]
Handle = Annotated[str, Path(max_length=20, pattern=r"^[a-z0-9]+$")]
Word = Annotated[str, Query(max_length=60)]
Offset = Annotated[int, Query(ge=0, le=1_000_000)]
Limit = Annotated[int, Query(ge=1, le=100)]
Out = dict[str, object]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ConfirmIn(_In):
    fingerprint: Annotated[str, Field(min_length=64, max_length=64)]  # of the rules that were read
    accept_rules: bool = False


class WithdrawIn(_In):
    confirm: bool = False


class QueueIn(ConfirmIn):
    format_id: Annotated[str, Field(max_length=60)]


class PrivateIn(_In):
    config: Annotated[dict[str, Any], Field(max_length=20)]


class JoinIn(ConfirmIn):
    code: Annotated[str, Field(min_length=8, max_length=12)]


class HandleIn(_In):
    handle: Annotated[str, Field(max_length=20)]


class ProfileIn(_In):
    username: Annotated[str, Field(max_length=40)] | None = None
    avatar: Annotated[str, Field(max_length=20)] | None = None
    visibility: Literal["public", "limited"] | None = None
    prefs: dict[str, Any] | None = None


class TextIn(_In):
    text: Annotated[str, Field(max_length=2000)]


class DecisionIn(_In):
    decision: Literal["dismiss", "uphold"]
    reason: Annotated[str, Field(max_length=1000)]


class AppealDecisionIn(_In):
    accept: bool
    reason: Annotated[str, Field(max_length=1000)]


class ReasonIn(_In):
    reason: Annotated[str, Field(max_length=1000)]


def _svc(request: Request) -> Competitions:
    c: Competitions = request.app.state.competitions
    return c


# ===================================================================== overview and catalogue
@router.get("/overview")
async def overview(request: Request, authorization: Auth = None) -> Out:
    """Everything the panel and the first page need: running and coming competitions, rating,
    season standing, recent results and the beginner path."""
    out: Out = _run(_svc(request).views.overview, _user(request, authorization))
    return out


@router.get("/catalog")
async def catalog(
    request: Request,
    authorization: Auth = None,
    format: Word = "",
    difficulty: Word = "",
    instrument: Word = "",
    phase: Literal["", "upcoming", "running", "finished"] = "",
    ranked: bool | None = None,
    registered: bool = False,
    eligible: bool = False,
    max_minutes: Annotated[int, Query(ge=0, le=10_000)] = 0,
    q: Word = "",
) -> Out:
    f = {
        "format": format, "difficulty": difficulty, "instrument": instrument, "phase": phase,
        "ranked": ranked, "registered": registered, "eligible": eligible,
        "max_minutes": max_minutes, "q": q,
    }  # fmt: skip
    out: Out = _run(_svc(request).views.catalog, _user(request, authorization), f)
    return out


@router.get("/method")
async def method(request: Request, authorization: Auth = None) -> Out:
    """Scoring, tie-breaks, rating and divisions explained."""
    _user(request, authorization)
    return _svc(request).views.method()


# =============================================================================== leaderboards
@router.get("/boards")
async def boards(request: Request, authorization: Auth = None) -> Out:
    _user(request, authorization)
    return {"boards": _run(_svc(request).boards.listing)}


@router.get("/boards/{bid}")
async def board(
    request: Request,
    bid: Ref,
    authorization: Auth = None,
    offset: Offset = 0,
    limit: Limit = 50,
    q: Word = "",
    division: Word = "",
) -> Out:
    """One page of a leaderboard, your own row, how it is made and when it was made."""
    user = _user(request, authorization)
    out: Out = _run(_svc(request).boards.page, user, bid, offset, limit, q, division)
    return out


# =============================================================================== head-to-head
@router.get("/duels")
async def duels(request: Request, authorization: Auth = None) -> Out:
    from soba.competitions import catalog as cat

    user = _user(request, authorization)
    svc = _svc(request)
    formats = [
        cat.detail(d)
        for d in svc.official.values()
        if d.format == "duel" and d.status == "published"
    ]
    return {
        "formats": formats,
        "status": _run(svc.duels.status, user),
        "rating": _run(svc.duels.overview, user),
        "history": _run(svc.duels.history, user),
    }


@router.get("/duels/queue")
async def queue(request: Request, authorization: Auth = None) -> Out:
    """Also says "still here": who doesn't ask for 30 seconds leaves the queue."""
    out: Out = _run(_svc(request).duels.status, _user(request, authorization))
    return out


@router.post("/duels/queue")
async def join_queue(request: Request, body: QueueIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(
        _svc(request).duels.join, user, body.format_id, body.fingerprint, body.accept_rules
    )
    return out


@router.delete("/duels/queue")
async def leave_queue(request: Request, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).duels.leave, _user(request, authorization, limited=True))
    return out


# ==================================================================================== seasons
@router.get("/seasons")
async def seasons(request: Request, authorization: Auth = None) -> Out:
    user = _user(request, authorization)
    svc = _svc(request)
    out = []
    for s in _run(svc.seasons.all):
        mine = svc.seasons.results(s["id"], user).get(user, [])
        out.append(
            s | {"standing": svc.boards.position(user, f"season:{s['id']}"), "results": mine}
        )
    return {"seasons": out, "current": svc.seasons.current()["id"], "server_time": svc.wall()}


# ==================================================================================== private
@router.get("/private/options")
async def private_options(request: Request, authorization: Auth = None) -> Out:
    from soba.challenges import schema as cs
    from soba.competitions import private

    _user(request, authorization)
    return private.OPTIONS | {
        "instruments": [
            {"symbol": k, "name": v.name, "class": v.asset_class} for k, v in cs.INSTRUMENTS.items()
        ]
    }


@router.post("/private/preview")
async def private_preview(request: Request, body: PrivateIn, authorization: Auth = None) -> Out:
    """The complete rules these settings give, without creating anything."""
    _user(request, authorization)
    out: Out = _run(_svc(request).private.preview, body.config)
    return out


@router.post("/private", status_code=201)
async def private_create(request: Request, body: PrivateIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).private.create, user, body.config)
    return out


@router.get("/private/lookup")
async def private_lookup(
    request: Request,
    code: Annotated[str, Query(min_length=8, max_length=12)],
    authorization: Auth = None,
) -> Out:
    """What a code leads to. Rate limited, so codes can't be guessed."""
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).private.lookup, user, code)
    return out


@router.post("/private/join")
async def private_join(request: Request, body: JoinIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(
        _svc(request).private.join, user, body.code, body.fingerprint, body.accept_rules
    )
    return out


# ==================================================================================== results
@router.get("/results")
async def results(
    request: Request,
    authorization: Auth = None,
    season: Word = "",
    mode: Literal["", "live", "solo", "duel"] = "",
    instrument: Word = "",
    outcome: Literal["", "completed", "eliminated", "withdrawn", "disqualified", "void"] = "",
    ranked: bool | None = None,
    since: Annotated[int, Query(ge=0)] = 0,
    until: Annotated[int, Query(ge=0)] = 0,
    offset: Offset = 0,
    limit: Limit = 50,
) -> Out:
    """Your own results, newest first. Nothing is ever removed from this list."""
    f = {
        "season": season, "mode": mode, "instrument": instrument, "outcome": outcome,
        "ranked": ranked, "since": since, "until": until, "offset": offset, "limit": limit,
    }  # fmt: skip
    out: Out = _run(_svc(request).views.history, _user(request, authorization), f)
    return out


@router.get("/results/{pid}")
async def result(request: Request, pid: Ref, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).views.result, _user(request, authorization), pid)
    return out


@router.post("/results/{pid}/appeal", status_code=201)
async def appeal(request: Request, pid: Ref, body: TextIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).integrity.appeal, user, pid, body.text)
    return out


# =================================================================================== profiles
@router.get("/profile")
async def my_profile(request: Request, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).people.mine, _user(request, authorization))
    return out


@router.put("/profile")
async def set_profile(request: Request, body: ProfileIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    if len(str(body.prefs or "")) > 2000:
        raise Problem(422, "invalid", "The settings are too large")
    out: Out = _run(_svc(request).people.update, user, body.model_dump(exclude_none=True))
    return out


@router.get("/profiles/{handle}")
async def profile(request: Request, handle: Handle, authorization: Auth = None) -> Out:
    """The public page of a trader: name, picture and competitive results, never more."""
    out: Out = _run(_svc(request).views.profile, _user(request, authorization), handle)
    return out


@router.post("/profiles/{handle}/report", status_code=201)
async def report_name(
    request: Request, handle: Handle, body: TextIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).integrity.report_name, user, handle, body.text)
    return out


# ============================================================================== notifications
@router.get("/notifications")
async def notifications(request: Request, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).people.notifications, _user(request, authorization))
    return out


@router.post("/notifications/read")
async def read_notifications(request: Request, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).people.read_all, user)
    return out


@router.get("/links")
async def links(request: Request, authorization: Auth = None) -> Out:
    """Your competition accounts with the names the journal and the analytics show."""
    return {"accounts": _run(_svc(request).links, _user(request, authorization))}


# ============================================================================= administration
@router.get("/admin/queue")
async def admin_queue(request: Request, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).integrity.queue, _user(request, authorization))
    return out


@router.post("/admin/flags/{fid}")
async def admin_decide(
    request: Request, fid: int, body: DecisionIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).integrity.decide, user, fid, body.decision, body.reason)
    return out


@router.post("/admin/appeals/{aid}")
async def admin_appeal(
    request: Request, aid: int, body: AppealDecisionIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).integrity.decide_appeal, user, aid, body.accept, body.reason)
    return out


@router.post("/admin/competitions/{cid}/cancel")
async def admin_cancel(
    request: Request, cid: Ref, body: ReasonIn, authorization: Auth = None
) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).integrity.cancel, user, cid, body.reason)
    return out


# ============================================================================ one competition
@router.get("/{cid}")
async def detail(request: Request, cid: Ref, authorization: Auth = None) -> Out:
    """All rules, times, requirements, what you can do now and your own state."""
    user = _user(request, authorization)
    svc = _svc(request)
    c = _run(svc.visible, user, cid)
    out: Out = _run(svc.views.detail, user, c)
    return out


@router.post("/{cid}/register", status_code=201)
async def register(request: Request, cid: Ref, body: ConfirmIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).register, user, cid, body.fingerprint, body.accept_rules)
    return out


@router.post("/{cid}/start", status_code=201)
async def start(request: Request, cid: Ref, body: ConfirmIn, authorization: Auth = None) -> Out:
    """Start an attempt at an assessment. Its market is built in the background; the attempt is
    ``ready`` until then and ``active`` a few seconds later."""
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).start_solo, user, cid, body.fingerprint, body.accept_rules)
    return out


@router.post("/{cid}/checkin")
async def check_in(request: Request, cid: Ref, authorization: Auth = None) -> Out:
    out: Out = _run(_svc(request).check_in, _user(request, authorization, limited=True), cid)
    return out


@router.post("/{cid}/withdraw")
async def withdraw(request: Request, cid: Ref, body: WithdrawIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).withdraw, user, cid, body.confirm)
    return out


@router.post("/{cid}/cancel")
async def cancel(request: Request, cid: Ref, authorization: Auth = None) -> Out:
    """The owner of a private competition, before its start."""
    out: Out = _run(_svc(request).private.cancel, _user(request, authorization, limited=True), cid)
    return out


@router.post("/{cid}/remove")
async def remove(request: Request, cid: Ref, body: HandleIn, authorization: Auth = None) -> Out:
    user = _user(request, authorization, limited=True)
    out: Out = _run(_svc(request).private.remove, user, cid, body.handle)
    return out


@router.get("/{cid}/standings")
async def standings(
    request: Request, cid: Ref, authorization: Auth = None, offset: Offset = 0, limit: Limit = 50
) -> Out:
    """Live (provisional) or final standings; only people with an account in it have a row."""
    user = _user(request, authorization)
    svc = _svc(request)
    out: Out = _run(svc.views.standings, user, _run(svc.visible, user, cid), offset, limit)
    return out


@router.get("/{cid}/compare")
async def compare(request: Request, cid: Ref, a: Word, b: Word, authorization: Auth = None) -> Out:
    """Why one participant is ahead of another, from the published numbers of both."""
    user = _user(request, authorization)
    svc = _svc(request)
    out: Out = _run(svc.views.compare, user, _run(svc.visible, user, cid), a, b)
    return out


@router.get("/{cid}/events")
async def events(
    request: Request, cid: Ref, authorization: Auth = None,
    after: Annotated[int, Query(ge=0)] = 0,
) -> Out:  # fmt: skip
    """Life-cycle events with gap-free numbers, for catching up after a reconnect."""
    user = _user(request, authorization)
    svc = _svc(request)
    c = _run(svc.visible, user, cid)
    return {"events": repo.events(svc.store, c.id, after)}
