"""The rule registry: what each rule measures, its threshold, its texts and its pre-trade check.

Everything here is pure: a function gets a rule, the phase state and account numbers, and returns
a result. The guard (``guard.py``) calls them inside the broker's pipeline and applies the
consequences. All money is ``Decimal`` in whole cents, so a threshold on screen is exactly the
threshold that is enforced, and comparisons at the threshold are exact.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from soba.broker import money
from soba.challenges import schema as s
from soba.challenges.state import PhaseState

ZERO = money.ZERO
mt = money.money_text


def usd(x: Decimal) -> str:
    """1234.5 -> "$1,234.50" (texts only; data fields keep plain numbers)."""
    sign = "-" if x < 0 else ""
    out = f"{sign}${abs(x):,.2f}"
    return out[:-3] if out.endswith(".00") else out


# ---------------------------------------------------------------------------------- descriptions
@dataclass(frozen=True, slots=True)
class RuleInfo:
    category: str  # account | order | position | session
    timing: str  # pre_trade | continuous | end_of_session | post_trade
    severity: str  # what a break usually means, before the configured consequence
    default_title: str
    concepts: tuple[str, ...]  # Academy glossary/skill hints
    lessons: tuple[str, ...]
    labs: tuple[str, ...]


RISK = ("risk",)
RULES: dict[str, RuleInfo] = {
    "daily_loss": RuleInfo(
        "account",
        "continuous",
        "critical",
        "Daily loss limit",
        RISK,
        ("account-risk-limits", "planned-risk", "position-sizing"),
        ("risk-lab",),
    ),
    "static_drawdown": RuleInfo(
        "account",
        "continuous",
        "critical",
        "Static maximum drawdown",
        RISK,
        ("account-risk-limits", "drawdown", "position-sizing"),
        ("risk-lab", "performance-lab"),
    ),
    "trailing_drawdown": RuleInfo(
        "account",
        "continuous",
        "critical",
        "Intraday trailing drawdown",
        RISK,
        ("account-risk-limits", "drawdown"),
        ("risk-lab", "performance-lab"),
    ),
    "eod_trailing_drawdown": RuleInfo(
        "account",
        "continuous",
        "critical",
        "End-of-day trailing drawdown",
        RISK,
        ("account-risk-limits", "drawdown"),
        ("risk-lab", "performance-lab"),
    ),
    "consecutive_losses": RuleInfo(
        "session",
        "post_trade",
        "caution",
        "Consecutive losses",
        RISK,
        ("trading-discipline", "win-rate"),
        ("discipline-lab",),
    ),
    "allowed_instruments": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Permitted instruments",
        (),
        ("trading-discipline",),
        (),
    ),
    "allowed_order_types": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Permitted order types",
        ("execution",),
        ("market-and-limit-orders",),
        ("execution-lab",),
    ),
    "max_order_quantity": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Maximum order size",
        RISK,
        ("position-sizing",),
        ("risk-lab",),
    ),
    "max_position_quantity": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Maximum position size",
        RISK,
        ("position-sizing",),
        ("risk-lab",),
    ),
    "max_positions": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Simultaneous positions",
        RISK,
        ("planned-risk",),
        ("risk-lab",),
    ),
    "max_exposure": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Maximum exposure",
        RISK,
        ("position-sizing",),
        ("risk-lab",),
    ),
    "max_leverage": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Maximum leverage used",
        RISK,
        ("position-sizing",),
        ("risk-lab",),
    ),
    "max_margin_usage": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Maximum margin use",
        RISK,
        ("position-sizing",),
        ("risk-lab",),
    ),
    "risk_per_trade": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Planned risk per trade",
        RISK,
        ("position-sizing", "planned-risk"),
        ("risk-lab",),
    ),
    "max_open_risk": RuleInfo(
        "position",
        "pre_trade",
        "restriction",
        "Total planned risk",
        RISK,
        ("planned-risk", "position-sizing"),
        ("risk-lab",),
    ),
    "require_stop": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Protective stop required",
        RISK,
        ("stop-loss-take-profit", "planned-risk"),
        ("risk-lab", "execution-lab"),
    ),
    "min_reward_risk": RuleInfo(
        "order",
        "pre_trade",
        "restriction",
        "Minimum reward-to-risk",
        RISK,
        ("reward-to-risk",),
        ("risk-lab",),
    ),
    "max_trades_per_session": RuleInfo(
        "session",
        "pre_trade",
        "restriction",
        "Trades per session",
        ("decisions",),
        ("trading-discipline",),
        ("discipline-lab",),
    ),
    "trading_window": RuleInfo(
        "session",
        "pre_trade",
        "restriction",
        "Trading window",
        ("decisions",),
        ("trading-discipline",),
        ("discipline-lab",),
    ),
    "max_holding": RuleInfo(
        "position",
        "continuous",
        "caution",
        "Maximum holding time",
        ("decisions",),
        ("trading-discipline",),
        (),
    ),
    "no_overnight": RuleInfo(
        "session",
        "end_of_session",
        "caution",
        "No overnight positions",
        RISK,
        ("trading-discipline",),
        (),
    ),
}
OBJECTIVE_TITLES: dict[str, str] = {
    "profit_target": "Profit target",
    "trading_days": "Minimum trading days",
    "sessions_completed": "Sessions completed",
    "consistency": "Consistency",
    "min_trades": "Completed trades",
    "risk_compliance": "Planned risk within limits",
    "plan_adherence": "Trading plan followed",
    "order_tasks": "Order tasks",
    "sizing_drills": "Position size calculations",
    "session_reviews": "Session reviews",
    "final_reflection": "Final reflection",
}
OBJECTIVE_LESSONS: dict[str, tuple[str, ...]] = {
    "profit_target": ("expectancy", "reward-to-risk"),
    "consistency": ("expectancy", "win-rate"),
    "risk_compliance": ("position-sizing", "planned-risk"),
    "plan_adherence": ("trading-discipline", "swings-and-trends"),
    "order_tasks": ("market-and-limit-orders", "stop-loss-take-profit"),
    "sizing_drills": ("position-sizing", "planned-risk"),
    "session_reviews": ("journal-fundamentals",),
    "final_reflection": ("journal-fundamentals",),
}


def title(rule: Any) -> str:
    return str(rule.title or RULES[rule.type].default_title)


# ----------------------------------------------------------------------------------- floor rules
@dataclass(frozen=True, slots=True)
class Floor:
    """A lower bound on equity (or balance): the account must stay above ``threshold``."""

    rule: Any
    measure: str  # equity | balance
    allowance: Decimal
    reference: Decimal  # what the threshold is measured from right now
    reference_name: str
    threshold: Decimal
    capped: bool

    def value(self, m: dict[str, Any]) -> Decimal:
        x: Decimal = m[self.measure]
        return x

    def remaining(self, m: dict[str, Any]) -> Decimal:
        return self.value(m) - self.threshold

    def breached(self, m: dict[str, Any]) -> bool:
        left = self.remaining(m)
        return left <= 0 if self.rule.equality_breaches else left < 0


def floor(rule: Any, st: PhaseState) -> Floor:
    initial = st.initial
    if isinstance(rule, s.DailyLoss):
        ref, name = {
            "session_balance": (st.session_balance, "balance at the start of the session"),
            "session_equity": (st.session_equity, "equity at the start of the session"),
            "session_higher": (
                max(st.session_balance, st.session_equity),
                "higher of balance and equity at the start of the session",
            ),
            "initial": (initial, "starting balance"),
        }[rule.reference]
        allowance = rule.limit.money(initial if rule.pct_base == "initial" else ref)
        if not rule.gains_extend:
            peak = st.session_peak_equity if rule.measure == "equity" else st.session_peak_balance
            if peak > ref:
                ref, name = peak, f"session's highest {rule.measure}"
        return Floor(rule, rule.measure, allowance, ref, name, ref - allowance, False)
    if isinstance(rule, s.StaticDrawdown):
        allowance = rule.limit.money(initial)
        thr = initial - allowance
        return Floor(rule, rule.measure, allowance, initial, "starting balance", thr, False)
    if isinstance(rule, s.TrailingDrawdown):
        allowance = rule.limit.money(initial)
        ref = st.peak_equity if rule.peak == "equity" else st.peak_balance
        name = f"highest {rule.peak} so far"
    else:
        assert isinstance(rule, s.EodTrailingDrawdown)
        allowance = rule.limit.money(initial)
        ref = {
            "balance": st.eod_balance,
            "equity": st.eod_equity,
            "higher": max(st.eod_balance, st.eod_equity),
        }[rule.reference]
        name = "highest end-of-session " + (
            "balance or equity" if rule.reference == "higher" else rule.reference
        )
    thr = ref - allowance
    cap = rule.cap.money(initial)
    capped = cap is not None and thr >= cap
    return Floor(
        rule, rule.measure, allowance, ref, name, cap if capped and cap is not None else thr, capped
    )


def floors(rules: list[Any], st: PhaseState) -> list[Floor]:
    return [floor(r, st) for r in rules if isinstance(r, s.FLOOR_RULES)]


def effective_floors(fs: list[Floor]) -> dict[str, Floor]:
    """The most restrictive (highest) threshold per measure. Balance rules and equity rules are
    never compared with each other. Only rules that can end the phase or lock trading count."""
    out: dict[str, Floor] = {}
    for f in fs:
        if s.RANK[f.rule.consequence] < s.RANK["restrict"]:
            continue
        cur = out.get(f.measure)
        if cur is None or f.threshold > cur.threshold:
            out[f.measure] = f
    return out


# ------------------------------------------------------------------------------ pre-trade checks
@dataclass(slots=True)
class Projection:
    """The account as it would be if the order filled at its reference price, counting the
    entry orders that are already working (each could still fill)."""

    symbol: str
    order_type: str
    unit: str
    quantity: Decimal  # this order
    increasing: Decimal
    position_quantity: Decimal  # in this instrument, same direction, all counted
    positions: int
    exposure: Decimal
    instrument_exposure: Decimal
    margin: Decimal
    equity: Decimal
    balance: Decimal
    initial: Decimal
    planned_loss: Decimal | None
    open_risk: Decimal | None  # None when some open or working entry has no stop
    reward_risk: Decimal | None
    has_stop: bool
    minute_of_day: int
    session_trades: int  # entries filled this session + entries still working + this one


@dataclass(frozen=True, slots=True)
class Check:
    ok: bool
    message: str  # what the order would do against the limit, with numbers
    value: str = ""
    limit: str = ""


def _base(p: Projection, base: str) -> Decimal:
    return {"initial": p.initial, "balance": p.balance, "equity": p.equity}[base]


def _instruments(r: s.AllowedInstruments, p: Projection) -> Check:
    ok = p.symbol in r.symbols
    return Check(
        ok,
        f"{p.symbol} is permitted"
        if ok
        else f"{p.symbol} can't be traded in this challenge. Permitted: {', '.join(r.symbols)}",
        p.symbol,
        ", ".join(r.symbols),
    )


def _order_types(r: s.AllowedOrderTypes, p: Projection) -> Check:
    ok = p.order_type in r.types
    names = ", ".join(t.replace("_", "-") for t in r.types)
    kind = p.order_type.replace("_", "-")
    return Check(ok, f"{kind.capitalize()} orders are {'' if ok else 'not '}permitted", kind, names)


def _qty_check(limits: dict[str, Decimal], p: Projection, qty: Decimal, what: str) -> Check:
    lim = limits.get(p.symbol)
    if lim is None:
        return Check(True, f"No {what} limit for {p.symbol}")
    return Check(
        qty <= lim,
        f"{what.capitalize()} {money.text(qty)} {p.unit}s, limit {money.text(lim)}",
        money.text(qty),
        money.text(lim),
    )


def _order_qty(r: s.MaxOrderQuantity, p: Projection) -> Check:
    return _qty_check(r.limits, p, p.increasing, "order size")


def _pos_qty(r: s.MaxPositionQuantity, p: Projection) -> Check:
    return _qty_check(r.limits, p, p.position_quantity, "position size")


def _positions(r: s.MaxPositions, p: Projection) -> Check:
    return Check(
        p.positions <= r.max,
        f"{p.positions} instruments held or ordered, limit {r.max}",
        str(p.positions),
        str(r.max),
    )


def _exposure(r: s.MaxExposure, p: Projection) -> Check:
    lim = r.limit.money(p.equity)
    x = p.exposure if r.scope == "total" else p.instrument_exposure
    what = "Total exposure" if r.scope == "total" else f"{p.symbol} exposure"
    return Check(x <= lim, f"{what} {usd(x)}, limit {usd(lim)}", mt(x), mt(lim))


def _leverage(r: s.MaxLeverage, p: Projection) -> Check:
    if p.equity <= 0:
        return Check(False, "No equity left")
    lev = p.exposure / p.equity
    shown = lev.quantize(Decimal("0.01"))
    return Check(
        lev <= r.max,
        f"Leverage used {shown}x, limit {money.text(r.max)}x",
        str(shown),
        money.text(r.max),
    )


def _margin(r: s.MaxMarginUsage, p: Projection) -> Check:
    if p.equity <= 0:
        return Check(False, "No equity left")
    pct = p.margin / p.equity * 100
    shown = pct.quantize(Decimal("0.1"))
    return Check(
        pct <= r.max_pct,
        f"Margin use {shown}% of equity, limit {money.text(r.max_pct)}%",
        str(shown),
        money.text(r.max_pct),
    )


def _risk(r: s.RiskPerTrade, p: Projection) -> Check:
    lim = r.limit.money(_base(p, r.base))
    if p.planned_loss is None:
        return Check(
            False, "Planned risk can't be calculated without a stop loss", "unknown", mt(lim)
        )
    return Check(
        p.planned_loss <= lim,
        f"Planned risk {usd(p.planned_loss)} (with costs), limit {usd(lim)}",
        mt(p.planned_loss),
        mt(lim),
    )


def _open_risk(r: s.MaxOpenRisk, p: Projection) -> Check:
    lim = r.limit.money(_base(p, r.base))
    if p.open_risk is None:
        return Check(
            False,
            "A position or order without a stop has no defined planned risk",
            "unknown",
            mt(lim),
        )
    return Check(
        p.open_risk <= lim,
        f"Total planned risk {usd(p.open_risk)}, limit {usd(lim)}",
        mt(p.open_risk),
        mt(lim),
    )


def _stop(r: s.RequireStop, p: Projection) -> Check:
    return Check(
        p.has_stop,
        "Has a stop loss" if p.has_stop else "This challenge needs a stop loss on every new trade",
    )


def _rr(r: s.MinRewardRisk, p: Projection) -> Check:
    need = money.text(r.ratio)
    if p.reward_risk is None:
        return Check(False, f"Needs a stop loss and a take profit of at least {need}R", "", need)
    return Check(
        p.reward_risk >= r.ratio,
        f"Planned reward-to-risk {p.reward_risk}, minimum {need}",
        str(p.reward_risk),
        need,
    )


def _trades(r: s.MaxTradesPerSession, p: Projection) -> Check:
    return Check(
        p.session_trades <= r.max,
        f"Trade {p.session_trades} of {r.max} this session"
        if p.session_trades <= r.max
        else f"All {r.max} trades of this session are used or still working",
        str(p.session_trades),
        str(r.max),
    )


def minutes(text: str) -> int:
    h, m = text.split(":")
    return int(h) * 60 + int(m)


def in_window(r: s.TradingWindow, minute: int) -> bool:
    a, b = minutes(r.start), minutes(r.end)
    return a <= minute < b if a < b else minute >= a or minute < b


def _window(r: s.TradingWindow, p: Projection) -> Check:
    now = f"{p.minute_of_day // 60:02d}:{p.minute_of_day % 60:02d}"
    return Check(
        in_window(r, p.minute_of_day),
        f"New trades between {r.start} and {r.end} simulated UTC (now {now})",
        now,
        f"{r.start}-{r.end}",
    )


PRE_TRADE: dict[type, Callable[[Any, Projection], Check]] = {
    s.AllowedInstruments: _instruments,
    s.AllowedOrderTypes: _order_types,
    s.MaxOrderQuantity: _order_qty,
    s.MaxPositionQuantity: _pos_qty,
    s.MaxPositions: _positions,
    s.MaxExposure: _exposure,
    s.MaxLeverage: _leverage,
    s.MaxMarginUsage: _margin,
    s.RiskPerTrade: _risk,
    s.MaxOpenRisk: _open_risk,
    s.RequireStop: _stop,
    s.MinRewardRisk: _rr,
    s.MaxTradesPerSession: _trades,
    s.TradingWindow: _window,
}


def pre_trade(rules: list[Any], p: Projection) -> list[tuple[Any, Check]]:
    """Every pre-trade rule with its result, in the definition's order. An order that adds no
    exposure is never blocked by these rules: reducing risk is always possible."""
    if p.increasing <= 0:
        return []
    return [(r, PRE_TRADE[type(r)](r, p)) for r in rules if type(r) in PRE_TRADE]


# --------------------------------------------------------------------------------- explanations
@dataclass(frozen=True, slots=True)
class Explanation:
    what: str
    how: str
    example: str = ""
    facts: list[tuple[str, str]] = field(default_factory=list)


def _amt(a: s.Amount, base: Decimal, of: str) -> str:
    return usd(a.money(base)) + (f" ({money.text(a.value)}% of {of})" if a.unit == "pct" else "")


def _eq(rule: Any) -> str:
    return (
        "Reaching the threshold exactly counts as a breach."
        if rule.equality_breaches
        else "Reaching the threshold exactly is still allowed; going below it is a breach."
    )


def _measure_text(measure: str) -> str:
    return (
        "Equity is checked on every price update: balance plus the unrealized P&L of open "
        "positions, with longs valued at the bid and shorts at the ask, after commissions. "
        "A breach can happen while a trade is still open."
        if measure == "equity"
        else "Only the balance is checked: closed trades after commissions. Unrealized P&L is not "
        "included."
    )


def _explain_floor(r: Any, initial: Decimal, hour: int) -> Explanation:
    reset = f"{hour:02d}:00 simulated UTC"
    measure = "Equity (includes unrealized P&L)" if r.measure == "equity" else "Balance (realized)"
    if isinstance(r, s.DailyLoss):
        allow = r.limit.money(initial)
        ref = {
            "session_balance": "the balance at the start of the session",
            "session_equity": "the equity at the start of the session",
            "session_higher": "the higher of balance and equity at the start of the session",
            "initial": "the challenge's starting balance",
        }[r.reference]
        base = "the starting balance" if r.pct_base == "initial" else "that reference"
        gains = (
            "Gains made during the session give more room before the threshold is reached."
            if r.gains_extend
            else f"The loss is measured from the session's highest {r.measure}, so gains made "
            "during the session move the threshold up."
        )
        ex_ref = initial * Decimal("1.03") if r.reference != "initial" else initial
        ex = (
            f"If the reference is {usd(ex_ref)} and the allowance {usd(allow)}, the threshold for "
            f"that session is {usd(ex_ref - allow)}."
        )
        return Explanation(
            f"You may not lose {_amt(r.limit, initial, base)} or more in one simulated session.",
            f"The threshold is {ref} minus the allowance. It is set again at {reset}, the start "
            f"of each simulated session. {_measure_text(r.measure)} {gains} {_eq(r)}",
            ex,
            [
                ("Allowance", _amt(r.limit, initial, base)),
                ("Reference", ref[0].upper() + ref[1:]),
                ("Measured on", measure),
                ("Resets at", reset),
                ("Costs", "Commissions count, on both entry and exit"),
            ],
        )
    if isinstance(r, s.StaticDrawdown):
        allow = r.limit.money(initial)
        return Explanation(
            f"The account may never fall {usd(allow)} below where it started.",
            f"The threshold is fixed at {usd(initial - allow)} for the whole phase. It never "
            f"moves, whatever you gain. {_measure_text(r.measure)} {_eq(r)}",
            f"Starting at {usd(initial)}, the threshold is {usd(initial - allow)}. After a profit "
            f"of {usd(allow)} it is still {usd(initial - allow)}, so more room is left.",
            [
                ("Allowance", _amt(r.limit, initial, "the starting balance")),
                ("Threshold", usd(initial - allow)),
                ("Measured on", measure),
                ("Moves", "Never"),
            ],
        )
    allow = r.limit.money(initial)
    cap = r.cap.money(initial)
    captext = (
        "The threshold keeps rising with no upper limit."
        if cap is None
        else f"The threshold stops rising once it reaches {usd(cap)}."
    )
    up = allow * 4 / 3 if allow % 3 == 0 else allow
    peak = initial + up
    thr = peak - allow if cap is None else min(peak - allow, cap)
    facts = [
        ("Allowance", _amt(r.limit, initial, "the starting balance")),
        ("First threshold", usd(initial - allow)),
        ("Trailing cap", "None" if cap is None else usd(cap)),
        ("Measured on", measure),
    ]
    if isinstance(r, s.TrailingDrawdown):
        live = " (including unrealized profit)" if r.peak == "equity" else " (closed trades only)"
        return Explanation(
            f"The account may never fall {usd(allow)} below its highest {r.peak}{live}.",
            f"The threshold follows the highest {r.peak} minus the allowance, on every price "
            f"update. It moves up with new highs and never moves down. {captext} "
            f"{_measure_text(r.measure)} {_eq(r)}",
            f"Starting at {usd(initial)}, the first threshold is {usd(initial - allow)}. If "
            f"{r.peak} peaks at {usd(peak)}, the threshold becomes {usd(thr)}, even if that "
            "profit was never realized.",
            [*facts, ("Moves", f"Up with each new {r.peak} high, at any moment")],
        )
    refname = {
        "balance": "balance",
        "equity": "equity (open positions included)",
        "higher": "balance or equity, whichever is higher",
    }[r.reference]
    return Explanation(
        f"The account may never fall {usd(allow)} below its best end-of-session {refname}.",
        f"The threshold is updated only when a simulated session ends ({reset}): highest closing "
        f"{refname} minus the allowance. During the session it stays still, but it is enforced "
        f"on every price update. {captext} {_measure_text(r.measure)} {_eq(r)}",
        f"Starting at {usd(initial)}, the threshold is {usd(initial - allow)} for the first "
        f"session. If the session closes at {usd(peak)}, the next session's threshold is "
        f"{usd(thr)}. A high during the session that is given back changes nothing.",
        [*facts, ("Moves", f"Only at {reset}")],
    )


def _qty_text(limits: dict[str, Decimal]) -> str:
    return ", ".join(
        f"{sym} {money.text(q)} {s.INSTRUMENTS[sym].trading.quantity_unit}"
        + ("" if q == 1 else "s")
        for sym, q in limits.items()
    )


REDUCE = " Orders that only reduce a position are never blocked by this rule."


def explain(r: Any, initial: Decimal, hour: int = 0) -> Explanation:
    if isinstance(r, s.FLOOR_RULES):
        return _explain_floor(r, initial, hour)
    if isinstance(r, s.ConsecutiveLosses):
        return Explanation(
            f"After {r.max} losing trades in a row in one session, the rule applies.",
            "A trade is a completely closed position, with its commissions. A winning or "
            "break-even trade starts the count again, and so does a new session.",
        )
    if isinstance(r, s.AllowedInstruments):
        return Explanation(
            f"Only these instruments may be traded: {', '.join(r.symbols)}.",
            "Other instruments stay visible in Market Watch, but the server refuses orders in "
            "them.",
        )
    if isinstance(r, s.AllowedOrderTypes):
        return Explanation(
            f"Entry orders must be: {', '.join(t.replace('_', '-') for t in r.types)}.",
            "Protective orders and closing a position are always possible.",
        )
    if isinstance(r, s.MaxOrderQuantity):
        return Explanation(
            f"One order may add at most: {_qty_text(r.limits)}.",
            "Quantities are in each instrument's own unit." + REDUCE,
        )
    if isinstance(r, s.MaxPositionQuantity):
        return Explanation(
            f"A position may be at most: {_qty_text(r.limits)}.",
            "Counts the open position, entry orders that are still working and the new order."
            + REDUCE,
        )
    if isinstance(r, s.MaxPositions):
        return Explanation(
            f"At most {r.max} instrument{'s' if r.max > 1 else ''} held at the same time.",
            "Instruments with a working entry order count too, because that order could fill."
            + REDUCE,
        )
    if isinstance(r, s.MaxExposure):
        what = (
            usd(r.limit.value)
            if r.limit.unit == "amount"
            else f"{money.text(r.limit.value)}% of equity"
        )
        where = "across all instruments" if r.scope == "total" else "in one instrument"
        return Explanation(
            f"Exposure {where} may be at most {what}.",
            "Exposure is the full market value held: price x quantity x contract multiplier. "
            "Working entry orders count." + REDUCE,
        )
    if isinstance(r, s.MaxLeverage):
        return Explanation(
            f"Total exposure may be at most {money.text(r.max)} times your equity.",
            "Leverage used = exposure / equity, counting working entry orders." + REDUCE,
        )
    if isinstance(r, s.MaxMarginUsage):
        return Explanation(
            f"Margin in use may be at most {money.text(r.max_pct)}% of equity.",
            "Counts margin of open positions, margin reserved by working orders and the new "
            "order." + REDUCE,
        )
    if isinstance(r, s.RiskPerTrade):
        base = {"initial": "the starting balance", "balance": "the balance", "equity": "equity"}
        return Explanation(
            f"Each trade may plan to lose at most {_amt(r.limit, initial, base[r.base])}.",
            "Planned risk is the loss if the stop loss filled exactly at its price, plus entry "
            "and exit commissions. It is an estimate: after a price gap a stop can fill at a "
            "worse price, so the real loss can be larger. Adding to a position counts the whole "
            "position." + REDUCE,
            f"With {usd(initial)}, the most a trade may risk is {usd(r.limit.money(initial))}.",
        )
    if isinstance(r, s.MaxOpenRisk):
        return Explanation(
            f"All open trades and working orders together may plan to lose at most "
            f"{_amt(r.limit, initial, r.base)}.",
            "Adds up the loss at the current stop of every open position and working entry."
            + REDUCE,
        )
    if isinstance(r, s.RequireStop):
        change = (
            "You may remove it later."
            if r.allow_remove
            else "Once set it can't be removed while the position is open."
        )
        widen = (
            "You may move it in either direction."
            if r.allow_widen
            else "You may move it closer to the market, but not further away, because that would "
            "increase the planned loss."
        )
        return Explanation(
            "Every new trade needs a stop loss.",
            f"The order must carry its stop. {change} {widen}",
        )
    if isinstance(r, s.MinRewardRisk):
        return Explanation(
            f"The planned reward must be at least {money.text(r.ratio)} times the planned risk.",
            "Needs a stop loss and a take profit. Both sides include estimated commissions.",
        )
    if isinstance(r, s.MaxTradesPerSession):
        return Explanation(
            f"At most {r.max} new trade{'s' if r.max > 1 else ''} per simulated session.",
            "Counts every filled entry, additions to a position included, plus entry orders that "
            "are still working." + REDUCE,
        )
    if isinstance(r, s.TradingWindow):
        return Explanation(
            f"New trades only between {r.start} and {r.end} simulated UTC.",
            "The simulated clock decides, not your device's clock. Entry orders that are still "
            "working when the window closes are cancelled." + REDUCE,
        )
    if isinstance(r, s.MaxHolding):
        h, m = divmod(r.minutes, 60)
        t = (f"{h} h " if h else "") + (f"{m} min" if m else "")
        return Explanation(
            f"A position may stay open for at most {t.strip()} of simulated time.",
            "The time counts from the position's first fill.",
        )
    assert isinstance(r, s.NoOvernight)
    return Explanation(
        "Positions must be closed before the simulated session ends.",
        f"Checked at the session boundary ({hour:02d}:00 simulated UTC) at the last prices of "
        "the session.",
    )


def rule_json(r: Any, initial: Decimal, hour: int) -> dict[str, Any]:
    """The full public description of one rule: nothing important is left to a tooltip."""
    info, ex = RULES[r.type], explain(r, initial, hour)
    return {
        "id": r.id,
        "type": r.type,
        "title": title(r),
        "category": info.category,
        "timing": info.timing,
        "severity": info.severity,
        "what": ex.what,
        "how": ex.how,
        "example": ex.example,
        "facts": [{"label": a, "value": b} for a, b in ex.facts],
        "consequence": r.consequence,
        "consequence_text": s.CONSEQUENCES[r.consequence],
        "lessons": list(info.lessons),
        "labs": list(info.labs),
        "config": r.model_dump(mode="json"),
    }
