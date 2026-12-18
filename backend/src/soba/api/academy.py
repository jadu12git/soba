"""Trading Academy REST API (``/v1/academy``).

Every learner route needs ``Authorization: Bearer <token>`` and only ever reads or writes the
caller's own Academy records. Content routes (curriculum outline, glossary, calculators, context
links) also need a token so that progress can be shown next to them.

Rules the routes keep:

* No route returns an answer key before a submission. Lessons, questions and exercises are sent
  through the catalog's public views; feedback and expected answers come back only in a result.
* Submissions accept an optional ``client_key`` (or an ``Idempotency-Key`` header): repeating a
  request returns the first result and never awards XP twice.
* Lab routes act on the isolated lab broker. A lab account id is never taken from the client;
  it is looked up from the lab session, which must belong to the caller.
* Writes are rate limited with the same limiter as trading.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Header, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from soba.academy import calculators
from soba.academy.service import Academy, AcademyError
from soba.api.broker import Auth, OrderIn, ProtectionIn, _dec, _user
from soba.api.problems import Problem
from soba.broker.requests import ProtectionRequest

router = APIRouter(prefix="/v1/academy", tags=["academy"])
Ident = Annotated[str, Field(max_length=120)]
IdemKey = Annotated[str | None, Header(max_length=64)]


def _svc(request: Request) -> Academy:
    a: Academy = request.app.state.academy
    return a


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except AcademyError as e:
        raise Problem(e.status, e.code, e.message) from None


def _small(body: Any, limit: int = 20_000) -> None:
    if len(str(body)) > limit:
        raise Problem(422, "invalid", "The request is too large")


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OnboardIn(_In):
    skip: bool = False
    path: Literal["beginner", "developing", "experienced"] | None = None
    experience: Annotated[str, Field(max_length=20)] | None = None
    markets: Annotated[str, Field(max_length=20)] | None = None
    candles: Annotated[str, Field(max_length=20)] | None = None
    orders: Annotated[str, Field(max_length=20)] | None = None
    risk: Annotated[str, Field(max_length=20)] | None = None
    pace: Annotated[str, Field(max_length=20)] | None = None
    goals: list[Annotated[str, Field(max_length=30)]] = Field(default_factory=list, max_length=10)
    timezone: Annotated[str, Field(max_length=64)] | None = None


class PositionIn(_In):
    position: Annotated[int, Field(ge=0, le=100)]
    block: Annotated[str, Field(max_length=80)] | None = None


class AnswerIn(_In):
    answer: Any = None
    context: Literal["lesson", "review"] = "lesson"
    context_id: Ident | None = None
    client_key: Annotated[str, Field(max_length=64)] | None = None


class ExerciseStartIn(_In):
    context: Literal["lesson", "lab"] = "lesson"
    context_id: Ident | None = None


class SubmitIn(_In):
    submission: dict[str, Any]
    client_key: Annotated[str, Field(max_length=64)] | None = None


class ReflectIn(_In):
    text: Annotated[str, Field(max_length=4000)] = ""
    checked: list[Annotated[int, Field(ge=0, le=20)]] = Field(default_factory=list, max_length=20)


class AssessmentIn(_In):
    answers: dict[Ident, Any]


class StatusIn(_In):
    status: Literal["open", "accepted", "dismissed", "saved"]


class BookmarkIn(_In):
    kind: Literal["lesson", "glossary", "concept", "lab"]
    ref: Ident
    on: bool = True
    label: Annotated[str, Field(max_length=80)] = ""
    folder: Annotated[str, Field(max_length=40)] = ""


class NoteIn(_In):
    body: Annotated[str, Field(min_length=1, max_length=5000)]
    lesson_id: Ident | None = None
    ref: Ident | None = None


class NoteEditIn(_In):
    body: Annotated[str, Field(min_length=1, max_length=5000)]


class StepIn(_In):
    seconds: Annotated[int, Field(ge=1, le=3600)] = 60


class CloseIn(_In):
    quantity: Annotated[str, Field(max_length=32)] | None = None


# =================================================================== content
@router.get("/curriculum")
async def curriculum(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Modules, lessons (published and planned), labs, levels and your progress on each."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).curriculum, user)
    return out


@router.get("/home")
async def home(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Everything the compact sidebar panel shows, in one request."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).home, user)
    return out


@router.get("/glossary")
async def glossary(
    request: Request,
    authorization: Auth = None,
    q: Annotated[str, Query(max_length=80)] = "",
    letter: Annotated[str, Query(max_length=1)] = "",
) -> dict[str, object]:
    _user(request, authorization)
    out: dict[str, object] = _svc(request).glossary(q, letter)
    return out


@router.get("/contexts")
async def contexts(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Keys of the places in the app that link to a lesson, glossary entry or lab."""
    _user(request, authorization)
    return {"contexts": _svc(request).contexts()}


@router.get("/context/{key}")
async def context(request: Request, key: str, authorization: Auth = None) -> dict[str, object]:
    """The lesson, glossary entry or lab linked from a part of the app, e.g.
    ``analytics:expectancy``."""
    _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).context, key[:80])
    return out


@router.post("/calculators/{name}")
async def calculator(
    request: Request, name: str, body: dict[str, Any], authorization: Auth = None
) -> dict[str, object]:
    """Run a calculator. Instrument maths uses the broker's own calc module."""
    _user(request, authorization)
    _small(body, 2000)
    try:
        return calculators.run(name[:40], body)
    except calculators.CalcError as e:
        raise Problem(422, "invalid_input", str(e)) from None


# =================================================================== profile
@router.get("/profile")
async def profile(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).profile, user)
    return out


@router.post("/onboarding")
async def onboarding(
    request: Request, body: OnboardIn, authorization: Auth = None
) -> dict[str, object]:
    """Optional: choose a learning path (or skip). Nothing is ever locked by this choice."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).onboard, user, body.model_dump(exclude_none=True))
    return out


@router.patch("/prefs")
async def prefs(
    request: Request, body: dict[str, Any], authorization: Auth = None
) -> dict[str, object]:
    """timezone, path, goals, streaks, recommendations, notifications, contextual (on/off)."""
    user = _user(request, authorization, limited=True)
    _small(body, 4000)
    out: dict[str, object] = _run(_svc(request).update_prefs, user, body)
    return out


# =================================================================== lessons
@router.get("/lessons/{lesson_id}")
async def lesson(request: Request, lesson_id: str, authorization: Auth = None) -> dict[str, object]:
    """A published lesson with its blocks, public questions and exercises, and your progress."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).lesson, user, lesson_id[:80])
    return out


@router.put("/lessons/{lesson_id}/position")
async def position(
    request: Request, lesson_id: str, body: PositionIn, authorization: Auth = None
) -> dict[str, object]:
    """Save where you are (section index). Reaching the last section can complete the lesson."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(
        _svc(request).save_position, user, lesson_id[:80], body.position, body.block
    )
    return out


@router.post("/items/{lesson_id}/{item_id}/answer")
async def answer(
    request: Request,
    lesson_id: str,
    item_id: str,
    body: AnswerIn,
    authorization: Auth = None,
    idempotency_key: IdemKey = None,
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    _small(body.answer, 4000)
    out: dict[str, object] = _run(
        _svc(request).answer,
        user,
        f"{lesson_id[:80]}/{item_id[:80]}",
        body.answer,
        body.context,
        body.context_id,
        body.client_key or idempotency_key,
    )
    return out


@router.post("/items/{lesson_id}/{item_id}/hint")
async def hint(
    request: Request, lesson_id: str, item_id: str, authorization: Auth = None
) -> dict[str, object]:
    """The next hint (practice items only). Hints used are recorded with your attempt."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).hint, user, f"{lesson_id[:80]}/{item_id[:80]}")
    return out


@router.post("/items/{lesson_id}/{item_id}/reveal")
async def reveal(
    request: Request, lesson_id: str, item_id: str, authorization: Auth = None
) -> dict[str, object]:
    """Show the answer after repeated wrong attempts on a practice item (not formal checks)."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).reveal, user, f"{lesson_id[:80]}/{item_id[:80]}")
    return out


@router.post("/items/{lesson_id}/{item_id}/reflect")
async def reflect(
    request: Request, lesson_id: str, item_id: str, body: ReflectIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(
        _svc(request).reflect, user, f"{lesson_id[:80]}/{item_id[:80]}", body.text, body.checked
    )
    return out


@router.post("/exercises/{lesson_id}/{item_id}/start", status_code=201)
async def start_exercise(
    request: Request,
    lesson_id: str,
    item_id: str,
    body: ExerciseStartIn | None = None,
    authorization: Auth = None,
) -> dict[str, object]:
    """A new attempt on a new scenario. The chart data contains only what you may see."""
    user = _user(request, authorization, limited=True)
    b = body or ExerciseStartIn()
    out: dict[str, object] = _run(
        _svc(request).start_exercise,
        user,
        f"{lesson_id[:80]}/{item_id[:80]}",
        b.context,
        b.context_id,
    )
    return out


@router.get("/attempts/{attempt_id}")
async def get_attempt(
    request: Request, attempt_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).exercise_attempt, user, attempt_id[:40])
    return out


@router.post("/attempts/{attempt_id}/submit")
async def submit_exercise(
    request: Request,
    attempt_id: str,
    body: SubmitIn,
    authorization: Auth = None,
    idempotency_key: IdemKey = None,
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    _small(body.submission, 6000)
    out: dict[str, object] = _run(
        _svc(request).submit_exercise,
        user,
        attempt_id[:40],
        body.submission,
        body.client_key or idempotency_key,
    )
    return out


# =============================================================== assessments
@router.post("/assessments/{kind}/start", status_code=201)
async def start_assessment(
    request: Request, kind: str, authorization: Auth = None
) -> dict[str, object]:
    """``diagnostic`` or a module id. Questions come without answers or explanations."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).start_assessment, user, kind[:80])
    return out


@router.post("/assessments/attempts/{attempt_id}/submit")
async def submit_assessment(
    request: Request, attempt_id: str, body: AssessmentIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    _small(body.answers)
    out: dict[str, object] = _run(
        _svc(request).submit_assessment, user, attempt_id[:40], body.answers
    )
    return out


# ============================================================ learner record
@router.get("/mastery")
async def mastery(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Skill estimates from graded evidence only (never from profits)."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).mastery, user)
    return out


@router.get("/xp")
async def xp(
    request: Request,
    authorization: Auth = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).xp, user, limit, offset)
    return out


@router.get("/achievements")
async def achievements(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).achievements, user)
    return out


@router.get("/streak")
async def streak(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).streak, user)
    return out


@router.get("/review")
async def review(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Questions due for spaced review, recent misses, saved terms and practice suggestions."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).review, user)
    return out


@router.get("/recommendations")
async def recommendations(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).recommendations, user)
    return out


@router.put("/recommendations/{rec_id}")
async def set_recommendation(
    request: Request, rec_id: str, body: StatusIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).set_recommendation, user, rec_id[:40], body.status)
    return out


@router.get("/certificates")
async def certificates(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"certificates": _run(_svc(request).certificates, user)}


# ======================================================= bookmarks and notes
@router.get("/bookmarks")
async def bookmarks(
    request: Request,
    authorization: Auth = None,
    kind: Annotated[str | None, Query(max_length=20)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"bookmarks": _run(_svc(request).bookmarks, user, kind)}


@router.post("/bookmarks")
async def bookmark(
    request: Request, body: BookmarkIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(
        _svc(request).bookmark, user, body.kind, body.ref, body.on, body.label, body.folder
    )
    return out


@router.get("/notes")
async def notes(
    request: Request,
    authorization: Auth = None,
    lesson_id: Annotated[str | None, Query(max_length=80)] = None,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"notes": _run(_svc(request).notes, user, lesson_id)}


@router.post("/notes", status_code=201)
async def add_note(request: Request, body: NoteIn, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).add_note, user, body.body, body.lesson_id, body.ref)
    return out


@router.put("/notes/{note_id}")
async def edit_note(
    request: Request, note_id: str, body: NoteEditIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).update_note, user, note_id[:40], body.body)
    return out


@router.delete("/notes/{note_id}", status_code=204)
async def delete_note(request: Request, note_id: str, authorization: Auth = None) -> Response:
    user = _user(request, authorization, limited=True)
    _run(_svc(request).delete_note, user, note_id[:40])
    return Response(status_code=204)


# ====================================================================== labs
@router.get("/labs/sessions")
async def lab_sessions(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"sessions": _run(_svc(request).lab_sessions, user)}


@router.post("/labs/{lab_id}/start", status_code=201)
async def lab_start(request: Request, lab_id: str, authorization: Auth = None) -> dict[str, object]:
    """Open a lab session. Broker labs get a fresh lab account on a private, stepped market."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_start, user, lab_id[:80])
    return out


@router.get("/labs/sessions/{sid}")
async def lab_view(
    request: Request,
    sid: str,
    authorization: Auth = None,
    tf: Annotated[str, Query(max_length=4)] = "1m",
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_svc(request).lab_refresh, user, sid[:40], tf)
    return out


@router.post("/labs/sessions/{sid}/step")
async def lab_step(
    request: Request, sid: str, body: StepIn, authorization: Auth = None
) -> dict[str, object]:
    """Advance the lab market by ``seconds`` of simulated time. Nothing moves otherwise."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_step, user, sid[:40], body.seconds)
    return out


@router.post("/labs/sessions/{sid}/orders", status_code=201)
async def lab_order(
    request: Request, sid: str, body: OrderIn, authorization: Auth = None
) -> dict[str, object]:
    """Place an order on the session's lab account (never a personal account)."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_order, user, sid[:40], body.to_req())
    return out


@router.delete("/labs/sessions/{sid}/orders/{order_id}")
async def lab_cancel(
    request: Request, sid: str, order_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_cancel, user, sid[:40], order_id[:40])
    return out


@router.put("/labs/sessions/{sid}/positions/{position_id}/protection")
async def lab_protect(
    request: Request, sid: str, position_id: str, body: ProtectionIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    req = ProtectionRequest(
        fields=frozenset(body.model_fields_set),
        stop_loss=body.stop_loss,
        take_profit=body.take_profit,
        trailing=body.trailing.to_req() if body.trailing else None,
    )
    out: dict[str, object] = _run(_svc(request).lab_protect, user, sid[:40], position_id[:40], req)
    return out


@router.post("/labs/sessions/{sid}/positions/{position_id}/close")
async def lab_close_position(
    request: Request,
    sid: str,
    position_id: str,
    body: CloseIn | None = None,
    authorization: Auth = None,
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    qty = _dec(body.quantity) if body else None
    out: dict[str, object] = _run(
        _svc(request).lab_close_position, user, sid[:40], position_id[:40], qty
    )
    return out


@router.post("/labs/sessions/{sid}/tasks/{task_id}/start", status_code=201)
async def lab_task(
    request: Request, sid: str, task_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_task_start, user, sid[:40], task_id[:40])
    return out


@router.post("/labs/sessions/{sid}/finish")
async def lab_finish(request: Request, sid: str, authorization: Auth = None) -> dict[str, object]:
    """End the Discipline Lab and get the rule-by-rule assessment (P&L is shown separately)."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_finish, user, sid[:40])
    return out


@router.post("/labs/sessions/{sid}/close")
async def lab_close(request: Request, sid: str, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_svc(request).lab_close, user, sid[:40])
    return out
