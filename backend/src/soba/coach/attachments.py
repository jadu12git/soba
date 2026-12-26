"""What you attach to a question, checked before it is stored.

For a record only its id comes from the page. SOBA looks it up as *you*, so somebody else's trade
can't be attached, and writes the label and the list of what will be shared itself. A chart is
different: indicator settings and drawings live in your browser, so the page sends them; they are
limited in size and marked as your own input.
"""

from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from soba.coach.tools_chart import Symbol, Tf
from soba.coach.tools_records import trade_label
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.coach.service import Coach

MAX = 12
LIVE = frozenset({"chart", "drawing"})
RESULTS = frozenset({"challenge", "competition"})


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Indicator(_In):
    name: str = Field(max_length=60)
    settings: dict[str, str | float | int | bool | None] = Field(default={}, max_length=20)
    values: dict[str, float | str | None] = Field(default={}, max_length=10)
    t: int | None = None


class Point(_In):
    t: int
    price: float


class Drawing(_In):
    type: str = Field(max_length=40)
    points: list[Point] = Field(max_length=40)
    text: str = Field(default="", max_length=500)
    timeframe: str | None = Field(default=None, max_length=4)


class ChartIn(_In):
    market: str = Field(max_length=60)
    symbol: Symbol
    tf: Tf
    from_: int | None = Field(default=None, alias="from")
    to: int | None = None
    indicators: list[Indicator] = Field(default=[], max_length=15)
    drawings: list[Drawing] = Field(default=[], max_length=40)


KINDS = ("chart", "drawing", "trade", "journal", "session", "performance", "strategy",
         "challenge", "competition", "lesson", "metric")  # fmt: skip
Kind = Literal["chart", "drawing", "trade", "journal", "session", "performance", "strategy",
               "challenge", "competition", "lesson", "metric"]  # fmt: skip


def resolve(svc: Coach, user: str, kind: str, ref: str, data: dict[str, Any]) -> dict[str, Any]:
    """{kind, ref, label, shares, data}. Raises when it doesn't exist or isn't yours."""
    a = svc.assistance(user)
    level = a.tools
    allowed = "live" if kind in LIVE else "results" if kind in RESULTS else "records"
    if kind not in ("lesson", "metric") and allowed not in level:
        raise tx.JournalError(409, "assistance", a.to_json()["text"])
    out = {"kind": kind, "ref": ref, "data": {}}
    if kind in LIVE:
        return out | _chart(svc, user, kind, data)
    if data:
        raise tx.invalid("Only a chart can carry data")
    if kind in ("trade", "journal"):
        e = svc.journal.entry(user, ref)
        if e["account"]["id"] in a.accounts:
            raise tx.JournalError(409, "assistance", "This trade belongs to a running event")
        shares = ["Prices, times, size, costs and result", "Stop and target changes",
                  "Your plan, review and notes for this trade"]  # fmt: skip
        if svc.privacy.consents(user)["private_notes"]:
            shares.append("Feelings you recorded for this trade")
        name = trade_label(e["facts"])
        return out | {"label": name if kind == "trade" else f"Journal: {name}", "shares": shares}
    if kind == "session":
        k, _, rid = ref.partition(":")
        r = svc.reviews.build(user, k, rid, hidden=a.accounts)
        n = len(r["trades"])
        return out | {"label": r["title"], "shares": [f"Figures of {n} trades",
                                                      "Which checks were met"]}  # fmt: skip
    if kind == "performance":
        m = re.fullmatch(r"all|last:([1-9]\d{0,2})", ref)
        if not m or int(m.group(1) or 1) > 500:
            raise tx.invalid("Performance is last:<1 to 500 trades> or all")
        n = len(svc.practice_trades(user))
        if m.group(1):
            n = min(n, int(m.group(1)))
        many = "1 trade" if n == 1 else f"{n} trades"
        name = f"Performance, {'last' if m.group(1) else 'all'} {many}"
        return out | {"label": name, "shares": [f"Figures calculated from {many}",
                                                "No journal texts"]}  # fmt: skip
    if kind == "strategy":
        d = svc.journal.setup_detail(user, ref)
        return out | {"label": f"Strategy: {d['name']}", "shares": ["The rules in your playbook"]}
    if kind == "challenge":
        if ref in a.refs:
            raise tx.JournalError(409, "assistance", "This attempt is still running")
        r = svc.challenges.report(user, ref)["attempt"]
        return out | {"label": f"{r['name']}, attempt {r['number']}",
                      "shares": ["Its rules", "The report of this attempt"]}  # fmt: skip
    if kind == "competition":
        r = svc.competitions.views.result(user, ref)
        if not r["summary"]["final"]:
            raise tx.JournalError(409, "not_final", "This result isn't final yet")
        return out | {"label": f"Result: {r['competition']['name']}",
                      "shares": ["Your own score, figures and rule events"]}  # fmt: skip
    if kind == "lesson":
        if not svc.academy.cat.published(ref):
            raise tx.not_found("lesson")
        return out | {"label": f"Lesson: {svc.academy.cat.lessons[ref].title}",
                      "shares": ["Which lesson you mean"]}  # fmt: skip
    m2 = svc.analytics.definitions()["metrics"].get(ref)
    if m2 is None:
        raise tx.not_found("metric")
    return out | {"label": f"Metric: {m2['label']}", "shares": ["Which metric you mean"]}


def _chart(svc: Coach, user: str, kind: str, data: dict[str, Any]) -> dict[str, Any]:
    try:
        c = ChartIn.model_validate(data)
    except ValidationError as e:
        x = e.errors()[0]
        raise tx.invalid(f"The chart can't be read: {'.'.join(map(str, x['loc']))}") from None
    d = c.model_dump(by_alias=True, exclude_none=True)
    if len(json.dumps(d)) > 24_000:
        raise tx.invalid("This chart has too many drawings to attach")
    if c.market in svc.assistance(user).markets:
        raise tx.JournalError(409, "assistance", "This chart belongs to a running event")
    svc.check_market(user, c.market, c.symbol)
    if kind == "drawing" and len(c.drawings) != 1:
        raise tx.invalid("Attach exactly one drawing")
    shares = [f"Simulated {c.symbol} candles up to the moment you press Send"]
    if c.indicators:
        shares.append("Indicators: " + ", ".join(i.name for i in c.indicators))
    if c.drawings:
        n = len(c.drawings)
        shares.append(f"{n} drawing{'s' if n > 1 else ''} with their text")
    label = f"Chart {c.symbol} {c.tf}" + (", selected part" if c.to else "")
    if kind == "drawing":
        label = f"Drawing: {c.drawings[0].type} on {c.symbol} {c.tf}"
    return {"ref": f"{c.market}/{c.symbol}/{c.tf}", "label": label, "shares": shares, "data": d}
