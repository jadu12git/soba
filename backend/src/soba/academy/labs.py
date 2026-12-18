"""SOBA Labs with a brokerage: an isolated lab broker running on private, stepped lab markets.

Isolation is structural, not a frontend convention:

* **Separate database.** The lab :class:`~soba.broker.service.Broker` has its own
  :class:`~soba.broker.store.Store` (``SOBA_ACADEMY_LAB_DB``). Personal practice accounts live in
  the main database and are simply not visible to it, and lab accounts are not visible to the
  personal broker. The journal and analytics listen only to the personal broker, so lab trades
  can't reach them.
* **Separate markets.** Each lab session gets its own :class:`MarketRuntime` (market id
  ``lab-<session>``) with a paused clock. Time only moves when the learner presses Advance, which
  calls ``runtime.advance(t)``: ticks are generated *then*, so future prices of a lab market don't
  exist until the learner reaches them and can't leak.
* **Same code.** Orders, fills, protection, partial closes and costs are SOBA's real broker and
  market engine, not a frontend imitation.

A lab market is deterministic (id + genesis + the master secret), so after a server restart a
session is rebuilt by regenerating its history up to the saved time; the lab broker reloads its
accounts from its own database and values them at the last saved mark until the next tick.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from decimal import Decimal
from typing import Any

from soba.broker.market_adapter import RuntimeMarket
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.market.candles import Timeframe
from soba.market.clock import SimClock, wall_ms
from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.runtime import MarketConfig, MarketRuntime

LAB_BALANCE = Decimal("10000")
LAB_LEVERAGE = 20
PREROLL_MS = 3 * 3_600_000
MAX_STEP_S = 3600
MAX_RUNTIMES = 200  # resource cap: older idle lab markets are dropped (and rebuilt on demand)
CATALOG = {s.symbol: s for s in DEFAULT_INSTRUMENTS}
LAB_GENESIS = 1_893_456_000_000  # 2030-01-01: lab markets use their own simulated timeline


class _NullHub:
    """Lab markets publish nothing to the live WebSocket hub."""

    def publish_latest(self, topic: Any, item: Any) -> None:
        return None

    def publish_final(self, topic: Any, item: Any) -> None:
        return None


class LabEnvironment:
    def __init__(self, secret: bytes, db: str, wall: Callable[[], int] = wall_ms) -> None:
        self.secret = secret
        self.wall = wall
        self.store = Store(db)
        self.broker = Broker(self.store, [], None, wall)
        self.runtimes: dict[str, MarketRuntime] = {}
        self._used: dict[str, int] = {}
        self._lock = threading.RLock()
        self.stats = {"opened": 0, "rebuilt": 0, "evicted": 0, "steps": 0}

    # -------------------------------------------------------------- markets
    def _runtime(self, market_id: str, symbol: str, genesis: int, start: int) -> MarketRuntime:
        spec = CATALOG[symbol]
        cfg = MarketConfig(
            market_id, "Academy lab market (simulated)", "personal", genesis, (spec,), 2000
        )
        rt = MarketRuntime(
            cfg, self.secret, SimClock(start, 1.0, self.wall, paused=True), _NullHub()
        )
        rt.preroll()
        # Ticks reach the lab broker only (preroll and rebuilds don't notify listeners).
        rt.add_tick_listener(self.broker.on_ticks)
        return rt

    def ensure(self, market_id: str, symbol: str, genesis: int, sim_now: int) -> MarketRuntime:
        """The lab market, (re)built when needed. History is regenerated deterministically up to
        the saved time WITHOUT notifying the broker (those ticks were already processed)."""
        with self._lock:
            rt = self.runtimes.get(market_id)
            if rt is None:
                rt = self._runtime(market_id, symbol, genesis, genesis + PREROLL_MS)
                if sim_now > rt.sim_now_ms:
                    rt.advance(sim_now, publish=False)
                self.runtimes[market_id] = rt
                self.broker.attach_market(RuntimeMarket(rt))
                self.stats["rebuilt"] += 1
                self._evict()
            self._used[market_id] = self.wall()
            return rt

    def _evict(self) -> None:
        while len(self.runtimes) > MAX_RUNTIMES:
            oldest = min(self._used, key=lambda k: self._used[k])
            self.drop(oldest)
            self.stats["evicted"] += 1

    def drop(self, market_id: str) -> None:
        with self._lock:
            if self.runtimes.pop(market_id, None) is not None:
                self.broker.detach_market(market_id)
            self._used.pop(market_id, None)

    def open(self, user_id: str, session_id: str, symbol: str) -> dict[str, Any]:
        """Create a lab market and a lab account for one session."""
        if symbol not in CATALOG:
            raise ValueError(f"unknown lab instrument {symbol}")
        market_id = f"lab-{session_id}"
        with self._lock:
            if self.store.row("SELECT id FROM users WHERE id = ?", (user_id,)) is None:
                self.store.execute("INSERT INTO users VALUES (?, ?)", (user_id, self.wall()))
            rt = self._runtime(market_id, symbol, LAB_GENESIS, LAB_GENESIS + PREROLL_MS)
            self.runtimes[market_id] = rt
            self._used[market_id] = self.wall()
            self.broker.attach_market(RuntimeMarket(rt))
            rt.advance(rt.sim_now_ms + 1000)  # first live quote for the broker
            acc = self.broker.create_account(
                user_id, market_id, "Academy lab account", LAB_BALANCE, LAB_LEVERAGE
            )
            self.stats["opened"] += 1
            self._evict()
            return {
                "account_id": acc["account"]["id"],
                "market_id": market_id,
                "genesis": LAB_GENESIS,
                "sim_start": rt.sim_now_ms,
            }

    def step(self, market_id: str, seconds: int) -> int:
        """Advance a lab market by ``seconds`` of simulated time; the broker sees every tick."""
        seconds = max(1, min(int(seconds), MAX_STEP_S))
        with self._lock:
            rt = self.runtimes[market_id]
            rt.advance(rt.sim_now_ms + seconds * 1000)
            self.broker.save_marks()
            self.stats["steps"] += 1
            return rt.sim_now_ms

    # ---------------------------------------------------------------- reads
    def candles(
        self, market_id: str, symbol: str, tf: Timeframe, limit: int = 300
    ) -> list[dict[str, Any]]:
        """Closed candles plus the forming one, up to the lab market's current time only."""
        rt = self.runtimes[market_id]
        fmt = rt.specs[symbol].price_format
        out = rt.closed_candles(symbol, tf, limit)
        forming = rt.forming_candle(symbol, tf)
        rows = [*out, forming] if forming is not None else out
        return [
            {
                "time": c.t // 1000,
                "open": fmt.format(c.o),
                "high": fmt.format(c.h),
                "low": fmt.format(c.l),
                "close": fmt.format(c.c),
                "volume": c.v,
                "final": c is not forming,
            }
            for c in rows
        ]

    def quote(self, market_id: str, symbol: str) -> dict[str, Any] | None:
        q = self.broker.quotes.get(market_id, symbol)
        if q is None:
            return None
        fmt = self.runtimes[market_id].specs[symbol].price_format
        return {
            "bid": fmt.format(q.bid),
            "ask": fmt.format(q.ask),
            "mid": fmt.format(q.mid),
            "t": q.t,
            "seq": q.seq,
        }

    def closed_5m(self, market_id: str, symbol: str) -> list[Any]:
        return self.runtimes[market_id].closed_candles(symbol, Timeframe.M5, 2000)
