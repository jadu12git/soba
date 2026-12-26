"""Performance analytics service: the analytics query layer over brokerage and journal records.

Read-only. Every method takes the caller's user id and only ever reads that user's accounts,
trades and journal; another user's account id answers 404 like a missing one. Nothing here can
place, change or cancel an order, or change a balance or a journal entry.

Responses carry ``meta``: calculation version, time of calculation, reporting scope and period,
time basis, whether trade filters selected a subset, the trade unit and the simulated-trading
note. Unavailable values are ``null`` with a reason, never 0.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import threading
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from soba import scopes
from soba.analytics import definitions as defs
from soba.analytics import equity as eq
from soba.analytics import metrics as mx
from soba.analytics.common import money, pct, ratio, sample, stats, trade_ref
from soba.analytics.dataset import Dataset, Loader, TradeRow
from soba.analytics.filters import (
    DURATIONS,
    Filters,
    bad,
    date_range,
    day_bounds,
    duration_label,
    keep,
    trade_day,
)
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.journal.service import Journal
from soba.journal.text import JournalError, not_found
from soba.market.clock import wall_ms

D = Decimal
ZERO = D(0)
DAY_MS = 86_400_000
MAX_POINTS = 1500
VIOLATION_CHECKS = ("risk_within_limit", "no_rule_warnings", "stop_not_widened", "exit_by_plan")
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
PREF_KEYS = {
    "layout": ("beginner", "advanced"),
    "default_preset": None,
    "basis": ("practice", "sim"),
    "hidden_cards": None,
    "section_order": None,
    "saved_filters": None,
    "emotions_enabled": None,
    "report_sections": None,
    "chart": None,
}
DEFAULT_PREFS: dict[str, Any] = {
    "layout": "beginner",
    "default_preset": "all",
    "basis": "practice",
    "hidden_cards": [],
    "section_order": [],
    "saved_filters": [],
    "emotions_enabled": True,
    "report_sections": [],
    "chart": {},
}


@dataclass
class Ctx:
    ds: Dataset
    f: Filters
    accounts: list[str]  # account ids in scope
    periods: list[str]  # period ids in scope
    scope_label: str
    single_account: str | None
    window: tuple[str | None, str | None, str]
    window_ms: tuple[int | None, int | None]
    scoped: list[TradeRow]  # every trade in scope and dates
    trades: list[TradeRow]  # after trade filters
    now: int

    def meta(self) -> dict[str, Any]:
        return {
            "version": defs.VERSION,
            "computed_at": self.now,
            "scope": self.scope_label,
            "account_id": self.single_account,
            "period": {"from": self.window[0], "to": self.window[1], "label": self.window[2]},
            "basis": self.f.basis,
            "basis_label": f"Practice dates (your time zone: {self.ds.tz.key})"
            if self.f.basis == "practice"
            else "Simulated market dates (UTC)",
            "subset": self.f.subset,
            "subset_note": "Trade filters are active: trade statistics cover the matching "
            "trades only. Equity, balance and drawdown always cover the whole account scope."
            if self.f.subset
            else None,
            "trades_in_scope": len(self.scoped),
            "trades": len(self.trades),
            "unit": defs.UNIT_TRADE,
            "simulated": defs.SIMULATED_NOTE,
            "filters": self.f.to_json(),
        }


class Analytics:
    def __init__(
        self,
        store: Store,
        broker: Broker,
        journal: Journal,
        registry: eq.Markets | None = None,
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.store = store
        self.broker = broker
        self.journal = journal
        self.wall = wall
        self.loader = Loader(store, broker)
        self.recorder = eq.Recorder(store, broker, registry, wall)
        self._sem = threading.BoundedSemaphore(4)  # at most 4 heavy queries at once
        self._hcache: dict[tuple[Any, ...], dict[str, Any]] = {}
        self._hlock = threading.Lock()

    # ================================================================== context
    def _ctx(self, user: str, q: dict[str, Any]) -> Ctx:
        f = Filters.parse(q)
        found = None
        if scopes.is_group(f.account_id):
            found = scopes.group(self.store, user, str(f.account_id))
            if found is None:
                raise not_found("attempt")
            self.journal.sync(user, found[0])
        elif f.account_id:
            st = self.broker.accounts.get(f.account_id)
            if st is None or st.account.user_id != user:
                raise not_found("account")
            self.journal.sync(user, [f.account_id])
        else:
            self.journal.sync(user)
        ds = self.loader.load(user)
        now = self.wall()
        if found is not None:
            accounts, label = found
            periods = [p["id"] for p in ds.periods.values() if p["account_id"] in accounts]
            single = accounts[0] if len(accounts) == 1 else None
        elif f.account_id:
            acc = ds.accounts[f.account_id]
            accounts = [acc["id"]]
            mine = [p for p in ds.periods.values() if p["account_id"] == acc["id"]]
            if f.period == "current":
                periods = [acc["period_id"]]
                num = next((p["number"] for p in mine if p["id"] == acc["period_id"]), "?")
                label = f"{acc['name']}, practice period {num} (current)"
            elif f.period == "all":
                periods = [p["id"] for p in sorted(mine, key=lambda p: p["number"])]
                label = f"{acc['name']}, all {len(periods)} practice periods"
            else:
                p = next((p for p in mine if p["id"] == f.period), None)
                if p is None:
                    raise not_found("period")
                periods = [p["id"]]
                label = f"{acc['name']}, practice period {p['number']}" + (
                    " (current)" if p["current"] else " (archived)"
                )
            single = acc["id"]
        else:
            # Challenge and competition accounts have their own scopes; they never mix into
            # practice results.
            accounts = [k for k, a in ds.accounts.items() if a["type"] not in scopes.SPECIAL]
            periods = [p["id"] for p in ds.periods.values() if p["account_id"] in accounts]
            label = f"All {len(accounts)} practice accounts, all periods"
            single = None
        lo, hi, wlabel = date_range(f, now, ds.tz)
        zone = ds.tz if f.basis == "practice" else ZoneInfo("UTC")
        lo_ms = day_bounds(lo, zone) if lo else None
        hi_ms = (
            day_bounds((date.fromisoformat(hi) + timedelta(days=1)).isoformat(), zone)
            if hi
            else None
        )
        pset = set(periods)
        scoped = [
            t
            for t in ds.trades
            if t.period_id in pset
            and (lo is None or trade_day(t, f.basis) >= lo)
            and (hi is None or trade_day(t, f.basis) <= hi)
        ]
        trades = [t for t in scoped if keep(t, f, ds.tags)] if f.subset else scoped
        return Ctx(
            ds,
            f,
            accounts,
            periods,
            label,
            single,
            (lo, hi, wlabel),
            (lo_ms, hi_ms),
            scoped,
            trades,
            now,
        )

    def _guard(self, fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        if not self._sem.acquire(timeout=20):
            raise JournalError(503, "busy", "Analytics is busy, try again in a moment")
        try:
            return fn()
        finally:
            self._sem.release()

    # =============================================================== definitions
    @staticmethod
    def definitions() -> dict[str, Any]:
        return defs.catalog() | {
            "durations": [d[0] for d in DURATIONS],
            "r_buckets": [b[0] for b in mx.R_BUCKETS],
        }

    # ================================================================== account
    def _live(self, user: str, account_id: str) -> dict[str, Any]:
        snap = self.broker.snapshot(user, account_id)
        a = snap["account"]
        at_risk = ZERO
        unprotected = 0
        for p in snap["positions"]:
            v = p.get("pnl_at_stop_loss")
            if v is None:
                unprotected += 1
            elif D(v) < 0:
                at_risk += -D(v)
        equity = D(a["equity"])
        used = D(a["used_margin"])
        return {
            "balance": a["balance"],
            "equity": a["equity"],
            "unrealized": a["unrealized_pnl"],
            "realized_period": a["realized_pnl"],
            "initial_balance": a["initial_balance"],
            "return_pct": a["return_pct"],
            "used_margin": a["used_margin"],
            "free_margin": a["free_margin"],
            "margin_level": a["margin_level"],
            "margin_utilization": pct(mx.pct(used, equity)) if equity > 0 else None,
            "exposure": a["exposure"],
            "exposure_to_equity": ratio(D(a["exposure"]) / equity) if equity > 0 else None,
            "open_positions": a["open_positions"],
            "working_orders": a["working_orders"],
            "commissions_period": a["total_commissions"],
            "financing_period": a["total_financing"],
            "at_risk_to_stops": money(at_risk),
            "at_risk_pct": pct(mx.pct(at_risk, equity, "0.01")) if equity > 0 else None,
            "unprotected_positions": unprotected,
            "at_risk_note": "Estimated loss if every open position's stop filled exactly at its "
            "price (incl. exit commission). Not a guaranteed maximum: stops can fill worse.",
            "positions": [
                {
                    "symbol": p["symbol"],
                    "direction": p.get("direction") or p.get("side"),
                    "quantity": p.get("quantity"),
                    "unrealized": p.get("unrealized_pnl"),
                    "at_stop": p.get("pnl_at_stop_loss"),
                }
                for p in snap["positions"]
            ],
        }

    # =============================================================== equity history
    def _history(self, c: Ctx) -> dict[str, Any]:
        """Cached :meth:`_build_history`. The key covers everything the result depends on: the
        scope, the time basis and window, the dataset fingerprint (any brokerage event or
        journal write), the latest equity observation (periodic samples between events) and a
        5-second time bucket for the live end point.
        Callers must treat the result as read-only."""
        if c.single_account is None:
            return self._build_history(c)
        obs = self.store.row(
            "SELECT COUNT(*), IFNULL(MAX(wall_t), 0) FROM analytics_equity WHERE account_id=?",
            (c.single_account,),
        )
        key = (
            c.ds.user,
            c.single_account,
            tuple(c.periods),
            c.f.basis,
            c.window_ms,
            c.ds.fingerprint,
            tuple(obs) if obs is not None else (),
            c.now // 5000,  # the live "now" point is at most 5 s old
        )
        with self._hlock:
            hit = self._hcache.get(key)
        if hit is not None:
            return hit
        h = self._build_history(c)
        with self._hlock:
            if len(self._hcache) >= 64:
                self._hcache.pop(next(iter(self._hcache)))
            self._hcache[key] = h
        return h

    def _build_history(self, c: Ctx) -> dict[str, Any]:
        """Equity, balance and realized series for a single-account scope (basis time)."""
        if c.single_account is None:
            return {
                "available": False,
                "reason": "Equity and drawdown are per account. Choose one account to see them; "
                "different accounts' histories are never added together.",
            }
        aid = c.single_account
        basis = c.f.basis
        tkey = "wall_t" if basis == "practice" else "sim_t"
        lo, hi = c.window_ms
        periods = sorted((c.ds.periods[p] for p in c.periods), key=lambda p: p["number"])
        obs = eq.observations(self.store, aid, [p["id"] for p in periods])
        led = eq.ledger_points(self.store, aid, [p["id"] for p in periods])

        def inside(t: int) -> bool:
            return (lo is None or t >= lo) and (hi is None or t < hi)

        equity_pts: list[mx.Point] = []
        balance_pts: list[mx.Point] = []
        markers: list[dict[str, Any]] = []
        observed_from: int | None = None
        for i, p in enumerate(periods):
            st_t = p["started_at"] if basis == "practice" else p["started_sim"]
            first = mx.Point(st_t, D(p["initial_balance"]), boundary=i > 0)
            markers.append(
                {
                    "t": st_t,
                    "kind": "period_start",
                    "label": f"Practice period {p['number']} started "
                    f"({money(D(p['initial_balance']))} virtual capital)",
                }
            )
            pe = [mx.Point(first.t, first.value, boundary=first.boundary)]
            for o in obs:
                if o["period_id"] == p["id"]:
                    pe.append(mx.Point(int(o[tkey]), D(o["equity"])))
                    if observed_from is None:
                        observed_from = int(o[tkey])
            pb = [mx.Point(first.t, first.value, boundary=first.boundary)]
            for r in led:
                if r["period_id"] != p["id"] or r["type"] == "initial_capital":
                    continue
                flow = (
                    D(r["amount"])
                    if r["type"] in ("adjustment", "negative_balance_protection")
                    else ZERO
                )
                lt = int(r["created_at"] if basis == "practice" else r["sim_t"])
                pb.append(mx.Point(lt, D(r["balance_after"]), flow=flow))
                if flow:
                    markers.append(
                        {
                            "t": lt,
                            "kind": "cash_flow",
                            "label": f"{r['type'].replace('_', ' ')} {money(flow)}",
                        }
                    )
            if p["ended_at"] is not None and p["final_balance"] is not None:
                et = p["ended_at"] if basis == "practice" else p["ended_sim"]
                pe.append(mx.Point(int(et), D(p["final_balance"])))
                markers.append(
                    {
                        "t": int(et),
                        "kind": "reset",
                        "label": f"Account reset: period {p['number']} ended at "
                        f"{money(D(p['final_balance']))}",
                    }
                )
            elif p["current"]:
                st = self.broker.accounts.get(aid)
                if st is not None:
                    with self.broker.lock:
                        m = self.broker.metrics(st, reserved=False)
                    now_t = c.now if basis == "practice" else self.broker._sim_now(st)
                    pe.append(mx.Point(now_t, m["equity"]))
            pe.sort(key=lambda x: x.t)
            pb.sort(key=lambda x: x.t)
            pb = _collapse(pb)  # one fill books P&L and commission: keep the settled balance
            equity_pts += pe
            balance_pts += pb
        for s in c.ds.sessions:
            if s["account_id"] != aid or basis != "practice":
                continue
            markers.append(
                {"t": s["started_at"], "kind": "session", "label": "Practice session started"}
            )
        equity_pts = [p for p in equity_pts if inside(p.t)]
        balance_pts = [p for p in balance_pts if inside(p.t)]
        markers = [m for m in markers if inside(m["t"])]
        n_obs = sum(1 for o in obs if inside(int(o[tkey])))
        eq_ok = n_obs >= 2
        dd_e = mx.drawdown(equity_pts) if eq_ok else None
        dd_b = mx.drawdown(balance_pts)
        realized: list[dict[str, Any]] = []
        cum = gross = costs = ZERO
        for t in c.scoped:
            if t.account_id != aid:
                continue
            cum += t.net
            gross += t.gross
            costs += t.commission + t.financing
            tt = t.closed_at if basis == "practice" else t.closed_sim
            realized.append(
                {
                    "t": tt,
                    "net": money(cum),
                    "gross": money(gross),
                    "costs": money(costs),
                    "entry_id": t.entry_id,
                    "trade_net": money(t.net),
                }
            )
        if dd_e is not None and dd_e.series:
            top = max(dd_e.series, key=lambda s: s["value"])
            markers.append(
                {"t": top["t"], "kind": "peak", "label": f"Highest equity {money(top['value'])}"}
            )
        idx = mx.return_index(balance_pts)
        before_obs = (
            observed_from is not None
            and periods
            and any(t.closed_at < observed_from for t in c.scoped if t.account_id == aid)
            if basis == "practice"
            else False
        )
        return {
            "available": True,
            "basis": basis,
            "equity": {
                "available": eq_ok,
                "reason": None
                if eq_ok
                else "Fewer than 2 equity observations in this range. "
                "Equity history is recorded from the moment analytics runs; the balance curve "
                "(from the ledger) is shown instead.",
                "points": _down([{"t": p.t, "v": money(p.value)} for p in equity_pts]),
                "observations": n_obs,
                "observed_from": observed_from,
                "note": "Equity before the first observation wasn't recorded; drawdown there "
                "uses the balance (realized) curve."
                if before_obs
                else None,
            },
            "balance": {"points": _down([{"t": p.t, "v": money(p.value)} for p in balance_pts])},
            "realized": realized[-MAX_POINTS:],
            "return_index": _down(
                [{"t": p.t, "v": str(round(i, 6))} for p, i in zip(balance_pts, idx, strict=True)]
            ),
            "markers": markers,
            "drawdown": {
                "equity": None if dd_e is None else _dd_json(dd_e),
                "balance": _dd_json(dd_b),
            },
            "_balance_pts": balance_pts,
            "_equity_dd": dd_e,
            "_balance_dd": dd_b,
        }

    def _account_return(self, c: Ctx) -> dict[str, Any]:
        """Time-weighted return over the scope's periods: product of (end equity / initial)."""
        if c.single_account is None:
            return {"value": None, "reason": "Choose one account."}
        idx = D(1)
        parts = []
        for pid in sorted(c.periods, key=lambda p: c.ds.periods[p]["number"]):
            p = c.ds.periods[pid]
            start = D(p["initial_balance"])
            if p["final_balance"] is not None:
                end = D(p["final_balance"])
            else:
                st = self.broker.accounts[c.single_account]
                with self.broker.lock:
                    end = self.broker.metrics(st, reserved=False)["equity"]
            r = end / start - 1 if start > 0 else None
            if r is not None:
                idx *= 1 + r
            parts.append(
                {"period": p["number"], "return_pct": ratio(None if r is None else r * 100)}
            )
        return {
            "value": ratio((idx - 1) * 100),
            "periods": parts,
            "method": "Time-weighted: each period's end equity ÷ its starting capital, chained. "
            "Fresh capital after a reset is not counted as profit.",
        }

    # ================================================================== views
    def summary(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        """The compact sidebar: essentials, a small equity curve, a risk summary, two
        observations and the current objective."""
        c = self._ctx(user, q)
        s = stats(c.trades, c.ds.tags)
        h = self._history(c)
        live = self._live(user, c.single_account) if c.single_account else None
        curve = None
        dd = None
        if h["available"]:
            src = h["equity"] if h["equity"]["available"] else h["balance"]
            curve = {
                "kind": "equity" if h["equity"]["available"] else "balance",
                "label": "Equity" if h["equity"]["available"] else "Balance (realized)",
                "points": _down(src["points"], 120),
            }
            dd = h["drawdown"]["equity"] or h["drawdown"]["balance"]
            dd = dd | {"kind": curve["kind"]}
        from soba.analytics.insights import generate

        ins = generate(self, c)
        obj = self._objectives(c)
        current = next((o for o in obj if o["current"]), None)
        return {
            "meta": c.meta(),
            "live": live,
            "stats": s,
            "account_return": self._account_return(c),
            "curve": curve,
            "drawdown": dd,
            "insights": ins["items"][:2],
            "focus": ins["focus"],
            "objective": current,
        }

    def overview(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        h = self._history(c)
        live = self._live(user, c.single_account) if c.single_account else None
        periods = []
        if c.single_account:
            for p in sorted(
                (x for x in c.ds.periods.values() if x["account_id"] == c.single_account),
                key=lambda x: x["number"],
            ):
                periods.append(
                    {
                        "id": p["id"],
                        "number": p["number"],
                        "initial_balance": p["initial_balance"],
                        "final_balance": p["final_balance"],
                        "started_at": p["started_at"],
                        "ended_at": p["ended_at"],
                        "end_reason": p["end_reason"],
                        "current": p["current"],
                        "trades": sum(1 for t in c.ds.trades if t.period_id == p["id"]),
                    }
                )
        dd_e = h.get("_equity_dd")
        dd_b = h.get("_balance_dd")
        s = stats(c.trades, c.ds.tags, detail=True)
        rec = None
        if dd_e is not None and dd_e.max:
            rec = ratio(D(s["net"]) / dd_e.max)
        flows = [m for m in h.get("markers", []) if m["kind"] == "cash_flow"]
        return {
            "meta": c.meta(),
            "live": live,
            "account_return": self._account_return(c),
            "history": {
                "equity_available": h.get("equity", {}).get("available", False),
                "peak_equity": money(dd_e.peak) if dd_e else None,
                "lowest_equity": money(dd_e.low) if dd_e else None,
                "equity_drawdown": _dd_summary(dd_e),
                "balance_drawdown": _dd_summary(dd_b),
                "reason": h.get("reason") or h.get("equity", {}).get("reason"),
            },
            "cash_flows": {
                "deposits": None,
                "withdrawals": None,
                "adjustments": len(flows),
                "note": "SOBA practice accounts have no virtual deposits or withdrawals; "
                "capital changes only through a reset (a new practice period). Ledger "
                "adjustments, if any, are treated as cash flows, not trading results.",
            },
            "periods": periods,
            "stats": s,
            "recovery_factor": rec,
            "recovery_factor_note": None if rec else "Needs an equity drawdown in this scope.",
        }

    def performance(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        tr = c.trades
        s = stats(tr, c.ds.tags, detail=True)
        cum = []
        run = gross = cost = ZERO
        for i, t in enumerate(tr, 1):
            run += t.net
            gross += t.gross
            cost += t.commission + t.financing
            cum.append(
                {
                    "i": i,
                    "t": t.closed_at if c.f.basis == "practice" else t.closed_sim,
                    "net": money(run),
                    "gross": money(gross),
                    "costs": money(cost),
                    "trade_net": money(t.net),
                    "entry_id": t.entry_id,
                    "symbol": t.symbol,
                }
            )
        nets = [t.net for t in tr]
        hist = mx.histogram(nets, 12)
        ordered = sorted(tr, key=lambda t: t.net)
        h = self._history(c) if not c.f.subset else {"available": False}
        conc = mx.concentration(nets)
        by_sym: dict[str, Decimal] = {}
        by_setup: dict[str, Decimal] = {}
        for t in tr:
            by_sym[t.symbol] = by_sym.get(t.symbol, ZERO) + t.net
            k = c.ds.setups.get(t.setup_id or "", {}).get("name") or "No setup"
            by_setup[k] = by_setup.get(k, ZERO) + t.net
        return {
            "meta": c.meta(),
            "stats": s,
            "cumulative": _down(cum, MAX_POINTS, key="net"),
            "periodic": {k: _periodic(tr, k, c.f.basis) for k in ("day", "week", "month")},
            "distribution": {
                "histogram": [
                    {"from": money(b["from"]), "to": money(b["to"]), "count": b["count"]}
                    for b in hist
                ],
                "mean": s["expectancy"],
                "median": s["median"],
                "percentiles": s["percentiles"],
                "top_gains": [trade_ref(t) for t in reversed(ordered[-5:]) if t.net > 0],
                "top_losses": [trade_ref(t) for t in ordered[:5] if t.net < 0],
                "shape": _shape(tr),
            },
            "costs": _costs(tr),
            "concentration": {
                **{
                    k: (money(v) if isinstance(v, Decimal) else v)
                    for k, v in conc.items()
                    if k != "largest_losses"
                },
                "largest_losses": [money(x) for x in conc["largest_losses"]],
                "by_instrument": _shares(by_sym),
                "by_setup": _shares(by_setup),
                "note": "Sensitivity analysis: no trade is removed from any official figure. "
                "Concentration doesn't prove a strategy invalid.",
            },
            "risk_adjusted": self._risk_adjusted(c, h),
        }

    def equity(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        h = {k: v for k, v in self._history(c).items() if not k.startswith("_")}
        return {"meta": c.meta(), **h}

    def _risk_adjusted(self, c: Ctx, h: dict[str, Any]) -> dict[str, Any]:
        if not h.get("available"):
            return {
                "available": False,
                "reason": h.get("reason")
                or "Account-level history is needed (no trade filters, one account).",
            }
        pts: list[mx.Point] = h["_balance_pts"]
        idx = mx.return_index(pts)
        zone = c.ds.tz if c.f.basis == "practice" else ZoneInfo("UTC")
        by_day: dict[date, Decimal] = {}
        for p, i in zip(pts, idx, strict=True):
            by_day[datetime.fromtimestamp(p.t / 1000, zone).date()] = i
        rets: list[float] = []
        if by_day:
            d0, d1 = min(by_day), max(by_day)
            prev = by_day[d0]
            d = d0 + timedelta(days=1)
            while d <= d1:
                cur = by_day.get(d, prev)
                rets.append(float(cur / prev - 1) if prev > 0 else 0.0)
                prev = cur
                d += timedelta(days=1)
        ra = mx.risk_adjusted(rets)
        dd_e = h["_equity_dd"] or h["_balance_dd"]
        total = float(idx[-1] - 1) * 100 if idx else None
        rtd = None
        if total is not None and dd_e is not None and dd_e.max_pct:
            rtd = round(total / float(dd_e.max_pct), 2)
        return {
            "available": True,
            "observations": ra.observations,
            "frequency": "one return per practice day"
            if c.f.basis == "practice"
            else "one return per simulated UTC day",
            "source": "balance (realized) index, cash-flow adjusted; days without activity "
            "count as 0%",
            "mar": "0% per day",
            "annualised": False,
            "mean_return_pct": ra.mean_return_pct,
            "volatility_pct": ra.volatility_pct,
            "downside_deviation_pct": ra.downside_dev_pct,
            "sharpe": ra.sharpe,
            "sortino": ra.sortino,
            "return_pct": None if total is None else round(total, 2),
            "return_to_drawdown": rtd,
            "drawdown_basis": "equity" if h["_equity_dd"] is not None else "balance",
            "reason": ra.reason,
        }

    # ===================================================================== risk
    def risk(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        tr = c.trades
        risks = [t.planned_risk for t in tr if t.planned_risk is not None]
        rpct = [t.risk_pct for t in tr if t.risk_pct is not None]
        live = self._live(user, c.single_account) if c.single_account else None
        h = self._history(c) if c.single_account else {"available": False}
        obs = []
        if c.single_account:
            obs = eq.observations(self.store, c.single_account, c.periods)
        util = [D(o["used_margin"]) / D(o["equity"]) * 100 for o in obs if D(o["equity"]) > 0]
        gross_x = [D(o["exposure"]) for o in obs]
        cv = None
        if len(rpct) >= 2:
            sd = mx.stdev([float(x) for x in rpct])
            m = float(sum(rpct, ZERO) / len(rpct))
            cv = None if sd is None or m == 0 else round(sd / m, 3)
        s = mx.trade_stats([t.net for t in tr])
        warned = [t for t in tr if t.rule_warnings]
        return {
            "meta": c.meta(),
            "planned": {
                "trades_with_risk": len(risks),
                "coverage": mx.pct(len(risks), len(tr)),
                "avg": money(mx.mean(risks)),
                "median": money(mx.median(risks)),
                "max": money(max(risks)) if risks else None,
                "avg_pct": ratio(mx.mean(rpct)),
                "median_pct": ratio(mx.median(rpct)),
                "max_pct": ratio(max(rpct)) if rpct else None,
                "pct_trades": len(rpct),
                "consistency_cv": cv,
                "consistency_note": "Coefficient of variation of planned risk % (standard "
                "deviation ÷ mean). Lower = more consistent. Needs 2 trades with a stop.",
                "note": "Planned risk is the loss at the original stop. It is not a guaranteed "
                "maximum: a stop can fill at a worse price (gaps, slippage).",
            },
            "live": live,
            "margin_history": {
                "observations": len(util),
                "max_utilization_pct": ratio(max(util)) if util else None,
                "avg_utilization_pct": ratio(mx.mean(util)) if util else None,
                "max_gross_exposure": money(max(gross_x)) if gross_x else None,
                "max_open_positions": max((o["open_positions"] for o in obs), default=None),
                "note": None if util else "No equity observations recorded in this scope yet.",
            },
            "violations": {
                "trades_with_rule_warnings": len(warned),
                "recorded": sum(1 for t in tr if t.rule_warnings is not None),
                "codes": dict(Counter(code for t in warned for code in t.rule_warnings or [])),
                "refs": [t.entry_id for t in warned][:200],
            },
            "stops": _stops(tr),
            "losses": {
                "largest": money(s.largest_loss),
                "longest_losing_streak": s.longest_loss_streak,
                "max_drawdown": _dd_summary(h.get("_equity_dd") or h.get("_balance_dd"))  # type: ignore[arg-type]
                if h.get("available")
                else None,
            },
            "sizing": _sizing(tr),
            "exposure": _exposure(live, obs),
            "r": _r_analytics(tr, c),
            "excursions": _excursions(tr, c),
            "risk_adjusted": self._risk_adjusted(c, h)
            if not c.f.subset
            else {
                "available": False,
                "reason": "Turn off trade filters: risk-adjusted ratios "
                "describe the whole account.",
            },
        }

    # ================================================================ breakdowns
    def breakdown(self, user: str, q: dict[str, Any], dims: Iterable[str]) -> dict[str, Any]:
        c = self._ctx(user, q)
        return {"meta": c.meta(), "groups": {d: self._group(c, d) for d in dims}}

    def _group(self, c: Ctx, dim: str) -> list[dict[str, Any]]:
        key = _dim_key(c, dim)
        groups: dict[str, list[TradeRow]] = {}
        for t in c.trades:
            groups.setdefault(key(t), []).append(t)
        out = []
        for k, ts in groups.items():
            row = {"key": k, "label": _dim_label(c, dim, k), **stats(ts, c.ds.tags)}
            if dim == "setup":
                adh = Counter(_adherence(t) for t in ts)
                row["adherence"] = {
                    "followed": adh["followed"],
                    "not_followed": adh["not_followed"],
                    "unknown": adh["unknown"],
                    "note": "Associated = tagged with this setup. Followed = you recorded that "
                    "you followed your plan. A tag alone doesn't show the rules were followed.",
                }
            out.append(row)
        order = _dim_order(dim)
        if order:
            out.sort(key=lambda r: order.index(r["key"]) if r["key"] in order else 99)
        else:
            out.sort(key=lambda r: (-r["trades"], r["label"]))
        return out

    def strategy(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        return {
            "meta": c.meta(),
            "setups": self._group(c, "setup"),
            "strategies": self._group(c, "strategy"),
            "direction": self._group(c, "direction"),
            "robustness": {
                "instances": self._group(c, "instance"),
                "periods": self._group(c, "period"),
                "note": "Each synthetic market instance is an independent market. Results from "
                "one instance are one sample; consistent results across instances are stronger "
                "evidence. Strong synthetic results don't prove a real-world edge.",
            },
            "tester": {
                "available": False,
                "reason": "The Strategy Tester (backtesting) isn't built yet, so there are no "
                "backtested results to compare with manual practice.",
            },
        }

    def market(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        classified = sum(1 for t in c.trades if t.condition)
        return {
            "meta": c.meta(),
            "instruments": self._group(c, "symbol"),
            "asset_classes": self._group(c, "asset_class"),
            "direction": self._group(c, "direction"),
            "conditions": {
                "volatility": self._group(c, "volatility"),
                "trend": self._group(c, "trend"),
                "spread": self._group(c, "spread"),
                "classified": classified,
                "unclassified": len(c.trades) - classified,
                "method": "Measured when the position opened, from the market's own history up "
                "to that moment (Market Watch's conditions: volatility of the last 4 simulated "
                "hours vs the usual hourly volatility; efficiency ratio of the last 48 "
                "five-minute candles; spread vs its usual median). Never from later candles and "
                "never from the generator's hidden state. Trades opened before analytics "
                "recorded conditions are 'unclassified'.",
            },
            "time": {
                "duration": self._group(c, "duration"),
                "practice_hour": self._group(c, "practice_hour"),
                "practice_weekday": self._group(c, "practice_weekday"),
                "sim_hour": self._group(c, "sim_hour"),
                "sim_weekday": self._group(c, "sim_weekday"),
                "session": self._group(c, "session"),
                "heatmap_practice": _heatmap(c.trades, "practice"),
                "heatmap_sim": _heatmap(c.trades, "sim"),
                "note": "Practice hours are your real clock; simulated hours are the market's "
                "clock (UTC). SOBA markets trade 24/7 with no real exchange sessions, so hours "
                "aren't labelled London or New York. Timing patterns are associations, not "
                "causes.",
            },
        }

    # ================================================================= behavior
    def behavior(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        tr = c.trades
        reviewed = [t for t in tr if t.reviewed]
        prefs = self.prefs(user)
        tags = c.ds.tags
        rows = []
        half = len(reviewed) // 2
        first, second = reviewed[:half], reviewed[half:]
        for tid, tag in tags.items():
            hits = [t for t in reviewed if tid in t.tag_ids]
            if not hits:
                continue
            without = [t for t in reviewed if tid not in t.tag_ids]
            hr = [t.r for t in hits if t.r is not None]
            wr = [t.r for t in without if t.r is not None]
            rp = [t.risk_pct for t in hits if t.risk_pct is not None]
            net = sum((t.net for t in hits), ZERO)
            rows.append(
                {
                    "tag_id": tid,
                    "label": tag["label"],
                    "kind": tag["kind"],
                    "category": tag["category"],
                    "count": len(hits),
                    "of": len(reviewed),
                    "frequency": mx.pct(len(hits), len(reviewed)),
                    "combined_net": money(net),
                    "text": f"Trades tagged with {tag['label'].lower()}: {money(net)} combined net "
                    f"P&L ({len(hits)} trades).",
                    "avg_net": money(mx.mean([t.net for t in hits])),
                    "avg_r": ratio(mx.mean(hr)),
                    "r_trades": len(hr),
                    "avg_risk_pct": ratio(mx.mean(rp)),
                    "without": {
                        "trades": len(without),
                        "avg_net": money(mx.mean([t.net for t in without])),
                        "avg_r": ratio(mx.mean(wr)),
                    },
                    "change": {
                        "earlier": {
                            "count": sum(1 for t in first if tid in t.tag_ids),
                            "of": len(first),
                        },
                        "recent": {
                            "count": sum(1 for t in second if tid in t.tag_ids),
                            "of": len(second),
                        },
                    },
                    "refs": [t.entry_id for t in hits][:200],
                    "sample": sample(len(hits)),
                }
            )
        rows.sort(key=lambda r: (-r["count"], r["label"]))
        any_mistake = [
            t for t in reviewed if any(tags.get(x, {}).get("kind") == "mistake" for x in t.tag_ids)
        ]
        objective = []
        for key in VIOLATION_CHECKS:
            hits = [t for t in tr if t.check(key) == "not_met"]
            scored = [t for t in tr if t.check(key) in ("met", "not_met")]
            objective.append(
                {
                    "key": key,
                    "label": _check_label(key),
                    "not_met": len(hits),
                    "of": len(scored),
                    "unavailable": len(tr) - len(scored),
                    "combined_net": money(sum((t.net for t in hits), ZERO)) if hits else None,
                    "refs": [t.entry_id for t in hits][:200],
                }
            )
        questions = _patterns(tr)
        out = {
            "meta": c.meta(),
            "reviewed": len(reviewed),
            "review_sample": sample(len(reviewed), "reviewed trades"),
            "mistakes": [r for r in rows if r["kind"] == "mistake"],
            "positives": [r for r in rows if r["kind"] == "positive"],
            "any_mistake": {
                "count": len(any_mistake),
                "of": len(reviewed),
                "combined_net": money(sum((t.net for t in any_mistake), ZERO)),
                "note": "A trade can carry several tags, so tag rows overlap and must not be "
                "added up. This line counts each trade once.",
            },
            "objective": objective,
            "system_questions": questions,
            "process": _process(tr),
            "matrix": _matrix(tr),
            "emotions": _emotions(tr)
            if prefs.get("emotions_enabled", True)
            else {"enabled": False, "note": "You turned emotion analytics off."},
            "notes": [
                "User-reported: your tags and your answers in reviews.",
                "Objectively verified: broker records checked against your practice rules.",
                "System observations are questions for you to confirm; Soba never labels your "
                "motivation.",
                "Outcomes next to a tag describe what happened in those trades; they don't "
                "show that the behaviour caused the result.",
            ],
        }
        return out

    # ================================================================= learning
    def _objectives(self, c: Ctx) -> list[dict[str, Any]]:
        reviewed = sorted(
            (t for t in c.ds.trades if t.reviewed and t.account_id in c.accounts),
            key=lambda t: t.closed_at,
        )
        cur_id = c.ds.prefs.get("objective_id")
        out = []
        for o in c.ds.objectives:
            tag = o["tag_id"]
            item: dict[str, Any] = {
                "id": o["id"],
                "description": o["description"],
                "status": o["status"],
                "created_at": o["created_at"],
                "current": o["id"] == cur_id,
                "criterion": o["data"].get("criterion") or None,
                "measurable": bool(tag and tag in c.ds.tags),
            }
            if item["measurable"]:
                before = [t for t in reviewed if t.closed_at < o["created_at"]][-20:]
                after = [t for t in reviewed if t.closed_at >= o["created_at"]][-20:]
                label = c.ds.tags[tag]["label"]
                b = sum(1 for t in before if tag in t.tag_ids)
                a = sum(1 for t in after if tag in t.tag_ids)
                item.update(
                    {
                        "tag": label,
                        "baseline": {"count": b, "of": len(before), "rate": mx.pct(b, len(before))},
                        "current_period": {
                            "count": a,
                            "of": len(after),
                            "rate": mx.pct(a, len(after)),
                        },
                        "measurement": f"Reviewed trades tagged “{label}”: last 20 reviewed trades "
                        "before the objective was set vs up to 20 since.",
                        "text": f"Baseline: {b} of {len(before)} reviewed trades. Since: {a} of "
                        f"{len(after)} reviewed trades.",
                        "refs": [t.entry_id for t in after if tag in t.tag_ids],
                        "history": _tag_history(reviewed, tag, c.ds.tz),
                        "note": "An observed change, not a guarantee of future behaviour."
                        if after
                        else "No reviewed trades since the objective was set.",
                    }
                )
            else:
                item["note"] = "This objective isn't linked to a tag, so it can't be measured "
                "automatically. Track it in your reviews."
            out.append(item)
        return out

    def learning(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        mode = str(q.get("mode") or "trades20")
        a, b, la, lb = self._split(c, mode, q)
        sessions = [s for s in c.ds.sessions if s["account_id"] in c.accounts]
        return {
            "meta": c.meta(),
            "mode": mode,
            "comparison": _compare(a, b, la, lb, c.ds.tags, process=True),
            "documentation_vs_behavior": "Documentation rates (reviews, plans) show how much "
            "you recorded. Behaviour rates (risk within limit, mistakes) are measured only "
            "where records exist. Better documentation is not the same as better trading, and "
            "a higher balance doesn't by itself mean a better process.",
            "sessions": {
                "started": len(sessions),
                "completed": sum(1 for s in sessions if s["status"] == "completed"),
            },
            "objectives": self._objectives(c),
            "trend": _process_trend(c.trades),
        }

    def _split(
        self, c: Ctx, mode: str, q: dict[str, Any]
    ) -> tuple[list[TradeRow], list[TradeRow], str, str]:
        tr = c.trades
        if mode == "trades20":
            n = int(q.get("n") or 20)
            if not 5 <= n <= 200:
                raise bad("n must be between 5 and 200")
            return (
                tr[-2 * n : -n] if len(tr) > n else [],
                tr[-n:],
                f"Previous {n} trades",
                f"Latest {n} trades",
            )
        if mode == "days30":
            cut = c.now - 30 * DAY_MS
            prev = c.now - 60 * DAY_MS
            return (
                [t for t in tr if prev <= t.closed_at < cut],
                [t for t in tr if t.closed_at >= cut],
                "Previous 30 days",
                "Last 30 days",
            )
        if mode == "periods":
            ps = sorted({t.period_id for t in tr}, key=lambda p: c.ds.periods[p]["number"])
            if len(ps) < 2:
                return [], tr, "First practice period", "Latest practice period"
            return (
                [t for t in tr if t.period_id == ps[0]],
                [t for t in tr if t.period_id == ps[-1]],
                f"Practice period {c.ds.periods[ps[0]]['number']}",
                f"Practice period {c.ds.periods[ps[-1]]['number']}",
            )
        if mode == "custom":

            def rng(p: str) -> tuple[str, str]:
                lo, hi = q.get(f"{p}_from"), q.get(f"{p}_to")
                try:
                    date.fromisoformat(str(lo))
                    date.fromisoformat(str(hi))
                except ValueError:
                    raise bad(f"{p}_from and {p}_to must be dates") from None
                return str(lo), str(hi)

            (alo, ahi), (blo, bhi) = rng("a"), rng("b")

            def pick(lo: str, hi: str) -> list[TradeRow]:
                return [t for t in tr if lo <= trade_day(t, c.f.basis) <= hi]

            return pick(alo, ahi), pick(blo, bhi), f"{alo} to {ahi}", f"{blo} to {bhi}"
        raise bad("mode must be trades20, days30, periods or custom")

    def compare(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        c = self._ctx(user, q)
        a, b, la, lb = self._split(c, str(q.get("mode") or "custom"), q)
        return {"meta": c.meta(), "comparison": _compare(a, b, la, lb, c.ds.tags, process=True)}

    # ================================================================ drill-down
    def trades(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        """The records behind a statistic: the filtered trades, optionally narrowed to one
        bucket (an R bucket, a group, a matrix cell, a day, a tag, a time range)."""
        c = self._ctx(user, q)
        tr = list(c.trades)
        label = []
        if q.get("r_bucket") not in (None, ""):
            i = int(q["r_bucket"])
            if not 0 <= i < len(mx.R_BUCKETS):
                raise bad("r_bucket out of range")
            tr = [t for t in tr if t.r is not None and mx.r_bucket(t.r) == i]
            label.append(f"R {mx.R_BUCKETS[i][0]}")
        if q.get("group"):
            dim, _, k = str(q["group"]).partition(":")
            key = _dim_key(c, dim)
            tr = [t for t in tr if key(t) == k]
            label.append(f"{dim}: {_dim_label(c, dim, k)}")
        if q.get("cell"):
            tr = [t for t in tr if _cell(t) == q["cell"]]
            label.append(f"process/outcome: {q['cell']}")
        if q.get("day"):
            tr = [t for t in tr if trade_day(t, c.f.basis) == q["day"]]
            label.append(str(q["day"]))
        if q.get("tag"):
            tr = [t for t in tr if q["tag"] in t.tag_ids]
            label.append(c.ds.tags.get(str(q["tag"]), {}).get("label", "tag"))
        if q.get("check"):
            tr = [t for t in tr if t.check(str(q["check"])) == "not_met"]
            label.append(f"not met: {_check_label(str(q['check']))}")
        if q.get("t_from") or q.get("t_to"):
            lo, hi = int(q.get("t_from") or 0), int(q.get("t_to") or 2**62)
            practice = c.f.basis == "practice"
            tr = [t for t in tr if lo <= (t.closed_at if practice else t.closed_sim) <= hi]
            label.append("time range")
        if q.get("ids"):
            want = set(str(q["ids"]).split(",")[:500])
            tr = [t for t in tr if t.entry_id in want]
            label.append("selected trades")
        sort = q.get("sort") or "closed"
        keyf: dict[str, Callable[[TradeRow], Any]] = {
            "closed": lambda t: (t.closed_sim, t.closed_at),
            "net": lambda t: t.net,
            "r": lambda t: t.r if t.r is not None else D(-(10**9)),
            "symbol": lambda t: t.symbol,
            "risk": lambda t: t.planned_risk if t.planned_risk is not None else D(-1),
        }
        if sort not in keyf:
            raise bad("sort must be one of " + ", ".join(keyf))
        tr.sort(key=keyf[sort], reverse=q.get("dir", "desc") != "asc")
        limit = max(1, min(int(q.get("limit") or 50), 200))
        offset = max(0, int(q.get("offset") or 0))
        page = tr[offset : offset + limit]
        return {
            "meta": c.meta(),
            "label": " · ".join(label) or "All trades in scope",
            "total": len(tr),
            "stats": stats(tr),
            "offset": offset,
            "limit": limit,
            "trades": [
                trade_ref(t)
                | {
                    "setup": c.ds.setups.get(t.setup_id or "", {}).get("name"),
                    "planned_risk": money(t.planned_risk),
                    "holding_ms": t.holding_ms,
                    "exit_reason": t.exit_reason,
                    "process": t.process["text"],
                    "cell": _cell(t),
                    "costs": money(t.commission + t.financing),
                }
                for t in page
            ],
        }

    def calendar(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        """Per-day values (practice dates by default), the journal's day rule."""
        c = self._ctx(user, q)
        month = str(
            q.get("month") or datetime.fromtimestamp(c.now / 1000, c.ds.tz).strftime("%Y-%m")
        )
        try:
            first = date.fromisoformat(month + "-01")
        except ValueError:
            raise bad("month must look like 2026-12") from None
        days: dict[str, list[TradeRow]] = {}
        for t in c.trades:
            d = trade_day(t, c.f.basis)
            if d.startswith(month):
                days.setdefault(d, []).append(t)
        out = []
        for d, ts in sorted(days.items()):
            lim = [t.check("risk_within_limit") for t in ts]
            sc = [x for x in lim if x in ("met", "not_met")]
            risks = [t.planned_risk for t in ts if t.planned_risk is not None]
            out.append(
                {
                    "day": d,
                    "trades": len(ts),
                    "net": money(sum((t.net for t in ts), ZERO)),
                    "planned_risk": money(sum(risks, ZERO)) if risks else None,
                    "reviewed": sum(1 for t in ts if t.reviewed),
                    "review_rate": mx.pct(sum(1 for t in ts if t.reviewed), len(ts)),
                    "adherence": mx.pct(sum(1 for x in sc if x == "met"), len(sc)),
                    "adherence_of": len(sc),
                }
            )
        weeks: dict[str, dict[str, Any]] = {}
        for row in out:
            y, w, _ = date.fromisoformat(str(row["day"])).isocalendar()
            k = f"{y}-W{w:02d}"
            x = weeks.setdefault(k, {"week": k, "trades": 0, "net": ZERO})
            x["trades"] += row["trades"]
            x["net"] += D(str(row["net"]))
        return {
            "meta": c.meta(),
            "month": month,
            "first_weekday": first.isoweekday(),
            "days": out,
            "weeks": [w | {"net": money(w["net"])} for w in weeks.values()],
            "month_total": {
                "trades": sum(d["trades"] for d in out),
                "net": money(sum((D(str(d["net"])) for d in out), ZERO)),
            },
            "note": "Daily account return isn't shown per day: it would need equity at every "
            "day boundary, which is only recorded from now on.",
        }

    # ================================================================== simulate
    def simulate(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        """Hypothetical educational sequences from your recorded R-multiples."""
        c = self._ctx(user, body.get("filters") or {})
        rs = [float(t.r) for t in c.trades if t.r is not None]
        try:
            risk_pcts = [float(x) for x in body.get("risk_pcts") or [0.5, 1.0]][:3]
            n_trades = int(body.get("trades") or 100)
            paths = int(body.get("paths") or 500)
            block = int(body.get("block") or 5)
        except (TypeError, ValueError):
            raise bad("risk_pcts, trades, paths and block must be numbers") from None
        if any(not 0.1 <= r <= 2 for r in risk_pcts):
            raise bad("Risk per trade must be between 0.1% and 2% in this educational tool")
        if not 10 <= n_trades <= 500 or not 100 <= paths <= 2000 or not 1 <= block <= 20:
            raise bad("trades 10-500, paths 100-2000, block 1-20")
        base = {
            "meta": c.meta(),
            "label": "Hypothetical educational scenarios, not a forecast. Nothing here changes "
            "your account or settings.",
            "samples": len(rs),
            "assumptions": [
                "Each simulated trade's result is drawn from your recorded R-multiples (trades "
                "with a planned risk only).",
                f"Moving blocks of {block} consecutive trades are drawn, keeping short runs of "
                "dependence between trades (a block bootstrap).",
                "Each trade risks a fixed percentage of the equity before it; costs are already "
                "inside recorded R-multiples.",
                "Your recorded sample is treated as if it described future trades, which it may "
                "not: market conditions, your process and your strategy change.",
            ],
        }
        if len(rs) < 30:
            return base | {
                "available": False,
                "reason": f"Needs at least 30 trades with a "
                f"planned risk (you have {len(rs)}). With fewer, resampling mostly "
                "repeats a few trades and gives a false sense of precision.",
            }
        seed = int(hashlib.sha256(json.dumps([user, rs, block]).encode()).hexdigest()[:12], 16)
        runs = [
            {
                "risk_pct": r,
                **mx.block_bootstrap(
                    rs, risk_pct=r, trades=n_trades, paths=paths, block=block, seed=seed
                ),
            }
            for r in risk_pcts
        ]
        return base | {
            "available": True,
            "trades": n_trades,
            "paths": paths,
            "block": block,
            "runs": runs,
        }

    # ================================================================== insights
    def insights(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        from soba.analytics.insights import generate

        c = self._ctx(user, q)
        return {"meta": c.meta(), **generate(self, c)}

    # ===================================================================== prefs
    def prefs(self, user: str) -> dict[str, Any]:
        r = self.store.row("SELECT data FROM analytics_prefs WHERE user_id=?", (user,))
        saved = json.loads(r["data"]) if r else {}
        return {**DEFAULT_PREFS, **saved}

    def update_prefs(self, user: str, changes: dict[str, Any]) -> dict[str, Any]:
        cur = self.prefs(user)
        for k, v in changes.items():
            if k not in PREF_KEYS:
                raise bad(f"unknown preference {k}")
            allowed = PREF_KEYS[k]
            if allowed is not None and v not in allowed:
                raise bad(f"{k} must be one of {', '.join(allowed)}")
            if k == "default_preset" and v not in (
                "today",
                "7d",
                "30d",
                "90d",
                "month",
                "prev_month",
                "all",
            ):
                raise bad("default_preset must be a preset")
            if k == "emotions_enabled":
                v = bool(v)
            if k in ("hidden_cards", "section_order", "report_sections") and (
                not isinstance(v, list)
                or len(v) > 40
                or any(not isinstance(x, str) or len(x) > 40 for x in v)
            ):
                raise bad(f"{k} must be a short list of names")
            if k == "saved_filters":
                if not isinstance(v, list) or len(v) > 20:
                    raise bad("saved_filters: at most 20")
                for item in v:
                    if (
                        not isinstance(item, dict)
                        or set(item) - {"name", "filters"}
                        or not isinstance(item.get("name"), str)
                        or len(item["name"]) > 60
                    ):
                        raise bad("each saved filter needs a name (60 chars) and filters")
                    Filters.parse(item.get("filters") or {})  # validates
            if k == "chart" and (not isinstance(v, dict) or len(json.dumps(v)) > 1000):
                raise bad("chart must be a small object")
            cur[k] = v
        if len(json.dumps(cur)) > 20_000:
            raise bad("Preferences are too large")
        self.store.execute(
            "INSERT INTO analytics_prefs VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET "
            "data=excluded.data, updated_at=excluded.updated_at",
            (user, json.dumps(cur), self.wall()),
        )
        return cur


# ===================================================================== helpers
def _down(
    points: list[dict[str, Any]], limit: int = MAX_POINTS, key: str = "v"
) -> list[dict[str, Any]]:
    """Downsample to about ``limit`` points, keeping the first, the last and the lowest and
    highest value of every bucket (so peaks and troughs survive)."""
    n = len(points)
    if n <= limit:
        return points
    per = max(1, (n - 2) // max(1, (limit - 2) // 2))
    out = [points[0]]
    for i in range(1, n - 1, per):
        chunk = points[i : min(i + per, n - 1)]
        lo = min(chunk, key=lambda p: D(p[key]))
        hi = max(chunk, key=lambda p: D(p[key]))
        out.extend(sorted({id(lo): lo, id(hi): hi}.values(), key=lambda p: p["t"]))
    out.append(points[-1])
    return out


def _collapse(pts: list[mx.Point]) -> list[mx.Point]:
    """Points with the same time are one operation (a fill books its P&L and its commission as
    two ledger entries): keep the last value and add up their cash flows."""
    out: list[mx.Point] = []
    for p in pts:
        if out and out[-1].t == p.t and not p.boundary:
            out[-1] = mx.Point(p.t, p.value, out[-1].flow + p.flow, out[-1].boundary)
        else:
            out.append(p)
    return out


def _dd_json(d: mx.Drawdown) -> dict[str, Any]:
    return {
        **(_dd_summary(d) or {}),
        "series": _down(
            [
                {
                    "t": s["t"],
                    "v": money(s["dd"]),
                    "pct": pct(s["dd_pct"]),
                    "value": money(s["value"]),
                }
                for s in d.series
            ],
            key="v",
        ),
        "periods": [p.to_json() for p in sorted(d.periods, key=lambda p: -p.depth)[:20]],
    }


def _dd_summary(d: mx.Drawdown | None) -> dict[str, Any] | None:
    if d is None or not d.series:
        return None
    return {
        "current": money(d.current),
        "current_pct": pct(d.current_pct),
        "max": money(d.max),
        "max_pct": pct(d.max_pct),
        "avg_pct": pct(d.avg_pct),
        "underwater_pct": pct(d.underwater_share),
        "periods_count": len(d.periods),
        "longest_ms": max(((p.end or p.trough) - p.start for p in d.periods), default=None),
        "sampling": "Average drawdown = mean depth of drawdown periods (from a peak to the "
        "recovery of that peak) deeper than 0.05%.",
    }


def _periodic(tr: Sequence[TradeRow], unit: str, basis: str) -> list[dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for t in tr:
        d = trade_day(t, basis)
        if unit == "week":
            y, w, _ = date.fromisoformat(d).isocalendar()
            k = f"{y}-W{w:02d}"
        elif unit == "month":
            k = d[:7]
        else:
            k = d
        x = out.setdefault(k, {"key": k, "trades": 0, "net": ZERO, "costs": ZERO, "ids": []})
        x["trades"] += 1
        x["net"] += t.net
        x["costs"] += t.commission + t.financing
    return [
        x | {"net": money(x["net"]), "costs": money(x["costs"])}
        for x in sorted(out.values(), key=lambda x: x["key"])
    ]


def _shape(tr: Sequence[TradeRow]) -> dict[str, Any]:
    """Plain description of the outcome distribution, with no judgement about which is better."""
    s = mx.trade_stats([t.net for t in tr])
    if s.n < 5:
        return {"text": None, "note": "Too few trades to describe the distribution."}
    parts = []
    if s.avg_win is not None and s.median is not None and s.expectancy is not None:
        if s.expectancy > s.median * 2 and s.expectancy > 0:
            parts.append(
                "The average is well above the median: a few large gains lift the average."
            )
        if (
            s.expectancy < s.median
            and s.largest_loss is not None
            and s.avg_loss
            and -s.largest_loss > 3 * s.avg_loss
        ):
            parts.append(
                "An occasional loss much larger than the typical one pulls the average down."
            )
    if s.win_rate is not None and s.win_rate >= 60 and s.payoff is not None and s.payoff < 1:
        parts.append("Many relatively small gains with fewer, larger losses.")
    if s.win_rate is not None and s.win_rate <= 40 and s.payoff is not None and s.payoff > 1:
        parts.append("Frequent small losses with fewer, larger gains.")
    return {
        "text": " ".join(parts) or "No strong skew in this sample.",
        "note": "Whether a shape suits you depends on your strategy and risk; no shape is "
        "better in itself.",
    }


def _costs(tr: Sequence[TradeRow]) -> dict[str, Any]:
    comm = sum((t.commission for t in tr), ZERO)
    fin = sum((t.financing for t in tr), ZERO)
    spread = [t.spread_cost_est for t in tr if t.spread_cost_est is not None]
    slip = [t.slippage for t in tr if t.slippage is not None]
    gp = sum((t.gross for t in tr if t.gross > 0), ZERO)
    notional = sum((t.notional or ZERO for t in tr), ZERO)
    net = sum((t.net for t in tr), ZERO)
    by: dict[str, dict[str, Decimal]] = {}
    for t in tr:
        x = by.setdefault(t.symbol, {"costs": ZERO, "trades": ZERO, "gross": ZERO})
        x["costs"] += t.commission + t.financing
        x["trades"] += 1
        x["gross"] += t.gross
    explicit = comm + fin
    return {
        "explicit": {
            "commission": money(comm),
            "financing": money(fin),
            "total": money(explicit),
            "avg_per_trade": money(explicit / len(tr)) if tr else None,
            "source": "Booked in the ledger (facts).",
        },
        "implicit_estimates": {
            "spread": money(sum(spread, ZERO)) if spread else None,
            "spread_trades": len(spread),
            "slippage": money(sum(slip, ZERO)) if slip else None,
            "slippage_trades": len(slip),
            "note": "Estimates of costs ALREADY INSIDE fill prices: they are not subtracted "
            "again. Spread = the spread quoted when the order was sent x quantity x contract "
            "size (assumes a similar spread at exit). Slippage = fill vs the quote you saw "
            "(positive = worse).",
        },
        "cost_to_gross_profit_pct": ratio(mx.pct(explicit, gp)) if gp > 0 else None,
        "cost_to_notional_bps": ratio(explicit / notional * 10000) if notional > 0 else None,
        "hypothetical_without_explicit_costs": {
            "net": money(net + explicit),
            "label": "Hypothetical: the same trades without commission and financing. NOT your "
            "actual performance.",
        },
        "by_instrument": [
            {
                "symbol": k,
                "costs": money(v["costs"]),
                "trades": int(v["trades"]),
                "avg": money(v["costs"] / v["trades"]),
                "share_of_gross_pct": ratio(mx.pct(v["costs"], v["gross"]))
                if v["gross"] > 0
                else None,
            }
            for k, v in sorted(by.items(), key=lambda kv: -kv[1]["costs"])
        ],
        "learn": "Every round trip pays commission (and spread inside the price). A strategy "
        "that trades often with small average gains can see most of its gross result go to "
        "costs.",
    }


def _shares(groups: dict[str, Decimal]) -> list[dict[str, Any]]:
    return [
        {**g, "net": money(g["net"]), "share_of_profits": pct(g["share_of_profits"])}
        for g in mx.group_shares(groups)
    ]


def _adherence(t: TradeRow) -> str:
    if t.plan_adherence == "followed":
        return "followed"
    if t.plan_adherence in ("partly", "broke", "no_plan"):
        return "not_followed"
    return "unknown"


def _dim_key(c: Ctx, dim: str) -> Callable[[TradeRow], str]:
    keys: dict[str, Callable[[TradeRow], str]] = {
        "symbol": lambda t: t.symbol,
        "asset_class": lambda t: t.asset_class,
        "direction": lambda t: t.direction,
        "setup": lambda t: f"{t.setup_id}@v{t.setup_version}" if t.setup_id else "none",
        "strategy": lambda t: (t.strategy or "").strip().lower() or "none",
        "exit_reason": lambda t: t.exit_reason,
        "duration": lambda t: duration_label(t.holding_ms),
        "practice_hour": lambda t: f"{t.practice_hour:02d}",
        "practice_weekday": lambda t: WEEKDAYS[t.practice_weekday - 1],
        "sim_hour": lambda t: f"{t.sim_hour:02d}",
        "sim_weekday": lambda t: WEEKDAYS[t.sim_weekday - 1],
        "session": lambda t: t.session_id or "none",
        "period": lambda t: t.period_id,
        "instance": lambda t: t.instance,
        "volatility": lambda t: (t.condition or {}).get("volatility") or "unclassified",
        "trend": lambda t: (t.condition or {}).get("direction") or "unclassified",
        "spread": lambda t: (t.condition or {}).get("spread") or "unclassified",
        "outcome": lambda t: t.outcome,
        "review": lambda t: "reviewed" if t.reviewed else "not_reviewed",
    }
    if dim not in keys:
        raise bad(f"unknown group {dim}")
    return keys[dim]


def _dim_label(c: Ctx, dim: str, k: str) -> str:
    if dim == "setup":
        if k == "none":
            return "No setup"
        sid, _, v = k.partition("@v")
        return f"{c.ds.setups.get(sid, {}).get('name', 'Deleted setup')} (version {v})"
    if dim == "strategy":
        return "No strategy recorded" if k == "none" else k
    if dim == "period":
        p = c.ds.periods.get(k)
        return f"Practice period {p['number']}" if p else k
    if dim == "instance":
        return "Market instance " + hashlib.sha256(k.encode()).hexdigest()[:6]
    if dim == "session":
        if k == "none":
            return "Outside a practice session"
        s = next((s for s in c.ds.sessions if s["id"] == k), None)
        when = (
            datetime.fromtimestamp(s["started_at"] / 1000, c.ds.tz).strftime("%b %d %H:%M")
            if s
            else ""
        )
        return f"Session {when}"
    if dim in ("practice_hour", "sim_hour"):
        return f"{k}:00"
    return k.replace("_", " ")


def _dim_order(dim: str) -> list[str] | None:
    return {
        "duration": [d[0] for d in DURATIONS],
        "practice_weekday": list(WEEKDAYS),
        "sim_weekday": list(WEEKDAYS),
        "practice_hour": [f"{h:02d}" for h in range(24)],
        "sim_hour": [f"{h:02d}" for h in range(24)],
        "volatility": ["lower", "moderate", "elevated", "insufficient_data", "unclassified"],
        "trend": ["upward", "downward", "range", "mixed", "insufficient_data", "unclassified"],
        "spread": ["tighter", "typical", "wider", "insufficient_data", "unclassified"],
    }.get(dim)


def _heatmap(tr: Sequence[TradeRow], basis: str) -> list[dict[str, Any]]:
    cells: dict[tuple[int, int], list[Decimal]] = {}
    for t in tr:
        k = (
            (t.practice_weekday, t.practice_hour)
            if basis == "practice"
            else (t.sim_weekday, t.sim_hour)
        )
        cells.setdefault(k, []).append(t.net)
    return [
        {"weekday": WEEKDAYS[w - 1], "hour": h, "trades": len(v), "net": money(sum(v, ZERO))}
        for (w, h), v in sorted(cells.items())
    ]


def _stops(tr: Sequence[TradeRow]) -> dict[str, Any]:
    reasons = Counter(t.exit_reason for t in tr)
    with_stop = [t for t in tr if t.has_stop_at_entry]
    later = [t for t in tr if not t.has_stop_at_entry and t.risk_basis == "first_stop_after_entry"]
    widened = [t for t in tr if t.stop_widened]
    moved = [t for t in tr if t.stop_moves]
    increased = [t for t in tr if t.increases]
    return {
        "with_stop_at_entry": len(with_stop),
        "stop_added_later": len(later),
        "never_stop": len(tr) - len(with_stop) - len(later),
        "of": len(tr),
        "stop_moved": len(moved),
        "stop_widened": len(widened),
        "stop_removed": sum(1 for t in tr if t.stop_removed),
        "target_moved": sum(1 for t in tr if t.target_moves),
        "position_increased": len(increased),
        "risk_increased_after_entry": len({t.entry_id for t in [*widened, *increased]}),
        "exit_reasons": [
            {
                "reason": k,
                "count": v,
                "net": money(sum((t.net for t in tr if t.exit_reason == k), ZERO)),
            }
            for k, v in reasons.most_common()
        ],
        "refs": {
            "widened": [t.entry_id for t in widened][:200],
            "no_stop": [t.entry_id for t in tr if not t.has_stop_at_entry and t.risk_basis is None][
                :200
            ],
        },
        "note": "A stop move isn't automatically a mistake: trailing or moving a stop toward "
        "the entry reduces risk. Only a stop moved FARTHER away increases risk, and only your "
        "review can say whether it was planned.",
    }


def _sizing(tr: Sequence[TradeRow]) -> dict[str, Any]:
    pts = [
        {
            "entry_id": t.entry_id,
            "symbol": t.symbol,
            "notional": money(t.notional),
            "risk_pct": ratio(t.risk_pct),
            "risk": money(t.planned_risk),
            "net": money(t.net),
            "r": ratio(t.r),
            "within_limit": t.check("risk_within_limit"),
        }
        for t in tr
    ][-1000:]
    buckets = [
        ("under 0.5%", ZERO, D("0.5")),
        ("0.5-1%", D("0.5"), D(1)),
        ("1-2%", D(1), D(2)),
        ("2-5%", D(2), D(5)),
        ("5% and more", D(5), None),
    ]
    groups = []
    for label, lo, hi in buckets:
        ts = [
            t
            for t in tr
            if t.risk_pct is not None and t.risk_pct >= lo and (hi is None or t.risk_pct < hi)
        ]
        if ts:
            s = mx.trade_stats([t.net for t in ts])
            groups.append(
                {
                    "label": label,
                    "trades": len(ts),
                    "net": money(s.net),
                    "avg_net": money(s.expectancy),
                    "largest_loss": money(s.largest_loss),
                    "avg_r": ratio(mx.mean([t.r for t in ts if t.r is not None])),
                }
            )
    return {
        "points": pts,
        "by_risk_pct": groups,
        "without_risk_pct": sum(1 for t in tr if t.risk_pct is None),
        "note": "Sizes are compared as notional value and as planned risk (% of equity), never "
        "as raw lots, because contract sizes differ by instrument. Associations, not causes.",
    }


def _exposure(live: dict[str, Any] | None, obs: list[dict[str, Any]]) -> dict[str, Any]:
    if live is None:
        return {"available": False, "reason": "Choose one account."}
    return {
        "available": True,
        "current_gross": live["exposure"],
        "positions": live["positions"],
        "historical": {
            "max_long": money(max((D(o["long_exposure"]) for o in obs), default=None))
            if obs
            else None,
            "max_short": money(max((D(o["short_exposure"]) for o in obs), default=None))
            if obs
            else None,
            "max_simultaneous_positions": max((o["open_positions"] for o in obs), default=None),
            "observations": len(obs),
        },
        "note": "Exposure is notional in account currency. Long and short positions in "
        "DIFFERENT instruments are not netted: their risks don't cancel.",
    }


def _r_analytics(tr: Sequence[TradeRow], c: Ctx) -> dict[str, Any]:
    with_r = [t for t in tr if t.r is not None]
    counts = [0] * len(mx.R_BUCKETS)
    for t in with_r:
        counts[mx.r_bucket(t.r)] += 1  # type: ignore[arg-type]
    rs = [t.r for t in with_r if t.r is not None]
    cum = []
    run = ZERO
    for i, t in enumerate(with_r, 1):
        run += t.r or ZERO
        cum.append({"i": i, "r": ratio(run), "entry_id": t.entry_id})

    def by(dim: str) -> list[dict[str, Any]]:
        key = _dim_key(c, dim)
        g: dict[str, list[Decimal]] = {}
        for t in with_r:
            g.setdefault(key(t), []).append(t.r or ZERO)
        return [
            {
                "key": k,
                "label": _dim_label(c, dim, k),
                "trades": len(v),
                "avg_r": ratio(mx.mean(v)),
                "sum_r": ratio(sum(v, ZERO)),
            }
            for k, v in sorted(g.items(), key=lambda kv: -len(kv[1]))
        ]

    return {
        "trades_with_r": len(with_r),
        "of": len(tr),
        "coverage": mx.pct(len(with_r), len(tr)),
        "avg": ratio(mx.mean(rs)),
        "median": ratio(mx.median(rs)),
        "cumulative": ratio(sum(rs, ZERO)) if rs else None,
        "best": ratio(max(rs)) if rs else None,
        "worst": ratio(min(rs)) if rs else None,
        "buckets": [
            {"index": i, "label": b[0], "count": counts[i], "share": mx.pct(counts[i], len(with_r))}
            for i, b in enumerate(mx.R_BUCKETS)
        ],
        "bucket_rule": "Lower bound included, upper bound excluded (exactly -1R is in "
        "'-1R to 0R').",
        "cumulative_series": _down([{"t": x["i"], **x} for x in cum], key="r"),
        "by_setup": by("setup"),
        "by_instrument": by("symbol"),
        "by_period": by("period"),
        "note": "Trades without an original stop have no R-multiple and are left out (never "
        "counted as 0R). A stop moved later never changes the original risk.",
    }


def _excursions(tr: Sequence[TradeRow], c: Ctx) -> dict[str, Any]:
    xs = [t for t in tr if t.mfe is not None and t.mae is not None]
    pts = [
        {
            "entry_id": t.entry_id,
            "symbol": t.symbol,
            "mfe": money(t.mfe),
            "mae": money(t.mae),
            "mfe_r": ratio(t.mfe_r),
            "mae_r": ratio(t.mae_r),
            "mfe_pct": ratio(t.mfe_pct, "0.001"),
            "mae_pct": ratio(t.mae_pct, "0.001"),
            "net": money(t.net),
            "r": ratio(t.r),
        }
        for t in xs
    ][-1000:]

    def avg(vals: list[Decimal | None]) -> str | None:
        v = [x for x in vals if x is not None]
        return ratio(mx.mean(v)) if v else None

    def by(dim: str) -> list[dict[str, Any]]:
        key = _dim_key(c, dim)
        g: dict[str, list[TradeRow]] = {}
        for t in xs:
            g.setdefault(key(t), []).append(t)
        return [
            {
                "key": k,
                "label": _dim_label(c, dim, k),
                "trades": len(v),
                "avg_mfe": avg([t.mfe for t in v]),
                "avg_mae": avg([t.mae for t in v]),
                "avg_mfe_r": avg([t.mfe_r for t in v]),
                "avg_mae_r": avg([t.mae_r for t in v]),
            }
            for k, v in g.items()
        ]

    return {
        "trades": len(xs),
        "of": len(tr),
        "avg_mfe": avg([t.mfe for t in xs]),
        "avg_mae": avg([t.mae for t in xs]),
        "avg_mfe_r": avg([t.mfe_r for t in xs]),
        "avg_mae_r": avg([t.mae_r for t in xs]),
        "avg_mfe_pct": avg([t.mfe_pct for t in xs]),
        "avg_mae_pct": avg([t.mae_pct for t in xs]),
        "mfe_histogram": [
            {"from": ratio(b["from"]), "to": ratio(b["to"]), "count": b["count"]}
            for b in mx.histogram([t.mfe_r for t in xs if t.mfe_r is not None], 10)
        ],
        "mae_histogram": [
            {"from": ratio(b["from"]), "to": ratio(b["to"]), "count": b["count"]}
            for b in mx.histogram([t.mae_r for t in xs if t.mae_r is not None], 10)
        ],
        "points": pts,
        "by_setup": by("setup"),
        "by_instrument": by("symbol"),
        "note": "Measured on every simulated tick from entry to exit at executable prices; "
        "nothing after the close. Money is at the closed quantity (approximate for scaled "
        "positions). Hindsight: capturing every favourable move isn't a realistic goal.",
    }


def _check_label(key: str) -> str:
    from soba.journal.assess import RUBRIC

    return next((r["label"] for r in RUBRIC if r["key"] == key), key)


PROCESS_DIMS = (
    ("plan_recorded", "Pre-trade plan documented", "documentation"),
    ("stop_at_entry", "Stop loss at entry", "objective"),
    ("risk_within_limit", "Planned risk within your limit", "objective"),
    ("no_rule_warnings", "No practice-rule warnings", "objective"),
    ("stop_not_widened", "Stop never moved farther away", "objective"),
    ("exit_by_plan", "Exit by a planned order", "objective"),
    ("review_completed", "Review completed", "documentation"),
)


def _process(tr: Sequence[TradeRow]) -> dict[str, Any]:
    dims = []
    for key, label, kind in PROCESS_DIMS:
        vals = [t.check(key) for t in tr]
        met = sum(1 for v in vals if v == "met")
        nm = sum(1 for v in vals if v == "not_met")
        dims.append(
            {
                "key": key,
                "label": label,
                "kind": kind,
                "met": met,
                "not_met": nm,
                "unavailable": len(tr) - met - nm,
                "rate": mx.pct(met, met + nm),
                "coverage": mx.pct(met + nm, len(tr)),
            }
        )
    answered = [t for t in tr if t.plan_adherence]
    followed = sum(1 for t in answered if t.plan_adherence == "followed")
    return {
        "objective": dims,
        "self_assessed": {
            "label": "You said you followed your plan",
            "followed": followed,
            "of": len(answered),
            "rate": mx.pct(followed, len(answered)),
            "coverage": mx.pct(len(answered), len(tr)),
        },
        "rubric": "Same checks and rules as the journal's trade page. Unavailable checks are "
        "left out of rates and shown as coverage. An unreviewed trade is not counted as "
        "undisciplined.",
    }


def _cell(t: TradeRow) -> str:
    """Process vs outcome category (documented in METHOD.md).

    violation  = any of the objective rule checks not met (risk over your limit, a practice-rule
                 warning, a stop moved farther away, a liquidation) OR you said you broke your
                 plan;
    disciplined = no violation AND a stop at entry AND evidence of following a plan (risk within
                 your limit, or you said you followed your plan);
    otherwise   = insufficient information.
    """
    violated = any(t.check(k) == "not_met" for k in VIOLATION_CHECKS) or t.plan_adherence == "broke"
    profit = t.net > 0
    if violated:
        return "violation_profit" if profit else "violation_loss"
    evidence = t.check("risk_within_limit") == "met" or t.plan_adherence == "followed"
    if t.check("stop_at_entry") == "met" and evidence:
        return "disciplined_profit" if profit else "disciplined_loss"
    return "insufficient"


CELLS = {
    "disciplined_profit": "Disciplined process, profitable outcome",
    "disciplined_loss": "Disciplined process, unprofitable outcome",
    "violation_profit": "Documented rule violation, profitable outcome",
    "violation_loss": "Documented rule violation, unprofitable outcome",
    "insufficient": "Not enough process information",
}


def _matrix(tr: Sequence[TradeRow]) -> dict[str, Any]:
    g: dict[str, list[TradeRow]] = {k: [] for k in CELLS}
    for t in tr:
        g[_cell(t)].append(t)
    return {
        "cells": [
            {
                "key": k,
                "label": CELLS[k],
                "trades": len(v),
                "net": money(sum((t.net for t in v), ZERO)),
                "share": mx.pct(len(v), len(tr)),
            }
            for k, v in g.items()
        ],
        "rules": _cell.__doc__,
        "learn": defs.LEARN["process_vs_outcome"]["text"],
    }


def _emotions(tr: Sequence[TradeRow]) -> dict[str, Any]:
    phases = {
        "plan": "Before entry (written in your pre-trade plan)",
        "before": "Before entry (recalled in the review)",
        "during": "During the trade (first emotion note)",
        "after": "After the trade (review)",
    }
    out = []
    for ph, label in phases.items():
        g: dict[str, list[TradeRow]] = {}
        for t in tr:
            e = t.emotions.get(ph)
            if e:
                g.setdefault(e, []).append(t)
        out.append(
            {
                "phase": ph,
                "label": label,
                "rows": [
                    {
                        "emotion": e,
                        "trades": len(v),
                        "avg_net": money(mx.mean([t.net for t in v])),
                        "avg_planned_risk": money(
                            mx.mean([t.planned_risk for t in v if t.planned_risk is not None])
                        ),
                        "followed_plan": sum(1 for t in v if t.plan_adherence == "followed"),
                        "sample": sample(len(v)),
                    }
                    for e, v in sorted(g.items(), key=lambda kv: -len(kv[1]))
                ],
            }
        )
    return {
        "enabled": True,
        "phases": out,
        "note": "Only emotions you chose to record. Post-trade feelings are never treated as "
        "known before entry. These describe what you recorded, not causes, and they're "
        "private: excluded from reports unless you select them.",
    }


def _patterns(tr: Sequence[TradeRow]) -> list[dict[str, Any]]:
    """System observations that need YOUR confirmation (the journal's question rule)."""
    out = []
    by_acct: dict[str, list[TradeRow]] = {}
    for t in tr:
        by_acct.setdefault(t.account_id, []).append(t)
    for ts in by_acct.values():
        ts = sorted(ts, key=lambda t: t.opened_at or t.closed_at)
        for prev, t in itertools.pairwise(ts):
            if (
                prev.net < 0
                and t.opened_at is not None
                and 0 <= t.opened_at - prev.closed_at <= 15 * 60_000
                and t.max_quantity > prev.max_quantity * D("1.5")
                and t.symbol == prev.symbol
            ):
                out.append(
                    {
                        "entry_id": t.entry_id,
                        "previous": prev.entry_id,
                        "question": "Opened within 15 minutes of a loss with more than 1.5x "
                        "the previous size. Was the size part of your plan?",
                    }
                )
    return out[:50]


def _compare(
    a: list[TradeRow],
    b: list[TradeRow],
    la: str,
    lb: str,
    tags: dict[str, dict[str, Any]],
    process: bool,
) -> dict[str, Any]:
    def vals(ts: list[TradeRow]) -> dict[str, Decimal | None]:
        s = mx.trade_stats([t.net for t in ts])
        rs = [t.r for t in ts if t.r is not None]
        risks = [t.planned_risk for t in ts if t.planned_risk is not None]
        rv = [t for t in ts if t.reviewed]
        lim = [t.check("risk_within_limit") for t in ts]
        sc = [x for x in lim if x in ("met", "not_met")]
        mist = [t for t in rv if any(tags.get(x, {}).get("kind") == "mistake" for x in t.tag_ids)]
        plan = [t.check("plan_recorded") for t in ts]
        adh = [t for t in rv if t.plan_adherence]
        dd = mx.drawdown([mx.Point(i, v) for i, v in enumerate(_cum(ts))]) if ts else None
        rp = [t.risk_pct for t in ts if t.risk_pct is not None]
        sd = mx.stdev([float(x) for x in rp]) if len(rp) >= 2 else None
        mean_rp = float(sum(rp, ZERO) / len(rp)) if rp else 0
        return {
            "net": s.net if ts else None,
            "trades": D(s.n),
            "win_rate": s.win_rate,
            "profit_factor": s.profit_factor,
            "expectancy": s.expectancy,
            "avg_r": mx.mean(rs),
            "avg_planned_risk": mx.mean(risks),
            "max_realized_drawdown": dd.max if dd else None,
            "review_rate": mx.pct(len(rv), len(ts)),
            "plan_rate": mx.pct(sum(1 for x in plan if x == "met"), len(ts)),
            "risk_adherence": mx.pct(sum(1 for x in sc if x == "met"), len(sc)),
            "mistake_rate": mx.pct(len(mist), len(rv)),
            "followed_plan_rate": mx.pct(
                sum(1 for t in adh if t.plan_adherence == "followed"), len(adh)
            ),
            "risk_consistency_cv": None
            if sd is None or mean_rp == 0
            else D(str(round(sd / mean_rp, 3))),
            "_n_rv": D(len(rv)),
            "_n_lim": D(len(sc)),
            "_n_r": D(len(rs)),
        }

    va, vb = vals(a), vals(b)
    rows = []
    spec = [
        ("net", "Net realized P&L", "money", False, None),
        ("trades", "Completed trades", "count", False, None),
        ("win_rate", "Win rate", "%", True, None),
        ("profit_factor", "Profit factor", "ratio", False, None),
        ("expectancy", "Expectancy", "money", False, None),
        ("avg_r", "Average R", "R", False, "_n_r"),
        ("max_realized_drawdown", "Max drawdown of cumulative realized P&L", "money", False, None),
        ("avg_planned_risk", "Average planned risk", "money", False, None),
        ("review_rate", "Review completion", "%", True, None),
        ("plan_rate", "Pre-trade plan documented", "%", True, None),
        ("risk_adherence", "Risk within your limit", "%", True, "_n_lim"),
        ("mistake_rate", "Reviewed trades with a mistake tag", "%", True, "_n_rv"),
        ("followed_plan_rate", "You said you followed your plan", "%", True, "_n_rv"),
        ("risk_consistency_cv", "Planned risk variation (lower = steadier)", "ratio", False, None),
    ]
    for key, label, unit, is_rate, nkey in spec:
        ch = mx.change(va[key], vb[key], is_rate)
        rows.append(
            {
                "key": key,
                "label": label,
                "unit": unit,
                "previous": _fmt(va[key], unit),
                "current": _fmt(vb[key], unit),
                "abs_change": _fmt(ch["abs"], unit),
                "change_unit": ch["unit"],
                "rel_change_pct": None if ch["rel_pct"] is None else str(ch["rel_pct"]),
                "n_previous": int(va[nkey] or 0) if nkey else len(a),
                "n_current": int(vb[nkey] or 0) if nkey else len(b),
            }
        )
    return {
        "previous_label": la,
        "current_label": lb,
        "previous": {"trades": len(a), "sample": sample(len(a))},
        "current": {"trades": len(b), "sample": sample(len(b))},
        "rows": rows,
        "note": "Rates change in percentage points (pp); the relative change is shown "
        "separately and is undefined from a zero baseline. Same eligibility rules on both sides.",
        "comparable": len(a) >= 5 and len(b) >= 5,
    }


def _cum(ts: Sequence[TradeRow]) -> list[Decimal]:
    out, run = [ZERO], ZERO
    for t in ts:
        run += t.net
        out.append(run)
    return out


def _fmt(v: Decimal | None, unit: str) -> str | None:
    if v is None:
        return None
    if unit == "money":
        return money(v)
    if unit == "count":
        return str(int(v))
    if unit == "%":
        return str(v.quantize(D("0.1")) + 0)
    return ratio(v)


def _process_trend(tr: Sequence[TradeRow], window: int = 10) -> list[dict[str, Any]]:
    """Process rates over consecutive blocks of ``window`` trades (oldest first)."""
    out = []
    for i in range(0, len(tr), window):
        ts = tr[i : i + window]
        lim = [t.check("risk_within_limit") for t in ts]
        sc = [x for x in lim if x in ("met", "not_met")]
        out.append(
            {
                "from": i + 1,
                "to": i + len(ts),
                "review_rate": mx.pct(sum(1 for t in ts if t.reviewed), len(ts)),
                "stop_rate": mx.pct(sum(1 for t in ts if t.has_stop_at_entry), len(ts)),
                "risk_adherence": mx.pct(sum(1 for x in sc if x == "met"), len(sc)),
                "risk_scored": len(sc),
            }
        )
    return out[-30:]


def _tag_history(reviewed: Sequence[TradeRow], tag: str, tz: ZoneInfo) -> list[dict[str, Any]]:
    weeks: dict[str, list[int]] = {}
    for t in reviewed:
        y, w, _ = datetime.fromtimestamp(t.closed_at / 1000, tz).date().isocalendar()
        x = weeks.setdefault(f"{y}-W{w:02d}", [0, 0])
        x[1] += 1
        x[0] += tag in t.tag_ids
    return [{"week": k, "count": v[0], "of": v[1]} for k, v in sorted(weeks.items())[-12:]]
