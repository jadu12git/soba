"""Typed, versioned challenge definitions.

A challenge is DATA: an account, a market environment, one or more phases, and in each phase a
list of rules (what may not happen) and objectives (what has to happen). Official challenges are
JSON files in ``content/``; custom challenges from the builder compile to exactly the same model,
so there is one rule engine and no challenge-specific code path.

Every rule and objective is a small strict model. The union of the models is the registry of what
SOBA supports: a configuration naming anything else is rejected, never silently ignored.
"""

from __future__ import annotations

import hashlib
import json
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from soba.academy.schema import SKILLS
from soba.broker.service import LEVERAGE_CHOICES
from soba.market.instruments import DEFAULT_INSTRUMENTS

SCHEMA_VERSION = 1
CENT = Decimal("0.01")
INSTRUMENTS = {s.symbol: s for s in DEFAULT_INSTRUMENTS}
MIN_BALANCE, MAX_BALANCE = Decimal(1_000), Decimal(1_000_000)
STANDARD_BALANCES = (5_000, 10_000, 25_000, 50_000, 100_000, 200_000)
MAX_INSTRUMENTS = 4  # each one is a running price process
MAX_DAYS = 60  # simulated sessions in one phase

CATEGORIES: dict[str, str] = {
    "risk": "Risk Management",
    "evaluation": "Prop Firm Simulation",
    "discipline": "Trading Discipline",
    "market": "Market Conditions",
    "strategy": "Strategy Evaluation",
    "execution": "Order Execution",
    "custom": "Custom Challenges",
}
DIFFICULTIES = ("beginner", "intermediate", "advanced")
ENVIRONMENTS: dict[str, str] = {
    "mixed": "Mixed market conditions (the standard SOBA market)",
    "trending": "Directional markets: trends start more often and last longer",
    "ranging": "Consolidating markets: price spends most of its time in ranges",
    "low_volatility": "Calmer than usual price movement",
    "high_volatility": "Larger than usual price movement, with wider spreads at times",
    "changing_volatility": "Calm and turbulent periods that alternate quickly",
    "news_shocks": "More sudden jumps (price gaps between quotes) and spread changes",
}

Ident = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,47}$")]
Short = Annotated[str, Field(min_length=1, max_length=200)]
Text = Annotated[str, Field(min_length=1, max_length=1500)]
Positive = Annotated[Decimal, Field(gt=0, le=Decimal(100_000_000), decimal_places=4)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Amount(Strict):
    """Money, or a percentage of a documented base. Always resolved to whole cents."""

    unit: Literal["amount", "pct"]
    value: Positive

    def money(self, base: Decimal) -> Decimal:
        x = self.value if self.unit == "amount" else base * self.value / 100
        return x.quantize(CENT, rounding=ROUND_HALF_EVEN)


class Cap(Strict):
    """Where a trailing threshold stops rising: never, at the starting balance, or at the
    starting balance plus an amount (negative amounts are below it)."""

    kind: Literal["none", "initial", "offset"] = "none"
    offset: Decimal = Field(default=Decimal(0), decimal_places=2)

    def money(self, initial: Decimal) -> Decimal | None:
        if self.kind == "none":
            return None
        return initial if self.kind == "initial" else (initial + self.offset).quantize(CENT)


# --------------------------------------------------------------------------------- consequences
# What the engine does when a rule breaks, from mild to final.
CONSEQUENCES: dict[str, str] = {
    "info": "Recorded as information only.",
    "warn": "A warning is recorded; trading continues.",
    "deduct": "Counted against the educational score; trading continues.",
    "reject": "The order or change is refused; the challenge continues.",
    "restrict": "No new risk for the rest of the session. Open positions stay open.",
    "lock_session": "Orders are cancelled, open positions are closed, and trading is locked until "
    "the next simulated session.",
    "liquidate": "The affected positions are closed at the current price; the challenge continues.",
    "fail_phase": "This phase fails: orders are cancelled and open positions are closed.",
    "fail": "The challenge fails: orders are cancelled and open positions are closed.",
}
RANK = {c: i for i, c in enumerate(CONSEQUENCES)}
TERMINAL = ("fail_phase", "fail")
Account = Literal["info", "warn", "deduct", "restrict", "lock_session", "fail_phase", "fail"]
PreTrade = Literal["warn", "deduct", "reject"]
OnPosition = Literal["warn", "deduct", "liquidate", "fail_phase", "fail"]
Measure = Literal["equity", "balance"]


class RuleBase(Strict):
    id: Ident
    title: str = Field(default="", max_length=80)


# --- account-level risk (evaluated on every quote while a position is open, and on every change)
class DailyLoss(RuleBase):
    type: Literal["daily_loss"]
    limit: Amount
    # What the loss is measured from, fixed at the start of each simulated session.
    reference: Literal["session_balance", "session_equity", "session_higher", "initial"] = (
        "session_higher"
    )
    pct_base: Literal["initial", "reference"] = "initial"
    measure: Measure = "equity"  # equity includes unrealized P&L; balance is realized only
    # True: gains made during the session add room (loss measured from the session start).
    # False: the loss is measured from the session's best value so far.
    gains_extend: bool = True
    equality_breaches: bool = True
    consequence: Account = "fail"


class StaticDrawdown(RuleBase):
    type: Literal["static_drawdown"]
    limit: Amount  # a percentage is of the phase's starting balance
    measure: Measure = "equity"
    equality_breaches: bool = True
    consequence: Account = "fail"


class TrailingDrawdown(RuleBase):
    type: Literal["trailing_drawdown"]
    limit: Amount
    peak: Measure = "equity"
    measure: Measure = "equity"
    cap: Cap = Cap()
    equality_breaches: bool = True
    consequence: Account = "fail"


class EodTrailingDrawdown(RuleBase):
    type: Literal["eod_trailing_drawdown"]
    limit: Amount
    # Session-close value the threshold trails. Balance ignores open positions' floating P&L.
    reference: Literal["balance", "equity", "higher"] = "balance"
    measure: Measure = "equity"
    cap: Cap = Cap()
    equality_breaches: bool = True
    consequence: Account = "fail"


class ConsecutiveLosses(RuleBase):
    type: Literal["consecutive_losses"]
    max: Annotated[int, Field(ge=1, le=50)]
    consequence: Account = "restrict"


# --- order-level (pre-trade)
class AllowedInstruments(RuleBase):
    type: Literal["allowed_instruments"]
    symbols: list[str] = Field(min_length=1)
    consequence: Literal["reject"] = "reject"


class AllowedOrderTypes(RuleBase):
    type: Literal["allowed_order_types"]
    types: list[Literal["market", "limit", "stop", "stop_limit"]] = Field(min_length=1)
    consequence: PreTrade = "reject"


class MaxOrderQuantity(RuleBase):
    """Per instrument, in that instrument's own unit (lots, contracts or units)."""

    type: Literal["max_order_quantity"]
    limits: dict[str, Positive] = Field(min_length=1)
    consequence: PreTrade = "reject"


class MaxPositionQuantity(RuleBase):
    type: Literal["max_position_quantity"]
    limits: dict[str, Positive] = Field(min_length=1)
    consequence: PreTrade = "reject"


class MaxPositions(RuleBase):
    type: Literal["max_positions"]
    max: Annotated[int, Field(ge=1, le=20)]
    consequence: PreTrade = "reject"


class MaxExposure(RuleBase):
    type: Literal["max_exposure"]
    limit: Amount  # a percentage is of current equity (200 = twice the equity)
    scope: Literal["total", "instrument"] = "total"
    consequence: PreTrade = "reject"


class MaxLeverage(RuleBase):
    type: Literal["max_leverage"]
    max: Positive
    consequence: PreTrade = "reject"


class MaxMarginUsage(RuleBase):
    type: Literal["max_margin_usage"]
    max_pct: Annotated[Decimal, Field(gt=0, le=100)]
    consequence: PreTrade = "reject"


class RiskPerTrade(RuleBase):
    type: Literal["risk_per_trade"]
    limit: Amount
    base: Literal["initial", "balance", "equity"] = "equity"
    consequence: PreTrade = "reject"


class MaxOpenRisk(RuleBase):
    """Planned loss of every open position and working entry if all their stops filled."""

    type: Literal["max_open_risk"]
    limit: Amount
    base: Literal["initial", "balance", "equity"] = "equity"
    consequence: PreTrade = "reject"


class RequireStop(RuleBase):
    type: Literal["require_stop"]
    allow_remove: bool = False
    allow_widen: bool = False  # moving the stop further away increases the planned loss
    consequence: PreTrade = "reject"


class MinRewardRisk(RuleBase):
    type: Literal["min_reward_risk"]
    ratio: Annotated[Decimal, Field(gt=0, le=20)]
    consequence: PreTrade = "reject"


class MaxTradesPerSession(RuleBase):
    type: Literal["max_trades_per_session"]
    max: Annotated[int, Field(ge=1, le=200)]
    consequence: PreTrade = "reject"


class TradingWindow(RuleBase):
    """New risk only between two simulated UTC times of day (may wrap past midnight)."""

    type: Literal["trading_window"]
    start: Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
    end: Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
    consequence: PreTrade = "reject"

    @model_validator(mode="after")
    def _window(self) -> TradingWindow:
        if self.start == self.end:
            raise ValueError("the trading window must start and end at different times")
        return self


# --- positions over time
class MaxHolding(RuleBase):
    type: Literal["max_holding"]
    minutes: Annotated[int, Field(ge=1, le=60 * 24 * 30)]
    consequence: OnPosition = "liquidate"


class NoOvernight(RuleBase):
    type: Literal["no_overnight"]
    consequence: OnPosition = "liquidate"


Rule = Annotated[
    DailyLoss
    | StaticDrawdown
    | TrailingDrawdown
    | EodTrailingDrawdown
    | ConsecutiveLosses
    | AllowedInstruments
    | AllowedOrderTypes
    | MaxOrderQuantity
    | MaxPositionQuantity
    | MaxPositions
    | MaxExposure
    | MaxLeverage
    | MaxMarginUsage
    | RiskPerTrade
    | MaxOpenRisk
    | RequireStop
    | MinRewardRisk
    | MaxTradesPerSession
    | TradingWindow
    | MaxHolding
    | NoOvernight,
    Field(discriminator="type"),
]
FLOOR_RULES = (DailyLoss, StaticDrawdown, TrailingDrawdown, EodTrailingDrawdown)


# ----------------------------------------------------------------------------------- objectives
class ObjectiveBase(Strict):
    id: Ident
    title: str = Field(default="", max_length=80)
    required: bool = True


class ProfitTarget(ObjectiveBase):
    type: Literal["profit_target"]
    target: Amount  # a percentage is of the phase's starting balance
    # realized_net: balance minus starting balance (closed trades after all costs).
    basis: Literal["realized_net", "equity"] = "realized_net"


class TradingDays(ObjectiveBase):
    type: Literal["trading_days"]
    min: Annotated[int, Field(ge=1, le=MAX_DAYS)]
    # What makes a simulated session count: an executed entry, a documented session (a session
    # review, trade or not), or either.
    qualify: Literal["trade", "review", "trade_or_review"] = "trade"


class SessionsCompleted(ObjectiveBase):
    """Reach the end of this many simulated sessions without failing."""

    type: Literal["sessions_completed"]
    min: Annotated[int, Field(ge=1, le=MAX_DAYS)]


class Consistency(ObjectiveBase):
    type: Literal["consistency"]
    max_share_pct: Annotated[Decimal, Field(ge=10, le=100)]
    min_sessions: Annotated[int, Field(ge=1, le=MAX_DAYS)] = 2


class MinTrades(ObjectiveBase):
    """Closed positions. ``protected`` counts only entries that had a stop from the start."""

    type: Literal["min_trades"]
    min: Annotated[int, Field(ge=1, le=200)]
    protected: bool = False
    # Instead of trading, this many documented no-trade sessions also satisfy it (0 = no).
    or_no_trade_sessions: Annotated[int, Field(ge=0, le=MAX_DAYS)] = 0


class RiskCompliance(ObjectiveBase):
    """Share of entries whose planned risk stayed within a limit."""

    type: Literal["risk_compliance"]
    limit: Amount
    min_pct: Annotated[Decimal, Field(gt=0, le=100)] = Decimal(100)
    min_entries: Annotated[int, Field(ge=1, le=200)] = 3


class PlanAdherence(ObjectiveBase):
    """Share of entries taken while the plan's objective condition held. Without entries, only
    documented no-trade sessions can satisfy it (when ``or_no_trade_sessions`` > 0)."""

    type: Literal["plan_adherence"]
    min_pct: Annotated[Decimal, Field(gt=0, le=100)] = Decimal(80)
    min_entries: Annotated[int, Field(ge=1, le=200)] = 3
    or_no_trade_sessions: Annotated[int, Field(ge=0, le=MAX_DAYS)] = 0


ORDER_TASKS: dict[str, str] = {
    "market_order": "Fill a market order",
    "limit_order": "Fill a limit order placed away from the market",
    "stop_order": "Fill a stop entry order",
    "bracket": "Open a position with both a stop loss and a take profit attached",
    "move_stop": "Move the stop loss of an open position closer to the market",
    "partial_close": "Close part of a position and keep the rest open",
    "scale_in": "Add to an open position",
    "cancel_order": "Cancel a working order you no longer want",
}


class OrderTasks(ObjectiveBase):
    type: Literal["order_tasks"]
    tasks: list[str] = Field(min_length=1, max_length=len(ORDER_TASKS))

    @model_validator(mode="after")
    def _known(self) -> OrderTasks:
        bad = [t for t in self.tasks if t not in ORDER_TASKS]
        if bad or len(set(self.tasks)) != len(self.tasks):
            raise ValueError(f"unknown or repeated order tasks: {', '.join(bad) or 'repeated'}")
        return self


class SizingDrills(ObjectiveBase):
    """Position size calculations graded by the server with the broker's own formulas."""

    type: Literal["sizing_drills"]
    count: Annotated[int, Field(ge=1, le=20)] = 5
    min_correct: Annotated[int, Field(ge=1, le=20)] = 4

    @model_validator(mode="after")
    def _range(self) -> SizingDrills:
        if self.min_correct > self.count:
            raise ValueError("min_correct can't be more than count")
        return self


class SessionReviews(ObjectiveBase):
    type: Literal["session_reviews"]
    min: Annotated[int, Field(ge=1, le=MAX_DAYS)]


class FinalReflection(ObjectiveBase):
    """A written reflection after the trading objectives are met. Completeness only: the words
    are never graded."""

    type: Literal["final_reflection"]
    prompts: list[Short] = Field(min_length=1, max_length=5)
    min_chars: Annotated[int, Field(ge=20, le=1000)] = 40


Objective = Annotated[
    ProfitTarget
    | TradingDays
    | SessionsCompleted
    | Consistency
    | MinTrades
    | RiskCompliance
    | PlanAdherence
    | OrderTasks
    | SizingDrills
    | SessionReviews
    | FinalReflection,
    Field(discriminator="type"),
]
TRADING_OBJECTIVES = (
    ProfitTarget,
    TradingDays,
    SessionsCompleted,
    Consistency,
    MinTrades,
    RiskCompliance,
    PlanAdherence,
    OrderTasks,
)


# ----------------------------------------------------------------------------------------- plan
class Condition(Strict):
    """An entry condition a computer can check from CLOSED candles only. Anything else in a plan
    is reviewed by the learner, not judged by the engine."""

    kind: Literal["trend_ma", "range_edge", "breakout"]
    timeframe: Literal["5m", "15m", "1h"] = "15m"
    fast: Annotated[int, Field(ge=2, le=100)] = 10  # trend_ma
    slow: Annotated[int, Field(ge=3, le=200)] = 30
    lookback: Annotated[int, Field(ge=5, le=200)] = 40  # range_edge, breakout
    edge_pct: Annotated[int, Field(ge=5, le=45)] = 25  # range_edge: outer part of the range

    @model_validator(mode="after")
    def _ma(self) -> Condition:
        if self.kind == "trend_ma" and self.fast >= self.slow:
            raise ValueError("the fast average must be shorter than the slow one")
        return self

    def describe(self) -> str:
        tf = self.timeframe
        if self.kind == "trend_ma":
            return (
                f"Buy only while the {self.fast}-bar average of {tf} closes is above the "
                f"{self.slow}-bar average and the last close is above both; sell only in the "
                "mirror image. Otherwise there is no valid entry."
            )
        if self.kind == "range_edge":
            return (
                f"Take the range of the last {self.lookback} closed {tf} candles. Buy only in its "
                f"lowest {self.edge_pct}%, sell only in its highest {self.edge_pct}%. In the "
                "middle, or outside the range, there is no valid entry."
            )
        return (
            f"Buy only after a {tf} candle closed above the highest high of the {self.lookback} "
            "candles before it; sell only after a close below their lowest low."
        )


class Plan(Strict):
    """The documented trading plan a learner reads and accepts before starting."""

    summary: Text
    entry: Text
    exit: Text
    invalidation: Text
    sizing: Text
    avoid: Text
    condition: Condition | None = None


# ------------------------------------------------------------------------------ account & market
class AccountConfig(Strict):
    balance: Annotated[Decimal, Field(ge=MIN_BALANCE, le=MAX_BALANCE, decimal_places=2)]
    currency: Literal["USD"] = "USD"
    leverage: int = 20
    # standard: each instrument's normal commission; none: free; double: twice the commission.
    costs: Literal["standard", "none", "double"] = "standard"

    @model_validator(mode="after")
    def _lev(self) -> AccountConfig:
        if self.leverage not in LEVERAGE_CHOICES:
            raise ValueError(f"leverage must be one of {', '.join(map(str, LEVERAGE_CHOICES))}")
        return self


class MarketSetup(Strict):
    instruments: list[str] = Field(min_length=1, max_length=MAX_INSTRUMENTS)
    environment: Literal[
        "mixed",
        "trending",
        "ranging",
        "low_volatility",
        "high_volatility",
        "changing_volatility",
        "news_shocks",
    ] = "mixed"
    # The description shows "hidden until this phase is over" instead of the environment.
    hidden: bool = False

    @model_validator(mode="after")
    def _known(self) -> MarketSetup:
        bad = [s for s in self.instruments if s not in INSTRUMENTS]
        if bad:
            raise ValueError(f"unknown instruments: {', '.join(bad)}")
        if len(set(self.instruments)) != len(self.instruments):
            raise ValueError("instruments are listed twice")
        return self


class ClockPolicy(Strict):
    speeds: list[Annotated[int, Field(ge=1, le=600)]] = Field(min_length=1, max_length=8)
    default_speed: Annotated[int, Field(ge=1, le=600)]
    # When the learner may pause (suspend) the attempt.
    suspend: Literal["anytime", "flat_only", "never"] = "anytime"
    # While the app is closed: "continue" keeps the market running; "pause_when_flat" suspends by
    # itself after a few minutes without a connection, only when nothing is open or working.
    offline: Literal["continue", "pause_when_flat"] = "pause_when_flat"
    max_real_days: Annotated[int, Field(ge=1, le=365)] | None = None

    @model_validator(mode="after")
    def _default(self) -> ClockPolicy:
        if self.default_speed not in self.speeds:
            raise ValueError("the default speed must be one of the allowed speeds")
        if self.suspend == "never" and self.offline != "continue":
            raise ValueError("a challenge that can't be suspended must continue offline")
        return self


class Phase(Strict):
    id: Ident
    name: Short
    description: str = Field(default="", max_length=600)
    account: AccountConfig | None = None  # None = the challenge's account settings
    market: MarketSetup | None = None  # None = the challenge's market
    rules: list[Rule] = Field(max_length=25)
    objectives: list[Objective] = Field(min_length=1, max_length=15)
    max_days: Annotated[int, Field(ge=1, le=MAX_DAYS)]  # simulated sessions before expiry


# -------------------------------------------------------------------------------------- scoring
CRITERIA: dict[str, str] = {
    "risk_management": "Entries with a stop from the start and planned risk within the limit",
    "rule_adherence": "How few orders or positions broke a rule, weighted by its consequence",
    "plan_adherence": "Entries taken while the plan's objective condition held",
    "execution": "Order and position tasks completed correctly",
    "sizing": "Position size calculations answered correctly",
    "objectives": "Share of the required objectives reached",
    "review": "Session reviews and the final reflection completed",
    "robustness": "Independent scenarios completed within the rules",
}


class Criterion(Strict):
    id: str
    weight: Annotated[int, Field(ge=1, le=100)]
    min_evidence: Annotated[int, Field(ge=0, le=100)] = 1

    @model_validator(mode="after")
    def _known(self) -> Criterion:
        if self.id not in CRITERIA:
            raise ValueError(f"unknown scoring criterion {self.id}")
        return self


class Scoring(Strict):
    criteria: list[Criterion] = Field(min_length=1, max_length=8)
    min_weight: Annotated[int, Field(ge=1, le=100)] = 50  # weight with evidence needed for a score

    @model_validator(mode="after")
    def _sum(self) -> Scoring:
        if sum(c.weight for c in self.criteria) != 100:
            raise ValueError("criterion weights must add up to 100")
        if len({c.id for c in self.criteria}) != len(self.criteria):
            raise ValueError("a scoring criterion is listed twice")
        return self


class Rewards(Strict):
    xp: Annotated[int, Field(ge=0, le=300)] = 0
    achievements: list[str] = Field(default_factory=list)


class Definition(Strict):
    id: Ident
    version: Annotated[int, Field(ge=1)]
    name: Annotated[str, Field(min_length=3, max_length=60)]
    summary: Short
    description: Text
    category: str
    difficulty: Literal["beginner", "intermediate", "advanced"]
    status: Literal["draft", "published", "archived"] = "published"
    official: bool = True
    learning_objectives: list[Short] = Field(min_length=1, max_length=6)
    skills: list[str] = Field(min_length=1, max_length=5)
    prerequisites: list[str] = Field(default_factory=list)  # Academy lesson ids (recommended)
    labs: list[str] = Field(default_factory=list)  # Academy lab ids
    est_minutes: Annotated[int, Field(ge=1, le=6000)]
    account: AccountConfig
    market: MarketSetup
    clock: ClockPolicy
    session_start_hour: Annotated[int, Field(ge=0, le=23)] = 0  # simulated UTC
    phases: list[Phase] = Field(min_length=1, max_length=5)
    # Phases that must be completed to pass (default all). Fewer lets a scenario set tolerate a
    # failed scenario: a rule with "fail_phase" then ends that scenario, not the challenge.
    phases_required: int | None = None
    plan: Plan | None = None
    scoring: Scoring
    rewards: Rewards = Rewards()
    max_open_attempts: Literal[1] = 1

    # ------------------------------------------------------------------------------ helpers
    def phase_account(self, i: int) -> AccountConfig:
        return self.phases[i].account or self.account

    def phase_market(self, i: int) -> MarketSetup:
        return self.phases[i].market or self.market

    @property
    def needed_phases(self) -> int:
        return self.phases_required or len(self.phases)

    def fingerprint(self) -> str:
        raw = json.dumps(self.model_dump(mode="json"), sort_keys=True)
        return hashlib.sha256(raw.encode()).hexdigest()

    @model_validator(mode="after")
    def _consistent(self) -> Definition:
        errors = problems(self)
        if errors:
            raise ValueError("; ".join(f"{e['path']}: {e['message']}" for e in errors))
        return self


def problems(d: Definition) -> list[dict[str, str]]:
    """Cross-field checks: contradictions a field-by-field schema can't see."""
    out: list[dict[str, str]] = []

    def err(path: str, code: str, message: str) -> None:
        out.append({"path": path, "code": code, "message": message})

    if d.category not in CATEGORIES:
        err("category", "unknown_category", f"unknown category {d.category}")
    for s in d.skills:
        if s not in SKILLS:
            err("skills", "unknown_skill", f"unknown Academy skill {s}")
    if d.phases_required is not None and not 1 <= d.phases_required <= len(d.phases):
        err("phases_required", "out_of_range", "more phases required than the challenge has")
    if len({p.id for p in d.phases}) != len(d.phases):
        err("phases", "duplicate_id", "phase ids must be unique")
    scored = {c.id for c in d.scoring.criteria}
    if "plan_adherence" in scored and (d.plan is None or d.plan.condition is None):
        err("scoring", "no_plan", "plan adherence can only be scored with a checkable condition")
    for i, p in enumerate(d.phases):
        at = f"phases.{i}"
        acc, mkt = d.phase_account(i), d.phase_market(i)
        ids = [r.id for r in p.rules] + [o.id for o in p.objectives]
        for x in {x for x in ids if ids.count(x) > 1}:
            err(f"{at}", "duplicate_id", f"the id {x} is used twice")
        singles = [r.type for r in p.rules if not isinstance(r, FLOOR_RULES)]
        for t in {t for t in singles if singles.count(t) > 1 and t != "max_exposure"}:
            err(f"{at}.rules", "duplicate_rule", f"{t} is configured twice")
        otypes = [o.type for o in p.objectives]
        for ot in {t for t in otypes if otypes.count(t) > 1}:
            err(f"{at}.objectives", "duplicate_objective", f"{ot} is configured twice")
        by = {r.type: r for r in p.rules}
        floors: list[Decimal] = []
        for r in p.rules:
            rp = f"{at}.rules.{r.id}"
            if isinstance(r, FLOOR_RULES):
                limit = r.limit.money(acc.balance)
                if limit >= acc.balance:
                    err(rp, "limit_too_large", "the loss limit must be below the starting balance")
                if not isinstance(r, DailyLoss):
                    floors.append(limit)
                if isinstance(r, TrailingDrawdown | EodTrailingDrawdown):
                    cap = r.cap.money(acc.balance)
                    if cap is not None and cap < acc.balance - limit:
                        err(
                            rp,
                            "cap_too_low",
                            "the trailing cap is below the first threshold, so it could never "
                            "apply",
                        )
            if isinstance(r, AllowedInstruments):
                bad = [s for s in r.symbols if s not in mkt.instruments]
                if bad:
                    err(rp, "unknown_instrument", f"{', '.join(bad)} isn't in this phase's market")
            if isinstance(r, MaxOrderQuantity | MaxPositionQuantity):
                for sym, q in r.limits.items():
                    if sym not in mkt.instruments:
                        err(rp, "unknown_instrument", f"{sym} isn't in this phase's market")
                    elif q < INSTRUMENTS[sym].trading.min_quantity:
                        err(
                            rp,
                            "below_minimum",
                            f"{sym}: the smallest tradable quantity is "
                            f"{INSTRUMENTS[sym].trading.min_quantity}",
                        )
            if isinstance(r, MaxLeverage) and r.max > acc.leverage:
                err(
                    rp,
                    "above_account_leverage",
                    f"the account itself only allows {acc.leverage}x, so this limit never applies",
                )
        for r in p.rules:
            if not floors:
                break
            lim = r.limit.money(acc.balance) if isinstance(r, RiskPerTrade | DailyLoss) else None
            if isinstance(r, RiskPerTrade) and lim is not None and lim > min(floors):
                err(
                    f"{at}.rules.{r.id}",
                    "risk_above_drawdown",
                    "one trade could risk more than the whole drawdown allowance",
                )
            daily = isinstance(r, DailyLoss) and r.consequence in TERMINAL
            if daily and lim is not None and lim > max(floors):
                err(
                    f"{at}.rules.{r.id}",
                    "daily_above_drawdown",
                    "the daily loss limit is larger than every total drawdown limit, so it "
                    "could never apply",
                )
        min_days = 0
        required = [o for o in p.objectives if o.required]
        if not required:
            err(f"{at}.objectives", "no_required_objective", "at least one must be required")
        if all(isinstance(o, FinalReflection) for o in required) and required:
            err(
                f"{at}.objectives",
                "nothing_to_demonstrate",
                "a reflection alone doesn't demonstrate anything; add a practical objective",
            )
        reviews = 0
        for o in p.objectives:
            op = f"{at}.objectives.{o.id}"
            if isinstance(o, TradingDays | SessionsCompleted):
                min_days = max(min_days, o.min)
            if isinstance(o, SessionReviews):
                reviews = o.min
                min_days = max(min_days, o.min)
            if isinstance(o, Consistency):
                min_days = max(min_days, o.min_sessions)
                if not any(isinstance(x, ProfitTarget) for x in p.objectives):
                    err(op, "needs_profit_target", "consistency needs a profit target to measure")
                if o.min_sessions * o.max_share_pct < 100:
                    err(
                        op,
                        "impossible_share",
                        f"with {o.min_sessions} sessions at most {o.max_share_pct}% each, the "
                        "shares can't add up to 100%",
                    )
            if isinstance(o, PlanAdherence) and (d.plan is None or d.plan.condition is None):
                err(op, "no_plan", "plan adherence needs a plan with a checkable condition")
            if isinstance(o, MinTrades | RiskCompliance | PlanAdherence):
                need = o.min if isinstance(o, MinTrades) else o.min_entries
                cap_rule = by.get("max_trades_per_session")
                if (
                    isinstance(cap_rule, MaxTradesPerSession)
                    and need > cap_rule.max * p.max_days
                    and not getattr(o, "or_no_trade_sessions", 0)
                ):
                    err(
                        op,
                        "too_many_trades",
                        f"{need} trades can't fit in {p.max_days} sessions of at most "
                        f"{cap_rule.max}",
                    )
            if isinstance(o, OrderTasks):
                types = by.get("allowed_order_types")
                if isinstance(types, AllowedOrderTypes):
                    for task, kind in (
                        ("market_order", "market"),
                        ("limit_order", "limit"),
                        ("stop_order", "stop"),
                    ):
                        if task in o.tasks and kind not in types.types:
                            err(op, "order_type_blocked", f"{task} needs {kind} orders")
        if min_days > p.max_days:
            err(
                f"{at}.max_days",
                "days_exceed_duration",
                f"{min_days} sessions are required but the phase ends after {p.max_days}",
            )
        if "review" in scored and not reviews:
            has = any(isinstance(o, FinalReflection) for o in p.objectives)
            if not has and len(d.phases) == 1:
                err("scoring", "no_review", "review is scored but the challenge has no review step")
    return out


def to_json(d: Definition) -> dict[str, Any]:
    out: dict[str, Any] = d.model_dump(mode="json")
    return out


def from_json(d: dict[str, Any]) -> Definition:
    return Definition.model_validate(d)
