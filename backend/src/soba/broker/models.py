"""Brokerage entities and the order state machine.

Orders, executions (fills), positions and closed trades are different things and are modelled
separately:

* an **order** is an instruction ("buy 2 SBX if the ask reaches 4,810");
* an **execution** is one fill of an order at one price;
* a **position** is the net open exposure in one instrument (netting accounts);
* a **trade** is a closed slice of a position: entry, exit, quantity and the result.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from enum import StrEnum
from typing import Any

from soba.broker.money import ZERO


class Side(StrEnum):
    BUY = "buy"
    SELL = "sell"

    @property
    def sign(self) -> int:
        return 1 if self is Side.BUY else -1

    @property
    def opposite(self) -> Side:
        return Side.SELL if self is Side.BUY else Side.BUY


class OrderType(StrEnum):
    MARKET = "market"
    LIMIT = "limit"
    STOP = "stop"
    STOP_LIMIT = "stop_limit"


class TimeInForce(StrEnum):
    GTC = "gtc"  # good till cancelled
    GTD = "gtd"  # good till a simulated date/time
    IOC = "ioc"  # immediate or cancel: first eligible quote only
    FOK = "fok"  # fill or kill: whole quantity on the first eligible quote, or nothing


class OrderRole(StrEnum):
    ENTRY = "entry"  # a normal order (opens, adds to, reduces or reverses a position)
    CLOSE = "close"  # a manual close of (part of) a position; reduce-only
    STOP_LOSS = "stop_loss"  # protective stop attached to a position; reduce-only, OCO
    TAKE_PROFIT = "take_profit"  # protective limit attached to a position; reduce-only, OCO


class OrderStatus(StrEnum):
    CREATED = "created"
    SUBMITTED = "submitted"
    VALIDATING = "validating"
    ACCEPTED = "accepted"
    PENDING = "pending"
    TRIGGERED = "triggered"
    PARTIALLY_FILLED = "partially_filled"
    FILLED = "filled"
    CANCELLATION_PENDING = "cancellation_pending"
    CANCELLED = "cancelled"
    REJECTED = "rejected"
    EXPIRED = "expired"


S = OrderStatus
TRANSITIONS: dict[OrderStatus, frozenset[OrderStatus]] = {
    S.CREATED: frozenset({S.SUBMITTED, S.REJECTED}),
    S.SUBMITTED: frozenset({S.VALIDATING, S.REJECTED}),
    S.VALIDATING: frozenset({S.ACCEPTED, S.REJECTED}),
    S.ACCEPTED: frozenset({S.PENDING, S.REJECTED}),
    S.PENDING: frozenset(
        {S.TRIGGERED, S.PARTIALLY_FILLED, S.FILLED, S.CANCELLATION_PENDING, S.CANCELLED, S.EXPIRED}
    ),
    S.TRIGGERED: frozenset(
        {S.PARTIALLY_FILLED, S.FILLED, S.CANCELLATION_PENDING, S.CANCELLED, S.EXPIRED}
    ),
    S.PARTIALLY_FILLED: frozenset(
        {S.PARTIALLY_FILLED, S.FILLED, S.CANCELLATION_PENDING, S.CANCELLED, S.EXPIRED}
    ),
    S.CANCELLATION_PENDING: frozenset({S.CANCELLED, S.FILLED, S.PARTIALLY_FILLED}),
    S.FILLED: frozenset(),
    S.CANCELLED: frozenset(),
    S.REJECTED: frozenset(),
    S.EXPIRED: frozenset(),
}
TERMINAL = frozenset({S.FILLED, S.CANCELLED, S.REJECTED, S.EXPIRED})
WORKING = frozenset({S.PENDING, S.TRIGGERED, S.PARTIALLY_FILLED})


class InvalidTransition(Exception):
    pass


class RejectCode(StrEnum):
    INSUFFICIENT_MARGIN = "insufficient_margin"
    INVALID_QUANTITY = "invalid_quantity"
    INVALID_PRICE = "invalid_price_increment"
    MISSING_PRICE = "missing_price"
    UNSUPPORTED_ORDER = "unsupported_order_type"
    INVALID_PROTECTION = "invalid_protective_order"
    INVALID_EXPIRY = "invalid_expiry"
    STALE_QUOTE = "stale_market_quote"
    ACCOUNT_RESTRICTED = "account_restricted"
    INSTRUMENT_UNAVAILABLE = "instrument_unavailable"
    RISK_LIMIT = "risk_limit"
    NO_POSITION = "no_position"
    FOK_UNFILLED = "fok_not_filled"
    IOC_UNFILLED = "ioc_not_filled"
    CHALLENGE_RULE = "challenge_rule"  # a rule of the active challenge doesn't allow the order


class AccountType(StrEnum):
    PRACTICE = "practice"
    COMPETITIVE = "competitive"  # one participant of a competition, in one round
    CHALLENGE = "challenge"


class AccountStatus(StrEnum):
    ACTIVE = "active"
    MARGIN_CALL = "margin_call"  # equity below used margin: no new risk
    RESTRICTED = "restricted"  # e.g. a cooldown after a loss limit
    CLOSED = "closed"
    ARCHIVED = "archived"  # put away by its owner; can be restored


class LedgerType(StrEnum):
    INITIAL_CAPITAL = "initial_capital"
    REALIZED_PNL = "realized_pnl"
    COMMISSION = "commission"
    FINANCING = "financing"
    ADJUSTMENT = "adjustment"
    NEGATIVE_BALANCE_PROTECTION = "negative_balance_protection"


class ExitReason(StrEnum):
    MANUAL = "manual"
    PARTIAL = "partial_close"
    OPPOSITE_ORDER = "opposite_order"
    STOP_LOSS = "stop_loss"
    TAKE_PROFIT = "take_profit"
    TRAILING_STOP = "trailing_stop"
    LIQUIDATION = "liquidation"
    ACCOUNT_RESET = "account_reset"
    MARKET_RESET = "market_reset"
    MARKET_ENDED = "market_ended"  # its owner ended a personal practice market
    # (competitions use the challenges' rule engine, so also these three)
    CHALLENGE_BREACH = "challenge_breach"  # closed because an account-level challenge rule broke
    CHALLENGE_RULE = "challenge_rule"  # closed by a challenge restriction (holding time, session)
    CHALLENGE_END = "challenge_end"  # closed because the attempt was withdrawn or expired


@dataclass(slots=True)
class Trailing:
    """Trailing distance for a protective stop. ``mode``: price | ticks | percent."""

    mode: str
    value: Decimal

    def distance_ticks(self, ref_ticks: int, tick_size: Decimal) -> int:
        if self.mode == "ticks":
            return int(self.value)
        if self.mode == "price":
            return int(self.value / tick_size)
        # percent of the reference price, rounded down to whole ticks (never wider than asked)
        return int(Decimal(ref_ticks) * self.value / 100)

    def to_json(self) -> dict[str, str]:
        return {"mode": self.mode, "value": str(self.value)}


@dataclass(slots=True)
class Order:
    id: str
    account_id: str
    period_id: str
    market_id: str
    instance: str
    symbol: str
    side: Side
    type: OrderType
    quantity: Decimal
    tif: TimeInForce = TimeInForce.GTC
    role: OrderRole = OrderRole.ENTRY
    status: OrderStatus = OrderStatus.CREATED
    filled_qty: Decimal = ZERO
    limit_ticks: int | None = None
    stop_ticks: int | None = None
    expire_at: int | None = None  # simulated ms (GTD)
    reduce_only: bool = False
    position_id: str | None = None  # protective/close orders: the position they protect
    oco_group: str | None = None
    # Bracket: protection to put on the position when this entry order fills.
    sl_ticks: int | None = None
    tp_ticks: int | None = None
    trailing: Trailing | None = None
    trail_best: int | None = None  # best reference price seen by a trailing stop
    avg_fill: Decimal | None = None
    eligible_after_seq: int = 0  # only quotes with seq > this may fill the order
    ref_ticks: int | None = None  # the quote the user saw (for slippage), market orders
    reject_code: str | None = None
    reject_message: str | None = None
    cancel_reason: str | None = None
    source: str = "api"
    client_order_id: str | None = None
    plan: dict[str, Any] = field(default_factory=dict)
    seq: int = 0  # account-wide creation order: ties are broken by it
    created_sim: int = 0
    updated_sim: int = 0
    created_at: int = 0  # server wall ms
    updated_at: int = 0

    @property
    def remaining(self) -> Decimal:
        return self.quantity - self.filled_qty

    @property
    def working(self) -> bool:
        return self.status in WORKING

    def transition(self, new: OrderStatus) -> OrderStatus:
        old = self.status
        if new not in TRANSITIONS[old]:
            raise InvalidTransition(f"order {self.id}: {old} -> {new} is not allowed")
        self.status = new
        return old


@dataclass(slots=True)
class Position:
    id: str
    account_id: str
    period_id: str
    market_id: str
    instance: str
    symbol: str
    side: Side  # BUY = long, SELL = short
    quantity: Decimal
    avg_price: Decimal  # average entry price (Decimal, may be between ticks)
    opened_sim: int
    updated_sim: int
    entry_commission: Decimal = ZERO  # entry commissions not yet allocated to closed trades
    commissions: Decimal = ZERO  # all commissions paid on this position
    realized: Decimal = ZERO  # gross realized P&L so far
    initial_margin: Decimal = ZERO
    open_order_id: str | None = None
    # Original plan, kept for the journal even if the stop is moved later.
    initial_sl_ticks: int | None = None
    initial_tp_ticks: int | None = None
    initial_qty: Decimal = ZERO
    best_ticks: int | None = None  # most favourable executable close price seen (MFE)
    worst_ticks: int | None = None  # least favourable (MAE)
    status: str = "open"

    @property
    def long(self) -> bool:
        return self.side is Side.BUY


@dataclass(slots=True)
class Execution:
    id: str
    order_id: str
    account_id: str
    period_id: str
    symbol: str
    side: Side
    quantity: Decimal
    price_ticks: int
    commission: Decimal
    sim_t: int
    quote_seq: int
    position_id: str | None
    realized: Decimal  # gross P&L realized by this fill (0 if it only opened)
    slippage_ticks: int | None  # vs the reference price (positive = worse for the trader)
    reason: str
    created_at: int


@dataclass(slots=True)
class Trade:
    id: str
    account_id: str
    period_id: str
    position_id: str
    symbol: str
    side: Side  # direction of the position that was closed
    quantity: Decimal
    entry_price: Decimal
    exit_ticks: int
    gross: Decimal
    commission: Decimal  # allocated entry commission + this exit's commission
    financing: Decimal
    net: Decimal
    opened_sim: int
    closed_sim: int
    entry_order_id: str | None
    exit_order_id: str | None
    exit_execution_id: str | None
    exit_reason: str
    initial_sl_ticks: int | None
    initial_tp_ticks: int | None
    planned_risk: Decimal | None
    mfe_ticks: int | None
    mae_ticks: int | None
    created_at: int


@dataclass(slots=True)
class LedgerEntry:
    id: str
    account_id: str
    period_id: str
    seq: int
    type: LedgerType
    amount: Decimal
    currency: str
    balance_after: Decimal
    order_id: str | None
    position_id: str | None
    execution_id: str | None
    sim_t: int
    created_at: int
    idempotency_key: str
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class RiskSettings:
    """Optional practice limits. ``modes`` holds off/warn/enforce per rule (see broker/risk.py);
    a rule without one follows ``enforce``, the single switch of earlier versions."""

    max_risk_pct: Decimal | None = None
    max_daily_loss: Decimal | None = None
    max_positions: int | None = None
    max_leverage: int | None = None
    max_exposure_per_instrument: Decimal | None = None
    cooldown_minutes: int | None = None
    require_stop_loss: bool = False
    enforce: bool = False
    max_open_risk_pct: Decimal | None = None
    daily_loss_basis: str = "realized"  # realized | equity
    max_drawdown: Decimal | None = None
    drawdown_type: str = "static"  # static | trailing
    max_trades_per_day: int | None = None
    cooldown_loss: Decimal | None = None
    require_plan: bool = False
    require_review: bool = False
    modes: dict[str, str] = field(default_factory=dict)

    def to_json(self) -> dict[str, Any]:
        def s(v: Decimal | None) -> str | None:
            return None if v is None else str(v)

        return {
            "max_risk_pct": s(self.max_risk_pct),
            "max_daily_loss": s(self.max_daily_loss),
            "max_positions": self.max_positions,
            "max_leverage": self.max_leverage,
            "max_exposure_per_instrument": s(self.max_exposure_per_instrument),
            "cooldown_minutes": self.cooldown_minutes,
            "require_stop_loss": self.require_stop_loss,
            "enforce": self.enforce,
            "max_open_risk_pct": s(self.max_open_risk_pct),
            "daily_loss_basis": self.daily_loss_basis,
            "max_drawdown": s(self.max_drawdown),
            "drawdown_type": self.drawdown_type,
            "max_trades_per_day": self.max_trades_per_day,
            "cooldown_loss": s(self.cooldown_loss),
            "require_plan": self.require_plan,
            "require_review": self.require_review,
            "modes": dict(self.modes),
        }

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> RiskSettings:
        def dd(v: Any) -> Decimal | None:
            return None if v is None else Decimal(str(v))

        return cls(
            max_risk_pct=dd(d.get("max_risk_pct")),
            max_daily_loss=dd(d.get("max_daily_loss")),
            max_positions=d.get("max_positions"),
            max_leverage=d.get("max_leverage"),
            max_exposure_per_instrument=dd(d.get("max_exposure_per_instrument")),
            cooldown_minutes=d.get("cooldown_minutes"),
            require_stop_loss=bool(d.get("require_stop_loss", False)),
            enforce=bool(d.get("enforce", False)),
            max_open_risk_pct=dd(d.get("max_open_risk_pct")),
            daily_loss_basis=str(d.get("daily_loss_basis", "realized")),
            max_drawdown=dd(d.get("max_drawdown")),
            drawdown_type=str(d.get("drawdown_type", "static")),
            max_trades_per_day=d.get("max_trades_per_day"),
            cooldown_loss=dd(d.get("cooldown_loss")),
            require_plan=bool(d.get("require_plan", False)),
            require_review=bool(d.get("require_review", False)),
            modes=dict(d.get("modes") or {}),
        )


@dataclass(slots=True)
class Account:
    id: str
    user_id: str
    name: str
    type: AccountType
    currency: str
    market_id: str
    leverage: int
    initial_balance: Decimal
    status: AccountStatus
    period_id: str
    period_number: int
    created_at: int
    risk: RiskSettings = field(default_factory=RiskSettings)
    cooldown_until_sim: int | None = None

    @property
    def retired(self) -> bool:
        """Closed for good or archived: no orders, not counted as in use."""
        return self.status in (AccountStatus.CLOSED, AccountStatus.ARCHIVED)
