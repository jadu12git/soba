"""Runs one market: advances each instrument's process to the clock's simulated
time, folds ticks into candles, and publishes updates to the hub.

A market has exactly one runtime (single writer). Readers (REST, WebSocket)
only see ticks and candles whose time has already passed.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections import deque
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from typing import Any, Protocol

from soba.market.candles import ALL_TIMEFRAMES, Candle, CandleAggregator, Timeframe
from soba.market.clock import SimClock
from soba.market.depth import Depth, build_depth, derive_depth_key
from soba.market.engine import PriceProcess, Tick
from soba.market.instruments import InstrumentSpec
from soba.market.orderflow import Footprint, OrderFlowBook, auto_row
from soba.market.seeding import derive_instrument_seed, derive_market_seed, seed_commitment

log = logging.getLogger(__name__)


class Publisher(Protocol):
    """Where a runtime sends updates (the in-process hub now, Redis from Phase 2)."""

    def publish_latest(self, topic: Hashable, item: Any) -> None: ...

    def publish_final(self, topic: Hashable, item: Any) -> None: ...


@dataclass(frozen=True, slots=True)
class MarketConfig:
    market_id: str
    name: str
    kind: str  # shared | personal
    genesis_ms: int
    instruments: tuple[InstrumentSpec, ...]
    history_limit: int = 5000


@dataclass(frozen=True, slots=True)
class CandleUpdate:
    market_id: str
    symbol: str
    tf: Timeframe
    candle: Candle
    final: bool


@dataclass(frozen=True, slots=True)
class QuoteUpdate:
    market_id: str
    symbol: str
    tick: Tick


def candle_topic(market_id: str, symbol: str, tf: Timeframe) -> tuple[str, ...]:
    return ("candles", market_id, symbol, tf.code)


def quote_topic(market_id: str, symbol: str) -> tuple[str, ...]:
    return ("quotes", market_id, symbol)


TickListener = Callable[[str, str, list[Tick]], None]


class MarketRuntime:
    def __init__(
        self,
        config: MarketConfig,
        master_secret: bytes,
        clock: SimClock,
        hub: Publisher,
        max_steps_per_advance: int = 200_000,
    ) -> None:
        if not config.instruments:
            raise ValueError("a market needs at least one instrument")
        symbols = [s.symbol for s in config.instruments]
        if len(set(symbols)) != len(symbols):
            raise ValueError("duplicate instrument symbols")
        self.config = config
        self.clock = clock
        self.hub = hub
        self._max_steps = max_steps_per_advance
        market_seed = derive_market_seed(master_secret, config.market_id)
        self.seed_commitment = seed_commitment(market_seed)
        self.specs = {s.symbol: s for s in config.instruments}
        seeds = {
            s.symbol: derive_instrument_seed(market_seed, s.symbol) for s in config.instruments
        }
        self._processes = {
            s.symbol: PriceProcess(s, seeds[s.symbol], config.genesis_ms)
            for s in config.instruments
        }
        # Simulated order book depth: keyed from each instrument's secret seed (see depth.py).
        self._depth_keys = {sym: derive_depth_key(seed) for sym, seed in seeds.items()}
        self._aggs = {
            s.symbol: CandleAggregator(ALL_TIMEFRAMES, config.history_limit)
            for s in config.instruments
        }
        # Simulated order flow (buy/sell volume per price level), kept per 1m minute for as
        # long as 1m candles are kept.
        self._books = {s.symbol: OrderFlowBook(config.history_limit) for s in config.instruments}
        # The spread at every whole simulated minute (in ticks), for "is the spread wider than
        # usual?" in Market Watch. Kept as long as 1m candles are.
        self._spreads: dict[str, deque[int]] = {
            s.symbol: deque(maxlen=config.history_limit) for s in config.instruments
        }
        self._sim_now = config.genesis_ms
        self._task: asyncio.Task[None] | None = None
        self._tick_listeners: list[TickListener] = []

    def add_tick_listener(self, fn: TickListener) -> None:
        """Call ``fn(market_id, symbol, ticks)`` with every batch of new live ticks, in order.

        The broker uses this to evaluate orders on every tick (not on coalesced updates, which
        could skip the price that should have triggered a stop). Pre-roll history is not passed
        on: those prices were generated before anyone could trade on them.
        """
        self._tick_listeners.append(fn)

    @property
    def instance(self) -> str:
        """Identity of this run of the market. Same id + genesis + seed = the same price series."""
        return f"{self.config.market_id}:{self.config.genesis_ms}:{self.seed_commitment[:12]}"

    # ----------------------------------------------------------------- reads
    @property
    def market_id(self) -> str:
        return self.config.market_id

    @property
    def sim_now_ms(self) -> int:
        """Simulated time up to which ticks have been generated and published."""
        return self._sim_now

    def depth(self, symbol: str, seq: int, bid: int, ask: int) -> Depth:
        """The simulated order book behind a quote that already happened."""
        return build_depth(self.specs[symbol], self._depth_keys[symbol], seq, bid, ask)

    def last_tick(self, symbol: str) -> Tick | None:
        return self._aggs[symbol].last_tick

    def spread_samples(self, symbol: str) -> list[int]:
        """Spreads (ticks) sampled at each whole simulated minute so far, oldest first."""
        return list(self._spreads[symbol])

    def closed_candles(
        self, symbol: str, tf: Timeframe, limit: int, before: int | None = None
    ) -> list[Candle]:
        return self._aggs[symbol].closed(tf, limit, before)

    def forming_candle(self, symbol: str, tf: Timeframe) -> Candle | None:
        return self._aggs[symbol].forming(tf)

    def footprints(
        self, symbol: str, tf: Timeframe, candles: list[Candle], row: int
    ) -> list[Footprint]:
        """Order flow of ``candles`` (of timeframe ``tf``); candles with none stored are skipped."""
        book = self._books[symbol]
        out = []
        for c in candles:
            fp = book.footprint(c.t, tf.ms, row)
            if fp is not None:
                out.append(fp)
        return out

    def footprint(self, symbol: str, tf: Timeframe, t: int, row: int) -> Footprint | None:
        return self._books[symbol].footprint(t, tf.ms, row)

    def auto_row(self, symbol: str, tf: Timeframe, target_rows: int) -> int:
        """Row size in ticks that gives about ``target_rows`` rows for a typical recent candle."""
        candles = self._aggs[symbol].closed(tf, 200)
        forming = self._aggs[symbol].forming(tf)
        if forming is not None:
            candles.append(forming)
        return auto_row((c.h - c.l for c in candles), target_rows)

    def public_info(self) -> dict[str, object]:
        return {
            "id": self.config.market_id,
            "name": self.config.name,
            "kind": self.config.kind,
            "status": "paused" if self.clock.paused else "running",
            "speed": self.clock.speed,
            "sim_now": self._sim_now,
            "seed_commitment": self.seed_commitment,
            "simulated": True,
        }

    def fork(self, symbol: str) -> PriceProcess:
        """A separate copy of one instrument's process at this moment, for server-side checks of a
        market nobody can trade yet. It knows the future: never send anything of it anywhere."""
        state = self._processes[symbol].snapshot()
        return PriceProcess(self.specs[symbol], bytes(32), self.config.genesis_ms, state)

    # ---------------------------------------------------------------- writes
    def advance(self, target_ms: int | None = None, publish: bool = True) -> int:
        """Generate and publish every tick up to ``target_ms`` (default: clock now).

        Returns the number of ticks generated. Each instrument is capped at
        ``max_steps_per_advance`` per call so one call cannot block the event
        loop for long; the remainder is generated on the next call.
        """
        target = self.clock.now_ms() if target_ms is None else target_ms
        total = 0
        reached = target
        hub = self.hub
        mid = self.config.market_id
        for symbol, proc in self._processes.items():
            ticks = proc.advance_to(target, self._max_steps)
            # Every tick with t <= target exists unless the step cap stopped us early.
            if proc.next_t <= target:
                reached = min(reached, proc.last_t)
            if not ticks:
                continue
            total += len(ticks)
            agg = self._aggs[symbol]
            book = self._books[symbol]
            spreads = self._spreads[symbol]
            for tick in ticks:
                book.ingest(tick)
                if tick.t % 60_000 == 0:
                    spreads.append(tick.ask - tick.bid)
                closed = agg.ingest(tick)
                if publish and closed:
                    for tf, c in closed:
                        hub.publish_final(
                            candle_topic(mid, symbol, tf), CandleUpdate(mid, symbol, tf, c, True)
                        )
            if publish:
                for tf in ALL_TIMEFRAMES:
                    forming = agg.forming(tf)
                    if forming is not None:
                        hub.publish_latest(
                            candle_topic(mid, symbol, tf),
                            CandleUpdate(mid, symbol, tf, forming, False),
                        )
                hub.publish_latest(quote_topic(mid, symbol), QuoteUpdate(mid, symbol, ticks[-1]))
                for listener in self._tick_listeners:
                    try:
                        listener(mid, symbol, ticks)
                    except Exception:  # a broker bug must not stop the market
                        log.exception("tick listener failed on %s %s", mid, symbol)
        if reached > self._sim_now:
            self._sim_now = reached
        return total

    def preroll(self) -> int:
        """Generate history from genesis to the clock's current time without publishing."""
        total = 0
        target = self.clock.now_ms()
        while True:
            n = self.advance(target, publish=False)
            total += n
            if n == 0:
                return total

    def set_speed(self, speed: float) -> None:
        self.clock.set_speed(speed)

    def pause(self) -> None:
        self.clock.pause()

    def resume(self) -> None:
        self.clock.resume()

    # ------------------------------------------------------------- lifecycle
    async def run(self, interval_s: float = 0.05) -> None:
        log.info("market %s running", self.market_id)
        while True:
            try:
                self.advance()
            except Exception:  # keep the market alive; surface in logs/metrics
                log.exception("market %s advance failed", self.market_id)
            await asyncio.sleep(interval_s)

    def start(self, interval_s: float = 0.05) -> asyncio.Task[None]:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self.run(interval_s), name=f"market:{self.market_id}")
        return self._task

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
