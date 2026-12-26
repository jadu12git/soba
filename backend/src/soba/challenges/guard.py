"""The challenge rule engine: one guard per running phase, called by the broker itself.

The broker calls the guard under its lock and inside its transactions (see ``AccountGuard`` in
``broker/service.py``), so there is no moment in which an account changed but its rules weren't
evaluated, and no separate process whose failure would leave a challenge unprotected: if the guard
can't run, the broker's own operation fails.

Order of events for each simulated time ``t`` (the same input always gives the same result):

1. session boundary, when ``t`` reached it: overnight rule, close the session on the last prices
   before the boundary, end-of-day references, rules, objectives, expiry, then the new session's
   references;
2. for every instrument, in the market's order: new quote, then stop losses, take profits, closing
   orders, entry orders (commissions post with their fill), then margin call or stop-out;
3. valuation of the whole account, new peaks, then loss limits. All limits broken at the same
   moment are recorded; the one with the heaviest consequence decides (ties: definition order);
4. only if nothing ended the phase: position rules, then objectives and completion.

So a stop loss that fills at ``t`` fills before the account limits are evaluated at ``t``, a
margin stop-out happens before a challenge breach at the same ``t``, and a breach always wins over
an objective reached at the same ``t``.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Protocol

from soba.broker import calc, money
from soba.broker.models import ExitReason, Order, OrderRole, OrderType, Position, RejectCode
from soba.broker.service import AccountState, Broker, OrderReview, Rejection
from soba.broker.store import Store
from soba.challenges import conditions, objectives, repo, rules
from soba.challenges import schema as s
from soba.challenges.rules import Floor, mt, usd
from soba.challenges.state import SESSION_MS, Evidence, PhaseState
from soba.market.candles import Timeframe

if TYPE_CHECKING:
    from soba.challenges.conditions import CandleSource

log = logging.getLogger(__name__)

APPROACHING = Decimal("0.25")  # warn when a quarter of the allowance is left
RECOVERED = Decimal("0.40")  # and arm the warning again only above this
ANNOUNCE_STEP = Decimal("0.10")  # announce a trailing threshold after it moved a tenth
SAMPLE_OPEN_MS = 60_000  # equity history: every simulated minute with a position open
SAMPLE_FLAT_MS = 1_800_000
MAX_ENTRIES = 2_000


class Records(Protocol):
    """Where a guard keeps its state, breaches and equity history. A challenge phase uses the
    challenge tables (:class:`PhaseRecords`); a competition entry its own."""

    def save(self, store: Store, key: str, state: PhaseState, ev: Evidence | None) -> None: ...

    def load(self, store: Store, key: str) -> tuple[PhaseState, Evidence] | None: ...

    def add_breach(
        self,
        store: Store,
        key: str,
        rule_id: str,
        rule_type: str,
        kind: str,
        consequence: str,
        event_seq: int,
        sim_t: int,
        now: int,
        audit: dict[str, Any],
    ) -> int: ...

    def add_to_audit(self, store: Store, breach_id: int, data: dict[str, Any]) -> None: ...

    def add_equity(
        self,
        store: Store,
        key: str,
        t: int,
        state: PhaseState,
        lo: Decimal,
        hi: Decimal,
        floors: dict[str, str],
    ) -> None: ...


class PhaseRecords:
    save = staticmethod(repo.save_phase)
    add_breach = staticmethod(repo.add_breach)
    add_to_audit = staticmethod(repo.add_to_audit)
    add_equity = staticmethod(repo.add_equity)

    @staticmethod
    def load(store: Store, key: str) -> tuple[PhaseState, Evidence] | None:
        row = repo.phase(store, key)
        return None if row is None else (row.state, row.evidence)


FinishFn = Callable[["PhaseGuard", AccountState, str, dict[str, Any]], None]


class PhaseGuard:
    block = "challenge"  # the name of the live view and of the account events
    records: Records = PhaseRecords()

    def __init__(
        self,
        broker: Broker,
        definition: s.Definition,
        index: int,
        attempt_id: str,
        phase_id: str,
        state: PhaseState,
        evidence: Evidence,
        candles: CandleSource,
        on_finish: FinishFn,
    ) -> None:
        self.broker = broker
        self.definition = definition
        self.index = index
        self.phase = definition.phases[index]
        self.attempt_id = attempt_id
        self.phase_id = phase_id
        self.state = state
        self.evidence = evidence
        self.candles = candles
        self.on_finish = on_finish
        self.touched = False
        self.hour = definition.session_start_hour
        self.condition = definition.plan.condition if definition.plan else None
        self.instruments = definition.phase_market(index).instruments
        # The per-trade risk limit used as educational evidence (rule or objective).
        self._dirty = True  # objectives must be evaluated again
        self._evidence_dirty = False
        self._modify: dict[str, dict[str, Any]] = {}  # reviewed changes waiting to be applied
        self._tighter: set[str] = set()  # positions whose stop is being moved closer
        self._progress: list[tuple[Any, objectives.Progress]] = []
        self._streak_due = False
        self._liquidated: list[dict[str, Any]] | None = None
        self._last_seen_minute = -1
        self.blocked = ""  # why no new risk is accepted right now (not started, suspended)

    # ================================================================ persistence
    def persist(self, st: AccountState) -> None:
        self.records.save(
            self.broker.store,
            self.phase_id,
            self.state,
            self.evidence if self._evidence_dirty else None,
        )
        self._evidence_dirty = False
        self.touched = False

    def reload(self) -> None:
        saved = self.records.load(self.broker.store, self.phase_id)
        if saved is not None:
            self.state, self.evidence = saved
        self.touched = self._evidence_dirty = False
        self._dirty = True
        self._modify.clear()
        self._tighter.clear()

    def finished(self) -> bool:
        return bool(self.state.outcome)

    # ===================================================================== events
    def _emit(self, st: AccountState, kind: str, data: dict[str, Any], sim: int) -> None:
        self.broker._event(st, f"{self.block}.{kind}", data | {"phase": self.index + 1}, sim)

    def on_event(
        self,
        st: AccountState,
        type_: str,
        data: dict[str, Any],
        sim_t: int,
        order_id: str | None,
        position_id: str | None,
    ) -> None:
        """Collect evidence from the broker's own events (never from anything a client says)."""
        if type_.startswith(f"{self.block}."):
            return
        self._dirty = True
        ev = self.evidence
        if type_ == "execution":
            if self._liquidated is not None:
                self._liquidated.append(data)
            rec = ev.orders.get(order_id or "")
            if rec is not None and order_id not in ev.entries and len(ev.entries) < MAX_ENTRIES:
                assert order_id is not None
                ev.entries.append(order_id)
                rec["filled"] = sim_t
                rec["session"] = self.state.session
                self.state.session_entries += 1
                if rec["type"] == "market":
                    self._task("market_order", sim_t, order_id)
                elif rec["type"] == "limit" and rec["away"]:
                    self._task("limit_order", sim_t, order_id)
                elif rec["type"] in ("stop", "stop_limit"):
                    self._task("stop_order", sim_t, order_id)
                self._evidence_dirty = True
        elif type_ in ("position.opened", "position.changed"):
            pos = next((p for p in st.positions.values() if p.id == position_id), None)
            rec = ev.orders.get(order_id or "")
            if type_ == "position.opened" and rec is not None and rec["stop"] and rec["target"]:
                self._task("bracket", sim_t, order_id)
            if type_ == "position.changed" and pos is not None and pos.open_order_id != order_id:
                self._task("scale_in", sim_t, order_id)
        elif type_ == "trade.closed" and position_id:
            net = Decimal(ev.open_net.get(position_id, "0")) + Decimal(data["net_pnl"])
            ev.open_net[position_id] = str(net)
            if data["exit_reason"] == "partial_close":
                self._task("partial_close", sim_t, order_id)
            self._evidence_dirty = True
        elif type_ == "position.closed" and position_id:
            row = self.broker.store.position(position_id)
            entry = ev.orders.get(row.open_order_id if row and row.open_order_id else "")
            net = Decimal(ev.open_net.pop(position_id, "0"))
            ev.closed.append(
                {
                    "position": position_id,
                    "symbol": data["symbol"],
                    "net": mt(net),
                    "t": sim_t,
                    "session": self.state.session,
                    "protected": bool(entry and entry["stop"]),
                }
            )
            self.state.loss_streak = self.state.loss_streak + 1 if net < 0 else 0
            self._streak_due = True
            self._evidence_dirty = True
        elif type_ == "order":
            if (
                data["to"] == "cancelled"
                and data.get("reason") == "user"
                and data["role"] == "entry"
                and data["filled"] == "0"
            ):
                self._task("cancel_order", sim_t, order_id)
        elif type_ == "order.modified":
            change = self._modify.pop(order_id or "", None)
            if change is not None and order_id is not None:
                old = ev.orders.get(order_id, {})
                ev.orders[order_id] = change
                if "filled" in old:
                    change["filled"], change["session"] = old["filled"], old["session"]
                self._evidence_dirty = True
            if data.get("role") == "stop_loss" and position_id in self._tighter:
                self._task("move_stop", sim_t, order_id)
        if type_ in ("order.modified", "position.closed") and position_id:
            self._tighter.discard(position_id)

    def _task(self, name: str, sim: int, order_id: str | None) -> None:
        if name not in self.evidence.tasks:
            self.evidence.tasks[name] = {"t": sim, "order": order_id}
            self._evidence_dirty = True

    # ================================================================== valuation
    def _measure(self, st: AccountState) -> dict[str, Any]:
        if not st.positions:
            return {
                "balance": st.balance,
                "equity": st.balance,
                "unrealized": money.ZERO,
                "used_margin": money.ZERO,
                "exposure": money.ZERO,
            }
        return self.broker.metrics(st, reserved=False)

    def _update(self, m: dict[str, Any]) -> None:
        x = self.state
        eq, bal = m["equity"], m["balance"]
        x.equity, x.balance = eq, bal
        if eq > x.peak_equity:
            x.peak_equity = eq
        if bal > x.peak_balance:
            x.peak_balance = bal
        if eq > x.session_peak_equity:
            x.session_peak_equity = eq
        if bal > x.session_peak_balance:
            x.session_peak_balance = bal
        if eq < x.low_equity:
            x.low_equity = eq
        dd = x.peak_equity - eq
        if dd > x.max_drawdown:
            x.max_drawdown = dd
        if m["used_margin"] > 0 and eq > 0:
            pct = (m["used_margin"] / eq * 100).quantize(Decimal("0.1"))
            if pct > x.max_margin_pct:
                x.max_margin_pct = pct
        lo, hi = (Decimal(v) for v in x.interval) if x.interval else (eq, eq)
        x.interval = [str(min(lo, eq)), str(max(hi, eq))]

    def _flat(self, st: AccountState) -> bool:
        return not st.positions and not st.orders

    # ======================================================== time: sessions, expiry
    def before_time(self, st: AccountState, t: int) -> None:
        while not self.finished() and t >= self.state.session_start + SESSION_MS:
            self._boundary(st, self.state.session_start + SESSION_MS)

    def _boundary(self, st: AccountState, at: int) -> None:
        x = self.state
        for r in self.phase.rules:
            if isinstance(r, s.NoOvernight) and st.positions:
                held = ", ".join(sorted(st.positions))
                self._position_breach(
                    st,
                    r,
                    list(st.positions.values()),
                    at,
                    f"Still holding {held} when the session ended.",
                )
                if self.finished():
                    return
        m = self._measure(st)
        self._update(m)
        x.eod_balance = max(x.eod_balance, x.balance)
        x.eod_equity = max(x.eod_equity, x.equity)
        net = x.balance - x.session_balance
        record = {
            "n": x.session,
            "start": x.session_start,
            "end": at,
            "entries": x.session_entries,
            "net": mt(net),
            "balance": mt(x.balance),
            "equity": mt(x.equity),
            "signals": x.session_signals,
            "bars": x.session_bars,
        }
        x.sessions.append(record)
        self._emit(st, "session_ended", record, at)
        self._dirty = True
        x.session += 1
        x.session_start = at
        x.session_balance = x.session_peak_balance = x.balance
        x.session_equity = x.session_peak_equity = x.equity
        x.session_entries = x.loss_streak = x.session_signals = x.session_bars = 0
        if x.restricted in ("restrict", "lock"):
            x.restricted = x.restricted_by = ""
            self._emit(st, "unlocked", {"reason": "a new simulated session started"}, at)
        for f in self._floors():
            if isinstance(f.rule, s.DailyLoss):
                x.warned.pop(f.rule.id, None)
                x.broken.pop(f.rule.id, None)
        self._sample(st, at, force=True)
        self._check_floors(st, m, at, [])
        if self.finished():
            return
        self._objectives(st, at)
        if self.finished():
            return
        if x.session >= self.phase.max_days:
            self._time_up(st, at)
            return
        refs = {f.rule.id: mt(f.threshold) for f in self._floors()}
        self._emit(
            st,
            "session_started",
            {
                "n": x.session,
                "balance": mt(x.balance),
                "equity": mt(x.equity),
                "thresholds": refs,
            },
            at,
        )

    def _time_up(self, st: AccountState, at: int) -> None:
        """The last session of the phase is over."""
        left = [objectives.title(o) for o, p in self._progress if o.required and not p.met]
        self._finish(
            st,
            "expired",
            at,
            {
                "code": "time_limit",
                "message": f"The phase ended after {self.phase.max_days} simulated sessions "
                "before every objective was reached. This is not a rule breach.",
                "missing": left,
            },
            ExitReason.CHALLENGE_END,
        )

    # =================================================================== continuous
    def _floors(self) -> list[Floor]:
        return rules.floors(self.phase.rules, self.state)

    def after_time(self, st: AccountState, t: int, symbols: list[str]) -> None:
        x = self.state
        x.sim = t
        minute = t // 60_000
        new_minute = minute != self._last_seen_minute
        self._last_seen_minute = minute
        if not st.positions and not self._dirty and not new_minute:
            return  # flat and nothing changed: equity can't have moved
        m = self._measure(st)
        self._update(m)
        self._check_floors(st, m, t, symbols)
        if self.finished():
            return
        if self._streak_due:
            self._streak_due = False
            self._check_streak(st, m, t)
            if self.finished():
                return
        if new_minute:
            self._minute(st, t)
            if self.finished():
                return
        if self._dirty or st.positions:
            self._objectives(st, t)
            if self.finished():
                return
        self._sample(st, t)

    def _check_floors(
        self, st: AccountState, m: dict[str, Any], t: int, symbols: list[str]
    ) -> None:
        x = self.state
        fresh: list[Floor] = []
        fs = self._floors()
        for f in fs:
            rid = f.rule.id
            if f.breached(m):
                if rid not in x.broken:
                    fresh.append(f)
                continue
            x.broken.pop(rid, None)
            left = f.remaining(m)
            if left <= f.allowance * APPROACHING:
                if rid not in x.warned:
                    x.warned[rid] = 1
                    self.touched = True
                    self._emit(
                        st,
                        "warning",
                        {
                            "rule_id": rid,
                            "title": rules.title(f.rule),
                            "remaining": mt(left),
                            "threshold": mt(f.threshold),
                            "measure": f.measure,
                            "message": f"{rules.title(f.rule)}: {usd(left)} left before "
                            f"{f.measure} reaches {usd(f.threshold)}.",
                        },
                        t,
                    )
            elif left >= f.allowance * RECOVERED:
                x.warned.pop(rid, None)
            self._announce(st, f, t)
        if fresh:
            self._breach(st, fresh, m, t, symbols)

    def _announce(self, st: AccountState, f: Floor, t: int) -> None:
        """A threshold that trails is announced when it moved noticeably, not on every new high."""
        if not isinstance(f.rule, s.TrailingDrawdown | s.EodTrailingDrawdown):
            return
        x, rid = self.state, f.rule.id
        first = x.initial - f.allowance
        last = Decimal(x.marks.get(rid, str(first)))
        step = f.allowance * ANNOUNCE_STEP
        if f.threshold <= last or (f.threshold - last < step and not f.capped):
            return
        x.marks[rid] = str(f.threshold)
        self._emit(
            st,
            "threshold_raised",
            {
                "rule_id": rid,
                "title": rules.title(f.rule),
                "from": mt(last),
                "threshold": mt(f.threshold),
                "reference": mt(f.reference),
                "reference_name": f.reference_name,
                "capped": f.capped,
            },
            t,
        )

    def _audit(
        self, st: AccountState, m: dict[str, Any], t: int, symbols: list[str]
    ) -> dict[str, Any]:
        b = self.broker
        quotes = {}
        for sym in [*st.positions, *[y for y in symbols if y not in st.positions]]:
            q = b._quote(st, sym)
            inst = b._inst(st, sym)
            if q is not None:
                quotes[sym] = {
                    "bid": inst.fmt(q.bid),
                    "ask": inst.fmt(q.ask),
                    "seq": q.seq,
                    "t": q.t,
                }
        x = self.state
        positions = []
        for p in st.positions.values():
            v = b._position_view(st, p)
            keep = (
                "id",
                "symbol",
                "direction",
                "quantity",
                "avg_entry_price",
                "unrealized_pnl",
                "stop_loss",
                "take_profit",
            )
            positions.append({k: v.get(k) for k in keep})
        return {
            "attempt": self.attempt_id,
            "phase": self.index + 1,
            "phase_id": self.phase_id,
            "challenge": self.definition.id,
            "challenge_version": self.definition.version,
            "sim_t": t,
            "processed_at": b.wall(),
            "event_seq": st.event_seq,
            "trigger": {"kind": "quote" if symbols else "session_boundary", "symbols": symbols},
            "quotes": quotes,
            "balance": mt(m["balance"]),
            "equity": mt(m["equity"]),
            "realized_net": mt(m["balance"] - x.initial),
            "unrealized": mt(m["unrealized"]),
            "starting_balance": mt(x.initial),
            "peak_equity": mt(x.peak_equity),
            "peak_balance": mt(x.peak_balance),
            "session": x.session + 1,
            "session_balance": mt(x.session_balance),
            "session_equity": mt(x.session_equity),
            "positions": positions,
        }

    def _breach(
        self, st: AccountState, fresh: list[Floor], m: dict[str, Any], t: int, symbols: list[str]
    ) -> None:
        x = self.state
        self.touched = self._dirty = True
        base = self._audit(st, m, t, symbols)
        ids: list[int] = []
        # heaviest consequence first; Python's sort keeps the definition's order within ties
        ordered = sorted(fresh, key=lambda f: -s.RANK[f.rule.consequence])
        for f in ordered:
            value = f.value(m)
            rid = f.rule.id
            x.broken[rid] = 1
            x.violations[rid] = x.violations.get(rid, 0) + 1
            audit = base | {
                "rule_id": rid,
                "rule_type": f.rule.type,
                "title": rules.title(f.rule),
                "rule": f.rule.model_dump(mode="json"),
                "measure": f.measure,
                "observed": mt(value),
                "threshold": mt(f.threshold),
                "beyond": mt(f.threshold - value),
                "allowance": mt(f.allowance),
                "reference": mt(f.reference),
                "reference_name": f.reference_name,
                "capped": f.capped,
                "consequence": f.rule.consequence,
                "decisive": f is ordered[0],
            }
            self._emit(
                st,
                "breach",
                {
                    "rule_id": rid,
                    "title": audit["title"],
                    "observed": audit["observed"],
                    "threshold": audit["threshold"],
                    "beyond": audit["beyond"],
                    "measure": f.measure,
                    "consequence": f.rule.consequence,
                },
                t,
            )
            ids.append(
                self.records.add_breach(
                    self.broker.store,
                    self.phase_id,
                    rid,
                    f.rule.type,
                    "breach",
                    f.rule.consequence,
                    st.event_seq,
                    t,
                    self.broker.wall(),
                    audit,
                )
            )
        top = ordered[0]
        rule = top.rule
        value = top.value(m)
        message = (
            f"{rules.title(rule)}: {top.measure} was {usd(value)}, "
            + ("at" if value == top.threshold else f"{usd(top.threshold - value)} beyond")
            + f" the threshold of {usd(top.threshold)}."
        )
        if rule.consequence in s.TERMINAL:
            self._sample(st, t, force=True)
            self._finish(
                st,
                "failed",
                t,
                {
                    "code": "rule_breach",
                    "rule_id": rule.id,
                    "rule_type": rule.type,
                    "consequence": rule.consequence,
                    "breach_id": ids[0],
                    "message": message,
                },
                ExitReason.CHALLENGE_BREACH,
                ids,
            )
        elif rule.consequence in ("restrict", "lock_session"):
            self._restrict(st, rule, t, message, ids)

    def _restrict(self, st: AccountState, rule: Any, t: int, message: str, ids: list[int]) -> None:
        x = self.state
        lock = rule.consequence == "lock_session"
        if x.restricted != "lock":
            x.restricted = "lock" if lock else "restrict"
            x.restricted_by = rule.id
        self._emit(
            st,
            "restricted",
            {"rule_id": rule.id, "title": rules.title(rule), "lock": lock, "message": message},
            t,
        )
        for o in list(st.orders.values()):
            if o.role is OrderRole.ENTRY:
                self.broker._cancel(st, o, "challenge_restriction", t)
        if lock:
            self._close_all(st, ExitReason.CHALLENGE_RULE, "challenge_session_lock", t, ids)

    def _close_all(
        self, st: AccountState, reason: ExitReason, why: str, t: int, ids: list[int]
    ) -> dict[str, Any]:
        """Liquidate through the broker and keep breach equity and final equity apart."""
        before = self.state.equity
        had = bool(st.positions)
        if had:
            self._emit(st, "liquidation_started", {"equity": mt(before), "reason": why}, t)
        self._liquidated = []
        try:
            self.broker.flatten(st, reason, why, t)
        finally:
            fills, self._liquidated = self._liquidated, None
        self._update(self._measure(st))
        out = {
            "equity_before": mt(before),
            "equity_after": mt(self.state.equity),
            "commission": mt(sum((Decimal(f["commission"]) for f in fills or []), money.ZERO)),
            "executions": [
                {
                    k: f.get(k)
                    for k in (
                        "id",
                        "symbol",
                        "side",
                        "quantity",
                        "price",
                        "commission",
                        "realized_pnl",
                    )
                }
                for f in fills or []
            ],
        }
        if had:
            self._emit(st, "liquidation_completed", out, t)
        for i in ids:
            self.records.add_to_audit(self.broker.store, i, {"liquidation": out})
        return out

    def _check_streak(self, st: AccountState, m: dict[str, Any], t: int) -> None:
        x = self.state
        for r in self.phase.rules:
            if not isinstance(r, s.ConsecutiveLosses) or x.loss_streak < r.max:
                continue
            x.loss_streak = 0
            x.violations[r.id] = x.violations.get(r.id, 0) + 1
            message = f"{r.max} losing trades in a row in this session."
            audit = self._audit(st, m, t, []) | {
                "rule_id": r.id,
                "rule_type": r.type,
                "title": rules.title(r),
                "rule": r.model_dump(mode="json"),
                "observed": str(r.max),
                "threshold": str(r.max),
                "consequence": r.consequence,
                "message": message,
                "trigger": {"kind": "position_closed", "symbols": []},
            }
            self._emit(
                st,
                "breach",
                {
                    "rule_id": r.id,
                    "title": rules.title(r),
                    "message": message,
                    "consequence": r.consequence,
                },
                t,
            )
            bid = self.records.add_breach(
                self.broker.store,
                self.phase_id,
                r.id,
                r.type,
                "breach",
                r.consequence,
                st.event_seq,
                t,
                self.broker.wall(),
                audit,
            )
            if r.consequence in s.TERMINAL:
                why = {
                    "code": "rule_breach",
                    "rule_id": r.id,
                    "rule_type": r.type,
                    "consequence": r.consequence,
                    "breach_id": bid,
                    "message": f"{rules.title(r)}: {message}",
                }
                self._finish(st, "failed", t, why, ExitReason.CHALLENGE_BREACH, [bid])
            elif r.consequence in ("restrict", "lock_session"):
                self._restrict(st, r, t, f"{rules.title(r)}: {message}", [bid])

    def _minute(self, st: AccountState, t: int) -> None:
        """Checks that only depend on time: once per simulated minute is exact enough because
        their limits are whole minutes."""
        for r in self.phase.rules:
            if isinstance(r, s.MaxHolding) and st.positions:
                old = [p for p in st.positions.values() if t - p.opened_sim >= r.minutes * 60_000]
                if old and r.id + ":" + old[0].id not in self.state.broken:
                    self._position_breach(
                        st,
                        r,
                        old,
                        t,
                        f"{', '.join(p.symbol for p in old)} held for {r.minutes} simulated "
                        "minutes.",
                    )
                    if self.finished():
                        return
            if isinstance(r, s.TradingWindow) and r.consequence == "reject":
                minute = (t // 60_000) % 1440
                if not rules.in_window(r, minute):
                    for o in list(st.orders.values()):
                        if o.role is OrderRole.ENTRY:
                            self.broker._cancel(st, o, "challenge_window_closed", t)
        c = self.condition
        if c is not None:
            tf = Timeframe.parse(c.timeframe)
            if t // tf.ms != (t - 60_000) // tf.ms:
                sides = [conditions.side(c, self.candles, y, t) for y in self.instruments]
                if any(v is not None for v in sides):
                    self.state.session_bars += 1
                    self.state.session_signals += any(v in ("buy", "sell") for v in sides)

    def _position_breach(
        self, st: AccountState, r: Any, positions: list[Position], t: int, message: str
    ) -> None:
        x = self.state
        m = self._measure(st)
        self._update(m)
        x.violations[r.id] = x.violations.get(r.id, 0) + 1
        for p in positions:
            x.broken[r.id + ":" + p.id] = 1
        audit = self._audit(st, m, t, []) | {
            "rule_id": r.id,
            "rule_type": r.type,
            "title": rules.title(r),
            "rule": r.model_dump(mode="json"),
            "consequence": r.consequence,
            "message": message,
            "trigger": {"kind": "time", "symbols": [p.symbol for p in positions]},
        }
        self._emit(
            st,
            "breach",
            {
                "rule_id": r.id,
                "title": rules.title(r),
                "message": message,
                "consequence": r.consequence,
            },
            t,
        )
        bid = self.records.add_breach(
            self.broker.store,
            self.phase_id,
            r.id,
            r.type,
            "breach",
            r.consequence,
            st.event_seq,
            t,
            self.broker.wall(),
            audit,
        )
        if r.consequence in s.TERMINAL:
            why = {
                "code": "rule_breach",
                "rule_id": r.id,
                "rule_type": r.type,
                "consequence": r.consequence,
                "breach_id": bid,
                "message": f"{rules.title(r)}: {message}",
            }
            self._finish(st, "failed", t, why, ExitReason.CHALLENGE_BREACH, [bid])
        elif r.consequence == "liquidate":
            for p in positions:
                q = self.broker._quote(st, p.symbol)
                if q is not None:
                    self.broker._close_now(
                        st, p, p.quantity, q, ExitReason.CHALLENGE_RULE, "challenge"
                    )

    # =================================================================== completion
    def _objectives(self, st: AccountState, t: int) -> None:
        x = self.state
        if self._dirty or not self._progress:
            todo = self.phase.objectives
        else:  # only prices moved: just the money objectives can have changed
            todo = [
                o for o in self.phase.objectives if isinstance(o, s.ProfitTarget | s.Consistency)
            ]
            if not todo:
                return
        flat = self._flat(st)
        fresh = {o.id: objectives.evaluate(o, x, self.evidence, flat) for o in todo}
        old = {o.id: p for o, p in self._progress}
        self._progress = [(o, fresh.get(o.id) or old[o.id]) for o in self.phase.objectives]
        self._dirty = False
        for o, p in self._progress:
            if p.met and o.id not in x.met:
                x.met[o.id] = t
                self.touched = True
                self._emit(
                    st,
                    "objective",
                    {"objective_id": o.id, "title": objectives.title(o), "value": p.value},
                    t,
                )
        self._dirty = False  # our own announcements don't change any objective
        missing = [o for o, p in self._progress if o.required and not p.met]
        if not flat:
            return
        if not missing:
            self._finish(
                st,
                "passed",
                t,
                {
                    "code": "objectives_met",
                    "message": "Every required objective was reached within the rules, with no "
                    "open positions or working orders.",
                },
                ExitReason.CHALLENGE_END,
            )
            return
        done = any(o.id in x.met for o in self.phase.objectives if o.required)
        paper = all(isinstance(o, objectives.PAPERWORK) for o in missing)
        reviews = next((o for o in missing if isinstance(o, s.SessionReviews)), None)
        enough = reviews is None or len(x.sessions) >= reviews.min
        if paper and done and enough and x.restricted != "review":
            x.restricted, x.restricted_by = "review", ""
            self._emit(
                st,
                "trading_complete",
                {
                    "missing": [objectives.title(o) for o in missing],
                    "message": "The trading part is done. Trading and the clock have stopped; "
                    "finish the remaining steps to complete the phase.",
                },
                t,
            )

    def recheck(self, st: AccountState) -> None:
        """Evaluate objectives after a server-graded answer or a review (no new price needed)."""
        self._dirty = True
        self._objectives(st, self.state.sim)

    def _finish(
        self,
        st: AccountState,
        outcome: str,
        t: int,
        why: dict[str, Any],
        exit_reason: ExitReason,
        breach_ids: list[int] | None = None,
    ) -> None:
        x = self.state
        if x.outcome:
            return
        x.outcome = outcome
        x.sim = t
        self.touched = self._evidence_dirty = True
        liquidation = self._close_all(
            st, exit_reason, f"challenge_{why['code']}", t, breach_ids or []
        )
        why = why | {"liquidation": liquidation}
        self.broker.close_account(st, exit_reason, f"challenge {outcome}", t)
        self._sample(st, t + 1, force=True)
        self._progress = [
            (o, objectives.evaluate(o, x, self.evidence, True)) for o in self.phase.objectives
        ]
        self._emit(
            st,
            "phase_finished",
            {"outcome": outcome, "code": why["code"], "message": why["message"]},
            t,
        )
        self.on_finish(self, st, outcome, why)

    def stop(self, st: AccountState, outcome: str, why: dict[str, Any]) -> None:
        """Withdraw (or expire) from outside the price pipeline."""
        self._finish(st, outcome, self.state.sim, why, ExitReason.CHALLENGE_END)

    # ====================================================================== history
    def _sample(self, st: AccountState, t: int, force: bool = False) -> None:
        x = self.state
        every = SAMPLE_OPEN_MS if st.positions else SAMPLE_FLAT_MS
        if not force and t - x.sampled < every and not self._floor_moved():
            return
        lo, hi = (Decimal(v) for v in x.interval) if x.interval else (x.equity, x.equity)
        fl = {f.rule.id: mt(f.threshold) for f in self._floors()}
        self.records.add_equity(self.broker.store, self.phase_id, t, x, lo, hi, fl)
        x.sampled_floors = fl
        x.sampled = t
        x.interval = []

    def _floor_moved(self) -> bool:
        """A step in a threshold gets its own point, at most once per simulated second and only
        when it moved by a visible amount, so the chart never has to interpolate a step."""
        old = self.state.sampled_floors
        for f in self._floors():
            if abs(f.threshold - Decimal(old.get(f.rule.id, "0"))) >= f.allowance / 50:
                return True
        return False

    # ============================================================== pre-trade review
    def _projection(self, st: AccountState, r: OrderReview) -> rules.Projection:
        b, m = self.broker, r.metrics
        inst = b._inst(st, r.symbol)
        skip = r.replacing.id if r.replacing is not None else None
        working = [
            o
            for o in st.orders.values()
            if o.role is OrderRole.ENTRY and not o.reduce_only and o.id != skip
        ]
        pos = st.positions.get(r.symbol)
        same = pos if pos is not None and pos.side is r.side else None
        exposure: Decimal = m["exposure"]
        inst_exposure = money.ZERO
        if pos is not None:
            mark = b._mark(st, pos)
            px = inst.price(mark) if mark is not None else pos.avg_price
            held = calc.notional(inst, pos.quantity, px)
            if same is None:  # the order closes (part of) the opposite position first
                closing = min(pos.quantity, r.quantity - r.increasing)
                exposure -= held * closing / pos.quantity
                held -= held * closing / pos.quantity
            inst_exposure += held
        pos_qty = (same.quantity if same else money.ZERO) + r.increasing
        held_symbols = set(st.positions) | {r.symbol}
        if pos is not None and same is None and r.increasing <= 0 and r.quantity >= pos.quantity:
            held_symbols.discard(r.symbol)
        for o in working:
            inc = b._increasing_qty(st, o.symbol, o.side, o.remaining)
            ref = b._order_ref_ticks(st, o)
            if inc <= 0 or ref is None:
                continue
            oi = b._inst(st, o.symbol)
            n = calc.notional(oi, inc, oi.price(ref))
            exposure += n
            held_symbols.add(o.symbol)
            if o.symbol == r.symbol:
                inst_exposure += n
                if o.side is r.side:
                    pos_qty += inc
        add = calc.notional(inst, r.increasing, r.reference)
        released = b._released_margin(st, r.symbol, r.side, r.quantity)

        # Planned loss of the resulting position: the new part, plus what is already held (at the
        # stop that will protect the whole position) plus same-side orders that are waiting.
        stop = r.stop_ticks
        if stop is None and same is not None:
            cur, _ = b._protection(st, same)
            stop = cur.stop_ticks if cur else None
        loss: Decimal | None = None
        if stop is not None and r.increasing > 0:
            loss = (
                money.pnl(
                    -calc.gross_pnl(inst, r.side, r.reference, inst.price(stop), r.increasing)
                )
                + calc.commission(inst, r.increasing, r.reference)
                + calc.commission(inst, r.increasing, inst.price(stop))
            )
            if same is not None:
                loss += max(money.ZERO, -(b._pnl_at(inst, same, stop) or money.ZERO))
            for o in working:
                rec = self.evidence.orders.get(o.id)
                if o.symbol == r.symbol and o.side is r.side and rec is not None:
                    loss = None if rec["risk"] is None else loss + Decimal(rec["risk"])
                    if loss is None:
                        break
        total = loss
        if total is not None:
            for p in st.positions.values():
                if p is same or (p is pos and r.increasing > 0):
                    continue
                cur, _ = b._protection(st, p)
                at = b._pnl_at(b._inst(st, p.symbol), p, cur.stop_ticks if cur else None)
                if at is None:
                    total = None
                    break
                total += max(money.ZERO, -at)
        if total is not None:
            for o in working:
                if o.symbol == r.symbol and o.side is r.side:
                    continue  # already in ``loss``
                risk = self.evidence.orders.get(o.id, {}).get("risk")
                if risk is None:
                    total = None
                    break
                total += Decimal(risk)
        rr = None
        if r.planned_loss and r.planned_reward is not None and r.planned_loss > 0:
            rr = (r.planned_reward / r.planned_loss).quantize(Decimal("0.01"))
        return rules.Projection(
            symbol=r.symbol,
            order_type=r.type.value,
            unit=inst.trading.quantity_unit,
            quantity=r.quantity,
            increasing=r.increasing,
            position_quantity=pos_qty,
            positions=len(held_symbols),
            exposure=exposure + add,
            instrument_exposure=inst_exposure + add,
            margin=m["used_margin"] + m["reserved_margin"] + r.margin - released,
            equity=m["equity"],
            balance=m["balance"],
            initial=self.state.initial,
            planned_loss=loss,
            open_risk=total,
            reward_risk=rr,
            has_stop=stop is not None,
            minute_of_day=(r.sim // 60_000) % 1440,
            session_trades=self.state.session_entries + len(working) + 1,
        )

    def review_order(self, st: AccountState, r: OrderReview) -> dict[str, Any]:
        x = self.state
        if r.increasing > 0 and (x.restricted or x.outcome):
            why = {
                "review": "The trading part of this phase is complete. Finish the remaining steps "
                "to complete it.",
                "lock": "Trading is locked until the next simulated session.",
                "restrict": "New risk is blocked until the next simulated session. You can still "
                "reduce or close positions.",
            }.get(x.restricted, "This phase has ended.")
            raise Rejection(RejectCode.CHALLENGE_RULE, why)
        if r.increasing > 0 and self.blocked:
            raise Rejection(RejectCode.CHALLENGE_RULE, self.blocked)
        p = self._projection(st, r)
        results = rules.pre_trade(self.phase.rules, p)
        warnings = []
        for rule, c in results:
            if c.ok:
                continue
            if rule.consequence == "reject":
                raise Rejection(
                    RejectCode.CHALLENGE_RULE, f"{rules.title(rule)}: {c.message}.", rule.id
                )
            warnings.append(
                {
                    "code": f"challenge_{rule.type}",
                    "message": f"{rules.title(rule)}: {c.message}.",
                    "rule_id": rule.id,
                }
            )
            if not r.dry_run:
                self._flag(st, rule, c.message, r.order_id, r.sim)
        if r.increasing > 0:
            self._remember(st, r, p)
        fs = self._floors()
        m = r.metrics
        out: dict[str, Any] = {
            "checks": [
                {
                    "rule_id": rule.id,
                    "title": rules.title(rule),
                    "ok": c.ok,
                    "message": c.message,
                    "consequence": rule.consequence,
                }
                for rule, c in results
            ],
            "warnings": warnings,
            "planned_risk": None if p.planned_loss is None else mt(p.planned_loss),
            "projected_exposure": mt(p.exposure),
            "projected_margin": mt(p.margin),
            "floors": [
                {
                    "rule_id": f.rule.id,
                    "title": rules.title(f.rule),
                    "measure": f.measure,
                    "threshold": mt(f.threshold),
                    "remaining": mt(f.remaining(m)),
                }
                for f in fs
            ],
            "scenario": None,
        }
        if p.planned_loss is not None and r.increasing > 0:
            after = m["equity"] - p.planned_loss
            crossed = [
                f
                for f in rules.effective_floors(fs).values()
                if (after if f.measure == "equity" else m["balance"] - p.planned_loss)
                <= f.threshold
            ]
            out["scenario"] = {
                "equity_at_stop": mt(after),
                "label": "Estimate only: equity if the stop filled exactly at its price and "
                "nothing else moved. A gap can make the real result worse.",
                "breaches": [rules.title(f.rule) for f in crossed],
            }
            for f in crossed:
                warnings.append(
                    {
                        "code": "challenge_floor_before_stop",
                        "message": f"{rules.title(f.rule)} would be reached before this stop "
                        f"loss: the threshold is {usd(f.threshold)}, and the stop would leave "
                        f"about {usd(after)}.",
                        "rule_id": f.rule.id,
                    }
                )
        return out

    def _remember(self, st: AccountState, r: OrderReview, p: rules.Projection) -> None:
        """Keep what was planned with this order, as evidence, once it is accepted."""
        q = self.broker._quote(st, r.symbol)
        inst = self.broker._inst(st, r.symbol)
        away = q is not None and r.reference != inst.price(
            calc.fill_price_ticks(r.side, q.bid, q.ask)
        )
        aligned: bool | None = None
        if self.condition is not None:
            side = conditions.side(self.condition, self.candles, r.symbol, r.sim)
            aligned = None if side is None else side == r.side.value
        rec: dict[str, Any] = {
            "symbol": r.symbol,
            "side": r.side.value,
            "type": r.type.value,
            "quantity": money.text(r.quantity),
            "risk": None if p.planned_loss is None else mt(p.planned_loss),
            "stop": p.has_stop,
            "target": r.target_ticks is not None,
            "away": away and r.type is OrderType.LIMIT,
            "aligned": aligned,
            "t": r.sim,
        }
        if r.order_id is not None:
            self.evidence.orders[r.order_id] = rec
            self._evidence_dirty = True
        elif r.replacing is not None:
            self._modify[r.replacing.id] = rec

    def review_protection(
        self, st: AccountState, pos: Position, old_stop: int | None, new_stop: int | None
    ) -> None:
        if old_stop is None:
            return
        farther = new_stop is not None and (
            new_stop < old_stop if pos.long else new_stop > old_stop
        )
        for r in self.phase.rules:
            if isinstance(r, s.RequireStop):
                msg = ""
                if new_stop is None and not r.allow_remove:
                    msg = "the stop loss can't be removed while the position is open"
                elif farther and not r.allow_widen:
                    msg = "the stop loss can't be moved further away, that adds planned risk"
                if msg:
                    self._protection_break(st, r, msg)
            elif isinstance(r, s.RiskPerTrade) and farther:
                inst = self.broker._inst(st, pos.symbol)
                loss = -(self.broker._pnl_at(inst, pos, new_stop) or money.ZERO)
                m = self.broker.metrics(st)
                base = {"initial": self.state.initial, "balance": m["balance"]}
                lim = r.limit.money(base.get(r.base, m["equity"]))
                if loss > lim:
                    self._protection_break(
                        st,
                        r,
                        f"that stop would plan a loss of {usd(loss)}, above the {usd(lim)} limit",
                    )
        if new_stop is not None and new_stop != old_stop and not farther:
            self._tighter.add(pos.id)

    def _protection_break(self, st: AccountState, r: Any, msg: str) -> None:
        if r.consequence == "reject":
            raise Rejection(RejectCode.CHALLENGE_RULE, f"{rules.title(r)}: {msg}.", r.id)
        with self.broker._atomic(st):
            self._flag(st, r, msg, None, self.broker._sim_now(st))

    def _flag(
        self, st: AccountState, rule: Any, message: str, order_id: str | None, sim: int
    ) -> None:
        """An order rule was broken but the order was allowed (warn or deduct)."""
        self._order_breach(st, rule, message, order_id, sim, refused=False)

    def on_rejected(self, st: AccountState, rejection: Rejection, order: Order | None) -> None:
        if rejection.rule_id is None:
            return
        rule = next((r for r in self.phase.rules if r.id == rejection.rule_id), None)
        if rule is not None:
            sim = self.broker._sim_now(st)
            self._order_breach(
                st, rule, rejection.message, order.id if order else None, sim, refused=True
            )

    def _order_breach(
        self,
        st: AccountState,
        rule: Any,
        message: str,
        order_id: str | None,
        sim: int,
        refused: bool,
    ) -> None:
        x = self.state
        x.violations[rule.id] = x.violations.get(rule.id, 0) + 1
        self._emit(
            st,
            "order_refused" if refused else "order_flagged",
            {
                "rule_id": rule.id,
                "title": rules.title(rule),
                "message": message,
                "order_id": order_id,
                "consequence": rule.consequence,
            },
            sim,
        )
        audit: dict[str, Any] = self._audit(st, self._measure(st), sim, []) | {
            "rule_id": rule.id,
            "rule_type": rule.type,
            "title": rules.title(rule),
            "rule": rule.model_dump(mode="json"),
            "message": message,
            "order_id": order_id,
            "refused": refused,
            "consequence": rule.consequence,
            "trigger": {"kind": "order", "order_id": order_id, "symbols": []},
        }
        self.records.add_breach(
            self.broker.store,
            self.phase_id,
            rule.id,
            rule.type,
            "order",
            rule.consequence,
            st.event_seq,
            sim,
            self.broker.wall(),
            audit,
        )

    # ========================================================================= view
    def view(self, st: AccountState) -> dict[str, Any]:
        """The live dashboard, sent with every account update. Numbers only; the texts that
        never change (names, explanations) come once with the attempt."""
        x = self.state
        m = self._measure(st)
        fs = self._floors()
        eff = rules.effective_floors(fs)
        rows = []
        for f in fs:
            left = f.remaining(m)
            state = "ok"
            if f.breached(m) or f.rule.id in x.broken:
                state = "breached"
            elif left <= f.allowance * APPROACHING:
                state = "approaching"
            used = f.allowance - left
            rows.append(
                {
                    "id": f.rule.id,
                    "type": f.rule.type,
                    "state": state,
                    "measure": f.measure,
                    "value": mt(f.value(m)),
                    "threshold": mt(f.threshold),
                    "remaining": mt(max(left, money.ZERO)),
                    "allowance": mt(f.allowance),
                    "used_pct": max(0, min(100, int(used * 100 / f.allowance))),
                    "reference": mt(f.reference),
                    "reference_name": f.reference_name,
                    "capped": f.capped,
                }
            )
        ending = [f for f in fs if s.RANK[f.rule.consequence] >= s.RANK["restrict"]]
        closest = min(ending, key=lambda f: f.remaining(m), default=None)
        if not self._progress:
            self._progress = [
                (o, objectives.evaluate(o, x, self.evidence, self._flat(st)))
                for o in self.phase.objectives
            ]
        equity = m["equity"]
        margin_pct = (
            str((m["used_margin"] / equity * 100).quantize(Decimal("0.1"))) if equity > 0 else None
        )
        return {
            "attempt_id": self.attempt_id,
            "phase": self.index + 1,
            "phases": len(self.definition.phases),
            "phase_name": self.phase.name,
            "name": self.definition.name,
            "status": x.outcome or ("review" if x.restricted == "review" else "active"),
            "blocked": self.blocked,
            "restricted": x.restricted,
            "restricted_by": x.restricted_by,
            "sim": x.sim,
            "session": x.session + 1,
            "max_days": self.phase.max_days,
            "session_start": x.session_start,
            "session_end": x.session_start + SESSION_MS,
            "ends_at": x.session_start + SESSION_MS * (self.phase.max_days - x.session),
            "initial": mt(x.initial),
            "net": mt(m["balance"] - x.initial),
            "peak_equity": mt(x.peak_equity),
            "peak_balance": mt(x.peak_balance),
            "session_balance": mt(x.session_balance),
            "session_equity": mt(x.session_equity),
            "session_net": mt(m["balance"] - x.session_balance),
            "session_entries": x.session_entries,
            "margin_pct": margin_pct,
            "max_drawdown": mt(x.max_drawdown),
            "floors": rows,
            "effective": {k: f.rule.id for k, f in eff.items()},
            "closest": closest.rule.id if closest else None,
            "usage": self._usage(st, m),
            "violations": x.violations,
            "objectives": [
                {
                    "id": o.id,
                    "met": p.met,
                    "pct": p.pct,
                    "value": p.value,
                    "target": p.target,
                    "detail": p.detail,
                    "required": o.required,
                }
                for o, p in self._progress
            ],
            "flat": self._flat(st),
        }

    def _usage(self, st: AccountState, m: dict[str, Any]) -> dict[str, str]:
        """How much of the simple count limits is in use, by rule id."""
        out: dict[str, str] = {}
        for r in self.phase.rules:
            if isinstance(r, s.MaxPositions):
                out[r.id] = f"{len(st.positions)} of {r.max}"
            elif isinstance(r, s.MaxTradesPerSession):
                out[r.id] = f"{self.state.session_entries} of {r.max}"
            elif isinstance(r, s.ConsecutiveLosses):
                out[r.id] = f"{self.state.loss_streak} of {r.max}"
            elif isinstance(r, s.MaxLeverage) and m["equity"] > 0:
                lev = (m["exposure"] / m["equity"]).quantize(Decimal("0.01"))
                out[r.id] = f"{lev}x of {money.text(r.max)}x"
            elif isinstance(r, s.MaxExposure) and r.scope == "total":
                out[r.id] = f"{usd(m['exposure'])} of {usd(r.limit.money(m['equity']))}"
        return out
