"""Simulated order flow: how much was bought and sold at each price level.

Every tick from the engine carries ``volume`` and ``buy_volume`` (the simulated
buyer-initiated part). This module files that volume under the tick's mid
price, one small table per simulated minute::

    minute bucket -> {price in ticks: [buy volume, sell volume, ticks seen]}

"ticks seen" counts engine steps (1 s of simulated time each) spent at that
price, which is what a Time Price Opportunity chart needs.

Any timeframe's footprint is the sum of its minutes, the same way a 1H candle
is the combination of its 1m candles, so footprints always agree with the
candles. Only minutes that have already happened are stored, so nothing here
can reveal a future price.

Older minutes are dropped after ``history_minutes``; candles older than that
simply have no order flow (they are reported as missing, never filled in).
"""

from __future__ import annotations

from array import array
from collections import OrderedDict, deque
from collections.abc import Iterable
from dataclasses import dataclass

from soba.market.engine import Tick

MINUTE_MS = 60_000

# One price level: [buy volume, sell volume, ticks seen]
Level = list[int]
Levels = dict[int, Level]


class Packed:
    """A finished minute's table, stored as four compact number arrays (saves memory:
    a few hundred thousand price levels are kept per market)."""

    __slots__ = ("buy", "n", "price", "sell")

    def __init__(self, levels: Levels) -> None:
        keys = sorted(levels)
        self.price = array("q", keys)
        self.buy = array("q", (levels[k][0] for k in keys))
        self.sell = array("q", (levels[k][1] for k in keys))
        self.n = array("q", (levels[k][2] for k in keys))

    def items(self) -> Iterable[tuple[int, tuple[int, int, int]]]:
        return zip(self.price, zip(self.buy, self.sell, self.n, strict=True), strict=True)

    def __len__(self) -> int:
        return len(self.price)


Table = Levels | Packed


@dataclass(frozen=True, slots=True)
class Footprint:
    """Order flow of one candle. ``rows`` are (price, buy, sell, ticks), lowest price first.

    ``price`` is the bottom of the row in ticks; a row covers ``row`` ticks.
    ``complete`` is False when part of the candle is older than the stored history.
    """

    t: int
    row: int
    rows: tuple[tuple[int, int, int, int], ...]
    complete: bool

    @property
    def buy(self) -> int:
        return sum(r[1] for r in self.rows)

    @property
    def sell(self) -> int:
        return sum(r[2] for r in self.rows)

    @property
    def delta(self) -> int:
        return self.buy - self.sell


def merge(tables: Iterable[Table]) -> Levels:
    out: Levels = {}
    for table in tables:
        for price, (b, s, n) in table.items():
            cur = out.get(price)
            if cur is None:
                out[price] = [b, s, n]
            else:
                cur[0] += b
                cur[1] += s
                cur[2] += n
    return out


def bin_levels(levels: Levels, row: int) -> tuple[tuple[int, int, int, int], ...]:
    """Group price levels into rows of ``row`` ticks. Rows start at multiples of ``row``."""
    if row < 1:
        raise ValueError("row size must be at least 1 tick")
    rows: dict[int, Level] = {}
    for price, (b, s, n) in levels.items():
        key = price - price % row
        cur = rows.get(key)
        if cur is None:
            rows[key] = [b, s, n]
        else:
            cur[0] += b
            cur[1] += s
            cur[2] += n
    return tuple((p, v[0], v[1], v[2]) for p, v in sorted(rows.items()))


class OrderFlowBook:
    """Per-minute volume-at-price tables for one instrument."""

    def __init__(self, history_minutes: int = 5000, cache_size: int = 4096) -> None:
        if history_minutes < 1:
            raise ValueError("history_minutes must be at least 1")
        self._minutes: deque[tuple[int, Table]] = deque(maxlen=history_minutes)
        self._last_t: int | None = None
        self._dropped = False  # True once old minutes have been forgotten
        # Closed candles never change, so their merged tables are cached.
        self._cache: OrderedDict[tuple[int, int], Levels] = OrderedDict()
        self._cache_size = cache_size

    @property
    def first_minute(self) -> int | None:
        return self._minutes[0][0] if self._minutes else None

    def ingest(self, tick: Tick) -> None:
        """Add one tick. Ticks must arrive in strictly increasing time order."""
        if self._last_t is not None and tick.t <= self._last_t:
            raise ValueError("ticks must be strictly increasing in time")
        self._last_t = tick.t
        minute = tick.t - tick.t % MINUTE_MS
        mins = self._minutes
        if not mins or mins[-1][0] != minute:
            if mins:
                done_t, done = mins[-1]
                if isinstance(done, dict):
                    mins[-1] = (done_t, Packed(done))
            if len(mins) == mins.maxlen:
                self._dropped = True
            mins.append((minute, {}))
        table = mins[-1][1]
        assert isinstance(table, dict)
        cur = table.get(tick.mid)
        if cur is None:
            table[tick.mid] = [tick.buy_volume, tick.volume - tick.buy_volume, 1]
        else:
            cur[0] += tick.buy_volume
            cur[1] += tick.volume - tick.buy_volume
            cur[2] += 1

    def levels(self, start: int, end: int) -> Levels:
        """Merged table for simulated time ``start <= t < end`` (only what has happened)."""
        mins = self._minutes
        if not mins or end <= start:
            return {}
        now_minute = mins[-1][0]
        closed = end <= now_minute  # every minute in range is finished
        key = (start, end)
        if closed:
            hit = self._cache.get(key)
            if hit is not None:
                self._cache.move_to_end(key)
                return hit
        out = merge(table for t, table in self._range(start, end))
        if closed:
            self._cache[key] = out
            if len(self._cache) > self._cache_size:
                self._cache.popitem(last=False)
        return out

    def footprint(self, start: int, length_ms: int, row: int) -> Footprint | None:
        """Footprint of the candle opening at ``start``. None if no order flow is stored for it."""
        levels = self.levels(start, start + length_ms)
        if not levels:
            return None
        first = self.first_minute
        complete = not self._dropped or (first is not None and first <= start)
        return Footprint(start, row, bin_levels(levels, row), complete)

    def _range(self, start: int, end: int) -> Iterable[tuple[int, Table]]:
        mins = self._minutes
        # Binary search for the first minute >= start (minutes are sorted).
        lo, hi = 0, len(mins)
        first = start - start % MINUTE_MS
        while lo < hi:
            mid = (lo + hi) // 2
            if mins[mid][0] < first:
                lo = mid + 1
            else:
                hi = mid
        for i in range(lo, len(mins)):
            t, table = mins[i]
            if t >= end:
                break
            yield t, table


def auto_row(ranges: Iterable[int], target_rows: int) -> int:
    """A row size (ticks) giving about ``target_rows`` rows for a typical candle.

    ``ranges`` are candle high - low in ticks; the median is used so one spike
    doesn't decide the size.
    """
    rs = sorted(r for r in ranges if r > 0)
    if not rs or target_rows < 1:
        return 1
    median = rs[len(rs) // 2]
    return max(1, round(median / target_rows))
