"""Account history for analytics: equity observations (collected from now on), the balance from
the ledger (complete), and the market conditions seen when a position opened.

Equity observations
    Recorded by ``Recorder``: after every committed brokerage operation (fills, closes,
    commissions, resets: source "event") and, while positions are open, at most once every
    ``SAMPLE_WALL_MS`` of real time on live ticks (source "sample"). Each observation is the
    broker's own ``metrics()``: balance, equity = balance + unrealized P&L at the latest quotes,
    used margin and exposure. Nothing is recorded for times before this feature ran and nothing
    is reconstructed by guessing; two moments are exact anyway and are added from authoritative
    records: the start of a practice period (no positions, equity = initial capital) and its end
    by a reset (every position was closed, equity = final balance).

    Duplicate or out-of-order deliveries can't add a point: an "event" observation is only
    written when the account's event sequence has moved past the last recorded one.

Balance history
    Straight from the ledger: ``balance_after`` of every entry, in ledger order. Complete for
    every period, including those before this feature existed.

Retention
    "event" observations are kept forever. "sample" observations older than
    ``COMPACT_AFTER_MS`` are thinned to the lowest and highest equity of each
    ``COMPACT_BUCKET_MS`` bucket, so peaks and troughs survive and drawdowns aren't erased.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from decimal import Decimal
from typing import Any, Protocol

from soba.broker import calc, money
from soba.broker.service import AccountState, Broker
from soba.broker.store import Store
from soba.market.clock import wall_ms
from soba.market.engine import Tick
from soba.market.instruments import InstrumentSpec
from soba.market.summary import MarketSource, conditions

log = logging.getLogger(__name__)
SAMPLE_WALL_MS = 15_000
COMPACT_AFTER_MS = 7 * 86_400_000
COMPACT_BUCKET_MS = 300_000
CONDITIONS_METHOD = "conditions-v1 (market/summary.py, at the opening fill)"
RECORD_EVENTS = ("ledger", "position.", "account.")


class Markets(Protocol):
    def get(self, market_id: str) -> Any: ...


class Recorder:
    def __init__(
        self,
        store: Store,
        broker: Broker,
        registry: Markets | None = None,
        wall: Callable[[], int] = wall_ms,
        sample_ms: int = SAMPLE_WALL_MS,
    ) -> None:
        self.store = store
        self.broker = broker
        self.registry = registry
        self.wall = wall
        self.sample_ms = sample_ms
        self._lock = threading.Lock()
        self._last_seq: dict[str, int] = {}
        self._last_sample: dict[str, int] = {}
        for r in store.rows(
            "SELECT account_id, MAX(event_seq) AS s FROM analytics_equity GROUP BY account_id"
        ):
            self._last_seq[r["account_id"]] = int(r["s"] or 0)
        self.written = 0

    # -------------------------------------------------------------------------------- hooks
    def on_broker_events(self, account_id: str, events: list[dict[str, Any]]) -> None:
        """Broker listener (after each commit). Never raises into the broker."""
        try:
            with self.broker.lock:
                st = self.broker.accounts.get(account_id)
                if st is None:
                    return
                for ev in events:
                    if ev["type"] == "position.opened" and ev.get("position_id"):
                        self._conditions(st, ev)
                top = max((int(ev["seq"]) for ev in events), default=0)
                relevant = any(str(ev["type"]).startswith(RECORD_EVENTS) for ev in events)
                if relevant and top > self._last_seq.get(account_id, 0):
                    self._record(st, "event")
        except Exception:
            log.exception("analytics: equity observation for %s failed", account_id)

    def on_ticks(self, market_id: str, symbol: str, ticks: list[Tick]) -> None:
        """Runtime tick listener (after the broker's). Samples equity of accounts holding
        ``symbol`` at most once per ``sample_ms`` of real time."""
        try:
            now = self.wall()
            holders = self.broker.holders.get((market_id, symbol))
            if not holders:
                return
            with self.broker.lock:
                for aid in list(holders):
                    if now - self._last_sample.get(aid, 0) < self.sample_ms:
                        continue
                    st = self.broker.accounts.get(aid)
                    if st is not None and st.positions:
                        self._record(st, "sample")
        except Exception:
            log.exception("analytics: equity sample failed")

    # ------------------------------------------------------------------------------ record
    def _record(self, st: AccountState, source: str) -> None:
        m = self.broker.metrics(st, reserved=False)
        long_x = short_x = money.ZERO
        for p in st.positions.values():
            inst = self.broker._inst(st, p.symbol)
            mark = self.broker._mark(st, p)
            px = inst.price(mark) if mark is not None else p.avg_price
            n = calc.notional(inst, p.quantity, px)
            if p.long:
                long_x += n
            else:
                short_x += n
        now = self.wall()
        sim = self.broker._sim_now(st)
        mt = money.money_text
        with self._lock:
            self.store.execute(
                "INSERT OR REPLACE INTO analytics_equity VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    st.account.id,
                    st.account.period_id,
                    now,
                    sim,
                    mt(m["balance"]),
                    mt(m["equity"]),
                    mt(m["unrealized"]),
                    mt(m["used_margin"]),
                    mt(m["exposure"]),
                    mt(long_x),
                    mt(short_x),
                    len(st.positions),
                    len(st.orders),
                    st.event_seq,
                    source,
                ),
            )
            self._last_seq[st.account.id] = max(self._last_seq.get(st.account.id, 0), st.event_seq)
            self._last_sample[st.account.id] = now
            self.written += 1

    def _conditions(self, st: AccountState, ev: dict[str, Any]) -> None:
        """Conditions measured at the opening fill, from history up to that moment only."""
        if self.registry is None:
            return
        rt = self.registry.get(st.account.market_id)
        sym = str((ev.get("data") or {}).get("symbol") or "")
        spec: InstrumentSpec | None = getattr(rt, "specs", {}).get(sym) if rt else None
        if rt is None or spec is None:
            return
        src: MarketSource = rt
        data = conditions(src, sym, spec)
        self.store.execute(
            "INSERT OR IGNORE INTO analytics_conditions VALUES (?,?,?,?,?,?)",
            (
                ev["position_id"],
                st.account.id,
                sym,
                int(ev.get("sim_t") or 0),
                CONDITIONS_METHOD,
                json.dumps(
                    {
                        "volatility": data["volatility"]["label"],  # type: ignore[index]
                        "direction": data["direction"]["label"],  # type: ignore[index]
                        "spread": data["spread"]["label"],  # type: ignore[index]
                        "atr_pct": data["atr"]["pct"],  # type: ignore[index]
                    }
                ),
            ),
        )

    # ----------------------------------------------------------------------------- retention
    def compact(self, now: int | None = None) -> int:
        """Thin old samples to each bucket's lowest and highest equity. Returns rows removed."""
        cutoff = (now if now is not None else self.wall()) - COMPACT_AFTER_MS
        rows = self.store.rows(
            "SELECT rowid, account_id, wall_t, equity FROM analytics_equity WHERE "
            "source='sample' AND wall_t < ? ORDER BY account_id, wall_t",
            (cutoff,),
        )
        keep: set[int] = set()
        buckets: dict[tuple[str, int], list[tuple[Decimal, int]]] = {}
        for r in rows:
            buckets.setdefault((r["account_id"], r["wall_t"] // COMPACT_BUCKET_MS), []).append(
                (Decimal(r["equity"]), r["rowid"])
            )
        for vals in buckets.values():
            keep.add(min(vals)[1])
            keep.add(max(vals)[1])
        drop = [r["rowid"] for r in rows if r["rowid"] not in keep]
        for i in range(0, len(drop), 500):
            chunk = drop[i : i + 500]
            self.store.execute(
                f"DELETE FROM analytics_equity WHERE rowid IN ({','.join('?' * len(chunk))})",
                tuple(chunk),
            )
        return len(drop)


# ---------------------------------------------------------------------------------- reading
def observations(store: Store, account_id: str, period_ids: list[str]) -> list[dict[str, Any]]:
    if not period_ids:
        return []
    marks = ",".join("?" * len(period_ids))
    return [
        dict(r)
        for r in store.rows(
            f"SELECT * FROM analytics_equity WHERE account_id=? AND period_id IN ({marks}) "
            "ORDER BY wall_t, source",
            (account_id, *period_ids),
        )
    ]


def ledger_points(store: Store, account_id: str, period_ids: list[str]) -> list[dict[str, Any]]:
    if not period_ids:
        return []
    marks = ",".join("?" * len(period_ids))
    return [
        dict(r)
        for r in store.rows(
            "SELECT period_id, seq, type, amount, balance_after, sim_t, created_at FROM ledger "
            f"WHERE account_id=? AND period_id IN ({marks}) ORDER BY seq",
            (account_id, *period_ids),
        )
    ]
