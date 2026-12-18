"""The one filter model shared by every analytics view.

Two kinds of filters, kept apart because they mean different things:

* **Scope** (account, practice period, date range): selects a complete account history. Every
  account-level number (equity, balance, drawdown, account return) is computed for the scope.
* **Trade filters** (instrument, direction, setup, tag, outcome...): select a SUBSET of trades.
  Trade statistics follow them, but equity and drawdown can't be recomputed honestly from a
  subset of trades, so the response says ``subset: true`` and the page labels account-level
  figures as covering the whole scope.

Dates: ``basis`` "practice" (default) uses the real-world date in your journal time zone;
"sim" uses simulated market time (UTC). A trade is in a date range when it CLOSED inside it.
"""

from __future__ import annotations

from dataclasses import dataclass, field, fields
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo

from soba.analytics.dataset import TradeRow
from soba.journal.text import JournalError

PRESETS = (
    "today", "7d", "30d", "90d", "month", "prev_month", "all", "custom",
)  # fmt: skip
PRESET_LABELS = {
    "today": "Today",
    "7d": "Last 7 days",
    "30d": "Last 30 days",
    "90d": "Last 90 days",
    "month": "Current month",
    "prev_month": "Previous month",
    "all": "All time",
    "custom": "Custom range",
}
OUTCOMES = ("win", "loss", "breakeven")
REVIEW = ("reviewed", "not_reviewed")
DURATIONS: tuple[tuple[str, int, int | None], ...] = (
    # (label, from ms inclusive, to ms exclusive) in SIMULATED time
    ("under 1 min", 0, 60_000),
    ("1-5 min", 60_000, 300_000),
    ("5-15 min", 300_000, 900_000),
    ("15-60 min", 900_000, 3_600_000),
    ("1-4 h", 3_600_000, 14_400_000),
    ("over 4 h", 14_400_000, None),
)


def bad(msg: str) -> JournalError:
    return JournalError(422, "invalid_filter", msg)


@dataclass
class Filters:
    account_id: str | None = None
    period: str = "current"  # current | all | <period id>
    preset: str = "all"
    date_from: str | None = None  # YYYY-MM-DD (custom)
    date_to: str | None = None
    basis: str = "practice"  # practice | sim
    symbol: list[str] = field(default_factory=list)
    asset_class: list[str] = field(default_factory=list)
    direction: str | None = None
    setup_id: list[str] = field(default_factory=list)
    strategy: str | None = None
    session_id: str | None = None
    duration: str | None = None  # a DURATIONS label
    outcome: str | None = None
    exit_reason: list[str] = field(default_factory=list)
    review: str | None = None
    mistake: list[str] = field(default_factory=list)  # tag ids, all must be present
    positive: list[str] = field(default_factory=list)
    condition: str | None = None  # "<dimension>:<label>", e.g. volatility:elevated
    emotion: str | None = None

    TRADE_KEYS = (
        "symbol", "asset_class", "direction", "setup_id", "strategy", "session_id", "duration",
        "outcome", "exit_reason", "review", "mistake", "positive", "condition", "emotion",
    )  # fmt: skip

    @property
    def subset(self) -> bool:
        return any(getattr(self, k) for k in self.TRADE_KEYS)

    def to_json(self) -> dict[str, Any]:
        return {f.name: getattr(self, f.name) for f in fields(self)}

    @classmethod
    def parse(cls, q: dict[str, Any]) -> Filters:
        """Validate query parameters. Lists are comma-separated. Unknown values -> 422."""

        def lst(k: str, limit: int = 20) -> list[str]:
            v = q.get(k)
            if v in (None, ""):
                return []
            out = [x.strip() for x in str(v).split(",") if x.strip()]
            if len(out) > limit or any(len(x) > 40 for x in out):
                raise bad(f"{k}: too many or too long values")
            return out

        def one(k: str, allowed: tuple[str, ...] | None = None, n: int = 60) -> str | None:
            v = q.get(k)
            if v in (None, ""):
                return None
            s = str(v)
            if len(s) > n or (allowed is not None and s not in allowed):
                raise bad(f"{k} must be one of: {', '.join(allowed or ())}")
            return s

        f = cls(
            account_id=one("account_id"),
            period=one("period") or "current",
            preset=one("preset", PRESETS) or "all",
            date_from=one("from", n=10),
            date_to=one("to", n=10),
            basis=one("basis", ("practice", "sim")) or "practice",
            symbol=[s.upper() for s in lst("symbol")],
            asset_class=lst("asset_class"),
            direction=one("direction", ("long", "short")),
            setup_id=lst("setup_id"),
            strategy=one("strategy", n=100),
            session_id=one("session_id"),
            duration=one("duration", tuple(d[0] for d in DURATIONS)),
            outcome=one("outcome", OUTCOMES),
            exit_reason=lst("exit_reason"),
            review=one("review", REVIEW),
            mistake=lst("mistake"),
            positive=lst("positive"),
            condition=one("condition"),
            emotion=one("emotion", n=20),
        )
        for k in ("date_from", "date_to"):
            v = getattr(f, k)
            if v is not None:
                try:
                    date.fromisoformat(v)
                except ValueError:
                    raise bad(f"{k.replace('date_', '')} must be a date like 2026-12-01") from None
        if f.preset == "custom" and not (f.date_from or f.date_to):
            raise bad("A custom range needs from and/or to")
        if f.condition and ":" not in f.condition:
            raise bad("condition must look like volatility:elevated")
        return f


def date_range(f: Filters, now_ms: int, tz: ZoneInfo) -> tuple[str | None, str | None, str]:
    """(first day, last day, label) of the reporting window, inclusive, as YYYY-MM-DD in the
    chosen time basis (journal time zone for practice dates, UTC for simulated dates)."""
    zone = tz if f.basis == "practice" else ZoneInfo("UTC")
    today = datetime.fromtimestamp(now_ms / 1000, zone).date()
    p = f.preset
    if p == "all":
        return None, None, PRESET_LABELS[p]
    if p == "today":
        return today.isoformat(), today.isoformat(), PRESET_LABELS[p]
    if p in ("7d", "30d", "90d"):
        days = int(p[:-1])
        return (today - timedelta(days=days - 1)).isoformat(), today.isoformat(), PRESET_LABELS[p]
    if p == "month":
        return today.replace(day=1).isoformat(), today.isoformat(), PRESET_LABELS[p]
    if p == "prev_month":
        first = today.replace(day=1)
        last = first - timedelta(days=1)
        return last.replace(day=1).isoformat(), last.isoformat(), PRESET_LABELS[p]
    lo, hi = f.date_from, f.date_to
    return lo, hi, f"{lo or 'start'} to {hi or 'today'}"


def day_bounds(day: str, zone: ZoneInfo) -> int:
    d = date.fromisoformat(day)
    return int(datetime(d.year, d.month, d.day, tzinfo=zone).timestamp() * 1000)


def trade_day(t: TradeRow, basis: str) -> str:
    return t.practice_day if basis == "practice" else t.sim_day


def duration_label(ms: int) -> str:
    for label, lo, hi in DURATIONS:
        if ms >= lo and (hi is None or ms < hi):
            return label
    return DURATIONS[-1][0]


def keep(t: TradeRow, f: Filters, tags: dict[str, dict[str, Any]]) -> bool:
    """Trade-level filters only (scope and dates are applied by the service)."""
    if f.symbol and t.symbol not in f.symbol:
        return False
    if f.asset_class and t.asset_class not in f.asset_class:
        return False
    if f.direction and t.direction != f.direction:
        return False
    if f.setup_id and (t.setup_id or "none") not in f.setup_id:
        return False
    if f.strategy and (t.strategy or "").lower() != f.strategy.lower():
        return False
    if f.session_id and t.session_id != f.session_id:
        return False
    if f.duration and duration_label(t.holding_ms) != f.duration:
        return False
    if f.outcome and t.outcome != f.outcome:
        return False
    if f.exit_reason and t.exit_reason not in f.exit_reason:
        return False
    if f.review == "reviewed" and not t.reviewed:
        return False
    if f.review == "not_reviewed" and t.reviewed:
        return False
    if f.mistake and not all(m in t.tag_ids for m in f.mistake):
        return False
    if f.positive and not all(m in t.tag_ids for m in f.positive):
        return False
    if f.emotion and f.emotion not in t.emotions.values():
        return False
    if f.condition:
        dim, _, label = f.condition.partition(":")
        if (t.condition or {}).get(dim, "unclassified") != label and not (
            label == "unclassified" and not t.condition
        ):
            return False
    return True


def number(v: Any, what: str) -> Decimal | None:
    if v in (None, ""):
        return None
    try:
        d = Decimal(str(v))
    except InvalidOperation:
        raise bad(f"{what} must be a number") from None
    if not d.is_finite():
        raise bad(f"{what} must be a number")
    return d
