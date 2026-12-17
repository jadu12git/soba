"""Performance analytics REST API (read-only).

Every route needs ``Authorization: Bearer <token>`` and reads only the caller's own accounts and
journal; another user's account answers 404. No route can change an order, a position, a trade,
a balance or a journal entry: the only writes are your analytics preferences.

All views share one set of filter query parameters (see ``soba/analytics/filters.py``):
account_id, period (current | all | <id>), preset (today | 7d | 30d | 90d | month | prev_month |
all | custom), from, to, basis (practice | sim), symbol, asset_class, direction, setup_id,
strategy, session_id, duration, outcome, exit_reason, review, mistake, positive, condition,
emotion. Lists are comma-separated. Unknown values answer 422.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from soba.analytics import report
from soba.analytics.service import Analytics
from soba.api.broker import Auth, _user
from soba.api.problems import Problem
from soba.journal.text import JournalError

router = APIRouter(prefix="/v1/analytics")
VIEWS = (
    "summary",
    "overview",
    "performance",
    "equity",
    "risk",
    "strategy",
    "market",
    "behavior",
    "learning",
    "insights",
    "trades",
    "calendar",
    "compare",
)
MAX_PARAMS = 40


def _svc(request: Request) -> Analytics:
    a: Analytics = request.app.state.analytics
    return a


def _q(request: Request) -> dict[str, Any]:
    q = dict(request.query_params)
    if len(q) > MAX_PARAMS or any(len(v) > 600 for v in q.values()):
        raise Problem(422, "invalid_filter", "Too many or too long query parameters")
    return q


def _run(fn: Any, *args: Any) -> Any:
    try:
        return fn(*args)
    except JournalError as e:
        raise Problem(e.status, e.code, e.message) from None
    except (ValueError, ArithmeticError) as e:
        raise Problem(422, "invalid_filter", f"A filter value is not valid: {e}") from None


@router.get("/definitions")
async def definitions() -> dict[str, object]:
    """Every metric's definition (what, how, why, limits) and the educational texts."""
    return Analytics.definitions()


@router.get("/prefs")
async def get_prefs(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).prefs, user)
    return result


@router.patch("/prefs")
async def patch_prefs(
    request: Request, body: dict[str, Any], authorization: Auth = None
) -> dict[str, object]:
    """Layout (beginner | advanced), hidden cards, section order, default period, time basis,
    saved filters, emotion analytics on/off, report sections."""
    user = _user(request, authorization, limited=True)
    if len(str(body)) > 20_000:
        raise Problem(422, "invalid", "Too large")
    result: dict[str, object] = _run(_svc(request).update_prefs, user, body)
    return result


class SimulateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: dict[str, str] = {}
    risk_pcts: Annotated[list[float], Field(max_length=3)] = [0.5, 1.0]
    trades: int = 100
    paths: int = 500
    block: int = 5


@router.post("/simulate")
def simulate(request: Request, body: SimulateIn, authorization: Auth = None) -> dict[str, object]:
    """Hypothetical educational sequences from your recorded R-multiples (block bootstrap).
    Not a forecast; changes nothing."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    result: dict[str, object] = _run(svc._guard, lambda: svc.simulate(user, body.model_dump()))
    return result


@router.get("/report")
def get_report(
    request: Request,
    authorization: Auth = None,
    format: Literal["json", "csv", "md", "html"] = "json",
    sections: Annotated[str, Query(max_length=300)] = "",
) -> Response:
    """A performance report for the current filters. ``sections``: comma-separated from
    summary, equity, risk, strategy, instruments, behavior, learning, definitions, trades,
    emotions (private), reflections (private). Private sections only when you ask for them."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    q = {k: v for k, v in _q(request).items() if k not in ("format", "sections")}
    secs = [s for s in sections.split(",") if s]
    rep = _run(svc._guard, lambda: report.build(svc, user, q, secs))
    name = "soba-performance-report"
    headers = {
        "Content-Disposition": f'attachment; filename="{name}.{format}"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    }
    if format == "csv":
        return Response(report.to_csv(rep), media_type="text/csv", headers=headers)
    if format == "md":
        return Response(report.to_markdown(rep), media_type="text/markdown", headers=headers)
    if format == "html":
        headers["Content-Disposition"] = f'inline; filename="{name}.html"'
        headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'"
        return Response(report.to_html(rep), media_type="text/html", headers=headers)
    return Response(report.dumps(rep), media_type="application/json", headers=headers)


# Heavy views are plain ``def`` routes: FastAPI runs them in a worker thread, so a large
# report never blocks the event loop that streams prices and account updates.
@router.get("/{view}")
def get_view(request: Request, view: str, authorization: Auth = None) -> dict[str, object]:
    """One analytics view for the current filters: summary (sidebar), overview, performance,
    equity, risk, strategy, market, behavior, learning, insights, trades (drill-down),
    calendar, compare."""
    if view not in VIEWS:
        raise Problem(404, "not_found", "Unknown analytics view")
    user = _user(request, authorization)
    svc = _svc(request)
    q = _q(request)
    fn = getattr(svc, view)
    result: dict[str, object] = _run(svc._guard, lambda: fn(user, q))
    return result
