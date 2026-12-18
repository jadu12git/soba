"""The canonical analytics record: one **completed trade** = one closed position.

This is the same unit as the Trading Journal (one entry per closed position), so a trade has
the same id, the same money and the same process checks everywhere:

* adds, partial closes and every fill of the position belong to ONE trade;
* a reversal closes one position and opens another: two trades;
* money is the sum of the broker's closed slices (``facts.summary``), so totals reconcile with
  the ledger exactly (sum of net = realized P&L - commission - financing);
* process checks come from ``journal.assess.objective_checks``, never a second definition.

Everything is loaded in a few batched queries (not one per trade) and cached per user until a
brokerage event or a journal change makes the cache stale (see ``Loader.fingerprint``).
Nothing here writes to the database.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from soba.broker import calc, money
from soba.broker.instruments import BrokerInstrument
from soba.broker.models import Execution, Order, OrderRole, Position, Trade
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.journal import assess, catalog, facts

D = Decimal
ZERO = D(0)
MISTAKE_RISK_CATEGORIES = frozenset({"Risk"})


def _j(raw: str | None) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return None


def _d(v: Any) -> Decimal | None:
    if v in (None, ""):
        return None
    try:
        return D(str(v))
    except ArithmeticError:
        return None


@dataclass(slots=True)
class TradeRow:
    """One completed trade with everything analytics needs. Money is Decimal (account
    currency), times are ms: ``*_sim`` simulated market time, ``*_at`` real practice time."""

    entry_id: str
    position_id: str
    account_id: str
    period_id: str
    market_id: str
    instance: str
    symbol: str
    asset_class: str
    direction: str  # long | short
    quantity: Decimal  # total closed quantity
    max_quantity: Decimal
    entry_price: Decimal | None
    exit_price: Decimal | None
    gross: Decimal
    commission: Decimal
    financing: Decimal
    net: Decimal
    opened_sim: int
    closed_sim: int
    opened_at: int | None
    closed_at: int
    exit_reason: str
    slices: int
    fills: int
    increases: int
    reversed: bool
    planned_risk: Decimal | None
    risk_basis: str | None
    r: Decimal | None
    has_stop_at_entry: bool
    stop_widened: bool
    stop_moves: int
    target_moves: int
    stop_removed: bool
    mfe: Decimal | None  # money at the closed quantity
    mae: Decimal | None
    mfe_r: Decimal | None
    mae_r: Decimal | None
    mfe_pct: Decimal | None  # price move as % of the average entry
    mae_pct: Decimal | None
    notional: Decimal | None  # max quantity at the average entry, in account currency
    risk_pct: Decimal | None  # planned risk at the stop / equity when the order was sent
    equity_at_entry: Decimal | None
    rule_warnings: list[str] | None  # practice-rule warning codes (None = not recorded)
    spread_cost_est: Decimal | None  # estimated: entry spread x closed quantity (in prices)
    slippage: Decimal | None  # vs the quote the user saw, worse = positive (in prices)
    checks: list[dict[str, str]]
    process: dict[str, Any]
    status: str
    reviewed_at: int | None
    tag_ids: list[str]
    setup_id: str | None
    setup_version: int | None
    strategy: str | None
    plan_id: str | None
    plan_adherence: str | None
    review: dict[str, Any]
    emotions: dict[str, str | None]  # plan (pre, at the time) | before (recalled) | during | after
    condition: dict[str, Any] | None
    session_id: str | None
    practice_day: str = ""
    practice_hour: int = 0
    practice_weekday: int = 0
    sim_day: str = ""
    sim_hour: int = 0
    sim_weekday: int = 0
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def outcome(self) -> str:
        return "win" if self.net > 0 else "loss" if self.net < 0 else "breakeven"

    @property
    def holding_ms(self) -> int:
        return self.closed_sim - self.opened_sim

    @property
    def practice_holding_ms(self) -> int | None:
        return None if self.opened_at is None else self.closed_at - self.opened_at

    @property
    def reviewed(self) -> bool:
        return self.status == "reviewed"

    def check(self, key: str) -> str | None:
        return next((c["result"] for c in self.checks if c["key"] == key), None)


@dataclass
class Dataset:
    user: str
    trades: list[TradeRow]  # every completed trade of the user, in close order
    accounts: dict[str, dict[str, Any]]
    periods: dict[str, dict[str, Any]]
    tags: dict[str, dict[str, Any]]
    setups: dict[str, dict[str, Any]]
    sessions: list[dict[str, Any]]
    objectives: list[dict[str, Any]]
    prefs: dict[str, Any]
    tz: ZoneInfo
    fingerprint: tuple[Any, ...]


class Loader:
    """Builds (and caches) a user's Dataset from the store. Thread safe."""

    def __init__(self, store: Store, broker: Broker, max_cached: int = 16) -> None:
        self.store = store
        self.broker = broker
        self._cache: dict[str, Dataset] = {}
        self._lock = threading.Lock()
        self.max_cached = max_cached
        self.loads = 0  # how many times a dataset was rebuilt (for tests and benchmarks)

    def accounts(self, user: str) -> list[Any]:
        return [s for s in self.broker.accounts.values() if s.account.user_id == user]

    def fingerprint(self, user: str) -> tuple[Any, ...]:
        """Changes whenever anything the dataset depends on changes: a brokerage event on any
        of the user's accounts (event_seq), or a journal write (entries, tags, templates,
        sessions, objectives, prefs). Cheap: a handful of indexed aggregates."""
        accts = tuple(sorted((s.account.id, s.event_seq) for s in self.accounts(user)))
        r = self.store.row(
            "SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at),0) FROM journal_entries "
            "WHERE user_id=?), (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at),0) FROM "
            "journal_templates WHERE user_id=?), (SELECT COUNT(*) || ':' || "
            "IFNULL(MAX(IFNULL(ended_at, started_at)),0) FROM journal_sessions WHERE user_id=?), "
            "(SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at),0) FROM journal_objectives WHERE "
            "user_id=?), (SELECT IFNULL(MAX(updated_at),0) FROM journal_prefs WHERE user_id=?), "
            "(SELECT COUNT(*) FROM journal_tags WHERE user_id=?), (SELECT COUNT(*) FROM "
            "journal_entry_tags et JOIN journal_entries e ON e.id = et.entry_id WHERE "
            "e.user_id=?), (SELECT COUNT(*) FROM journal_notes WHERE user_id=?)",
            (user,) * 8,
        )
        return (accts, tuple(r) if r is not None else ())

    def load(self, user: str) -> Dataset:
        fp = self.fingerprint(user)
        with self._lock:
            hit = self._cache.get(user)
            if hit is not None and hit.fingerprint == fp:
                return hit
        ds = self._build(user, fp)
        with self._lock:
            if len(self._cache) >= self.max_cached and user not in self._cache:
                self._cache.pop(next(iter(self._cache)))
            self._cache[user] = ds
        return ds

    # ------------------------------------------------------------------------------- build
    def _rows(self, sql: str, ids: list[str], extra: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        out: list[sqlite3.Row] = []
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            marks = ",".join("?" * len(chunk))
            out.extend(self.store.rows(sql.format(marks=marks), (*chunk, *extra)))
        return out

    def _inst(self, market_id: str, symbol: str) -> BrokerInstrument | None:
        reg = self.broker.instruments.get(market_id)
        return reg.get(symbol) if reg else None

    def _build(self, user: str, fp: tuple[Any, ...]) -> Dataset:
        self.loads += 1
        states = self.accounts(user)
        acct_ids = [s.account.id for s in states]
        prefs = {**catalog.DEFAULT_PREFS, **(_j(self._one_data("journal_prefs", user)) or {})}
        try:
            tz = ZoneInfo(prefs.get("timezone") or "UTC")
        except (ZoneInfoNotFoundError, ValueError):
            tz = ZoneInfo("UTC")
        accounts = {
            s.account.id: {
                "id": s.account.id,
                "name": s.account.name,
                "type": s.account.type.value,
                "currency": s.account.currency,
                "market_id": s.account.market_id,
                "leverage": s.account.leverage,
                "period_id": s.account.period_id,
                "risk_limit_pct": s.account.risk.max_risk_pct,
            }
            for s in states
        }
        periods: dict[str, dict[str, Any]] = {}
        for r in self._rows(
            "SELECT * FROM account_periods WHERE account_id IN ({marks}) ORDER BY number",
            acct_ids,
        ):
            periods[r["id"]] = dict(r) | {
                "current": accounts[r["account_id"]]["period_id"] == r["id"]
            }
        tags = {
            r["id"]: dict(r)
            for r in self.store.rows("SELECT * FROM journal_tags WHERE user_id=?", (user,))
        }
        setups = {
            r["id"]: {
                "id": r["id"],
                "name": r["name"],
                "archived": bool(r["archived"]),
                "updated_at": r["updated_at"],
                "data": _j(r["data"]) or {},
            }
            for r in self.store.rows(
                "SELECT * FROM journal_templates WHERE user_id=? AND kind='setup'", (user,)
            )
        }
        # Setup version at the time of a trade = 1 + edits saved before the trade opened.
        setup_versions: dict[str, list[int]] = {}
        for r in self.store.rows(
            "SELECT ref_id, created_at FROM journal_revisions WHERE user_id=? AND kind='setup' "
            "ORDER BY created_at",
            (user,),
        ):
            setup_versions.setdefault(r["ref_id"], []).append(int(r["created_at"]))
        sessions: list[dict[str, Any]] = [
            dict(r) | {"data": _j(r["data"]) or {}}
            for r in self.store.rows(
                "SELECT * FROM journal_sessions WHERE user_id=? ORDER BY started_at", (user,)
            )
        ]
        objectives = [
            dict(r) | {"data": _j(r["data"]) or {}}
            for r in self.store.rows(
                "SELECT * FROM journal_objectives WHERE user_id=? ORDER BY created_at", (user,)
            )
        ]
        entries = self.store.rows(
            "SELECT * FROM journal_entries WHERE user_id=? ORDER BY closed_sim, closed_at, rowid",
            (user,),
        )
        pids = [e["position_id"] for e in entries]
        positions = self.store.positions_by_id(pids)
        slices = self.store.position_trades(pids)
        orders_by_pos: dict[str, list[Order]] = {}
        orders_by_id: dict[str, Order] = {}
        for r in self._rows(
            "SELECT * FROM orders WHERE account_id IN ({marks}) ORDER BY seq", acct_ids
        ):
            o = Store._order(r)
            orders_by_id[o.id] = o
            if o.position_id:
                orders_by_pos.setdefault(o.position_id, []).append(o)
        execs_by_pos: dict[str, list[Execution]] = {}
        execs_by_order: dict[str, list[Execution]] = {}
        for r in self._rows(
            "SELECT * FROM executions WHERE account_id IN ({marks}) ORDER BY sim_t, rowid",
            acct_ids,
        ):
            ex = Store._execution(r)
            execs_by_order.setdefault(ex.order_id, []).append(ex)
            if ex.position_id:
                execs_by_pos.setdefault(ex.position_id, []).append(ex)
        protective = {
            o.id
            for o in orders_by_id.values()
            if o.role in (OrderRole.STOP_LOSS, OrderRole.TAKE_PROFIT)
        }
        events_by_order: dict[str, list[dict[str, Any]]] = {}
        for r in self._rows(
            "SELECT * FROM events WHERE account_id IN ({marks}) AND order_id IS NOT NULL AND "
            "type IN ('order', 'order.modified') ORDER BY seq",
            acct_ids,
        ):
            if r["order_id"] in protective:
                events_by_order.setdefault(r["order_id"], []).append(
                    {
                        "seq": r["seq"],
                        "type": r["type"],
                        "order_id": r["order_id"],
                        "position_id": r["position_id"],
                        "sim_t": r["sim_t"],
                        "server_time": r["created_at"],
                        "data": json.loads(r["payload"]),
                    }
                )
        entry_tags: dict[str, list[str]] = {}
        for r in self.store.rows(
            "SELECT et.entry_id, et.tag_id FROM journal_entry_tags et JOIN journal_entries e ON "
            "e.id = et.entry_id WHERE e.user_id=?",
            (user,),
        ):
            entry_tags.setdefault(r["entry_id"], []).append(r["tag_id"])
        plans = {
            r["id"]: _j(r["original"]) or {}
            for r in self.store.rows(
                "SELECT id, original FROM journal_plans WHERE user_id=?", (user,)
            )
        }
        during: dict[str, str] = {}
        for r in self.store.rows(
            "SELECT position_id, emotion FROM journal_notes WHERE user_id=? AND position_id IS "
            "NOT NULL AND emotion IS NOT NULL ORDER BY created_at",
            (user,),
        ):
            during.setdefault(r["position_id"], r["emotion"])
        conditions = {
            r["position_id"]: _j(r["data"]) or {}
            for r in self._rows(
                "SELECT position_id, data FROM analytics_conditions WHERE account_id IN ({marks})",
                acct_ids,
            )
        }
        limit_pref = _d(prefs.get("max_risk_pct"))

        rows: list[TradeRow] = []
        for e in entries:
            pos = positions.get(e["position_id"])
            acc = accounts.get(e["account_id"])
            if pos is None or acc is None:
                continue
            inst = self._inst(pos.market_id, pos.symbol)
            trades = slices.get(pos.id) or []
            if inst is None or not trades:
                continue
            orders = list(orders_by_pos.get(pos.id, []))
            if pos.open_order_id and pos.open_order_id in orders_by_id:
                first = orders_by_id[pos.open_order_id]
                if first not in orders:
                    orders.insert(0, first)
            orders.sort(key=lambda o: o.seq)
            ex_ids: set[str] = set()
            execs: list[Execution] = []
            for x in [
                *execs_by_pos.get(pos.id, []),
                *(ex for o in orders for ex in execs_by_order.get(o.id, [])),
            ]:
                if x.id not in ex_ids:
                    ex_ids.add(x.id)
                    execs.append(x)
            execs.sort(key=lambda x: (x.sim_t, x.created_at))
            evs = sorted(
                (ev for o in orders for ev in events_by_order.get(o.id, [])),
                key=lambda ev: ev["seq"],
            )
            rec = facts.TradeRecords(pos, trades, orders, execs, evs)
            d = facts.details(rec, inst)
            plan = plans.get(e["plan_id"]) if e["plan_id"] else None
            limit = acc["risk_limit_pct"] or limit_pref
            reviewed = e["status"] == "reviewed"
            checks = assess.objective_checks(
                d, plan=plan if e["plan_id"] else None, reviewed=reviewed, limit_pct=limit
            )
            review = _j(e["review"]) or {}
            rows.append(
                self._row(
                    e,
                    pos,
                    inst,
                    trades,
                    execs,
                    d,
                    checks,
                    review,
                    plan,
                    acc,
                    entry_tags.get(e["id"], []),
                    during.get(pos.id),
                    conditions.get(pos.id),
                    setup_versions,
                    tz,
                )
            )
        rows.sort(key=lambda t: (t.closed_sim, t.closed_at, t.entry_id))
        for t in rows:  # trade -> practice session (journal rule: the session it CLOSED in)
            for sess in sessions:
                end = sess["ended_at"] if sess["ended_at"] is not None else 2**62
                if sess["account_id"] == t.account_id and sess["started_at"] <= t.closed_at <= end:
                    t.session_id = sess["id"]
        return Dataset(
            user, rows, accounts, periods, tags, setups, sessions, objectives, prefs, tz, fp
        )

    def _one_data(self, table: str, user: str) -> str | None:
        r = self.store.row(f"SELECT data FROM {table} WHERE user_id=?", (user,))
        return None if r is None else str(r["data"])

    @staticmethod
    def _row(
        e: sqlite3.Row,
        pos: Position,
        inst: BrokerInstrument,
        trades: list[Trade],
        execs: list[Execution],
        d: dict[str, Any],
        checks: list[dict[str, str]],
        review: dict[str, Any],
        plan: dict[str, Any] | None,
        acc: dict[str, Any],
        tag_ids: list[str],
        during: str | None,
        condition: dict[str, Any] | None,
        setup_versions: dict[str, list[int]],
        tz: ZoneInfo,
    ) -> TradeRow:
        net = sum((t.net for t in trades), ZERO)
        qty = sum((t.quantity for t in trades), ZERO)
        entry = _d(d["entry_price"])
        exit_ = _d(d["exit_price"])
        max_qty = _d(d["max_quantity"]) or qty
        eo = d.get("entry_order") or {}
        risk = _d(d["planned_risk"])
        r = None if not risk else net / risk

        def exc(key: str) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
            x = d.get(key)
            if not x:
                return None, None, None
            pct = None
            if entry:
                pct = (D(x["distance"]) / entry * 100).quantize(D("0.0001"))
            return _d(x["pnl"]), _d(x["r"]), pct

        mfe, mfe_r, mfe_pct = exc("mfe")
        mae, mae_r, mae_pct = exc("mae")
        spread_cost = None
        bid, ask = _d(eo.get("quote_bid")), _d(eo.get("quote_ask"))
        if bid is not None and ask is not None and ask >= bid:
            spread_cost = money.pnl((ask - bid) * qty * inst.multiplier * inst.conversion_rate)
        slip_vals = [
            D(x.slippage_ticks) * inst.tick_value * x.quantity
            for x in execs
            if x.slippage_ticks is not None
        ]
        slippage = money.pnl(sum(slip_vals, ZERO)) if slip_vals else None
        prot = d.get("protection") or []
        warnings = eo.get("risk_warnings")
        opened_at = d.get("opened_at")
        closed_at = int(e["closed_at"])
        pdt = datetime.fromtimestamp(closed_at / 1000, tz)
        sdt = datetime.fromtimestamp(pos.opened_sim / 1000, ZoneInfo("UTC"))
        sim_close = datetime.fromtimestamp(trades[-1].closed_sim / 1000, ZoneInfo("UTC"))
        setup_id = e["setup_id"]
        return TradeRow(
            entry_id=e["id"],
            position_id=pos.id,
            account_id=pos.account_id,
            period_id=pos.period_id,
            market_id=pos.market_id,
            instance=pos.instance,
            symbol=pos.symbol,
            asset_class=inst.spec.asset_class,
            direction="long" if pos.long else "short",
            quantity=qty,
            max_quantity=max_qty,
            entry_price=entry,
            exit_price=exit_,
            gross=sum((t.gross for t in trades), ZERO),
            commission=sum((t.commission for t in trades), ZERO),
            financing=sum((t.financing for t in trades), ZERO),
            net=net,
            opened_sim=pos.opened_sim,
            closed_sim=trades[-1].closed_sim,
            opened_at=opened_at,
            closed_at=closed_at,
            exit_reason=trades[-1].exit_reason,
            slices=len(trades),
            fills=len(execs),
            increases=int(d.get("increases") or 0),
            reversed=bool(d.get("reversed")),
            planned_risk=risk,
            risk_basis=d.get("planned_risk_basis"),
            r=r,
            has_stop_at_entry=bool(d.get("initial_stop_loss")),
            stop_widened=bool(d.get("stop_widened")),
            stop_moves=sum(1 for p in prot if p["role"] == "stop_loss" and p["action"] == "moved"),
            target_moves=sum(
                1 for p in prot if p["role"] == "take_profit" and p["action"] == "moved"
            ),
            stop_removed=any(p["role"] == "stop_loss" and p["action"] == "removed" for p in prot),
            mfe=mfe,
            mae=mae,
            mfe_r=mfe_r,
            mae_r=mae_r,
            mfe_pct=mfe_pct,
            mae_pct=mae_pct,
            notional=None if entry is None else money.pnl(calc.notional(inst, max_qty, entry)),
            risk_pct=_d(eo.get("risk_pct_of_equity")),
            equity_at_entry=_d(eo.get("equity")),
            rule_warnings=None
            if warnings is None
            else [
                str(w.get("code")) for w in warnings if str(w.get("code", "")).startswith("limit_")
            ],
            spread_cost_est=spread_cost,
            slippage=slippage,
            checks=checks,
            process=assess.process_summary(checks),
            status=e["status"],
            reviewed_at=e["reviewed_at"],
            tag_ids=tag_ids,
            setup_id=setup_id,
            setup_version=(
                1 + sum(1 for t in setup_versions.get(setup_id, []) if t < (opened_at or closed_at))
                if setup_id
                else None
            ),
            strategy=(review.get("strategy") or (plan or {}).get("strategy") or None),
            plan_id=e["plan_id"],
            plan_adherence=review.get("plan_adherence"),
            review=review,
            emotions={
                "plan": (plan or {}).get("emotion"),
                "before": review.get("emotion_before"),
                "during": during,
                "after": review.get("emotion_after"),
            },
            condition=condition,
            session_id=None,
            practice_day=pdt.date().isoformat(),
            practice_hour=pdt.hour,
            practice_weekday=pdt.isoweekday(),
            sim_day=sim_close.date().isoformat(),
            sim_hour=sdt.hour,
            sim_weekday=sdt.isoweekday(),
        )


def ids(items: Iterable[TradeRow]) -> list[str]:
    return [t.entry_id for t in items]
