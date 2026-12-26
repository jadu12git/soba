"""The persisted state of one challenge phase.

Written in the same database transaction as every brokerage change and after every batch of
prices, so a restart continues from the exact simulated moment with the same high-water marks and
session references. Money is stored as text and compared as ``Decimal``.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields
from decimal import Decimal
from typing import Any

SESSION_MS = 86_400_000


@dataclass(slots=True)
class PhaseState:
    initial: Decimal
    sim: int  # simulated time everything below was evaluated at
    start_sim: int
    session: int  # 0 = first session
    session_start: int
    session_balance: Decimal
    session_equity: Decimal
    session_peak_equity: Decimal
    session_peak_balance: Decimal
    peak_equity: Decimal
    peak_balance: Decimal
    eod_balance: Decimal  # best end-of-session balance so far (the start counts)
    eod_equity: Decimal
    balance: Decimal
    equity: Decimal
    low_equity: Decimal
    max_drawdown: Decimal = Decimal(0)  # deepest fall from the equity peak
    max_margin_pct: Decimal = Decimal(0)
    session_entries: int = 0
    loss_streak: int = 0
    restricted: str = ""  # "" | restrict | lock | review (trading finished, paperwork left)
    restricted_by: str = ""  # rule id
    warned: dict[str, int] = field(default_factory=dict)  # rule id -> 1 while "approaching"
    broken: dict[str, int] = field(default_factory=dict)  # rule id -> 1 while beyond threshold
    violations: dict[str, int] = field(default_factory=dict)  # rule id -> times broken
    met: dict[str, int] = field(default_factory=dict)  # objective id -> simulated time first met
    marks: dict[str, str] = field(default_factory=dict)  # rule id -> last announced threshold
    sessions: list[dict[str, Any]] = field(default_factory=list)  # ended sessions
    session_signals: int = 0  # closed candles of this session with a valid plan condition
    session_bars: int = 0  # closed candles of this session on which the condition was checked
    sampled: int = 0  # simulated time of the last equity sample
    # Equity range since that sample, and the thresholds it showed. Saved too, so a restart
    # neither loses an extreme nor moves a step in the chart.
    interval: list[str] = field(default_factory=list)
    sampled_floors: dict[str, str] = field(default_factory=dict)
    outcome: str = ""  # "" while running; passed | failed | expired | withdrawn

    @classmethod
    def begin(cls, initial: Decimal, sim: int, session_start: int) -> PhaseState:
        return cls(
            initial=initial,
            sim=sim,
            start_sim=sim,
            session=0,
            session_start=session_start,
            session_balance=initial,
            session_equity=initial,
            session_peak_equity=initial,
            session_peak_balance=initial,
            peak_equity=initial,
            peak_balance=initial,
            eod_balance=initial,
            eod_equity=initial,
            balance=initial,
            equity=initial,
            low_equity=initial,
        )

    def to_json(self) -> dict[str, Any]:
        return {k: str(v) if isinstance(v, Decimal) else v for k, v in asdict(self).items()}

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> PhaseState:
        out: dict[str, Any] = {}
        for f in fields(cls):
            if f.name in d:
                v = d[f.name]
                out[f.name] = Decimal(v) if f.type in ("Decimal", Decimal) else v
        return cls(**out)


@dataclass(slots=True)
class Evidence:
    """What the learner did, taken only from broker events and server-graded answers."""

    # entry orders by id: what was planned when the server accepted them
    orders: dict[str, dict[str, Any]] = field(default_factory=dict)
    entries: list[str] = field(default_factory=list)  # order ids that filled and added exposure
    closed: list[dict[str, Any]] = field(default_factory=list)  # fully closed positions
    open_net: dict[str, str] = field(default_factory=dict)  # position id -> net of closed parts
    tasks: dict[str, dict[str, Any]] = field(default_factory=dict)
    drills: list[dict[str, Any]] = field(default_factory=list)
    reviews: dict[str, dict[str, Any]] = field(default_factory=dict)  # session index -> review
    reflection: list[str] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> Evidence:
        known = {f.name for f in fields(cls)}
        return cls(**{k: v for k, v in d.items() if k in known})
