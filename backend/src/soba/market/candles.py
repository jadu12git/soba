"""Multi-timeframe candle aggregation from a single tick stream.

Every timeframe is folded from the same ticks in one pass, so a 1H candle is
always exactly the combination of its four 15m candles. Buckets are aligned to
UTC multiples of the timeframe length in simulated time. Candles use the mid
price.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass
from enum import Enum

from soba.market.engine import Tick


class Timeframe(Enum):
    M1 = ("1m", 60_000)
    M5 = ("5m", 300_000)
    M15 = ("15m", 900_000)
    M30 = ("30m", 1_800_000)
    H1 = ("1h", 3_600_000)
    H4 = ("4h", 14_400_000)
    D1 = ("1d", 86_400_000)

    def __init__(self, code: str, ms: int) -> None:
        self.code = code
        self.ms = ms

    @classmethod
    def parse(cls, code: str) -> Timeframe:
        for tf in cls:
            if tf.code == code.lower():
                return tf
        raise ValueError(f"unknown timeframe {code!r}")

    def bucket(self, t_ms: int) -> int:
        return t_ms - t_ms % self.ms


ALL_TIMEFRAMES: tuple[Timeframe, ...] = tuple(Timeframe)


@dataclass(slots=True)
class Candle:
    """OHLC in integer ticks. ``t`` is the bucket open time (simulated ms).

    ``v`` is the simulated traded volume and ``bv`` its buyer-initiated part (the sum
    of the ticks' ``buy_volume``), so ``v - bv`` was seller-initiated. ``bv`` was added
    later with a default, so code that builds candles without it keeps working.
    """

    t: int
    o: int
    h: int
    l: int  # noqa: E741 - conventional OHLC name
    c: int
    v: int
    n: int
    bv: int = 0

    def copy(self) -> Candle:
        return Candle(self.t, self.o, self.h, self.l, self.c, self.v, self.n, self.bv)


def fold(candles: Iterable[Candle], t: int) -> Candle:
    """Combine consecutive candles into one candle opening at ``t``."""
    it = iter(candles)
    first = next(it)
    out = Candle(t, first.o, first.h, first.l, first.c, first.v, first.n, first.bv)
    for c in it:
        if c.h > out.h:
            out.h = c.h
        if c.l < out.l:
            out.l = c.l
        out.c = c.c
        out.v += c.v
        out.n += c.n
        out.bv += c.bv
    return out


class CandleAggregator:
    """Maintains forming and closed candles for every timeframe of one instrument."""

    def __init__(
        self,
        timeframes: Iterable[Timeframe] = ALL_TIMEFRAMES,
        history_limit: int = 5000,
    ) -> None:
        self.timeframes = tuple(timeframes)
        if not self.timeframes:
            raise ValueError("at least one timeframe required")
        self._ms = tuple(tf.ms for tf in self.timeframes)
        self._forming: list[Candle | None] = [None] * len(self.timeframes)
        self._closed: list[deque[Candle]] = [deque(maxlen=history_limit) for _ in self.timeframes]
        self._index = {tf: i for i, tf in enumerate(self.timeframes)}
        self.last_tick: Tick | None = None

    def ingest(self, tick: Tick) -> list[tuple[Timeframe, Candle]]:
        """Fold one tick into every timeframe; return candles that closed because of it.

        Ticks must arrive in strictly increasing time order.
        """
        last = self.last_tick
        if last is not None and tick.t <= last.t:
            raise ValueError("ticks must be strictly increasing in time")
        self.last_tick = tick
        price, t, vol, bvol = tick.mid, tick.t, tick.volume, tick.buy_volume
        closed: list[tuple[Timeframe, Candle]] | None = None
        forming = self._forming
        for i, ms in enumerate(self._ms):
            bucket = t - t % ms
            c = forming[i]
            if c is None or c.t != bucket:
                if c is not None:
                    self._closed[i].append(c)
                    if closed is None:
                        closed = []
                    closed.append((self.timeframes[i], c.copy()))
                forming[i] = Candle(bucket, price, price, price, price, vol, 1, bvol)
            else:
                if price > c.h:
                    c.h = price
                elif price < c.l:
                    c.l = price
                c.c = price
                c.v += vol
                c.n += 1
                c.bv += bvol
        return closed if closed is not None else []

    def forming(self, tf: Timeframe) -> Candle | None:
        c = self._forming[self._index[tf]]
        return c.copy() if c is not None else None

    def closed(self, tf: Timeframe, limit: int = 500, before: int | None = None) -> list[Candle]:
        """Most recent closed candles, oldest first.

        With ``before``, only candles opening strictly before that time are returned.
        """
        if limit <= 0:
            return []
        dq = self._closed[self._index[tf]]
        out: list[Candle] = []
        for c in reversed(dq):
            if before is not None and c.t >= before:
                continue
            out.append(c.copy())
            if len(out) >= limit:
                break
        out.reverse()
        return out
