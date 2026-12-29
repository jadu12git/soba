"""The broker: accounts, order management, execution, positions, margin and the ledger.

Concurrency model
-----------------
Every operation that reads or changes brokerage state (an API request, or a batch of market
ticks) runs under one re-entrant lock and inside one database transaction. So an order can
never be cancelled "while" it fills, two orders can never spend the same free margin, and a
stop loss and a manual close can never both close the same quantity: one of them happens
first, and the second sees the result.

If a database write fails, the transaction rolls back and the affected account is reloaded
from the database, so memory never keeps a half-applied operation. Events are published to
WebSocket subscribers only after their transaction commits.

Execution model (documented in docs/broker/PLAN.md)
---------------------------------------------------
* Orders execute only against quotes produced AFTER they were accepted (``seq`` greater than
  the last quote seen at acceptance): never against an older price.
* Market: fills at the next quote's ask (buy) or bid (sell). That price can differ from the
  price on screen when the order was sent (latency slippage, favourable or not).
* Limit: buy fills when ask <= limit, at the ask; sell when bid >= limit, at the bid. It never
  fills worse than the limit. A limit that is already marketable fills on the next quote if it
  is still marketable.
* Stop: buy triggers when ask >= stop, sell when bid <= stop, then fills at that quote's ask/bid,
  which can be beyond the stop after a jump in price (gap slippage).
* Stop-limit: triggers like a stop, then works as a limit order; it can stay unfilled.
* The engine has no order book depth, so every fill is for the whole remaining quantity at
  the touch (bid or ask). No partial fills and no size impact are simulated yet; FOK and IOC
  are therefore exact: they fill completely on the first eligible quote or are cancelled.
"""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
import threading
from collections.abc import Callable, Hashable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal, InvalidOperation
from typing import Any, Protocol

from soba.broker import calc, money
from soba.broker import risk as rules
from soba.broker.errors import BrokerError, conflict, invalid, not_found
from soba.broker.instruments import ACCOUNT_CURRENCY, BrokerInstrument, InstrumentRegistry
from soba.broker.models import (
    Account,
    AccountStatus,
    AccountType,
    Execution,
    ExitReason,
    LedgerEntry,
    LedgerType,
    Order,
    OrderRole,
    OrderStatus,
    OrderType,
    Position,
    RejectCode,
    RiskSettings,
    Side,
    TimeInForce,
    Trade,
    Trailing,
)
from soba.broker.quotes import Quote, QuoteService
from soba.broker.requests import ModifyRequest, OrderRequest, ProtectionRequest, TrailingRequest
from soba.broker.stats import performance as compute_performance
from soba.broker.store import Store
from soba.broker.views import (
    execution_json,
    ledger_json,
    order_json,
    performance_json,
    position_json,
    trade_json,
)
from soba.market.clock import wall_ms
from soba.market.engine import Tick
from soba.market.instruments import InstrumentSpec

log = logging.getLogger(__name__)


def _price_text(x: Decimal, decimals: int) -> str:
    """An average price: at least the instrument's decimals, up to two more when needed."""
    whole, _, frac = format(x, "f").partition(".")
    frac = frac.rstrip("0").ljust(decimals, "0")
    return f"{whole}.{frac}" if frac else whole


def _money_or_none(x: Decimal | None) -> str | None:
    return None if x is None else money.money_text(x)


DEFAULT_BALANCE = Decimal("10000")
MIN_BALANCE = Decimal("100")
MAX_BALANCE = Decimal("10000000")
LEVERAGE_CHOICES = (1, 2, 5, 10, 20, 50, 100)
MAX_PRACTICE_ACCOUNTS = 25  # per person, not counting archived ones
DEFAULT_LEVERAGE = 20
MARGIN_CALL_LEVEL = Decimal("100")  # % : equity below used margin
DAY_MS = 86_400_000
MARK_SAVE_WALL_MS = 5_000
PRIORITY = {
    OrderRole.STOP_LOSS: 0,
    OrderRole.TAKE_PROFIT: 1,
    OrderRole.CLOSE: 2,
    OrderRole.ENTRY: 3,
}


class MarketView(Protocol):
    """What the broker needs from a market (a MarketRuntime adapter, or a test fixture)."""

    @property
    def market_id(self) -> str: ...

    @property
    def instance(self) -> str: ...

    @property
    def specs(self) -> dict[str, InstrumentSpec]: ...

    @property
    def kind(self) -> str: ...

    def sim_now(self) -> int: ...

    def paused(self) -> bool: ...


@dataclass(frozen=True, slots=True)
class OrderReview:
    """What a guard needs to judge an order the broker itself would accept."""

    order_id: str | None  # None in a preview
    symbol: str
    side: Side
    type: OrderType
    quantity: Decimal
    increasing: Decimal  # the part that adds exposure (0 = the order only reduces risk)
    reference: Decimal  # expected fill price
    stop_ticks: int | None
    target_ticks: int | None
    trailing: bool
    planned_loss: Decimal | None  # estimated loss at the stop, costs included
    planned_reward: Decimal | None
    margin: Decimal
    replacing: Order | None  # the working order this request would modify
    metrics: dict[str, Any]
    sim: int
    dry_run: bool


class AccountGuard(Protocol):
    """Extra, server-side account rules (trading challenges) plugged into the broker's own
    pipeline. All methods run under the broker's lock; the ones that write run inside the same
    transaction as the brokerage change, so the two can never disagree."""

    touched: bool  # set by the broker when the account changed since the last ``persist``
    block: str  # under which name ``view`` joins the account summary: challenge | competition

    def review_order(self, st: AccountState, review: OrderReview) -> dict[str, Any]: ...

    def review_protection(
        self, st: AccountState, pos: Position, old_stop: int | None, new_stop: int | None
    ) -> None: ...

    def on_rejected(self, st: AccountState, rejection: Rejection, order: Order | None) -> None: ...

    def before_time(self, st: AccountState, t: int) -> None: ...

    def after_time(self, st: AccountState, t: int, symbols: list[str]) -> None: ...

    def finished(self) -> bool: ...

    def persist(self, st: AccountState) -> None: ...

    def reload(self) -> None: ...

    def on_event(
        self,
        st: AccountState,
        type_: str,
        data: dict[str, Any],
        sim_t: int,
        order_id: str | None,
        position_id: str | None,
    ) -> None: ...

    def view(self, st: AccountState) -> dict[str, Any]: ...


class Publisher(Protocol):
    def publish_latest(self, topic: Hashable, item: Any) -> None: ...

    def publish_final(self, topic: Hashable, item: Any) -> None: ...


@dataclass(frozen=True, slots=True)
class AccountEvent:
    account_id: str
    event: dict[str, Any]


@dataclass(frozen=True, slots=True)
class AccountSnapshot:
    account_id: str
    data: dict[str, Any]


def account_topic(account_id: str) -> tuple[str, str]:
    return ("account", account_id)


@dataclass(slots=True)
class AccountState:
    account: Account
    balance: Decimal
    positions: dict[str, Position] = field(default_factory=dict)  # by symbol
    orders: dict[str, Order] = field(default_factory=dict)  # working orders by id
    ledger_seq: int = 0
    event_seq: int = 0
    order_seq: int = 0
    realized: Decimal = money.ZERO  # gross realized P&L this period
    commissions: Decimal = money.ZERO  # commissions this period (positive number)
    financing: Decimal = money.ZERO
    day: int = -1  # simulated day number of ``day_realized``
    day_realized: Decimal = money.ZERO  # net realized today (P&L - costs)
    # For the equity-based risk rules (broker/risk.py); kept only while such a rule is on.
    equity_day: int = -1
    equity_open: Decimal | None = None  # equity at the start of that market day
    equity_peak: Decimal | None = None  # highest equity since the trailing rule was switched on
    equity_dirty: bool = False


def _new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _hash(obj: object) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()


class Rejection(Exception):
    def __init__(self, code: RejectCode, message: str, rule_id: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.rule_id = rule_id  # the challenge rule that refused the order, if one did


class Broker:
    def __init__(
        self,
        store: Store,
        markets: list[MarketView],
        hub: Publisher | None = None,
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.store = store
        self.hub = hub
        self.wall = wall
        self.lock = threading.RLock()
        self.quotes = QuoteService()
        self.markets = {m.market_id: m for m in markets}
        self.instruments = {m.market_id: InstrumentRegistry(m.specs) for m in markets}
        self.accounts: dict[str, AccountState] = {}
        # Working orders per (market, symbol): only these are looked at on a tick.
        self.book: dict[tuple[str, str], dict[str, Order]] = {}
        # Accounts with an open position per (market, symbol): only these are re-valued.
        self.holders: dict[tuple[str, str], set[str]] = {}
        self._outbox: list[tuple[str, Any, bool]] = []
        # Called after every committed operation with the events it created (the journal uses
        # this). A listener can never undo or block a brokerage operation: errors are logged.
        self._listeners: list[Callable[[str, list[dict[str, Any]]], None]] = []
        # Extra account rules per market (one private market per challenge phase).
        self.guards: dict[str, AccountGuard] = {}
        # Rules per account, for markets that many guarded accounts share (competitions).
        self.account_guards: dict[str, AccountGuard] = {}
        # Who may open accounts in a private practice market (market id -> user id).
        self.market_owners: dict[str, str] = {}
        # Asked for the "plan" and "review" rules: a sentence saying what's missing, or None.
        self.discipline: Callable[[str, Account, str, dict[str, Any]], str | None] | None = None
        self._last_mark_save = 0
        # Simulated depth of the latest quote per (market, symbol), as it is used up by fills.
        # In a competition every account trades against its own copy (third key), so one
        # participant's size never worsens another's price.
        self._depth: dict[tuple[str, str, str], tuple[int, dict[bool, list[list[Any]]]]] = {}
        self.stats = {"ticks": 0, "fills": 0, "duplicate_ticks": 0}
        self._load()

    # ================================================================ loading
    def _load(self) -> None:
        for acc in self.store.load_accounts():
            self._load_account(acc)
        self._settle_stale_instances()
        self._restore_marks()

    def _marked_keys(self) -> set[tuple[str, str]]:
        """(market, symbol) pairs whose price matters to some account."""
        keys = {k for k, holders in self.holders.items() if holders}
        return keys | {k for k, book in self.book.items() if book}

    def _restore_marks(self) -> None:
        """After a restart, value open positions at the last saved price until the first live
        tick arrives (instead of showing no price at all). The restored quote is marked old
        (received at wall time 0), so it can't be traded on, and has sequence -1, so the first
        live tick of the restarted market always replaces it."""
        for mid, sym in self._marked_keys():
            if mid not in self.markets or self.quotes.get(mid, sym) is not None:
                continue
            m = self.store.mark(self.markets[mid].instance, sym)
            if m is not None:
                _seq, t, bid, ask = m
                self.quotes.update(Quote(mid, sym, -1, t, bid, ask, (bid + ask) // 2, 0))

    def _load_account(self, acc: Account) -> AccountState:
        old = self.accounts.get(acc.id)
        if old is not None:
            self._unindex(old)
        seq, bal = self.store.ledger_tail(acc.id)
        st = AccountState(account=acc, balance=bal if bal is not None else money.ZERO)
        st.ledger_seq = seq
        st.event_seq = self.store.max_event_seq(acc.id)
        st.order_seq = self.store.max_order_seq(acc.id)
        entries = self.store.ledger(acc.id, acc.period_id, limit=1_000_000)  # newest first
        # Today's realized result (for the daily loss rule) must survive a restart too: it is
        # rebuilt from the ledger entries of the simulated day of the latest entry.
        st.day = entries[0].sim_t // DAY_MS if entries else -1
        for e in entries:
            today = e.sim_t // DAY_MS == st.day
            if e.type is LedgerType.REALIZED_PNL:
                st.realized += e.amount
            elif e.type is LedgerType.COMMISSION:
                st.commissions -= e.amount
            elif e.type is LedgerType.FINANCING:
                st.financing -= e.amount
            else:
                continue
            if today:
                st.day_realized += e.amount
        if rules.tracks_equity(acc.risk):
            st.equity_day, st.equity_open, st.equity_peak = self.store.load_risk_state(acc.id)
        for p in self.store.open_positions(acc.id):
            st.positions[p.symbol] = p
        for o in self.store.working_orders(acc.id):
            if o.status is OrderStatus.CANCELLATION_PENDING:  # crashed mid-cancel: finish it
                o.transition(OrderStatus.CANCELLED)
                self.store.save_order(o)
                continue
            st.orders[o.id] = o
        self.accounts[acc.id] = st
        self._index(st)
        return st

    def _index(self, st: AccountState) -> None:
        mid = st.account.market_id
        for o in st.orders.values():
            self.book.setdefault((mid, o.symbol), {})[o.id] = o
        for sym in st.positions:
            self.holders.setdefault((mid, sym), set()).add(st.account.id)

    def _unindex(self, st: AccountState) -> None:
        mid = st.account.market_id
        for o in st.orders.values():
            self.book.get((mid, o.symbol), {}).pop(o.id, None)
        for sym in st.positions:
            self.holders.get((mid, sym), set()).discard(st.account.id)

    def _settle_stale_instances(self) -> None:
        """Market-reset policy. A market instance can change (e.g. the practice market is
        regenerated when the server restarts). Positions and orders from an old instance can't
        trade on the new price series, so: pending orders are cancelled, and positions are
        closed at the last price the broker saved for the old instance (exit reason
        "market_reset"). With no saved price, a position closes at its entry price (zero P&L)."""
        for st in list(self.accounts.values()):
            market = self.markets.get(st.account.market_id)
            if market is None:
                continue
            stale_orders = [o for o in st.orders.values() if o.instance != market.instance]
            stale_pos = [p for p in st.positions.values() if p.instance != market.instance]
            if not stale_orders and not stale_pos:
                continue
            with self._atomic(st):
                for o in stale_orders:
                    self._cancel(st, o, "market_reset", market.sim_now())
                for p in stale_pos:
                    mark = self.store.mark(p.instance, p.symbol)
                    inst = self._inst(st, p.symbol)
                    if mark is None:
                        px = inst.to_ticks(money.floor_to_step(p.avg_price, inst.tick_size))
                        quote = Quote(p.market_id, p.symbol, 0, p.updated_sim, px, px, px, 0)
                    else:
                        seq, t, bid, ask = mark
                        quote = Quote(p.market_id, p.symbol, seq, t, bid, ask, (bid + ask) // 2, 0)
                    self._close_now(st, p, p.quantity, quote, ExitReason.MARKET_RESET, "system")
        self._flush()

    # ============================================================ transactions
    @contextmanager
    def _atomic(self, st: AccountState | None = None) -> Iterator[None]:
        with self.lock:
            mark = len(self._outbox)
            try:
                with self.store.tx():
                    yield
                    guard = self._guard(st)
                    if st is not None and guard is not None and guard.touched:
                        guard.persist(st)
            except BaseException:
                del self._outbox[mark:]
                if st is not None:
                    self._load_account(self.store_account(st.account.id))
                    guard = self._guard(st)
                    if guard is not None:
                        guard.reload()
                raise

    def _guard(self, st: AccountState | None) -> AccountGuard | None:
        if st is None:
            return None
        return self.account_guards.get(st.account.id) or self.guards.get(st.account.market_id)

    # ======================================================== attachable markets
    def attach_market(self, market: MarketView) -> None:
        """Add a market after start-up (the Academy's lab markets are created on demand). Its
        accounts, if any were loaded from the store, become tradable again, valued at the last
        saved price until the market's first new tick."""
        with self.lock:
            self.markets[market.market_id] = market
            self.instruments[market.market_id] = InstrumentRegistry(market.specs)
            self._restore_marks()

    def detach_market(self, market_id: str) -> None:
        """Forget a market (its accounts stay in the store). Ticks for it are ignored."""
        with self.lock:
            self.save_marks()
            self.markets.pop(market_id, None)
            self.instruments.pop(market_id, None)
            self.guards.pop(market_id, None)
            self.quotes.reset(market_id)
            self._depth = {k: v for k, v in self._depth.items() if k[0] != market_id}

    def store_account(self, account_id: str) -> Account:
        for a in self.store.load_accounts():
            if a.id == account_id:
                return a
        raise not_found("account")

    def add_listener(self, fn: Callable[[str, list[dict[str, Any]]], None]) -> None:
        """``fn(account_id, events)`` after each committed operation (the transaction is over)."""
        self._listeners.append(fn)

    def _flush(self) -> None:
        out, self._outbox = self._outbox, []
        if self._listeners:
            by_account: dict[str, list[dict[str, Any]]] = {}
            for account_id, item, _final in out:
                if isinstance(item, AccountEvent):
                    by_account.setdefault(account_id, []).append(item.event)
            for account_id, events in by_account.items():
                for fn in self._listeners:
                    try:
                        fn(account_id, events)
                    except Exception:  # the journal must never break trading
                        log.exception("broker listener failed for %s", account_id)
        if self.hub is None:
            return
        for account_id, item, final in out:
            topic = account_topic(account_id)
            if final:
                self.hub.publish_final(topic, item)
            else:
                self.hub.publish_latest(topic, item)

    def _event(
        self,
        st: AccountState,
        type_: str,
        data: dict[str, Any],
        sim_t: int,
        order_id: str | None = None,
        position_id: str | None = None,
    ) -> None:
        st.event_seq += 1
        now = self.wall()
        self.store.insert_event(
            st.account.id, st.event_seq, type_, data, sim_t, now, order_id, position_id
        )
        ev = {
            "seq": st.event_seq,
            "type": type_,
            "order_id": order_id,
            "position_id": position_id,
            "sim_t": sim_t,
            "server_time": now,
            "data": data,
        }
        self._outbox.append((st.account.id, AccountEvent(st.account.id, ev), True))
        guard = self._guard(st)
        if guard is not None:
            guard.touched = True
            guard.on_event(st, type_, data, sim_t, order_id, position_id)

    def _publish_summary(self, st: AccountState) -> None:
        if self.hub is not None:
            snap = AccountSnapshot(st.account.id, self.snapshot_state(st))
            self._outbox.append((st.account.id, snap, False))

    def _post(
        self,
        st: AccountState,
        type_: LedgerType,
        amount: Decimal,
        sim_t: int,
        key: str,
        order_id: str | None = None,
        position_id: str | None = None,
        execution_id: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> LedgerEntry:
        """Append one immutable ledger entry; the balance is the running sum of entries."""
        st.ledger_seq += 1
        st.balance += amount
        e = LedgerEntry(
            id=_new_id("led"),
            account_id=st.account.id,
            period_id=st.account.period_id,
            seq=st.ledger_seq,
            type=type_,
            amount=amount,
            currency=st.account.currency,
            balance_after=st.balance,
            order_id=order_id,
            position_id=position_id,
            execution_id=execution_id,
            sim_t=sim_t,
            created_at=self.wall(),
            idempotency_key=key,
            meta=meta or {},
        )
        self.store.insert_ledger(e)
        day = sim_t // DAY_MS
        if day != st.day:
            st.day, st.day_realized = day, money.ZERO
        if type_ is LedgerType.REALIZED_PNL:
            st.realized += amount
            st.day_realized += amount
        elif type_ is LedgerType.COMMISSION:
            st.commissions -= amount
            st.day_realized += amount
        elif type_ is LedgerType.FINANCING:
            st.financing -= amount
            st.day_realized += amount
        self._event(
            st,
            "ledger",
            {"type": type_.value, "amount": money.money_text(amount), "balance": str(st.balance)},
            sim_t,
            order_id,
            position_id,
        )
        return e

    # ================================================================ helpers
    def _market(self, market_id: str) -> MarketView:
        m = self.markets.get(market_id)
        if m is None:
            raise not_found("market")
        return m

    def _inst(self, st: AccountState, symbol: str) -> BrokerInstrument:
        inst = self.instruments[st.account.market_id].get(symbol)
        if inst is None:
            raise Rejection(RejectCode.INSTRUMENT_UNAVAILABLE, f"No instrument {symbol}")
        return inst

    def _owned(self, user_id: str, account_id: str) -> AccountState:
        st = self.accounts.get(account_id)
        # Someone else's account looks exactly like a missing one: no information leaks.
        if st is None or st.account.user_id != user_id:
            raise not_found("account")
        return st

    def _quote(self, st: AccountState, symbol: str) -> Quote | None:
        return self.quotes.get(st.account.market_id, symbol)

    def _sim_now(self, st: AccountState) -> int:
        return self._market(st.account.market_id).sim_now()

    def _price(self, inst: BrokerInstrument, value: str | None, what: str) -> int | None:
        if value is None:
            return None
        try:
            d = Decimal(str(value))
        except InvalidOperation:
            raise Rejection(RejectCode.INVALID_PRICE, f"{what} is not a number") from None
        if not d.is_finite() or d <= 0:
            raise Rejection(RejectCode.INVALID_PRICE, f"{what} must be a positive price")
        try:
            return inst.to_ticks(d)
        except ValueError:
            raise Rejection(
                RejectCode.INVALID_PRICE,
                f"{what} {value} is not a multiple of the tick size {inst.tick_size}",
            ) from None

    def _mark(self, st: AccountState, p: Position) -> int | None:
        q = self._quote(st, p.symbol)
        return None if q is None else calc.close_price_ticks(p.side, q.bid, q.ask)

    def _unrealized(self, st: AccountState, p: Position) -> Decimal | None:
        mark = self._mark(st, p)
        if mark is None:
            return None
        inst = self._inst(st, p.symbol)
        return money.pnl(calc.gross_pnl(inst, p.side, p.avg_price, inst.price(mark), p.quantity))

    def _position_margin(self, st: AccountState, p: Position, maintenance: bool = False) -> Decimal:
        inst = self._inst(st, p.symbol)
        mark = self._mark(st, p)
        price = inst.price(mark) if mark is not None else p.avg_price
        fn = calc.maintenance_margin if maintenance else calc.initial_margin
        return fn(inst, p.quantity, price, st.account.leverage)

    def _increasing_qty(self, st: AccountState, symbol: str, side: Side, qty: Decimal) -> Decimal:
        """Part of an order of ``qty`` that would add exposure (the rest only reduces)."""
        pos = st.positions.get(symbol)
        if pos is None or pos.side is side:
            return qty
        return max(money.ZERO, qty - pos.quantity)

    def _released_margin(self, st: AccountState, symbol: str, side: Side, qty: Decimal) -> Decimal:
        """Margin freed by the part of an order that closes an opposite position (a reversing
        order first releases the margin of what it closes)."""
        pos = st.positions.get(symbol)
        if pos is None or pos.side is side:
            return money.ZERO
        closing = min(qty, pos.quantity)
        return self._position_margin(st, pos) * closing / pos.quantity

    def _order_ref_ticks(self, st: AccountState, o: Order) -> int | None:
        if o.type is OrderType.LIMIT or o.type is OrderType.STOP_LIMIT:
            return o.limit_ticks
        if o.type is OrderType.STOP:
            return o.stop_ticks
        q = self._quote(st, o.symbol)
        return None if q is None else calc.fill_price_ticks(o.side, q.bid, q.ask)

    def _reserved(self, st: AccountState, exclude: str | None = None) -> Decimal:
        """Margin set aside for working entry orders that would add exposure if filled."""
        total = money.ZERO
        for o in st.orders.values():
            if o.id == exclude or o.reduce_only or o.role is not OrderRole.ENTRY:
                continue
            inc = self._increasing_qty(st, o.symbol, o.side, o.remaining)
            ref = self._order_ref_ticks(st, o)
            if inc > 0 and ref is not None:
                inst = self._inst(st, o.symbol)
                total += calc.initial_margin(inst, inc, inst.price(ref), st.account.leverage)
        return total

    def metrics(
        self, st: AccountState, exclude_order: str | None = None, reserved: bool = True
    ) -> dict[str, Any]:
        unrealized = money.ZERO
        used = money.ZERO
        maint = money.ZERO
        exposure = money.ZERO
        for p in st.positions.values():
            u = self._unrealized(st, p)
            unrealized += u or money.ZERO
            used += self._position_margin(st, p)
            maint += self._position_margin(st, p, maintenance=True)
            inst = self._inst(st, p.symbol)
            mark = self._mark(st, p)
            px = inst.price(mark) if mark is not None else p.avg_price
            exposure += calc.notional(inst, p.quantity, px)
        held = self._reserved(st, exclude_order) if reserved else money.ZERO
        equity = st.balance + unrealized
        free = equity - used - held
        return {
            "balance": st.balance,
            "unrealized": unrealized,
            "equity": equity,
            "used_margin": used,
            "maintenance_margin": maint,
            "reserved_margin": held,
            "free_margin": free,
            "margin_level": calc.margin_level(equity, used),
            "exposure": exposure,
            "buying_power": max(money.ZERO, free) * st.account.leverage,
        }

    # ================================================================ accounts
    def create_account(
        self,
        user_id: str,
        market_id: str,
        name: str = "Practice account",
        initial_balance: Decimal = DEFAULT_BALANCE,
        leverage: int = DEFAULT_LEVERAGE,
        type_: AccountType = AccountType.PRACTICE,
    ) -> dict[str, Any]:
        market = self._market(market_id)
        if type_ is not AccountType.PRACTICE:
            raise invalid(
                "unsupported_account_type",
                "Only practice accounts can be created here (a challenge creates its own account)",
            )
        if market.kind in ("challenge", "competition"):
            raise invalid(
                "challenge_market",
                f"This market belongs to a {market.kind}; it only serves that {market.kind}'s own "
                "accounts",
            )
        if self.market_owners.get(market_id, user_id) != user_id:
            raise not_found("market")
        self._check_balance_leverage(initial_balance, leverage)
        mine = [a for a in self.accounts.values() if a.account.user_id == user_id]
        if (
            sum(a.account.type is AccountType.PRACTICE and not a.account.retired for a in mine)
            >= MAX_PRACTICE_ACCOUNTS
        ):
            raise conflict(
                "too_many_accounts",
                f"You can have {MAX_PRACTICE_ACCOUNTS} practice accounts at a time. Archive one "
                "you no longer use first",
            )
        now = self.wall()
        acc = Account(
            id=_new_id("acc"),
            user_id=user_id,
            name=name.strip()[:60] or "Practice account",
            type=type_,
            currency=ACCOUNT_CURRENCY,
            market_id=market_id,
            leverage=leverage,
            initial_balance=money.pnl(initial_balance),
            status=AccountStatus.ACTIVE,
            period_id=_new_id("per"),
            period_number=1,
            created_at=now,
        )
        st = AccountState(account=acc, balance=money.ZERO)
        with self.lock:
            with self.store.tx():
                self.store.save_account(acc)
                self._open_period(st, market.sim_now())
            self.accounts[acc.id] = st
            self._flush()
        return self.snapshot_state(st)

    def create_managed_account(
        self,
        user_id: str,
        market_id: str,
        name: str,
        initial_balance: Decimal,
        leverage: int,
        type_: AccountType,
        sim: int,
    ) -> AccountState:
        """An account another part of the server owns (a challenge phase). It joins the
        caller's transaction; the caller calls ``_flush`` through :meth:`flush_events` once that
        transaction is over, or :meth:`forget_account` when it failed."""
        self._market(market_id)
        self._check_balance_leverage(initial_balance, leverage)
        acc = Account(
            id=_new_id("acc"),
            user_id=user_id,
            name=name[:60],
            type=type_,
            currency=ACCOUNT_CURRENCY,
            market_id=market_id,
            leverage=leverage,
            initial_balance=money.pnl(initial_balance),
            status=AccountStatus.ACTIVE,
            period_id=_new_id("per"),
            period_number=1,
            created_at=self.wall(),
        )
        st = AccountState(account=acc, balance=money.ZERO)
        with self.lock, self.store.tx():
            self.store.save_account(acc)
            self._open_period(st, sim)
            self.accounts[acc.id] = st
        return st

    def forget_account(self, account_id: str) -> None:
        """Drop an account from memory after the transaction that created it was rolled back."""
        with self.lock:
            st = self.accounts.pop(account_id, None)
            self.account_guards.pop(account_id, None)
            if st is not None:
                self._unindex(st)
            self._outbox = [x for x in self._outbox if x[0] != account_id]

    def flush_events(self) -> None:
        with self.lock:
            self._flush()

    def close_account(self, st: AccountState, exit_reason: ExitReason, why: str, sim: int) -> None:
        """Cancel every order, close every position at the current executable price, and close
        the account for good. Runs inside the caller's ``_atomic``."""
        self.flatten(st, exit_reason, why, sim)
        self._set_status(st, AccountStatus.CLOSED, sim, why)
        self.store.end_period(st.account.period_id, self.wall(), sim, why[:60], st.balance)

    def flatten(self, st: AccountState, exit_reason: ExitReason, why: str, sim: int) -> None:
        """Cancel entry orders, then close all positions at each instrument's current quote."""
        for o in list(st.orders.values()):
            if o.role in (OrderRole.ENTRY, OrderRole.CLOSE):
                self._cancel(st, o, why, sim)
        for p in sorted(st.positions.values(), key=lambda p: (p.opened_sim, p.symbol)):
            q = self._quote(st, p.symbol)
            if q is None:
                raise conflict("no_quote", f"No price for {p.symbol} yet; try again")
            self._close_now(st, p, p.quantity, q, exit_reason, "rules")
        for o in list(st.orders.values()):
            self._cancel(st, o, why, sim)

    @staticmethod
    def _check_balance_leverage(balance: Decimal, leverage: int) -> None:
        if not MIN_BALANCE <= balance <= MAX_BALANCE:
            raise invalid(
                "invalid_balance",
                f"Starting balance must be between {MIN_BALANCE} and {MAX_BALANCE}",
            )
        if leverage not in LEVERAGE_CHOICES:
            raise invalid(
                "invalid_leverage",
                f"Leverage must be one of {', '.join(map(str, LEVERAGE_CHOICES))}",
            )

    def _open_period(self, st: AccountState, sim: int) -> None:
        acc = st.account
        now = self.wall()
        self.store.start_period(
            acc.period_id, acc.id, acc.period_number, acc.initial_balance, now, sim
        )
        st.balance = money.ZERO
        st.realized = st.commissions = st.financing = money.ZERO
        st.day, st.day_realized = -1, money.ZERO
        self._post(
            st,
            LedgerType.INITIAL_CAPITAL,
            acc.initial_balance,
            sim,
            key=f"capital:{acc.period_id}",
            meta={"note": "virtual money, not real funds", "period": acc.period_number},
        )
        self._event(st, "account.period_started", {"period": acc.period_number}, sim)

    def list_accounts(self, user_id: str) -> list[dict[str, Any]]:
        with self.lock:
            return [
                self.summary_state(st)
                for st in self.accounts.values()
                if st.account.user_id == user_id
            ]

    def summary(self, user_id: str, account_id: str) -> dict[str, Any]:
        with self.lock:
            return self.summary_state(self._owned(user_id, account_id))

    def summary_state(self, st: AccountState) -> dict[str, Any]:
        a = st.account
        m = self.metrics(st)
        mt = money.money_text
        level = m["margin_level"]
        return {
            "id": a.id,
            "name": a.name,
            "type": a.type.value,
            "currency": a.currency,
            "market": a.market_id,
            "leverage": a.leverage,
            "status": a.status.value,
            "period_id": a.period_id,
            "period_number": a.period_number,
            "created_at": a.created_at,
            "initial_balance": mt(a.initial_balance),
            "balance": mt(m["balance"]),
            "equity": mt(m["equity"]),
            "unrealized_pnl": mt(m["unrealized"]),
            "realized_pnl": mt(st.realized),
            "net_pnl": mt(m["equity"] - a.initial_balance),
            "return_pct": str(
                ((m["equity"] - a.initial_balance) / a.initial_balance * 100).quantize(
                    Decimal("0.01")
                )
            ),
            "daily_realized_pnl": mt(st.day_realized),
            "used_margin": mt(m["used_margin"]),
            "maintenance_margin": mt(m["maintenance_margin"]),
            "reserved_margin": mt(m["reserved_margin"]),
            "free_margin": mt(m["free_margin"]),
            "margin_level": None if level is None else str(level),
            "margin_level_note": "no margin in use" if level is None else None,
            "buying_power": mt(m["buying_power"]),
            "exposure": mt(m["exposure"]),
            "total_commissions": mt(st.commissions),
            "total_financing": mt(st.financing),
            "open_positions": len(st.positions),
            "working_orders": len(st.orders),
            "risk_settings": a.risk.to_json(),
            "risk_version": _hash(a.risk.to_json())[:16],
            "risk_modes": {k: rules.mode(a.risk, k) for k in rules.RULES},
            "cooldown_until_sim": a.cooldown_until_sim,
            "event_seq": st.event_seq,
            "simulated": True,
        } | self._guard_view(st)

    def _guard_view(self, st: AccountState) -> dict[str, Any]:
        guard = self._guard(st)
        return {} if guard is None else {guard.block: guard.view(st)}

    def snapshot(self, user_id: str, account_id: str) -> dict[str, Any]:
        with self.lock:
            return self.snapshot_state(self._owned(user_id, account_id))

    def snapshot_state(self, st: AccountState) -> dict[str, Any]:
        """Authoritative state for a client to (re)build its view: summary, positions, orders."""
        return {
            "account": self.summary_state(st),
            "positions": [self._position_view(st, p) for p in st.positions.values()],
            "orders": [
                order_json(o, self._inst(st, o.symbol))
                for o in sorted(st.orders.values(), key=lambda o: o.seq)
            ],
            "event_seq": st.event_seq,
        }

    def _protection(self, st: AccountState, p: Position) -> tuple[Order | None, Order | None]:
        sl = tp = None
        for o in st.orders.values():
            if o.position_id == p.id and o.role is OrderRole.STOP_LOSS:
                sl = o
            elif o.position_id == p.id and o.role is OrderRole.TAKE_PROFIT:
                tp = o
        return sl, tp

    def _pnl_at(self, inst: BrokerInstrument, p: Position, ticks: int | None) -> Decimal | None:
        """Estimated net result of closing the whole position at ``ticks``: P&L minus the exit
        commission (the entry commission is already paid). What the chart shows on SL/TP."""
        if ticks is None:
            return None
        px = inst.price(ticks)
        gross = money.pnl(calc.gross_pnl(inst, p.side, p.avg_price, px, p.quantity))
        return gross - calc.commission(inst, p.quantity, px)

    def _position_view(self, st: AccountState, p: Position) -> dict[str, Any]:
        sl, tp = self._protection(st, p)
        inst = self._inst(st, p.symbol)
        sl_ticks = sl.stop_ticks if sl else None
        tp_ticks = tp.limit_ticks if tp else None
        return position_json(
            p,
            inst,
            self._mark(st, p),
            self._unrealized(st, p),
            self._position_margin(st, p),
            sl_ticks,
            tp_ticks,
            sl.trailing.to_json() if sl and sl.trailing else None,
        ) | {
            "pnl_at_stop_loss": _money_or_none(self._pnl_at(inst, p, sl_ticks)),
            "pnl_at_take_profit": _money_or_none(self._pnl_at(inst, p, tp_ticks)),
        }

    def _practice(self, user_id: str, account_id: str) -> AccountState:
        st = self._owned(user_id, account_id)
        if st.account.type is not AccountType.PRACTICE:
            raise conflict(
                "challenge_rules_locked",
                "A challenge or competition account follows its own rules; they can't be changed",
            )
        return st

    def update_risk_settings(
        self,
        user_id: str,
        account_id: str,
        settings: RiskSettings,
        if_version: str | None = None,
    ) -> dict[str, Any]:
        """Replace the account's personal rules. ``if_version`` is the ``risk_version`` the change
        was based on: a rule changed elsewhere in the meantime is a conflict, never overwritten."""
        problem = rules.validate(settings)
        if problem is not None:
            raise invalid("invalid_risk_settings", problem)
        with self.lock:
            st = self._practice(user_id, account_id)
            old = st.account.risk
            if if_version is not None and if_version != _hash(old.to_json())[:16]:
                raise conflict(
                    "risk_changed",
                    "The risk rules of this account were changed somewhere else. Look at the "
                    "current ones before saving yours",
                )
            sim = self._sim_now(st)
            with self._atomic(st):
                st.account.risk = settings
                self._start_tracking(st, old, sim)
                if not rules.active(settings, "cooldown"):
                    st.account.cooldown_until_sim = None
                self.store.save_account(st.account)
                before = {k: rules.mode(old, k) for k in rules.RULES}
                after = {k: rules.mode(settings, k) for k in rules.RULES}
                self._event(
                    st,
                    "account.risk_settings",
                    settings.to_json()
                    | {"mode_changes": {k: [before[k], after[k]] for k in after
                                        if before[k] != after[k]}},
                    sim,
                )  # fmt: skip
                self._publish_summary(st)
            self._flush()
            return self.summary_state(st)

    def risk_status(
        self, user_id: str, account_id: str, settings: RiskSettings | None = None
    ) -> dict[str, Any]:
        """What each rule means, its number right now and what it would restrict: for the current
        rules, or (nothing is saved) for ``settings``."""
        with self.lock:
            st = self._owned(user_id, account_id)
            problem = rules.validate(settings) if settings else None
            if problem is not None:
                raise invalid("invalid_risk_settings", problem)
            r = settings or st.account.risk
            sim = self._sim_now(st)
            base = self.metrics(st)
            breaches = {rules.CODE_RULE[c]: m for c, m in self._account_rules(st, r, base, sim)}
            open_risk = self._open_risk(st)
            mt = money.money_text
            exposure = max(
                (
                    calc.notional(self._inst(st, p.symbol), p.quantity, p.avg_price)
                    for p in st.positions.values()
                ),
                default=money.ZERO,
            )
            equity = base["equity"]
            current: dict[str, str | None] = {
                "open_risk": None
                if open_risk is None or equity <= 0
                else f"{(open_risk / equity * 100).quantize(Decimal('0.01'))}%",
                "daily_loss": mt(self._day_loss(st, r, base, sim)),
                "drawdown": mt(self._drawdown(st, r, base)),
                "positions": str(len(st.positions)),
                "leverage": f"{(base['exposure'] / equity).quantize(Decimal('0.01'))}x"
                if equity > 0
                else None,
                "exposure": mt(exposure),
                "trades_per_day": str(self._trades_today(st, sim)),
            }
            exceeded = dict(breaches)
            if r.max_positions is not None and len(st.positions) > r.max_positions:
                exceeded["positions"] = f"You have {len(st.positions)} open positions."
            if r.max_exposure_per_instrument is not None and (
                exposure > r.max_exposure_per_instrument
            ):
                exceeded["exposure"] = f"Your largest position is worth {mt(exposure)}."
            if r.max_leverage is not None and base["exposure"] > equity * r.max_leverage:
                exceeded["leverage"] = "Your open positions already use more leverage."
            if r.max_open_risk_pct is not None and st.positions:
                if open_risk is None:
                    exceeded["open_risk"] = "An open position has no stop loss."
                elif open_risk > equity * r.max_open_risk_pct / 100:
                    exceeded["open_risk"] = "Your open positions already risk more."
            if r.require_stop_loss:
                bare = [p.symbol for p in st.positions.values() if not self._protection(st, p)[0]]
                if bare:
                    exceeded["stop_loss"] = f"No stop loss on {', '.join(sorted(bare))}."
            out = []
            for rid, rule in rules.RULES.items():
                v = rules.value(r, rid)
                out.append(
                    {
                        "id": rid,
                        "title": rule.title,
                        "definition": rule.definition,
                        "includes": rule.includes,
                        "mode": rules.mode(r, rid),
                        "limit": None if v is None else str(v) if not isinstance(v, bool) else "on",
                        "current": current.get(rid),
                        "exceeded": exceeded.get(rid) if rules.active(r, rid) else None,
                    }
                )
            return {
                "account_id": st.account.id,
                "locked": st.account.type is not AccountType.PRACTICE,
                "rules": out,
                "settings": r.to_json(),
                "version": _hash(st.account.risk.to_json())[:16],
                "equity": mt(equity),
                "market_day": {
                    "starts": "00:00 UTC of market time",
                    "started_sim": sim // DAY_MS * DAY_MS,
                    "ends_sim": (sim // DAY_MS + 1) * DAY_MS,
                },
                "cooldown_until_sim": st.account.cooldown_until_sim
                if (st.account.cooldown_until_sim or 0) > sim
                else None,
                "notes": [
                    "Closing or reducing a position and cancelling an entry order always stay "
                    "possible.",
                    "Switching a rule on doesn't close positions or cancel orders.",
                    "A waiting entry order that would break an enforced rule when it fills is "
                    "cancelled instead.",
                ],
            }

    def rename_account(self, user_id: str, account_id: str, name: str) -> dict[str, Any]:
        clean = " ".join(name.split())[:60]
        if not clean:
            raise invalid("invalid_name", "Give the account a name")
        with self.lock:
            st = self._practice(user_id, account_id)
            with self._atomic(st):
                old, st.account.name = st.account.name, clean
                self.store.save_account(st.account)
                self._event(st, "account.renamed", {"from": old, "to": clean}, self._sim_now(st))
                self._publish_summary(st)
            self._flush()
            return self.summary_state(st)

    def archive_account(self, user_id: str, account_id: str, archived: bool) -> dict[str, Any]:
        """Put a practice account away (it accepts no orders, its records stay readable) or bring
        it back. Only an account without open positions and orders can be archived."""
        with self.lock:
            st = self._practice(user_id, account_id)
            if (st.account.status is AccountStatus.ARCHIVED) == archived:
                return self.summary_state(st)
            if st.account.status is AccountStatus.CLOSED:
                raise conflict("account_closed", "This account is closed for good")
            if archived and (st.positions or st.orders):
                raise conflict(
                    "account_in_use",
                    f"Close its {len(st.positions)} open positions and cancel its "
                    f"{len(st.orders)} working orders first",
                )
            with self._atomic(st):
                self._set_status(
                    st,
                    AccountStatus.ARCHIVED if archived else AccountStatus.ACTIVE,
                    self._sim_now(st),
                    "archived" if archived else "restored",
                )
                self._publish_summary(st)
            self._flush()
            return self.summary_state(st)

    def reset_account(
        self,
        user_id: str,
        account_id: str,
        confirm: bool,
        initial_balance: Decimal | None = None,
        leverage: int | None = None,
    ) -> dict[str, Any]:
        """Reset policy: cancel every working order, close every position immediately at the
        latest quote (exit reason "account_reset"), archive the period with its final balance,
        then start a new period with fresh virtual capital. Nothing is deleted."""
        if not confirm:
            raise invalid("confirmation_required", "Resetting needs confirm: true")
        with self.lock:
            st = self._owned(user_id, account_id)
            if st.account.type is not AccountType.PRACTICE:
                raise conflict(
                    "reset_not_allowed",
                    "Only practice accounts can be reset. To try a challenge again, start a new "
                    "attempt",
                )
            if st.account.retired:
                raise conflict("account_archived", "Restore this account before resetting it")
            new_balance = initial_balance or st.account.initial_balance
            new_leverage = leverage or st.account.leverage
            self._check_balance_leverage(new_balance, new_leverage)
            sim = self._sim_now(st)
            with self._atomic(st):
                for o in list(st.orders.values()):
                    if o.role is OrderRole.ENTRY or o.role is OrderRole.CLOSE:
                        self._cancel(st, o, "account_reset", sim)
                for p in list(st.positions.values()):
                    q = self._quote(st, p.symbol)
                    if q is None:
                        raise conflict("no_quote", f"No price for {p.symbol} yet; try again")
                    self._close_now(st, p, p.quantity, q, ExitReason.ACCOUNT_RESET, "reset")
                for o in list(st.orders.values()):  # protective orders left over
                    self._cancel(st, o, "account_reset", sim)
                old = st.account
                self.store.end_period(old.period_id, self.wall(), sim, "reset", st.balance)
                self._event(
                    st,
                    "account.reset",
                    {"period": old.period_number, "final_balance": money.money_text(st.balance)},
                    sim,
                )
                st.account = replace(
                    old,
                    period_id=_new_id("per"),
                    period_number=old.period_number + 1,
                    initial_balance=money.pnl(new_balance),
                    leverage=new_leverage,
                    status=AccountStatus.ACTIVE,
                    cooldown_until_sim=None,
                )
                st.equity_day, st.equity_open, st.equity_peak = -1, None, None
                self.store.save_account(st.account)
                self._open_period(st, sim)
                self._publish_summary(st)
            self._flush()
            return self.snapshot_state(st)

    # ================================================================== orders
    def preview(self, user_id: str, account_id: str, req: OrderRequest) -> dict[str, Any]:
        """Estimate an order without creating it or changing anything."""
        with self.lock:
            st = self._owned(user_id, account_id)
            try:
                order, est = self._build_and_validate(st, req, dry_run=True)
            except Rejection as r:
                out: dict[str, Any] = {
                    "valid": False,
                    "reject_code": r.code.value,
                    "message": r.message,
                }
                return out | ({"rule_id": r.rule_id} if r.rule_id else {})
            return {"valid": True, "order": order_json(order, self._inst(st, order.symbol))} | est

    def submit(
        self,
        user_id: str,
        account_id: str,
        req: OrderRequest,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Create an order. Repeating a request with the same idempotency key returns the first
        result instead of creating a second order."""
        with self.lock:
            st = self._owned(user_id, account_id)
            req_hash = _hash(req)
            if idempotency_key:
                prior = self.store.idempotent_response(account_id, idempotency_key)
                if prior is not None:
                    if prior[0] != req_hash:
                        raise conflict(
                            "idempotency_mismatch",
                            "This idempotency key was already used for a different request",
                        )
                    resp: dict[str, Any] = json.loads(prior[1])
                    return resp | {"replayed": True}
            sim = self._sim_now(st)
            with self._atomic(st):
                order = self._new_order(st, req, sim)
                self._order_event(st, order, None, sim)
                for nxt in (OrderStatus.SUBMITTED, OrderStatus.VALIDATING):
                    self._transition(st, order, nxt, sim)
                try:
                    _, est = self._build_and_validate(st, req, dry_run=False, order=order)
                except Rejection as r:
                    order.reject_code, order.reject_message = r.code.value, r.message
                    self._transition(st, order, OrderStatus.REJECTED, sim, reason=r.message)
                    guard = self._guard(st)
                    if guard is not None:
                        guard.on_rejected(st, r, order)
                    est = {}
                else:
                    self._transition(st, order, OrderStatus.ACCEPTED, sim)
                    self._transition(st, order, OrderStatus.PENDING, sim)
                    st.orders[order.id] = order
                    self.book.setdefault((st.account.market_id, order.symbol), {})[order.id] = order
                    self.store.save_order(order)
                inst = self.instruments[st.account.market_id].get(order.symbol)
                body: dict[str, Any] = {
                    "order": order_json(order, inst)
                    if inst
                    else {
                        "id": order.id,
                        "symbol": order.symbol,
                        "status": order.status.value,
                        "reject_code": order.reject_code,
                        "reject_message": order.reject_message,
                    },
                    "estimates": {k: v for k, v in est.items() if k != "warnings"},
                    "warnings": est.get("warnings", []),
                }
                if idempotency_key:
                    self.store.save_idempotent(
                        account_id, idempotency_key, req_hash, json.dumps(body), self.wall()
                    )
                self._publish_summary(st)
            self._flush()
            return body

    def _new_order(self, st: AccountState, req: OrderRequest, sim: int) -> Order:
        st.order_seq += 1
        now = self.wall()
        try:
            side = Side(req.side)
        except ValueError:
            side = Side.BUY
        try:
            otype = OrderType(req.type)
        except ValueError:
            otype = OrderType.MARKET
        market = self._market(st.account.market_id)
        o = Order(
            id=_new_id("ord"),
            account_id=st.account.id,
            period_id=st.account.period_id,
            market_id=st.account.market_id,
            instance=market.instance,
            symbol=req.symbol,
            side=side,
            type=otype,
            quantity=req.quantity or money.ZERO,
            source=req.source,
            client_order_id=req.client_order_id,
            plan=dict(req.plan),
            seq=st.order_seq,
            created_sim=sim,
            updated_sim=sim,
            created_at=now,
            updated_at=now,
        )
        self.store.save_order(o)
        return o

    def _build_and_validate(
        self,
        st: AccountState,
        req: OrderRequest,
        dry_run: bool,
        order: Order | None = None,
        replacing: Order | None = None,
    ) -> tuple[Order, dict[str, Any]]:
        """Validate a request and fill in ``order`` (a scratch order when ``dry_run``).
        Raises ``Rejection`` with a structured code; returns the estimates otherwise."""
        acc = st.account
        try:
            side = Side(req.side)
        except ValueError:
            raise Rejection(RejectCode.UNSUPPORTED_ORDER, "side must be 'buy' or 'sell'") from None
        try:
            otype = OrderType(req.type)
        except ValueError:
            raise Rejection(
                RejectCode.UNSUPPORTED_ORDER, f"Unknown order type {req.type}"
            ) from None
        try:
            tif = TimeInForce(req.tif)
        except ValueError:
            raise Rejection(
                RejectCode.UNSUPPORTED_ORDER, f"Unknown time in force {req.tif}"
            ) from None
        inst = self._inst(st, req.symbol)
        t = inst.trading
        market = self._market(acc.market_id)
        sim = market.sim_now()
        if acc.status is AccountStatus.CLOSED:
            raise Rejection(RejectCode.ACCOUNT_RESTRICTED, "This account is closed")
        if acc.status is AccountStatus.ARCHIVED:
            raise Rejection(
                RejectCode.ACCOUNT_RESTRICTED, "This account is archived: restore it to trade"
            )
        quote = self._quote(st, req.symbol)
        if quote is None or self.quotes.is_stale(quote, self.wall(), market.paused()):
            raise Rejection(
                RejectCode.STALE_QUOTE, "No current price for this instrument; try again shortly"
            )

        limit = self._price(inst, req.limit_price, "Limit price")
        stop = self._price(inst, req.stop_price, "Stop price")
        sl = self._price(inst, req.stop_loss, "Stop loss")
        tp = self._price(inst, req.take_profit, "Take profit")
        if otype in (OrderType.LIMIT, OrderType.STOP_LIMIT) and limit is None:
            raise Rejection(RejectCode.MISSING_PRICE, "This order type needs a limit price")
        if otype in (OrderType.STOP, OrderType.STOP_LIMIT) and stop is None:
            raise Rejection(RejectCode.MISSING_PRICE, "This order type needs a stop price")
        if otype is OrderType.MARKET:
            limit = stop = None
        if otype is OrderType.LIMIT:
            stop = None
        if otype is OrderType.STOP:
            limit = None
        exec_now = calc.fill_price_ticks(side, quote.bid, quote.ask)
        if stop is not None:
            # A stop on the wrong side of the market would trigger at once: almost always a
            # mistake (a limit order is what does that), so it is rejected with an explanation.
            if side is Side.BUY and stop <= quote.ask:
                raise Rejection(
                    RejectCode.INVALID_PRICE,
                    f"A buy stop must be above the current ask ({inst.fmt(quote.ask)})",
                )
            if side is Side.SELL and stop >= quote.bid:
                raise Rejection(
                    RejectCode.INVALID_PRICE,
                    f"A sell stop must be below the current bid ({inst.fmt(quote.bid)})",
                )
        if (
            otype is OrderType.STOP_LIMIT
            and limit is not None
            and stop is not None
            and ((side is Side.BUY and limit < stop) or (side is Side.SELL and limit > stop))
        ):
            raise Rejection(
                RejectCode.INVALID_PRICE,
                "A buy stop-limit needs limit >= stop; a sell stop-limit needs limit <= stop",
            )
        if tif is TimeInForce.GTD:
            if req.expire_at is None or req.expire_at <= sim:
                raise Rejection(
                    RejectCode.INVALID_EXPIRY,
                    "Good-till-date needs an expiry later than the current simulated time",
                )
        elif req.expire_at is not None:
            raise Rejection(RejectCode.INVALID_EXPIRY, "Only GTD orders take an expiry")
        if tif in (TimeInForce.IOC, TimeInForce.FOK) and otype not in (
            OrderType.MARKET,
            OrderType.LIMIT,
        ):
            raise Rejection(RejectCode.UNSUPPORTED_ORDER, "IOC and FOK work with market and limit")

        ref = {
            OrderType.MARKET: exec_now,
            OrderType.LIMIT: limit,
            OrderType.STOP: stop,
            OrderType.STOP_LIMIT: limit,
        }[otype]
        assert ref is not None
        if otype is OrderType.LIMIT and limit is not None:
            # If marketable, the fill would be at the current price, which is better than the limit.
            ref = min(limit, exec_now) if side is Side.BUY else max(limit, exec_now)

        # Risk-based sizing (needs a stop loss distance).
        qty = req.quantity
        if req.sizing is not None:
            if sl is None:
                raise Rejection(RejectCode.INVALID_QUANTITY, "Risk-based sizing needs a stop loss")
            equity = self.metrics(st)["equity"]
            budget = (
                req.sizing.value
                if req.sizing.mode == "risk_amount"
                else equity * req.sizing.value / 100
            )
            qty = calc.size_for_risk(inst, budget, inst.price(ref), inst.price(sl), money.ZERO)
            if qty <= 0:
                raise Rejection(
                    RejectCode.INVALID_QUANTITY,
                    "That risk budget is too small for even the minimum size with this stop "
                    "distance",
                )
        if qty is None or qty <= 0:
            raise Rejection(RejectCode.INVALID_QUANTITY, "Quantity must be greater than zero")
        if not money.is_multiple(qty, t.quantity_step):
            raise Rejection(
                RejectCode.INVALID_QUANTITY,
                f"Quantity must be a multiple of {money.text(t.quantity_step)} {t.quantity_unit}s",
            )
        if qty < t.min_quantity or qty > t.max_quantity:
            raise Rejection(
                RejectCode.INVALID_QUANTITY,
                f"Quantity must be between {money.text(t.min_quantity)} and "
                f"{money.text(t.max_quantity)} {t.quantity_unit}s",
            )

        # Bracket levels relative to the expected entry.
        if sl is not None and (
            (side is Side.BUY and sl >= ref) or (side is Side.SELL and sl <= ref)
        ):
            raise Rejection(
                RejectCode.INVALID_PROTECTION,
                "For a buy, the stop loss must be below the entry; for a sell, above it",
            )
        if tp is not None and (
            (side is Side.BUY and tp <= ref) or (side is Side.SELL and tp >= ref)
        ):
            raise Rejection(
                RejectCode.INVALID_PROTECTION,
                "For a buy, the take profit must be above the entry; for a sell, below it",
            )
        trailing = self._trailing(req.trailing)
        if trailing is not None and sl is None:
            dist = trailing.distance_ticks(ref, inst.tick_size)
            sl = ref - dist if side is Side.BUY else ref + dist

        inc = self._increasing_qty(st, req.symbol, side, qty)
        if replacing is not None:
            base = self.metrics(st, exclude_order=replacing.id)
        else:
            base = self.metrics(st)
        ref_price = inst.price(ref)
        margin_needed = (
            calc.initial_margin(inst, inc, ref_price, acc.leverage) if inc > 0 else money.ZERO
        )
        if inc > 0 and acc.status is AccountStatus.MARGIN_CALL:
            raise Rejection(
                RejectCode.ACCOUNT_RESTRICTED,
                "Margin call: only orders that reduce positions are allowed until equity recovers",
            )
        released = self._released_margin(st, req.symbol, side, qty)
        if margin_needed > base["free_margin"] + released:
            raise Rejection(
                RejectCode.INSUFFICIENT_MARGIN,
                f"Needs {money.money_text(margin_needed)} margin, free margin is "
                f"{money.money_text(base['free_margin'] + released)}",
            )

        comm_entry = calc.commission(inst, qty, ref_price)
        est: dict[str, Any] = {
            "estimated_price": inst.fmt(ref),
            "price_basis": "ask" if side is Side.BUY else "bid",
            "quantity": money.text(qty),
            "quantity_unit": t.quantity_unit,
            "notional": money.money_text(calc.notional(inst, qty, ref_price)),
            "margin_required": money.money_text(margin_needed),
            "commission_entry": money.money_text(comm_entry),
            "spread": inst.fmt(quote.spread),
            "spread_cost": money.money_text(
                money.fee(inst.price(quote.spread) * qty * inst.multiplier * inst.conversion_rate)
            ),
            "equity": money.money_text(base["equity"]),
            "free_margin_after": money.money_text(base["free_margin"] + released - margin_needed),
            "bid": inst.fmt(quote.bid),
            "ask": inst.fmt(quote.ask),
            "estimate_note": "Estimates. The fill can be at a different price.",
        }
        loss = reward = None
        if sl is not None:
            loss = (
                money.pnl(-calc.gross_pnl(inst, side, ref_price, inst.price(sl), qty))
                + comm_entry
                + calc.commission(inst, qty, inst.price(sl))
            )
            est["loss_at_stop"] = money.money_text(loss)
            if base["equity"] > 0:
                est["risk_pct_of_equity"] = str(
                    (loss / base["equity"] * 100).quantize(Decimal("0.01"))
                )
        if tp is not None:
            reward = (
                money.pnl(calc.gross_pnl(inst, side, ref_price, inst.price(tp), qty))
                - comm_entry
                - calc.commission(inst, qty, inst.price(tp))
            )
            est["reward_at_target"] = money.money_text(reward)
        if loss and reward is not None and loss > 0:
            est["risk_reward"] = str((reward / loss).quantize(Decimal("0.01")))

        warnings = self._risk_review(
            st, inst, side, qty, inc, ref_price, sl, loss, base, sim, req.plan, replacing
        )
        warnings = warnings + self._book_estimate(
            st, inst, req.symbol, side, otype, limit, qty, quote, est
        )
        est["warnings"] = [{"code": c, "message": m} for c, m in warnings]
        blocking = self._blocking(acc, warnings)
        if blocking:
            raise Rejection(RejectCode.RISK_LIMIT, blocking[0])

        guard = self._guard(st)
        if guard is not None:
            est["challenge"] = guard.review_order(
                st,
                OrderReview(
                    order_id=order.id if order is not None and not dry_run else None,
                    symbol=req.symbol,
                    side=side,
                    type=otype,
                    quantity=qty,
                    increasing=inc,
                    reference=ref_price,
                    stop_ticks=sl,
                    target_ticks=tp,
                    trailing=trailing is not None,
                    planned_loss=loss,
                    planned_reward=reward,
                    margin=margin_needed,
                    replacing=replacing,
                    metrics=base,
                    sim=sim,
                    dry_run=dry_run,
                ),
            )
            est["warnings"] += est["challenge"].get("warnings", [])

        target = order or Order(
            id="preview",
            account_id=acc.id,
            period_id=acc.period_id,
            market_id=acc.market_id,
            instance=market.instance,
            symbol=req.symbol,
            side=side,
            type=otype,
            quantity=qty,
        )
        target.side, target.type, target.tif, target.quantity = side, otype, tif, qty
        target.limit_ticks, target.stop_ticks = limit, stop
        target.sl_ticks, target.tp_ticks, target.trailing = sl, tp, trailing
        target.expire_at = req.expire_at
        target.eligible_after_seq = quote.seq
        target.ref_ticks = exec_now
        if not dry_run:
            target.plan = {
                **target.plan,
                "entry": inst.fmt(ref),
                "stop_loss": inst.fmt(sl) if sl is not None else None,
                "take_profit": inst.fmt(tp) if tp is not None else None,
                "planned_risk": money.money_text(loss) if loss is not None else None,
                "quote_bid": inst.fmt(quote.bid),
                "quote_ask": inst.fmt(quote.ask),
                # What the broker knew when it accepted the order, kept for the journal: equity,
                # the estimated risk as a share of it, and every practice-rule warning shown.
                "equity": money.money_text(base["equity"]),
                "risk_pct_of_equity": est.get("risk_pct_of_equity"),
                "quantity": money.text(qty),
                "est_entry_commission": money.money_text(comm_entry),
                "risk_warnings": [{"code": c, "message": m} for c, m in warnings],
            }
        return target, est

    @staticmethod
    def _trailing(req: TrailingRequest | None) -> Trailing | None:
        if req is None:
            return None
        if req.mode not in ("price", "ticks", "percent"):
            raise Rejection(
                RejectCode.INVALID_PROTECTION, "Trailing mode must be price, ticks or percent"
            )
        if req.value <= 0 or (req.mode == "percent" and req.value >= 50):
            raise Rejection(RejectCode.INVALID_PROTECTION, "Trailing distance must be positive")
        if req.mode == "ticks" and req.value != req.value.to_integral_value():
            raise Rejection(RejectCode.INVALID_PROTECTION, "A tick distance must be whole ticks")
        return Trailing(req.mode, req.value)

    @staticmethod
    def _blocking(acc: Account, found: list[tuple[str, str]]) -> list[str]:
        """The messages of broken rules that are enforced (all of them outside practice)."""
        return [
            m
            for c, m in found
            if c in rules.CODE_RULE
            and (
                acc.type is not AccountType.PRACTICE
                or rules.mode(acc.risk, rules.CODE_RULE[c]) == "enforce"
            )
        ]

    # ------------------------------------------------- numbers behind the rules
    def _track_equity(self, st: AccountState, sim: int, equity: Decimal | None = None) -> None:
        """Follow the start of the market day and the highest equity (see broker/risk.py)."""
        if not rules.tracks_equity(st.account.risk):
            return
        now = equity if equity is not None else self.metrics(st, reserved=False)["equity"]
        day = sim // DAY_MS
        if day != st.equity_day or st.equity_open is None:
            st.equity_day, st.equity_open, st.equity_dirty = day, now, True
        if st.equity_peak is None or now > st.equity_peak:
            st.equity_peak, st.equity_dirty = now, True

    def _start_tracking(self, st: AccountState, old: RiskSettings, sim: int) -> None:
        new = st.account.risk

        def trailing(r: RiskSettings) -> bool:
            return rules.active(r, "drawdown") and r.drawdown_type == "trailing"

        def daily(r: RiskSettings) -> bool:
            return rules.active(r, "daily_loss") and r.daily_loss_basis == "equity"

        if not (trailing(old) and trailing(new)):
            st.equity_peak = None
        if not (daily(old) and daily(new)):
            st.equity_day, st.equity_open = -1, None
        self._track_equity(st, sim)
        self._save_equity(st)

    def _save_equity(self, st: AccountState) -> None:
        self.store.save_risk_state(st.account.id, st.equity_day, st.equity_open, st.equity_peak)
        st.equity_dirty = False

    def _day_loss(
        self, st: AccountState, r: RiskSettings, base: dict[str, Any], sim: int
    ) -> Decimal:
        day = sim // DAY_MS
        if r.daily_loss_basis == "equity":
            start = st.equity_open if st.equity_day == day else None
            equity: Decimal = base["equity"]
            return equity * 0 if start is None else start - equity
        return -(st.day_realized if st.day == day else money.ZERO)

    @staticmethod
    def _drawdown(st: AccountState, r: RiskSettings, base: dict[str, Any]) -> Decimal:
        equity: Decimal = base["equity"]
        if r.drawdown_type == "trailing":
            return max(st.equity_peak or equity, equity) - equity
        return st.account.initial_balance - equity

    def _trades_today(self, st: AccountState, sim: int) -> int:
        return self.store.positions_opened_since(
            st.account.id, st.account.period_id, sim // DAY_MS * DAY_MS
        )

    def _open_risk(self, st: AccountState) -> Decimal | None:
        """Planned loss of all open positions at their stops; None when one has no stop."""
        total = money.ZERO
        for p in st.positions.values():
            sl, _ = self._protection(st, p)
            net = self._pnl_at(self._inst(st, p.symbol), p, sl.stop_ticks if sl else None)
            if net is None:
                return None
            total += max(money.ZERO, -net)
        return total

    def _account_rules(
        self, st: AccountState, r: RiskSettings, base: dict[str, Any], sim: int
    ) -> list[tuple[str, str]]:
        """Rules about the state of the account, whatever the order is."""
        out: list[tuple[str, str]] = []
        mt = money.money_text
        if rules.active(r, "daily_loss") and r.max_daily_loss is not None:
            lost = self._day_loss(st, r, base, sim)
            if lost >= r.max_daily_loss:
                what = "equity loss" if r.daily_loss_basis == "equity" else "realized loss"
                out.append(
                    (
                        "limit_daily_loss",
                        f"Today's {what} ({mt(lost)}) has reached your "
                        f"{mt(r.max_daily_loss)} daily limit.",
                    )
                )
        if rules.active(r, "drawdown") and r.max_drawdown is not None:
            down = self._drawdown(st, r, base)
            if down >= r.max_drawdown:
                since = "highest equity" if r.drawdown_type == "trailing" else "starting balance"
                out.append(
                    (
                        "limit_drawdown",
                        f"Equity is {mt(down)} below your {since}; your limit is "
                        f"{mt(r.max_drawdown)}.",
                    )
                )
        until = st.account.cooldown_until_sim
        if rules.active(r, "cooldown") and until is not None and sim < until:
            left = -(-(until - sim) // 60_000)
            out.append(
                (
                    "limit_cooldown",
                    f"Your cooldown after a loss runs for {left} more market minutes.",
                )
            )
        return out

    def _start_cooldown(self, st: AccountState, net: Decimal, sim: int) -> None:
        """A closed trade with result ``net`` may start the cooldown the user set up."""
        r = st.account.risk
        if (
            st.account.type is not AccountType.PRACTICE
            or r.cooldown_minutes is None
            or not rules.active(r, "cooldown")
            or net >= 0
        ):
            return
        if r.cooldown_loss is not None:
            due = -net >= r.cooldown_loss
        elif r.max_daily_loss is not None:
            due = self._day_loss(st, r, self.metrics(st), sim) >= r.max_daily_loss
        else:
            due = True
        if due:
            until = sim + r.cooldown_minutes * 60_000
            st.account.cooldown_until_sim = max(until, st.account.cooldown_until_sim or 0)
            self.store.save_account(st.account)
            self._event(
                st,
                "account.cooldown",
                {
                    "until_sim": st.account.cooldown_until_sim,
                    "minutes": r.cooldown_minutes,
                    "loss": money.money_text(-net),
                },
                sim,
            )

    def _breaks_rule_at_fill(self, st: AccountState, o: Order, q: Quote, price: int) -> str | None:
        """A waiting entry order was checked when it was placed; the account may have changed
        since. Sizes get 1% room, so a market order isn't lost to one tick of slippage."""
        r = st.account.risk
        if st.account.type is not AccountType.PRACTICE or not rules.any_enforced(r):
            return None
        inc = self._increasing_qty(st, o.symbol, o.side, o.remaining)
        if inc <= 0:
            return None
        inst = self._inst(st, o.symbol)
        px = inst.price(price)
        loss = None
        if o.sl_ticks is not None:
            loss = money.pnl(
                -calc.gross_pnl(inst, o.side, px, inst.price(o.sl_ticks), inc)
            ) + 2 * calc.commission(inst, inc, px)
        room = Decimal("0.99")
        found = self._risk_review(
            st, inst, o.side, o.remaining, inc * room, px, o.sl_ticks,
            None if loss is None else loss * room,
            self.metrics(st, exclude_order=o.id), q.t, o.plan, o, at_fill=True,
        )  # fmt: skip
        blocking = self._blocking(
            st.account, [x for x in found if rules.CODE_RULE.get(x[0]) in rules.AT_FILL]
        )
        return blocking[0] if blocking else None

    def _risk_review(
        self,
        st: AccountState,
        inst: BrokerInstrument,
        side: Side,
        qty: Decimal,
        inc: Decimal,
        ref_price: Decimal,
        sl: int | None,
        loss: Decimal | None,
        base: dict[str, Any],
        sim: int,
        plan: dict[str, Any],
        replacing: Order | None = None,
        at_fill: bool = False,
    ) -> list[tuple[str, str]]:
        """Educational checks. Codes starting with ``limit_`` break one of the account's own rules
        (refused when that rule is enforced); the others are always just warnings."""
        out: list[tuple[str, str]] = []
        r = st.account.risk
        equity: Decimal = base["equity"]
        if inc <= 0:
            return out  # reducing risk is always fine

        def on(rule: str) -> bool:
            return rules.active(r, rule)

        if sl is None:
            code = "limit_stop_required" if on("stop_loss") else "no_stop_loss"
            out.append(
                (
                    code,
                    "No stop loss: nothing limits the loss if the price moves against you.",
                )
            )
            if rules.strict(r, "risk_per_trade"):
                out.append(
                    (
                        "limit_risk_unknown",
                        "Without a stop loss the risk of this order can't be measured against "
                        f"your {r.max_risk_pct}% per-trade limit.",
                    )
                )
        if on("risk_per_trade") and r.max_risk_pct is not None and loss is not None and equity > 0:
            pct = loss / equity * 100
            if pct > r.max_risk_pct:
                out.append(
                    (
                        "limit_risk_per_trade",
                        f"Risks {pct.quantize(Decimal('0.1'))}% of equity, above your "
                        f"{r.max_risk_pct}% per-trade limit.",
                    )
                )
        if on("open_risk") and r.max_open_risk_pct is not None and equity > 0:
            held = self._open_risk(st)
            if held is None or loss is None:
                out.append(
                    (
                        "limit_open_risk",
                        "Your total open risk can't be measured: "
                        + (
                            "this order has no stop loss."
                            if loss is None
                            else "an open position has no stop loss."
                        ),
                    )
                )
            elif (held + loss) / equity * 100 > r.max_open_risk_pct:
                pct = (held + loss) / equity * 100
                out.append(
                    (
                        "limit_open_risk",
                        f"All open trades together would risk {pct.quantize(Decimal('0.1'))}% of "
                        f"equity, above your {r.max_open_risk_pct}% limit.",
                    )
                )
        new_position = inst.symbol not in st.positions
        if (
            on("positions")
            and r.max_positions is not None
            and new_position
            and len(st.positions) >= r.max_positions
        ):
            out.append(
                (
                    "limit_positions",
                    f"You already have {len(st.positions)} open positions (limit "
                    f"{r.max_positions}).",
                )
            )
        if on("trades_per_day") and r.max_trades_per_day is not None and new_position:
            n = self._trades_today(st, sim)
            if n >= r.max_trades_per_day and (replacing is None or at_fill):
                out.append(
                    (
                        "limit_trades_per_day",
                        f"You already opened {n} trades this market day (limit "
                        f"{r.max_trades_per_day}).",
                    )
                )
        new_exposure = calc.notional(inst, inc, ref_price)
        if on("exposure") and r.max_exposure_per_instrument is not None:
            pos = st.positions.get(inst.symbol)
            cur = calc.notional(inst, pos.quantity, pos.avg_price) if pos else money.ZERO
            if cur + new_exposure > r.max_exposure_per_instrument:
                out.append(
                    (
                        "limit_exposure",
                        f"Exposure in {inst.symbol} would exceed your "
                        f"{money.money_text(r.max_exposure_per_instrument)} limit.",
                    )
                )
        if on("leverage") and r.max_leverage is not None and equity > 0:
            lev = (base["exposure"] + new_exposure) / equity
            if lev > r.max_leverage:
                out.append(
                    (
                        "limit_leverage",
                        f"Total exposure would be {lev.quantize(Decimal('0.1'))}x your equity, "
                        f"above your {r.max_leverage}x practice limit.",
                    )
                )
        if replacing is None or at_fill:
            out += self._account_rules(st, r, base, sim)
        if replacing is None and not at_fill:
            for rule in ("plan", "review"):
                if not on(rule):
                    continue
                try:
                    missing = (
                        "The trade journal isn't available, so this rule can't be checked."
                        if self.discipline is None
                        else self.discipline(rule, st.account, inst.symbol, plan)
                    )
                except Exception:  # an enforced rule never turns itself off
                    log.exception("the %s rule could not be checked", rule)
                    missing = "The trade journal isn't available, so this rule can't be checked."
                if missing is not None:
                    out.append((f"limit_{rule}", missing))
        if equity > 0 and new_exposure + base["exposure"] > equity * 10:
            out.append(
                (
                    "high_exposure",
                    "Total exposure would be more than 10x your equity: a small move against "
                    "you is a large share of the account.",
                )
            )
        if equity > 0 and (
            base["free_margin"] - calc.initial_margin(inst, inc, ref_price, st.account.leverage)
        ) < equity * Decimal("0.2"):
            out.append(
                (
                    "low_free_margin",
                    "Less than 20% of equity would stay free: a move against you could "
                    "trigger a margin call.",
                )
            )
        pos = st.positions.get(inst.symbol)
        if pos is not None and pos.side is side:
            out.append(
                (
                    "adding_to_position",
                    f"This adds to your existing {inst.symbol} position, concentrating risk "
                    "in one instrument.",
                )
            )
        return out

    def modify_order(
        self, user_id: str, account_id: str, order_id: str, req: ModifyRequest
    ) -> dict[str, Any]:
        with self.lock:
            st = self._owned(user_id, account_id)
            o = st.orders.get(order_id)
            if o is None:
                raise self._order_gone(st, order_id)
            if o.role is not OrderRole.ENTRY:
                raise invalid(
                    "use_position_protection",
                    "Change a stop loss or take profit through the position's protection",
                )
            inst = self._inst(st, o.symbol)
            new = OrderRequest(
                symbol=o.symbol,
                side=o.side.value,
                type=o.type.value,
                quantity=req.quantity if req.quantity is not None else o.quantity,
                limit_price=req.limit_price
                if req.limit_price is not None
                else (inst.fmt(o.limit_ticks) if o.limit_ticks is not None else None),
                stop_price=req.stop_price
                if req.stop_price is not None
                else (inst.fmt(o.stop_ticks) if o.stop_ticks is not None else None),
                tif=o.tif.value,
                expire_at=req.expire_at if req.expire_at is not None else o.expire_at,
                stop_loss=req.stop_loss
                if "stop_loss" in req.fields
                else (inst.fmt(o.sl_ticks) if o.sl_ticks is not None else None),
                take_profit=req.take_profit
                if "take_profit" in req.fields
                else (inst.fmt(o.tp_ticks) if o.tp_ticks is not None else None),
                trailing=TrailingRequest(o.trailing.mode, o.trailing.value) if o.trailing else None,
            )
            if o.type is OrderType.STOP_LIMIT and o.status is OrderStatus.TRIGGERED:
                raise conflict("order_triggered", "A triggered stop-limit can only be cancelled")
            scratch = replace(o)
            try:
                self._build_and_validate(st, new, dry_run=True, order=scratch, replacing=o)
            except Rejection as r:
                self._note_rejection(st, r)
                raise invalid(r.code.value, r.message) from None
            sim = self._sim_now(st)
            with self._atomic(st):
                before = order_json(o, inst)
                o.quantity, o.limit_ticks, o.stop_ticks = (
                    scratch.quantity,
                    scratch.limit_ticks,
                    scratch.stop_ticks,
                )
                o.sl_ticks, o.tp_ticks, o.expire_at = (
                    scratch.sl_ticks,
                    scratch.tp_ticks,
                    scratch.expire_at,
                )
                # A modified order is a new instruction: it waits for the next quote again.
                o.eligible_after_seq = scratch.eligible_after_seq
                o.updated_sim, o.updated_at = sim, self.wall()
                self.store.save_order(o)
                after = order_json(o, inst)
                changed = {
                    k: after[k] for k in after if after[k] != before[k] and k != "updated_at"
                }
                self._event(st, "order.modified", {"changes": changed}, sim, o.id, o.position_id)
                self._publish_summary(st)
            self._flush()
            return order_json(o, inst)

    def _note_rejection(self, st: AccountState, r: Rejection) -> None:
        """Let the guard record a refused change (new orders are recorded with the order)."""
        guard = self._guard(st)
        if guard is not None and r.rule_id is not None:
            with self._atomic(st):
                guard.on_rejected(st, r, None)
            self._flush()

    def _order_gone(self, st: AccountState, order_id: str) -> BrokerError:
        for o in self.store.orders(st.account.id, limit=100_000):
            if o.id == order_id:
                return conflict(
                    "order_not_working", f"The order is already {o.status.value} and can't change"
                )
        return not_found("order")

    def cancel_order(self, user_id: str, account_id: str, order_id: str) -> dict[str, Any]:
        with self.lock:
            st = self._owned(user_id, account_id)
            o = st.orders.get(order_id)
            if o is None:
                raise self._order_gone(st, order_id)
            if o.role is OrderRole.STOP_LOSS:
                pos = st.positions.get(o.symbol)
                if pos is not None:
                    try:
                        inst = self._inst(st, o.symbol)
                        self._protection_rules(st, inst, pos, o.stop_ticks, None)
                    except Rejection as r:
                        raise invalid(r.code.value, r.message) from None
            sim = self._sim_now(st)
            with self._atomic(st):
                self._cancel(st, o, "user", sim)
                self._publish_summary(st)
            self._flush()
            return order_json(o, self._inst(st, o.symbol))

    def _cancel(self, st: AccountState, o: Order, reason: str, sim: int) -> None:
        if not o.working:
            return
        o.cancel_reason = reason
        self._transition(st, o, OrderStatus.CANCELLATION_PENDING, sim, reason=reason)
        self._transition(st, o, OrderStatus.CANCELLED, sim, reason=reason)
        self._drop(st, o)

    def _drop(self, st: AccountState, o: Order) -> None:
        st.orders.pop(o.id, None)
        self.book.get((st.account.market_id, o.symbol), {}).pop(o.id, None)

    def _transition(
        self,
        st: AccountState,
        o: Order,
        new: OrderStatus,
        sim: int,
        reason: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        old = o.transition(new)
        o.updated_sim, o.updated_at = sim, self.wall()
        self.store.save_order(o)
        self._order_event(st, o, old, sim, reason, extra)

    def _order_event(
        self,
        st: AccountState,
        o: Order,
        old: OrderStatus | None,
        sim: int,
        reason: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        data: dict[str, Any] = {
            "from": old.value if old else None,
            "to": o.status.value,
            "symbol": o.symbol,
            "side": o.side.value,
            "type": o.type.value,
            "role": o.role.value,
            "quantity": money.text(o.quantity),
            "filled": money.text(o.filled_qty),
        }
        if reason:
            data["reason"] = reason
        if o.reject_code and o.status is OrderStatus.REJECTED:
            data["reject_code"] = o.reject_code
        if extra:
            data.update(extra)
        self._event(st, "order", data, sim, o.id, o.position_id)

    # ============================================================== positions
    def set_protection(
        self, user_id: str, account_id: str, position_id: str, req: ProtectionRequest
    ) -> dict[str, Any]:
        """Add, move or remove a position's stop loss / take profit / trailing stop.

        Checked against the CURRENT market, not the entry: a long's stop must be below the bid
        (or it would fire at once) but may be above the entry to lock in profit."""
        with self.lock:
            st = self._owned(user_id, account_id)
            pos = next((p for p in st.positions.values() if p.id == position_id), None)
            if pos is None:
                raise not_found("open position")
            inst = self._inst(st, pos.symbol)
            q = self._quote(st, pos.symbol)
            if q is None:
                raise conflict("no_quote", "No current price yet")
            mark = calc.close_price_ticks(pos.side, q.bid, q.ask)
            sl_cur, tp_cur = self._protection(st, pos)
            try:
                sl = sl_cur.stop_ticks if sl_cur else None
                tp = tp_cur.limit_ticks if tp_cur else None
                trailing = sl_cur.trailing if sl_cur else None
                if "stop_loss" in req.fields:
                    if req.stop_loss == "breakeven":
                        sl = self._breakeven(inst, pos)
                    else:
                        sl = self._price(inst, req.stop_loss, "Stop loss")
                if "take_profit" in req.fields:
                    tp = self._price(inst, req.take_profit, "Take profit")
                if "trailing" in req.fields:
                    trailing = self._trailing(req.trailing)
                    if trailing is not None and sl is None:
                        d = trailing.distance_ticks(mark, inst.tick_size)
                        sl = mark - d if pos.long else mark + d
                if sl is None:
                    trailing = None
                self._check_protection(inst, pos, mark, sl, tp)
                self._protection_rules(st, inst, pos, sl_cur.stop_ticks if sl_cur else None, sl)
                guard = self._guard(st)
                if guard is not None:
                    guard.review_protection(st, pos, sl_cur.stop_ticks if sl_cur else None, sl)
            except Rejection as r:
                self._note_rejection(st, r)
                raise invalid(r.code.value, r.message) from None
            sim = self._sim_now(st)
            with self._atomic(st):
                self._apply_protection(st, pos, sl, tp, trailing, sim, q.seq)
                self._publish_summary(st)
            self._flush()
            return self._position_view(st, pos)

    def _protection_rules(
        self, st: AccountState, inst: BrokerInstrument, pos: Position, old: int | None,
        new: int | None,
    ) -> None:  # fmt: skip
        """Enforced personal rules can't be walked around after the fill: no removing a required
        stop and no moving it further away than the risk limit. Tightening is always fine."""
        r = st.account.risk
        if st.account.type is not AccountType.PRACTICE or old is None or new == old:
            return
        if new is None:
            for rule, why in (
                ("stop_loss", "requires a stop loss"),
                ("risk_per_trade", "limits the risk per trade"),
                ("open_risk", "limits your total open risk"),
            ):
                if rules.strict(r, rule):
                    raise Rejection(
                        RejectCode.RISK_LIMIT,
                        f"Your own rule {why}, so the stop can be moved but not removed. You can "
                        "still close the position at any time",
                    )
            return
        wider = new < old if pos.long else new > old
        equity: Decimal = self.metrics(st)["equity"]
        strict = r.max_risk_pct is not None and rules.strict(r, "risk_per_trade")
        if wider and equity > 0 and strict and r.max_risk_pct is not None:
            pct = -(self._pnl_at(inst, pos, new) or money.ZERO) / equity * 100
            if pct > r.max_risk_pct:
                raise Rejection(
                    RejectCode.RISK_LIMIT,
                    f"With this stop the position risks {pct.quantize(Decimal('0.1'))}% of "
                    f"equity, above your {r.max_risk_pct}% per-trade limit",
                )

    @staticmethod
    def _breakeven(inst: BrokerInstrument, pos: Position) -> int:
        """Entry price on the tick grid, rounded so the stop never sits on the losing side."""
        q = pos.avg_price / inst.tick_size
        r = q.to_integral_value(rounding=ROUND_CEILING if pos.long else ROUND_FLOOR)
        return int(r)

    @staticmethod
    def _check_protection(
        inst: BrokerInstrument, pos: Position, mark: int, sl: int | None, tp: int | None
    ) -> None:
        basis = "bid" if pos.long else "ask"
        if sl is not None and ((pos.long and sl >= mark) or (not pos.long and sl <= mark)):
            raise Rejection(
                RejectCode.INVALID_PROTECTION,
                f"The stop loss must be {'below' if pos.long else 'above'} the current "
                f"{basis} ({inst.fmt(mark)}) for a {'long' if pos.long else 'short'} position",
            )
        if tp is not None and ((pos.long and tp <= mark) or (not pos.long and tp >= mark)):
            raise Rejection(
                RejectCode.INVALID_PROTECTION,
                f"The take profit must be {'above' if pos.long else 'below'} the current "
                f"{basis} ({inst.fmt(mark)}) for a {'long' if pos.long else 'short'} position",
            )

    def _apply_protection(
        self,
        st: AccountState,
        pos: Position,
        sl: int | None,
        tp: int | None,
        trailing: Trailing | None,
        sim: int,
        quote_seq: int,
    ) -> None:
        """Make the position's protective orders match (sl, tp). They are reduce-only, sized to
        the position, and one-cancels-the-other (same OCO group = the position id)."""
        sl_o, tp_o = self._protection(st, pos)
        for want, cur, role in (
            (sl, sl_o, OrderRole.STOP_LOSS),
            (tp, tp_o, OrderRole.TAKE_PROFIT),
        ):
            if want is None:
                if cur is not None:
                    self._cancel(st, cur, "protection_removed", sim)
                continue
            if cur is not None:
                field_ticks = cur.stop_ticks if role is OrderRole.STOP_LOSS else cur.limit_ticks
                new_trailing = trailing if role is OrderRole.STOP_LOSS else None
                if field_ticks == want and cur.trailing == new_trailing:
                    continue
                if role is OrderRole.STOP_LOSS:
                    cur.stop_ticks = want
                    cur.trailing = new_trailing
                    cur.trail_best = None
                else:
                    cur.limit_ticks = want
                cur.updated_sim, cur.updated_at = sim, self.wall()
                self.store.save_order(cur)
                self._event(
                    st,
                    "order.modified",
                    {
                        "role": role.value,
                        "price": self._inst(st, pos.symbol).fmt(want),
                        "trailing": new_trailing.to_json() if new_trailing else None,
                    },
                    sim,
                    cur.id,
                    pos.id,
                )
                continue
            st.order_seq += 1
            now = self.wall()
            o = Order(
                id=_new_id("ord"),
                account_id=st.account.id,
                period_id=st.account.period_id,
                market_id=pos.market_id,
                instance=pos.instance,
                symbol=pos.symbol,
                side=pos.side.opposite,
                type=OrderType.STOP if role is OrderRole.STOP_LOSS else OrderType.LIMIT,
                quantity=pos.quantity,
                role=role,
                reduce_only=True,
                position_id=pos.id,
                oco_group=pos.id,
                stop_ticks=want if role is OrderRole.STOP_LOSS else None,
                limit_ticks=want if role is OrderRole.TAKE_PROFIT else None,
                trailing=trailing if role is OrderRole.STOP_LOSS else None,
                eligible_after_seq=quote_seq,
                source="protection",
                seq=st.order_seq,
                created_sim=sim,
                updated_sim=sim,
                created_at=now,
                updated_at=now,
            )
            self.store.save_order(o)
            # the price is in the event so the journal knows where protection STARTED, even
            # after the order is moved
            self._order_event(
                st, o, None, sim, extra={"price": self._inst(st, pos.symbol).fmt(want)}
            )
            for nxt in (
                OrderStatus.SUBMITTED,
                OrderStatus.VALIDATING,
                OrderStatus.ACCEPTED,
                OrderStatus.PENDING,
            ):
                self._transition(st, o, nxt, sim)
            st.orders[o.id] = o
            self.book.setdefault((st.account.market_id, o.symbol), {})[o.id] = o

    def close_position(
        self, user_id: str, account_id: str, position_id: str, quantity: Decimal | None = None
    ) -> dict[str, Any]:
        """Send a reduce-only market order for ``quantity`` (default: all). It fills on the next
        quote like any market order."""
        with self.lock:
            st = self._owned(user_id, account_id)
            pos = next((p for p in st.positions.values() if p.id == position_id), None)
            if pos is None:
                raise not_found("open position")
            inst = self._inst(st, pos.symbol)
            qty = pos.quantity if quantity is None else quantity
            t = inst.trading
            if qty <= 0 or qty > pos.quantity or not money.is_multiple(qty, t.quantity_step):
                raise invalid(
                    RejectCode.INVALID_QUANTITY.value,
                    f"Close quantity must be a multiple of {money.text(t.quantity_step)}, up to "
                    f"{money.text(pos.quantity)}",
                )
            pending = sum(
                (
                    o.remaining
                    for o in st.orders.values()
                    if o.role is OrderRole.CLOSE and o.position_id == pos.id
                ),
                money.ZERO,
            )
            if pending + qty > pos.quantity:
                raise conflict(
                    "close_already_pending",
                    "Close orders already waiting would close more than the position holds",
                )
            q = self._quote(st, pos.symbol)
            market = self._market(st.account.market_id)
            if q is None or self.quotes.is_stale(q, self.wall(), market.paused()):
                raise conflict("stale_market_quote", "No current price; try again shortly")
            sim = market.sim_now()
            with self._atomic(st):
                o = self._system_order(st, pos, qty, OrderRole.CLOSE, "user", sim, q.seq)
                o.ref_ticks = calc.close_price_ticks(pos.side, q.bid, q.ask)
                self.store.save_order(o)
                self._publish_summary(st)
            self._flush()
            return order_json(o, inst)

    def close_all(
        self, user_id: str, account_id: str, confirm: bool, symbol: str | None = None
    ) -> list[dict[str, Any]]:
        if not confirm:
            raise invalid("confirmation_required", "Closing all positions needs confirm: true")
        with self.lock:
            st = self._owned(user_id, account_id)
            out = []
            for p in list(st.positions.values()):
                if symbol is None or p.symbol == symbol:
                    out.append(self.close_position(user_id, account_id, p.id))
            return out

    def _system_order(
        self,
        st: AccountState,
        pos: Position,
        qty: Decimal,
        role: OrderRole,
        source: str,
        sim: int,
        quote_seq: int,
    ) -> Order:
        st.order_seq += 1
        now = self.wall()
        o = Order(
            id=_new_id("ord"),
            account_id=st.account.id,
            period_id=st.account.period_id,
            market_id=pos.market_id,
            instance=pos.instance,
            symbol=pos.symbol,
            side=pos.side.opposite,
            type=OrderType.MARKET,
            quantity=qty,
            role=role,
            reduce_only=True,
            position_id=pos.id,
            eligible_after_seq=quote_seq,
            source=source,
            seq=st.order_seq,
            created_sim=sim,
            updated_sim=sim,
            created_at=now,
            updated_at=now,
        )
        self.store.save_order(o)
        self._order_event(st, o, None, sim)
        for nxt in (
            OrderStatus.SUBMITTED,
            OrderStatus.VALIDATING,
            OrderStatus.ACCEPTED,
            OrderStatus.PENDING,
        ):
            self._transition(st, o, nxt, sim)
        st.orders[o.id] = o
        self.book.setdefault((st.account.market_id, o.symbol), {})[o.id] = o
        return o

    def _close_now(
        self,
        st: AccountState,
        pos: Position,
        qty: Decimal,
        quote: Quote,
        reason: ExitReason,
        source: str,
    ) -> None:
        """Close immediately at ``quote`` (liquidation, resets): a system market order that
        fills at the given quote's executable price."""
        o = self._system_order(st, pos, qty, OrderRole.CLOSE, source, quote.t, quote.seq - 1)
        self._fill(st, o, calc.close_price_ticks(pos.side, quote.bid, quote.ask), quote, reason)

    # ============================================================== execution
    def on_ticks(self, market_id: str, symbol: str, ticks: list[Tick]) -> None:
        """Market data entry point: called by the market runtime for every new tick, in order."""
        if market_id not in self.markets:
            return
        with self.lock:
            touched: set[str] = set()
            wall = self.wall()
            for tick in ticks:
                q = Quote.from_tick(market_id, symbol, tick, wall)
                if not self.quotes.update(q):
                    self.stats["duplicate_ticks"] += 1  # replayed or out-of-order: never re-used
                    continue
                self.stats["ticks"] += 1
                touched |= self._process_quote(q)
            for aid in touched:
                st = self.accounts.get(aid)
                if st is not None:
                    self._publish_summary(st)
            if wall - self._last_mark_save >= MARK_SAVE_WALL_MS:
                self.save_marks()
            self._flush()

    def on_tick_batch(self, market_id: str, batches: dict[str, list[Tick]]) -> None:
        """New ticks of ALL instruments of a guarded market (a challenge), as one transaction.

        Ticks are processed in simulated-time order across instruments (ties in the market's
        instrument order), so an account holding several instruments is always valued with the
        prices that belonged to the same moment. For each simulated time ``t``:

        1. the guard's time events (session boundary, expiry), on the prices before ``t``;
        2. per instrument: the new quote, then stops, take profits, closes, entries, margin;
        3. the guard's continuous rules, then its objectives.
        """
        if market_id not in self.markets:
            return
        with self.lock:
            guard = self.guards.get(market_id)
            st = next((a for a in self.accounts.values() if a.account.market_id == market_id), None)
            if guard is None or st is None:
                for symbol, ticks in batches.items():
                    self.on_ticks(market_id, symbol, ticks)
                return
            aid = st.account.id
            wall = self.wall()
            order = {s: i for i, s in enumerate(self.markets[market_id].specs)}
            merged = sorted(
                ((k.t, order[s], s, k) for s, ks in batches.items() for k in ks),
                key=lambda x: (x[0], x[1], x[3].seq),
            )
            if not merged:
                return
            before = {sym: self.quotes.get(market_id, sym) for sym in batches}
            try:
                with self._atomic(st):
                    i, n = 0, len(merged)
                    while i < n and not guard.finished():
                        t = merged[i][0]
                        guard.before_time(self.accounts[aid], t)
                        symbols = []
                        while i < n and merged[i][0] == t:
                            _, _, symbol, tick = merged[i]
                            i += 1
                            q = Quote.from_tick(market_id, symbol, tick, wall)
                            if not self.quotes.update(q):
                                self.stats["duplicate_ticks"] += 1
                                continue
                            self.stats["ticks"] += 1
                            self._process_quote(q)
                            symbols.append(symbol)
                        if not guard.finished():
                            guard.after_time(self.accounts[aid], t, symbols)
                    guard.touched = True  # the simulated time moved: save it with the state
            except BaseException:
                # Nothing was saved, so the caller may offer the same ticks again.
                self.quotes.restore(market_id, before)
                raise
            self._publish_summary(self.accounts[aid])
            if wall - self._last_mark_save >= MARK_SAVE_WALL_MS:
                self.save_marks()
            self._flush()

    def on_private_batch(self, market_id: str, batches: dict[str, list[Tick]]) -> None:
        """New ticks of ALL instruments of one user's practice market, in simulated-time order
        across instruments (ties in the market's instrument order), so every account in it is
        valued and executed on prices of the same moment, at any speed. No tick is skipped."""
        if market_id not in self.markets:
            return
        with self.lock:
            wall = self.wall()
            order = {s: i for i, s in enumerate(self.markets[market_id].specs)}
            merged = sorted(
                ((k.t, order[s], s, k) for s, ks in batches.items() for k in ks),
                key=lambda x: (x[0], x[1], x[3].seq),
            )
            touched: set[str] = set()
            for _, _, symbol, tick in merged:
                q = Quote.from_tick(market_id, symbol, tick, wall)
                if not self.quotes.update(q):
                    self.stats["duplicate_ticks"] += 1
                    continue
                self.stats["ticks"] += 1
                touched |= self._process_quote(q)
            for aid in touched:
                st = self.accounts.get(aid)
                if st is not None:
                    self._publish_summary(st)
            if wall - self._last_mark_save >= MARK_SAVE_WALL_MS:
                self.save_marks()
            self._flush()

    def on_shared_batch(
        self,
        market_id: str,
        batches: dict[str, list[Tick]],
        on_commit: Callable[[int], None],
        listening: Callable[[str], bool] = lambda _: True,
    ) -> list[str]:
        """New ticks of a market that many guarded accounts share (a live competition), as ONE
        transaction for everybody.

        The order of events is that of :meth:`on_tick_batch`, with all accounts taking every step
        together: nobody can be a price ahead of anybody else, not even after a crash, because
        either everybody's results of this batch are saved or nobody's are. ``on_commit(t)`` runs
        inside the transaction and stores the simulated time they all share. Returns the accounts
        that changed; only those that ``listening`` accepts get a live summary.
        """
        with self.lock:
            guards = {
                aid: g
                for aid, g in self.account_guards.items()
                if (a := self.accounts.get(aid)) is not None and a.account.market_id == market_id
            }
            order = {s: i for i, s in enumerate(self.markets[market_id].specs)}
            merged = sorted(
                ((k.t, order[s], s, k) for s, ks in batches.items() for k in ks),
                key=lambda x: (x[0], x[1], x[3].seq),
            )
            if not merged:
                return []
            wall = self.wall()
            before = {sym: self.quotes.get(market_id, sym) for sym in batches}
            mark = len(self._outbox)
            changed: set[str] = set()
            running = [(aid, g) for aid, g in guards.items() if not g.finished()]
            try:
                with self.store.tx():
                    i, n = 0, len(merged)
                    while i < n:
                        t = merged[i][0]
                        for aid, g in running:
                            g.before_time(self.accounts[aid], t)
                        symbols = []
                        while i < n and merged[i][0] == t:
                            _, _, symbol, tick = merged[i]
                            i += 1
                            q = Quote.from_tick(market_id, symbol, tick, wall)
                            if not self.quotes.update(q):
                                self.stats["duplicate_ticks"] += 1
                                continue
                            self.stats["ticks"] += 1
                            changed |= self._process_quote(q)
                            symbols.append(symbol)
                        for aid, g in running:
                            if not g.finished():
                                g.after_time(self.accounts[aid], t, symbols)
                        if any(g.finished() for _, g in running):
                            running = [x for x in running if not x[1].finished()]
                    for aid, g in guards.items():
                        st = self.accounts[aid]
                        if g.touched or st.positions:
                            changed.add(aid)
                            g.persist(st)
                    on_commit(merged[-1][0])
            except BaseException:
                # Nothing was saved, so the caller may offer the same ticks again.
                del self._outbox[mark:]
                self.quotes.restore(market_id, before)
                for aid, g in guards.items():
                    self._load_account(self.store_account(aid))
                    g.reload()
                raise
            for aid in guards:
                if listening(aid):
                    self._publish_summary(self.accounts[aid])
            if wall - self._last_mark_save >= MARK_SAVE_WALL_MS:
                self.save_marks()
            self._flush()
            return sorted(changed)

    def save_marks(self) -> None:
        """Persist the latest quote of instruments that someone holds or has working orders in
        (for the market-reset policy and to value accounts right after a restart). Throttled:
        never more than once every few seconds, never per tick."""
        with self.lock:
            self._last_mark_save = self.wall()
            with self.store.tx():
                for mid, sym in self._marked_keys():
                    q = self.quotes.get(mid, sym)
                    if q is not None and mid in self.markets:
                        inst = self.markets[mid].instance
                        self.store.save_mark(inst, sym, q.seq, q.t, q.bid, q.ask)
                for st in self.accounts.values():
                    if st.equity_dirty:
                        self._save_equity(st)

    def _process_quote(self, q: Quote) -> set[str]:
        key = (q.market_id, q.symbol)
        touched: set[str] = set()
        book = self.book.get(key)
        if book:
            # Deterministic order: protective stops, take profits, closes, then entries; ties by
            # time created, account and sequence.
            for o in sorted(
                book.values(), key=lambda o: (PRIORITY[o.role], o.created_sim, o.account_id, o.seq)
            ):
                st = self.accounts.get(o.account_id)
                live = st.orders.get(o.id) if st is not None else None
                if st is None or live is None or not live.working:
                    continue  # filled, cancelled or reloaded earlier in this same quote
                o = live
                if q.seq <= o.eligible_after_seq:
                    continue  # this quote existed before the order: it can't fill it
                if not self._may_act(o, q):
                    continue  # nothing to do: no transaction, no write
                try:
                    with self._atomic(st):
                        self._evaluate(st, o, q)
                except Exception:
                    log.exception("order %s evaluation failed", o.id)
                touched.add(st.account.id)
        for aid in list(self.holders.get(key, ())):
            st = self.accounts.get(aid)
            if st is None:
                continue
            touched.add(aid)
            pos = st.positions.get(q.symbol)
            if pos is not None:
                c = calc.close_price_ticks(pos.side, q.bid, q.ask)
                if pos.long:
                    pos.best_ticks = c if pos.best_ticks is None else max(pos.best_ticks, c)
                    pos.worst_ticks = c if pos.worst_ticks is None else min(pos.worst_ticks, c)
                else:
                    pos.best_ticks = c if pos.best_ticks is None else min(pos.best_ticks, c)
                    pos.worst_ticks = c if pos.worst_ticks is None else max(pos.worst_ticks, c)
            self._track_equity(st, q.t)
            if not self._margin_needs_action(st):
                continue
            try:
                with self._atomic(st):
                    self._check_margin(st, q)
            except Exception:
                log.exception("margin check for %s failed", aid)
        return touched

    @staticmethod
    def _may_act(o: Order, q: Quote) -> bool:
        """Cheap, side-effect-free test: could this quote fill, trigger, expire or move ``o``?"""
        if o.tif is not TimeInForce.GTC and o.tif is not TimeInForce.GTD:
            return True  # IOC/FOK: filled or cancelled on their first eligible quote
        if o.expire_at is not None and q.t >= o.expire_at:
            return True
        if o.trailing is not None:
            return True
        buy = o.side is Side.BUY
        px = q.ask if buy else q.bid
        if o.type is OrderType.MARKET:
            return True
        if o.type is OrderType.LIMIT or o.status is OrderStatus.TRIGGERED:
            lim = o.limit_ticks
            return lim is not None and (px <= lim if buy else px >= lim)
        stop = o.stop_ticks
        return stop is not None and (px >= stop if buy else px <= stop)

    def _margin_needs_action(self, st: AccountState) -> bool:
        if not st.positions:
            return st.account.status is AccountStatus.MARGIN_CALL
        m = self.metrics(st, reserved=False)  # margin calls don't depend on pending orders
        if m["used_margin"] <= 0:
            return False
        equity: Decimal = m["equity"]
        used: Decimal = m["used_margin"]
        maint: Decimal = m["maintenance_margin"]
        in_call = st.account.status is AccountStatus.MARGIN_CALL
        return equity < maint or (equity < used) != in_call

    def _evaluate(self, st: AccountState, o: Order, q: Quote) -> None:
        inst = self._inst(st, o.symbol)
        if o.tif is TimeInForce.GTD and o.expire_at is not None and q.t >= o.expire_at:
            self._transition(st, o, OrderStatus.EXPIRED, q.t, reason="good-till-date reached")
            self._drop(st, o)
            return
        price = self._executable(st, o, q)
        if price is None:
            if o.tif in (TimeInForce.IOC, TimeInForce.FOK):
                code = (
                    RejectCode.IOC_UNFILLED if o.tif is TimeInForce.IOC else RejectCode.FOK_UNFILLED
                )
                self._cancel(st, o, code.value, q.t)
            elif o.trailing is not None and o.role is OrderRole.STOP_LOSS:
                # Only a protective stop trails. An entry order also carries ``trailing``, but
                # that is the setting for the stop loss it creates when it fills.
                self._trail(st, o, q, inst)
            return
        if o.role is OrderRole.ENTRY:
            self._track_equity(st, q.t)
            broken = self._breaks_rule_at_fill(st, o, q, price)
            if broken is not None:
                o.cancel_reason = "risk_rule"
                self._transition(st, o, OrderStatus.CANCELLED, q.t, reason=broken)
                self._drop(st, o)
                return
        reason = {
            OrderRole.STOP_LOSS: ExitReason.TRAILING_STOP if o.trailing else ExitReason.STOP_LOSS,
            OrderRole.TAKE_PROFIT: ExitReason.TAKE_PROFIT,
            OrderRole.CLOSE: ExitReason.MANUAL,
            OrderRole.ENTRY: ExitReason.OPPOSITE_ORDER,
        }[o.role]
        self._fill_from_book(st, o, q, reason, price)

    # ------------------------------------------------------------- order book
    def _book_estimate(
        self,
        st: AccountState,
        inst: BrokerInstrument,
        symbol: str,
        side: Side,
        otype: OrderType,
        limit: int | None,
        qty: Decimal,
        quote: Quote,
        est: dict[str, Any],
    ) -> list[tuple[str, str]]:
        """For an order that would trade now: what the current book gives it (average price,
        how much fills now, how many levels). Adds to ``est``; returns warnings."""
        if otype not in (OrderType.MARKET, OrderType.LIMIT):
            return []
        levels = self._liquidity(st, symbol, side is Side.BUY, quote)
        if not levels:
            return []
        buy = side is Side.BUY
        lim = limit if otype is OrderType.LIMIT else None
        left, filled, cost, used = qty, money.ZERO, money.ZERO, 0
        for price, size in levels:
            if left <= 0 or (lim is not None and (price > lim if buy else price < lim)):
                break
            take = min(left, size)
            if take <= 0:
                continue
            filled += take
            cost += take * price
            left -= take
            used += 1
        if filled == 0:
            return []
        avg_ticks = cost / filled
        est["book_avg_price"] = _price_text(
            (avg_ticks * inst.tick_size).quantize(inst.tick_size / 100),
            inst.spec.price_format.decimals,
        )
        est["book_fill_now"] = money.text(filled)
        est["book_levels"] = used
        if filled < qty:
            rest = "waits for the next prices" if otype is OrderType.MARKET else "keeps working"
            return [
                (
                    "thin_book",
                    f"Only {money.text(filled)} can fill now at the prices on offer; "
                    f"the rest ({money.text(qty - filled)}) {rest}.",
                )
            ]
        if used > 1:
            return [
                (
                    "size_impact",
                    f"This size uses {used} price levels: expected average "
                    f"{est['book_avg_price']} instead of {inst.fmt(levels[0][0])}.",
                )
            ]
        return []

    def _liquidity(
        self, st: AccountState, symbol: str, buy: bool, q: Quote
    ) -> list[list[Any]] | None:
        """What is left to trade against on this quote, best price first, as [price, size]
        pairs shared by every account (one account's fill uses up depth for the next), except in
        a competition, where each account has its own copy of the same book. None when the market
        has no depth model (test fixtures): unlimited size at the best price."""
        market = self.markets[st.account.market_id]
        depth_fn = getattr(market, "depth", None)
        if depth_fn is None:
            return None
        own = st.account.id if market.kind == "competition" else ""
        key = (st.account.market_id, symbol, own)
        cur = self._depth.get(key)
        if cur is None or cur[0] != q.seq:
            d = depth_fn(symbol, q.seq, q.bid, q.ask)
            cur = (
                q.seq,
                {
                    True: [[lv.price, lv.size] for lv in d.asks],
                    False: [[lv.price, lv.size] for lv in d.bids],
                },
            )
            self._depth[key] = cur
        return cur[1][buy]

    def _fill_from_book(
        self, st: AccountState, o: Order, q: Quote, reason: ExitReason, best: int
    ) -> None:
        """Fill ``o`` against the simulated order book: level by level from the best price, up
        to its limit price (if any), as far as the depth goes. What can't fill now stays
        working (partially filled) and tries again on the next quote; IOC cancels the rest;
        FOK fills completely or not at all."""
        levels = self._liquidity(st, o.symbol, o.side is Side.BUY, q)
        if levels is None:
            self._fill(st, o, best, q, reason)
            return
        buy = o.side is Side.BUY
        limit = o.limit_ticks if o.type in (OrderType.LIMIT, OrderType.STOP_LIMIT) else None
        usable = [
            lv
            for lv in levels
            if lv[1] > 0 and (limit is None or (lv[0] <= limit if buy else lv[0] >= limit))
        ]
        want = o.remaining
        if o.reduce_only:
            pos = st.positions.get(o.symbol)
            want = min(want, pos.quantity) if pos is not None else want
        if o.tif is TimeInForce.FOK and sum((lv[1] for lv in usable), money.ZERO) < want:
            self._cancel(st, o, RejectCode.FOK_UNFILLED.value, q.t)
            return
        for lv in usable:
            if o.id not in st.orders or o.remaining <= 0:
                break
            pos = st.positions.get(o.symbol)
            left = o.remaining
            if o.reduce_only and pos is not None:
                left = min(left, pos.quantity)
            take = min(left, lv[1])
            if take <= 0:
                break
            before = o.filled_qty
            self._fill(st, o, lv[0], q, reason, take)
            lv[1] -= o.filled_qty - before
            if o.filled_qty == before:  # cancelled (margin, no position): stop
                break
        if o.id in st.orders and o.tif is TimeInForce.IOC and o.remaining > 0:
            self._cancel(st, o, RejectCode.IOC_UNFILLED.value, q.t)

    def _executable(self, st: AccountState, o: Order, q: Quote) -> int | None:
        """Price at which ``o`` fills on quote ``q``, or None if it doesn't (yet)."""
        buy = o.side is Side.BUY
        px = q.ask if buy else q.bid
        if o.type is OrderType.MARKET:
            return px
        if o.type is OrderType.LIMIT:
            assert o.limit_ticks is not None
            ok = px <= o.limit_ticks if buy else px >= o.limit_ticks
            return px if ok else None
        assert o.stop_ticks is not None
        if o.status not in (OrderStatus.TRIGGERED, OrderStatus.PARTIALLY_FILLED):
            hit = px >= o.stop_ticks if buy else px <= o.stop_ticks
            if not hit:
                return None
            if o.type is OrderType.STOP_LIMIT or o.role is OrderRole.ENTRY:
                self._transition(
                    st,
                    o,
                    OrderStatus.TRIGGERED,
                    q.t,
                    extra={"trigger_price": self._inst(st, o.symbol).fmt(px)},
                )
        if o.type is OrderType.STOP:
            return px
        assert o.limit_ticks is not None
        ok = px <= o.limit_ticks if buy else px >= o.limit_ticks
        return px if ok else None

    def _trail(self, st: AccountState, o: Order, q: Quote, inst: BrokerInstrument) -> None:
        """Ratchet a trailing stop. Reference: the bid for a long's stop, the ask for a short's.
        The stop only ever moves in the trader's favour, on whole ticks, once per quote, AFTER the
        quote has been checked against the old stop."""
        assert o.trailing is not None and o.stop_ticks is not None
        long_pos = o.side is Side.SELL
        ref = q.bid if long_pos else q.ask
        best = o.trail_best
        best = ref if best is None else (max(best, ref) if long_pos else min(best, ref))
        o.trail_best = best
        dist = o.trailing.distance_ticks(best, inst.tick_size)
        cand = best - dist if long_pos else best + dist
        if (long_pos and cand > o.stop_ticks) or (not long_pos and cand < o.stop_ticks):
            o.stop_ticks = cand
            o.updated_sim, o.updated_at = q.t, self.wall()
            self.store.save_order(o)

    def _fill(
        self,
        st: AccountState,
        o: Order,
        price: int,
        q: Quote,
        reason: ExitReason,
        qty: Decimal | None = None,
    ) -> None:
        """Apply one fill of ``qty`` (default: all that's left) at ``price``: position, ledger,
        execution, trade records, order state, OCO. Less than the rest = a partial fill."""
        inst = self._inst(st, o.symbol)
        sim = q.t
        qty = o.remaining if qty is None else min(qty, o.remaining)
        pos = st.positions.get(o.symbol)
        if o.reduce_only:
            if pos is None or pos.side is o.side or (o.position_id and pos.id != o.position_id):
                self._cancel(st, o, RejectCode.NO_POSITION.value, sim)
                return
            qty = min(qty, pos.quantity)
        inc = self._increasing_qty(st, o.symbol, o.side, qty)
        if inc > 0:
            free = self.metrics(st, exclude_order=o.id)["free_margin"]
            free += self._released_margin(st, o.symbol, o.side, qty)
            need = calc.initial_margin(inst, inc, inst.price(price), st.account.leverage)
            if need > free:
                o.cancel_reason = RejectCode.INSUFFICIENT_MARGIN.value
                self._transition(
                    st,
                    o,
                    OrderStatus.CANCELLED,
                    sim,
                    reason="not enough free margin at the fill price",
                )
                self._drop(st, o)
                return

        px = inst.price(price)
        comm = calc.commission(inst, qty, px)
        exec_id = _new_id("exe")
        closed_qty = money.ZERO
        realized = money.ZERO
        trade_ids: list[str] = []
        closed_position: Position | None = None
        comm_close = money.ZERO
        closed_entry_cost = money.ZERO
        if pos is not None and pos.side is not o.side:
            closed_qty = min(qty, pos.quantity)
            comm_close = comm if closed_qty == qty else money.fee(comm * closed_qty / qty)
            gross = money.pnl(calc.gross_pnl(inst, pos.side, pos.avg_price, px, closed_qty))
            entry_alloc = (
                pos.entry_commission
                if closed_qty == pos.quantity
                else money.fee(pos.entry_commission * closed_qty / pos.quantity)
            )
            realized = gross
            closed_entry_cost = entry_alloc
            planned = None
            if pos.initial_sl_ticks is not None:
                planned = money.pnl(
                    -calc.gross_pnl(
                        inst, pos.side, pos.avg_price, inst.price(pos.initial_sl_ticks), closed_qty
                    )
                )
            trade = Trade(
                id=_new_id("trd"),
                account_id=st.account.id,
                period_id=st.account.period_id,
                position_id=pos.id,
                symbol=pos.symbol,
                side=pos.side,
                quantity=closed_qty,
                entry_price=pos.avg_price,
                exit_ticks=price,
                gross=gross,
                commission=entry_alloc + comm_close,
                financing=money.ZERO,
                net=gross - entry_alloc - comm_close,
                opened_sim=pos.opened_sim,
                closed_sim=sim,
                entry_order_id=pos.open_order_id,
                exit_order_id=o.id,
                exit_execution_id=exec_id,
                exit_reason=(
                    reason.value
                    if closed_qty == pos.quantity or reason is not ExitReason.MANUAL
                    else ExitReason.PARTIAL.value
                ),
                initial_sl_ticks=pos.initial_sl_ticks,
                initial_tp_ticks=pos.initial_tp_ticks,
                planned_risk=planned if planned is not None and planned > 0 else None,
                mfe_ticks=pos.best_ticks,
                mae_ticks=pos.worst_ticks,
                created_at=self.wall(),
            )
            trade_ids.append(trade.id)
            pos.quantity -= closed_qty
            pos.entry_commission -= entry_alloc
            pos.commissions += comm_close
            pos.realized += gross
            pos.updated_sim = sim
            if pos.quantity == 0:
                pos.status = "closed"
                closed_position = pos
                del st.positions[pos.symbol]
                self.holders.get((st.account.market_id, pos.symbol), set()).discard(st.account.id)
            self.store.save_position(pos)
            # executions reference the position, so the execution row comes first
            self._insert_execution(st, o, exec_id, qty, price, comm, q, pos.id, realized, reason)
            self.store.insert_trade(trade)
            self._event(
                st,
                "trade.closed",
                {
                    "trade_id": trade.id,
                    "symbol": pos.symbol,
                    "quantity": money.text(closed_qty),
                    "exit_price": inst.fmt(price),
                    "gross_pnl": money.money_text(gross),
                    "net_pnl": money.money_text(trade.net),
                    "exit_reason": trade.exit_reason,
                },
                sim,
                o.id,
                pos.id,
            )
        open_qty = qty - closed_qty
        opened: Position | None = None
        if open_qty > 0:
            comm_open = comm - comm_close
            cur = st.positions.get(o.symbol)
            if cur is not None:  # same direction: add, weighted average entry price
                cur.avg_price = calc.weighted_avg(cur.quantity, cur.avg_price, open_qty, px)
                cur.quantity += open_qty
                cur.entry_commission += comm_open
                cur.commissions += comm_open
                cur.initial_margin += calc.initial_margin(inst, open_qty, px, st.account.leverage)
                cur.updated_sim = sim
                opened = cur
            else:
                opened = Position(
                    id=_new_id("pos"),
                    account_id=st.account.id,
                    period_id=st.account.period_id,
                    market_id=st.account.market_id,
                    instance=o.instance,
                    symbol=o.symbol,
                    side=o.side,
                    quantity=open_qty,
                    avg_price=px,
                    opened_sim=sim,
                    updated_sim=sim,
                    entry_commission=comm_open,
                    commissions=comm_open,
                    initial_margin=calc.initial_margin(inst, open_qty, px, st.account.leverage),
                    open_order_id=o.id,
                    initial_sl_ticks=o.sl_ticks,
                    initial_tp_ticks=o.tp_ticks,
                    initial_qty=open_qty,
                    best_ticks=price,
                    worst_ticks=price,
                )
                st.positions[o.symbol] = opened
                self.holders.setdefault((st.account.market_id, o.symbol), set()).add(st.account.id)
            self.store.save_position(opened)
            if closed_qty == 0:
                self._insert_execution(
                    st, o, exec_id, qty, price, comm, q, opened.id, realized, reason
                )
        holder = opened or pos
        if comm > 0:
            self._post(
                st,
                LedgerType.COMMISSION,
                -comm,
                sim,
                key=f"commission:{exec_id}",
                order_id=o.id,
                position_id=holder.id if holder else None,
                execution_id=exec_id,
            )
        if closed_qty > 0 and pos is not None:
            self._post(
                st,
                LedgerType.REALIZED_PNL,
                realized,
                sim,
                key=f"pnl:{exec_id}",
                order_id=o.id,
                position_id=pos.id,
                execution_id=exec_id,
                meta={"trades": trade_ids, "exit_reason": reason.value},
            )

        # order bookkeeping
        prev_filled = o.filled_qty
        o.avg_fill = (
            px if prev_filled == 0 else calc.weighted_avg(prev_filled, o.avg_fill or px, qty, px)
        )
        o.filled_qty += qty
        if o.reduce_only and o.filled_qty < o.quantity and o.symbol not in st.positions:
            # a protective/close order whose position is now closed is complete
            o.quantity = o.filled_qty
        done = o.filled_qty >= o.quantity
        self._transition(
            st,
            o,
            OrderStatus.FILLED if done else OrderStatus.PARTIALLY_FILLED,
            sim,
            extra={
                "fill_price": inst.fmt(price),
                "fill_quantity": money.text(qty),
                "execution_id": exec_id,
                "remaining": money.text(o.remaining),
            },
        )
        if done:
            self._drop(st, o)
        self.stats["fills"] += 1

        if closed_qty > 0:
            self._start_cooldown(st, realized - comm_close - closed_entry_cost, sim)

        # protection: closed position -> cancel its protective orders; OCO siblings
        if closed_position is not None:
            for other in list(st.orders.values()):
                if other.position_id == closed_position.id:
                    self._cancel(st, other, "position_closed", sim)
            self._event(
                st,
                "position.closed",
                {
                    "symbol": closed_position.symbol,
                    "realized_pnl": money.money_text(closed_position.realized),
                },
                sim,
                o.id,
                closed_position.id,
            )
        if o.oco_group and done:
            for other in list(st.orders.values()):
                if other.oco_group == o.oco_group and other.id != o.id:
                    self._cancel(st, other, "oco_sibling_filled", sim)
        if opened is not None:
            self._event(
                st,
                "position.opened"
                if opened.quantity == open_qty and opened.opened_sim == sim
                else "position.changed",
                {
                    "symbol": opened.symbol,
                    "direction": "long" if opened.long else "short",
                    "quantity": money.text(opened.quantity),
                    "avg_entry_price": money.text(opened.avg_price),
                },
                sim,
                o.id,
                opened.id,
            )
            if o.sl_ticks is not None or o.tp_ticks is not None:
                sl_cur, tp_cur = self._protection(st, opened)
                self._apply_protection(
                    st,
                    opened,
                    o.sl_ticks
                    if o.sl_ticks is not None
                    else (sl_cur.stop_ticks if sl_cur else None),
                    o.tp_ticks
                    if o.tp_ticks is not None
                    else (tp_cur.limit_ticks if tp_cur else None),
                    o.trailing if o.sl_ticks is not None else (sl_cur.trailing if sl_cur else None),
                    sim,
                    q.seq,
                )
        live = st.positions.get(o.symbol)
        if live is not None:
            self._sync_protection_qty(st, live, sim)
        elif pos is not None and closed_position is None:
            self._sync_protection_qty(st, pos, sim)

    def _insert_execution(
        self,
        st: AccountState,
        o: Order,
        exec_id: str,
        qty: Decimal,
        price: int,
        comm: Decimal,
        q: Quote,
        position_id: str,
        realized: Decimal,
        reason: ExitReason,
    ) -> None:
        ref = o.ref_ticks
        if o.type is OrderType.STOP and o.stop_ticks is not None:
            ref = o.stop_ticks
        elif o.type in (OrderType.LIMIT, OrderType.STOP_LIMIT):
            ref = o.limit_ticks
        slip = None if ref is None else (price - ref) * o.side.sign
        e = Execution(
            id=exec_id,
            order_id=o.id,
            account_id=st.account.id,
            period_id=st.account.period_id,
            symbol=o.symbol,
            side=o.side,
            quantity=qty,
            price_ticks=price,
            commission=comm,
            sim_t=q.t,
            quote_seq=q.seq,
            position_id=position_id,
            realized=realized,
            slippage_ticks=slip,
            reason=reason.value if o.role is not OrderRole.ENTRY else "entry",
            created_at=self.wall(),
        )
        self.store.insert_execution(e)
        inst = self._inst(st, o.symbol)
        self._event(st, "execution", execution_json(e, inst), q.t, o.id, position_id)

    def _sync_protection_qty(self, st: AccountState, pos: Position, sim: int) -> None:
        """Protective orders always cover exactly the open quantity, never more."""
        for o in st.orders.values():
            protective = o.role in (OrderRole.STOP_LOSS, OrderRole.TAKE_PROFIT)
            # (a partly filled stop keeps what it already filled: it covers filled + open)
            if o.position_id == pos.id and protective and o.remaining != pos.quantity:
                o.quantity = o.filled_qty + pos.quantity
                o.updated_sim, o.updated_at = sim, self.wall()
                self.store.save_order(o)
                self._event(
                    st,
                    "order.modified",
                    {"quantity": money.text(o.quantity), "reason": "position size changed"},
                    sim,
                    o.id,
                    pos.id,
                )
            if o.position_id == pos.id and o.role is OrderRole.CLOSE and o.remaining > pos.quantity:
                o.quantity = o.filled_qty + pos.quantity
                self.store.save_order(o)

    # ======================================================== margin & liquidation
    def _check_margin(self, st: AccountState, q: Quote) -> None:
        """Margin policy.

        * margin level = equity / used margin x 100;
        * below 100% (equity < used margin): margin call. A warning event, and only orders
          that reduce positions are accepted;
        * equity below the maintenance margin (by default 50% of used margin): stop-out.
          Working entry orders are cancelled first, then positions are closed one at a time,
          the one with the largest unrealized loss first, at the current quote, until equity
          is back above maintenance or nothing is left;
        * if the balance ends below zero, a practice account gets an auditable
          "negative_balance_protection" adjustment back to zero.
        """
        if not st.positions:
            if st.account.status is AccountStatus.MARGIN_CALL:
                self._set_status(st, AccountStatus.ACTIVE, q.t, "no open positions")
            return
        m = self.metrics(st)
        if m["used_margin"] <= 0:
            return
        if m["equity"] < m["maintenance_margin"]:
            self._liquidate(st, q, m)
            return
        if m["equity"] < m["used_margin"]:
            if st.account.status is not AccountStatus.MARGIN_CALL:
                self._set_status(st, AccountStatus.MARGIN_CALL, q.t, "equity below used margin")
                self._event(
                    st,
                    "margin.warning",
                    {
                        "margin_level": str(m["margin_level"]),
                        "equity": money.money_text(m["equity"]),
                        "used_margin": money.money_text(m["used_margin"]),
                        "message": "Margin call: equity is below the margin in use. New risk is "
                        "blocked; positions are closed automatically if equity falls below the "
                        "maintenance margin.",
                    },
                    q.t,
                )
        elif st.account.status is AccountStatus.MARGIN_CALL:
            self._set_status(st, AccountStatus.ACTIVE, q.t, "margin restored")

    def _set_status(self, st: AccountState, status: AccountStatus, sim: int, why: str) -> None:
        st.account.status = status
        self.store.save_account(st.account)
        self._event(st, "account.status", {"status": status.value, "reason": why}, sim)

    def _liquidate(self, st: AccountState, q: Quote, m: dict[str, Any]) -> None:
        sim = q.t
        start_equity = m["equity"]
        closed: list[dict[str, Any]] = []
        for o in list(st.orders.values()):
            if o.role is OrderRole.ENTRY:
                self._cancel(st, o, "liquidation", sim)
        while st.positions:
            m = self.metrics(st)
            if m["equity"] >= m["maintenance_margin"]:
                break

            def loss(p: Position) -> Decimal:
                return self._unrealized(st, p) or money.ZERO

            worst = min(st.positions.values(), key=lambda p: (loss(p), p.opened_sim))
            pq = self._quote(st, worst.symbol)
            if pq is None:
                break
            before = st.balance
            self._close_now(st, worst, worst.quantity, pq, ExitReason.LIQUIDATION, "liquidation")
            closed.append(
                {
                    "position_id": worst.id,
                    "symbol": worst.symbol,
                    "quantity": money.text(worst.initial_qty),
                    "price": self._inst(st, worst.symbol).fmt(
                        calc.close_price_ticks(worst.side, pq.bid, pq.ask)
                    ),
                    "realized_with_costs": money.money_text(st.balance - before),
                }
            )
        nbp = None
        if st.balance < 0 and st.account.type is AccountType.PRACTICE:
            nbp = -st.balance
            self._post(
                st,
                LedgerType.NEGATIVE_BALANCE_PROTECTION,
                nbp,
                sim,
                key=f"nbp:{st.account.id}:{st.ledger_seq + 1}",
                meta={"note": "practice accounts can't go below zero"},
            )
        after = self.metrics(st)
        self._event(
            st,
            "liquidation",
            {
                "reason": "equity fell below the maintenance margin",
                "equity_before": money.money_text(start_equity),
                "positions_closed": closed,
                "negative_balance_protection": money.money_text(nbp) if nbp else None,
                "equity_after": money.money_text(after["equity"]),
                "policy": "largest unrealized loss first, at the current quote",
            },
            sim,
        )
        status = AccountStatus.ACTIVE if not st.positions else st.account.status
        if after["used_margin"] > 0 and after["equity"] < after["used_margin"]:
            status = AccountStatus.MARGIN_CALL
        if status is not st.account.status:
            self._set_status(st, status, sim, "after liquidation")

    # ================================================================ history
    def orders(
        self, user_id: str, account_id: str, period: str | None, limit: int, offset: int
    ) -> list[dict[str, Any]]:
        st = self._owned(user_id, account_id)
        reg = self.instruments[st.account.market_id]
        out = []
        for o in self.store.orders(account_id, period, limit, offset):
            inst = reg.get(o.symbol)
            if inst is not None:
                out.append(order_json(o, inst))
        return out

    def order_detail(self, user_id: str, account_id: str, order_id: str) -> dict[str, Any]:
        """One order with its state history and its fills."""
        st = self._owned(user_id, account_id)
        o = self.store.order(account_id, order_id)
        if o is None:
            raise not_found("order")
        inst = self._inst(st, o.symbol)
        fills = self.store.executions(account_id, None, 1000, 0, order_id=order_id)
        return order_json(o, inst) | {
            "history": self.store.order_events(order_id),
            "fills": [execution_json(e, inst) for e in reversed(fills)],
        }

    def executions(
        self, user_id: str, account_id: str, period: str | None, limit: int, offset: int
    ) -> list[dict[str, Any]]:
        st = self._owned(user_id, account_id)
        reg = self.instruments[st.account.market_id]
        return [
            execution_json(e, inst)
            for e in self.store.executions(account_id, period, limit, offset)
            if (inst := reg.get(e.symbol)) is not None
        ]

    def trades(
        self, user_id: str, account_id: str, period: str | None, limit: int, offset: int
    ) -> list[dict[str, Any]]:
        st = self._owned(user_id, account_id)
        reg = self.instruments[st.account.market_id]
        return [
            trade_json(t, inst)
            for t in self.store.trades(account_id, period, limit, offset)
            if (inst := reg.get(t.symbol)) is not None
        ]

    def ledger(
        self, user_id: str, account_id: str, period: str | None, limit: int, offset: int
    ) -> list[dict[str, Any]]:
        self._owned(user_id, account_id)
        return [ledger_json(e) for e in self.store.ledger(account_id, period, limit, offset)]

    def events(self, user_id: str, account_id: str, after: int, limit: int) -> list[dict[str, Any]]:
        self._owned(user_id, account_id)
        return self.store.events(account_id, after, limit)

    def periods(self, user_id: str, account_id: str) -> list[dict[str, Any]]:
        self._owned(user_id, account_id)
        return self.store.periods(account_id)

    def performance(self, user_id: str, account_id: str, period: str | None) -> dict[str, Any]:
        """Performance of one account period (the current one when ``period`` is None)."""
        st = self._owned(user_id, account_id)
        pid = period or st.account.period_id
        row = next((r for r in self.store.periods(account_id) if r["id"] == pid), None)
        if row is None:
            raise not_found("period")
        trades = self.store.trades(account_id, pid, 1_000_000)
        return performance_json(compute_performance(trades, money.dec(row["initial_balance"])), row)

    def reconcile(self, user_id: str, account_id: str) -> dict[str, Any]:
        """Rebuild the balance from the ledger and compare with the live account."""
        with self.lock:
            st = self._owned(user_id, account_id)
            rebuilt = self.store.ledger_sum(account_id, st.account.period_id)
            trades = self.store.trades(account_id, st.account.period_id, 1_000_000)
            execs = self.store.executions(account_id, st.account.period_id, 1_000_000)
            gross = sum((t.gross for t in trades), money.ZERO)
            comm = sum((e.commission for e in execs), money.ZERO)
            expected = st.account.initial_balance + gross - comm
            ledger_adjust = sum(
                (
                    e.amount
                    for e in self.store.ledger(account_id, st.account.period_id, 1_000_000)
                    if e.type in (LedgerType.ADJUSTMENT, LedgerType.NEGATIVE_BALANCE_PROTECTION)
                ),
                money.ZERO,
            )
            expected += ledger_adjust
            return {
                "balance": money.money_text(st.balance),
                "ledger_sum": money.money_text(rebuilt),
                "from_trades_and_fills": money.money_text(expected),
                "balanced": rebuilt == st.balance == expected,
            }
