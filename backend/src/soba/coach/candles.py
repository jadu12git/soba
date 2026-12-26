"""Facts about candles, worked out by SOBA so the model doesn't have to (and can't get them wrong).

Everything here takes a ``cutoff`` in simulated time. A candle counts only when it was COMPLETE at
the cutoff; the one still open at the cutoff is rebuilt from complete one-minute candles and marked
incomplete. Nothing after the cutoff can get in, whatever the market did since.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from soba.market.candles import Candle, Timeframe, fold
from soba.market.instruments import InstrumentSpec
from soba.market.runtime import MarketRuntime

SWING = 2  # a swing needs this many lower highs (higher lows) on both sides
ATR = 14
MAX_BARS = 120


def closed(
    rt: MarketRuntime, symbol: str, tf: Timeframe, cutoff: int, limit: int, start: int = 0
) -> list[Candle]:
    got = rt.closed_candles(symbol, tf, limit + 1, cutoff)
    return [c for c in got if c.t + tf.ms <= cutoff and c.t >= start][-limit:]


def forming(rt: MarketRuntime, symbol: str, tf: Timeframe, cutoff: int) -> Candle | None:
    """The candle that was open at the cutoff, as far as complete one-minute candles show it."""
    t = tf.bucket(cutoff)
    if tf is Timeframe.M1 or t == cutoff:
        return None
    parts = closed(rt, symbol, Timeframe.M1, cutoff, tf.ms // 60_000, t)
    return fold(parts, t) if parts else None


def rows(cs: Sequence[Candle], spec: InstrumentSpec) -> list[list[Any]]:
    """Compact: [time, open, high, low, close, volume]."""
    f = spec.price_format.format
    return [[c.t, f(c.o), f(c.h), f(c.l), f(c.c), c.v] for c in cs]


def swings(cs: Sequence[Candle]) -> list[tuple[str, Candle, int]]:
    """Confirmed swing highs and lows, oldest first: (kind, candle, price in ticks)."""
    out: list[tuple[str, Candle, int]] = []
    for i in range(SWING, len(cs) - SWING):
        c, near = cs[i], [*cs[i - SWING : i], *cs[i + 1 : i + 1 + SWING]]
        if all(c.h > x.h for x in near):
            out.append(("high", c, c.h))
        if all(c.l < x.l for x in near):
            out.append(("low", c, c.l))
    return out


def atr(cs: Sequence[Candle], n: int = ATR) -> Decimal | None:
    """Average true range of the last ``n`` candles (simple mean), in ticks."""
    if len(cs) <= n:
        return None
    tr = [
        max(c.h - c.l, abs(c.h - p.c), abs(c.l - p.c))
        for p, c in zip(cs[-n - 1 : -1], cs[-n:], strict=True)
    ]
    return Decimal(sum(tr)) / n


def sma(cs: Sequence[Candle], n: int) -> Decimal | None:
    return Decimal(sum(c.c for c in cs[-n:])) / n if len(cs) >= n else None


def structure(sw: Sequence[tuple[str, Candle, int]]) -> dict[str, Any]:
    """Compares the last two swing highs and lows. A description of the past, not a forecast."""
    hi = [p for k, _, p in sw if k == "high"][-2:]
    lo = [p for k, _, p in sw if k == "low"][-2:]
    if len(hi) < 2 or len(lo) < 2:
        return {"label": "not enough swings", "rule": "Needs two swing highs and two swing lows."}
    h = "higher high" if hi[1] > hi[0] else "lower high" if hi[1] < hi[0] else "equal high"
    w = "higher low" if lo[1] > lo[0] else "lower low" if lo[1] < lo[0] else "equal low"
    label = {
        ("higher high", "higher low"): "rising swings",
        ("lower high", "lower low"): "falling swings",
    }.get((h, w), "mixed swings")
    return {
        "label": label, "last_high": h, "last_low": w,
        "rule": f"A swing high is a candle whose high is above the {SWING} candles on each side.",
    }  # fmt: skip


def facts(cs: Sequence[Candle], spec: InstrumentSpec) -> dict[str, Any]:
    """The numbers an explanation may use, for complete candles only."""
    if not cs:
        return {"candles": 0}
    pf = spec.price_format

    def price(ticks: Decimal | int | None) -> str | None:
        return None if ticks is None else pf.format(round(ticks))

    hi, lo, first, last = max(cs, key=lambda c: c.h), min(cs, key=lambda c: c.l), cs[0], cs[-1]
    sw = swings(cs)
    now, before = atr(cs), atr(cs[:-ATR])
    chg = Decimal(last.c - first.o)
    return {
        "candles": len(cs),
        "from": first.t,
        "to": last.t,
        "first_open": price(first.o),
        "last_close": price(last.c),
        "change": pf.format(int(chg)),
        "change_pct": str((chg / first.o * 100).quantize(Decimal("0.01"))) if first.o else None,
        "highest": {"price": price(hi.h), "t": hi.t},
        "lowest": {"price": price(lo.l), "t": lo.t},
        "atr14": price(now),
        "atr14_before": price(before),
        "volatility_vs_before": None
        if not now or not before
        else str((now / before).quantize(Decimal("0.01"))),
        "sma20": price(sma(cs, 20)),
        "sma50": price(sma(cs, 50)),
        "swings": [{"kind": k, "t": c.t, "price": price(p)} for k, c, p in sw[-8:]],
        "structure": structure(sw),
        "note": "Averages and ranges are calculated by SOBA from these candles.",
    }


def view(
    rt: MarketRuntime, symbol: str, tf: Timeframe, cutoff: int, bars: int, start: int = 0
) -> dict[str, Any]:
    spec = rt.specs[symbol]
    cs = closed(rt, symbol, tf, cutoff, min(bars, MAX_BARS), start)
    open_ = forming(rt, symbol, tf, cutoff)
    return {
        "timeframe": tf.code,
        "columns": ["t (simulated ms, UTC)", "open", "high", "low", "close", "volume"],
        "candles": rows(cs, spec),
        "facts": facts(cs, spec),
        "incomplete": None
        if open_ is None
        else {
            "candle": rows([open_], spec)[0],
            "note": "Still open then. It can change.",
        },
    }
