"""Plan conditions a computer can check honestly: closed candles only, no hidden information.

``side`` answers "which direction does the plan allow right now?" from candles that had already
closed at that moment, the same candles the learner sees. It never looks at the forming candle,
the engine's hidden regime or anything later.
"""

from __future__ import annotations

from collections.abc import Callable

from soba.challenges.schema import Condition
from soba.market.candles import Candle, Timeframe

# candles(symbol, timeframe, limit, before) -> closed candles opening before ``before``
CandleSource = Callable[[str, Timeframe, int, int], list[Candle]]


def needed(c: Condition) -> int:
    return c.slow if c.kind == "trend_ma" else c.lookback + 1


def side(c: Condition, candles: CandleSource, symbol: str, t: int) -> str | None:
    """ "buy", "sell", "none" (no valid entry), or None when there isn't enough history."""
    tf = Timeframe.parse(c.timeframe)
    n = needed(c)
    bars = candles(symbol, tf, n, t - tf.ms + 1)  # closed at or before t
    if len(bars) < n:
        return None
    last = bars[-1]
    if c.kind == "trend_ma":
        # Sums instead of averages keep this exact (integers, no floats).
        fast = sum(b.c for b in bars[-c.fast :]) * c.slow
        slow = sum(b.c for b in bars[-c.slow :]) * c.fast
        close = last.c * c.fast * c.slow
        if fast > slow and close > fast:
            return "buy"
        if fast < slow and close < fast:
            return "sell"
        return "none"
    if c.kind == "range_edge":
        window = bars[-c.lookback :]
        hi, lo = max(b.h for b in window), min(b.l for b in window)
        width = hi - lo
        if width <= 0:
            return "none"
        pos = (last.c - lo) * 100
        if pos <= width * c.edge_pct:
            return "buy"
        if pos >= width * (100 - c.edge_pct):
            return "sell"
        return "none"
    before = bars[:-1]
    if last.c > max(b.h for b in before):
        return "buy"
    if last.c < min(b.l for b in before):
        return "sell"
    return "none"
