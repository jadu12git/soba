"""Personal risk rules of practice accounts: what they mean and how they are checked.

One rule = one entry of :data:`RULES`, with a mode:

* ``off``      the rule isn't active;
* ``warn``     the order review explains that the order breaks the rule; you can still place it;
* ``enforce``  the broker refuses the order.

Every number comes from the broker's own records (ledger, positions, live equity). Three promises
hold for every rule and mode:

* reducing or closing a position, and cancelling an entry order, is always allowed;
* switching a rule on never closes a position or cancels an order;
* the only automatic action is that a waiting ENTRY order which would break an enforced rule at
  the moment it fills is cancelled instead (reason ``risk_rule``).

A "market day" is one simulated UTC day (00:00 to 24:00 of market time, not of your clock).
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from soba.broker.models import RiskSettings

MODES = ("off", "warn", "enforce")


@dataclass(frozen=True, slots=True)
class Rule:
    id: str
    title: str
    definition: str
    includes: str  # what the number contains


RULES: dict[str, Rule] = {
    r.id: r
    for r in (
        Rule(
            "risk_per_trade",
            "Maximum risk per trade",
            "The loss if the stop loss fills at its price, as a share of current equity. An order "
            "without a stop loss has no measurable risk, so an enforced rule refuses it.",
            "Price loss to the stop, plus entry and exit commission. Slippage isn't included.",
        ),
        Rule(
            "open_risk",
            "Maximum total open risk",
            "The planned losses of all open positions at their stop losses plus the new order's, "
            "as a share of current equity. A position without a stop loss can't be measured and "
            "counts as breaking the rule.",
            "Open positions and the new order. Waiting orders count from the moment they fill.",
        ),
        Rule(
            "daily_loss",
            "Maximum loss per market day",
            "Realized: the net result of trades closed today. Equity: today's starting equity "
            "minus equity now. The day starts at 00:00 UTC of market time. With the equity basis, "
            "a rule switched on during the day starts from the equity at that moment.",
            "Realized basis: closed trades and commissions, no open positions. Equity basis: "
            "also the unrealized result of open positions.",
        ),
        Rule(
            "drawdown",
            "Maximum total drawdown",
            "Static: the starting balance of this account period minus equity. Trailing: the "
            "highest equity since the rule was switched on minus equity now.",
            "Closed trades, commissions and the unrealized result of open positions.",
        ),
        Rule(
            "positions",
            "Maximum open positions",
            "The number of instruments with an open position. Adding to one you hold doesn't "
            "count as another.",
            "Open positions. Waiting orders count from the moment they fill.",
        ),
        Rule(
            "leverage",
            "Maximum leverage used",
            "The value of all open positions plus the new order, divided by equity.",
            "Open positions and the new order, valued at current prices.",
        ),
        Rule(
            "exposure",
            "Maximum exposure per instrument",
            "The value of your position in one instrument including the new order.",
            "The open position at its entry price and the new order.",
        ),
        Rule(
            "trades_per_day",
            "Maximum trades per market day",
            "Positions opened since 00:00 UTC of market time. Adding to an open position isn't a "
            "new trade.",
            "Open and closed positions of this account period.",
        ),
        Rule(
            "stop_loss",
            "Stop loss required",
            "An order that opens or adds to a position must have a stop loss. While the rule is "
            "enforced, the stop of an open position can be moved but not removed.",
            "Entry orders and open positions.",
        ),
        Rule(
            "cooldown",
            "Cooldown after a loss",
            "A pause in market time that starts when one closed trade loses at least the amount "
            "you set, or, without an amount, when the daily loss limit is reached (or after any "
            "losing trade if you have no daily limit).",
            "The net result of the closed trade, including commissions.",
        ),
        Rule(
            "plan",
            "Trade plan required",
            "A new position needs a saved plan from the journal attached to the order.",
            "New entry orders. Adding to a position needs a plan too.",
        ),
        Rule(
            "review",
            "Review before the next trade",
            "Your last closed trade in this account must be marked as reviewed in the journal "
            "before you open a new position.",
            "The most recent closed position of this account period.",
        ),
    )
}

# Warning codes of the order review -> the rule they belong to.
CODE_RULE = {
    "limit_stop_required": "stop_loss",
    "limit_risk_per_trade": "risk_per_trade",
    "limit_risk_unknown": "risk_per_trade",
    "limit_positions": "positions",
    "limit_exposure": "exposure",
    "limit_leverage": "leverage",
    "limit_daily_loss": "daily_loss",
    "limit_drawdown": "drawdown",
    "limit_open_risk": "open_risk",
    "limit_trades_per_day": "trades_per_day",
    "limit_cooldown": "cooldown",
    "limit_plan": "plan",
    "limit_review": "review",
}
# Rules looked at again when a waiting entry order is about to fill.
AT_FILL = frozenset(
    {"open_risk", "daily_loss", "drawdown", "positions", "leverage", "exposure"}
    | {"trades_per_day", "cooldown"}
)


def configured(r: RiskSettings, rule: str) -> bool:
    """Whether the rule has the value it needs."""
    return {
        "risk_per_trade": r.max_risk_pct is not None,
        "open_risk": r.max_open_risk_pct is not None,
        "daily_loss": r.max_daily_loss is not None,
        "drawdown": r.max_drawdown is not None,
        "positions": r.max_positions is not None,
        "leverage": r.max_leverage is not None,
        "exposure": r.max_exposure_per_instrument is not None,
        "trades_per_day": r.max_trades_per_day is not None,
        "stop_loss": r.require_stop_loss,
        "cooldown": r.cooldown_minutes is not None,
        "plan": r.require_plan,
        "review": r.require_review,
    }[rule]


def mode(r: RiskSettings, rule: str) -> str:
    """The mode in force. Settings saved before modes existed have one switch for all rules."""
    if not configured(r, rule):
        return "off"
    return r.modes.get(rule, "enforce" if r.enforce else "warn")


def strict(r: RiskSettings, rule: str) -> bool:
    """Enforced by an own mode. The rules' consequences beyond the order itself (a stop loss is
    needed to measure the risk; the stop can't be removed later) came with the modes, so accounts
    that only have the old single switch keep behaving as before until they're saved again."""
    return configured(r, rule) and r.modes.get(rule) == "enforce"


def active(r: RiskSettings, rule: str) -> bool:
    return mode(r, rule) != "off"


def any_enforced(r: RiskSettings) -> bool:
    return any(mode(r, rule) == "enforce" for rule in RULES)


def tracks_equity(r: RiskSettings) -> bool:
    """Whether equity has to be followed tick by tick (a daily start or a highest value)."""
    return (active(r, "daily_loss") and r.daily_loss_basis == "equity") or (
        active(r, "drawdown") and r.drawdown_type == "trailing"
    )


def value(r: RiskSettings, rule: str) -> Any:
    return {
        "risk_per_trade": r.max_risk_pct,
        "open_risk": r.max_open_risk_pct,
        "daily_loss": r.max_daily_loss,
        "drawdown": r.max_drawdown,
        "positions": r.max_positions,
        "leverage": r.max_leverage,
        "exposure": r.max_exposure_per_instrument,
        "trades_per_day": r.max_trades_per_day,
        "stop_loss": r.require_stop_loss or None,
        "cooldown": r.cooldown_minutes,
        "plan": r.require_plan or None,
        "review": r.require_review or None,
    }[rule]


def validate(r: RiskSettings) -> str | None:
    """A readable problem with the numbers, or None."""
    for name, v in (("risk per trade", r.max_risk_pct), ("open risk", r.max_open_risk_pct)):
        if v is not None and not Decimal("0") < v <= Decimal("100"):
            return f"The {name} limit must be more than 0% and at most 100%"
    for name, v in (
        ("daily loss", r.max_daily_loss),
        ("drawdown", r.max_drawdown),
        ("exposure", r.max_exposure_per_instrument),
        ("cooldown loss", r.cooldown_loss),
    ):
        if v is not None and not Decimal("0") < v <= Decimal("1000000000"):
            return f"The {name} limit must be more than 0"
    return None
