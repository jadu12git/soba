"""Market summaries for Market Watch: price change, period range, volatility, conditions.

Everything here is computed from data that has already happened: closed and forming candles,
the latest quote and spreads sampled at past minutes. Nothing reads the generator's hidden
state (regimes, seeds, upcoming shocks), so a summary can't tell anyone what comes next.

Reference price
    Every number uses the MID price (halfway between bid and ask), the same price the candles
    are built from. "Last" in Market Watch is the latest simulated mid. Buys fill at the ask
    and sells at the bid, so those are shown separately.

Reference periods (all in SIMULATED time, never the viewer's clock, and never real exchange
sessions, so a faster simulation doesn't change what they mean):

    24h  rolling 24 simulated hours (the default)
    day  since the start of the current simulated UTC day (reference = previous day's close)
    1h   rolling simulated hour

    Reference price = close of the last 1-minute candle that ended at or before the start of
    the period. If the market's history doesn't reach back that far, the reference is
    ``None`` and so are the changes: never a made-up 0.

    change     = last - reference
    change_pct = (last - reference) / reference x 100

Volatility (always over the last 24 simulated hours, whatever the period)
    Standard deviation of 1-minute log returns of the close, annualised over a 24/7 simulated
    year: sd x sqrt(365 x 1440). The same definition as the Historical Volatility indicator.
    Needs at least 60 returns, otherwise ``None``.

Conditions (Learning Assist; documented thresholds, see ``conditions``)
    Volatility now vs usual, directional efficiency, ATR as % of price, spread now vs usual.
    They describe what has happened. They are not predictions or trade signals.
"""

from __future__ import annotations

import itertools
import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from soba.core.prices import PriceFormat
from soba.market.candles import Candle, Timeframe
from soba.market.engine import Tick
from soba.market.instruments import InstrumentSpec

MINUTE = 60_000
HOUR = 3_600_000
DAY = 86_400_000
PERIODS: dict[str, int | None] = {"24h": DAY, "1h": HOUR, "day": None}
DEFAULT_PERIOD = "24h"
YEAR_MINUTES = 365 * 1440

# Conditions: windows and thresholds (documented in docs/market-watch/METHOD.md).
COND_NOW_MINUTES = 240  # "volatility now" = last 4 simulated hours of 1m returns
COND_BASE_MIN_HOURS = 24  # usual volatility needs at least 24 hourly measurements
VOL_LOWER, VOL_ELEVATED = 0.8, 1.25
ER_BARS = 48  # directional efficiency over the last 48 x 5m = 4 hours
ER_DIRECTIONAL, ER_RANGE = 0.30, 0.15
ATR_BARS = 14  # ATR(14) on 5m candles, Wilder smoothing
SPREAD_MIN_SAMPLES = 30
SPREAD_WIDE, SPREAD_TIGHT = 1.5, 0.75


class MarketSource(Protocol):
    """What a summary reads from a running market (MarketRuntime has all of it)."""

    @property
    def sim_now_ms(self) -> int: ...

    def last_tick(self, symbol: str) -> Tick | None: ...

    def closed_candles(
        self, symbol: str, tf: Timeframe, limit: int, before: int | None = None
    ) -> list[Candle]: ...

    def forming_candle(self, symbol: str, tf: Timeframe) -> Candle | None: ...

    def spread_samples(self, symbol: str) -> list[int]: ...


# ------------------------------------------------------------------------------- pure math
def reference_close(candles: Sequence[Candle], start_ms: int) -> tuple[int, int] | None:
    """(close, time it was reached) of the last 1m candle that ended at or before ``start_ms``.

    ``candles`` are closed 1m candles, oldest first. ``None`` if history doesn't reach back.
    """
    for c in reversed(candles):
        end = c.t + MINUTE
        if end <= start_ms:
            return c.c, end
    return None


def period_start(period: str, now_ms: int) -> int:
    length = PERIODS[period]
    if length is None:  # the current simulated UTC day
        return now_ms - now_ms % DAY
    return now_ms - length


def change(last: float, ref: float | None) -> tuple[float | None, float | None]:
    """(absolute, percent) change from ``ref`` to ``last``; ``(None, None)`` without a reference."""
    if ref is None or ref <= 0:
        return None, None
    return last - ref, (last - ref) / ref * 100.0


def realised_vol(closes: Sequence[float], per_year: float = YEAR_MINUTES) -> float | None:
    """Annualised standard deviation of log returns (sample sd, n-1). ``None`` under 60 returns."""
    if len(closes) < 61 or min(closes) <= 0:
        return None
    rets = [math.log(b / a) for a, b in itertools.pairwise(closes)]
    n = len(rets)
    mean = sum(rets) / n
    var = sum((r - mean) ** 2 for r in rets) / (n - 1)
    return math.sqrt(var) * math.sqrt(per_year)


def efficiency_ratio(closes: Sequence[float]) -> float | None:
    """|net move| / sum of |bar-to-bar moves| (Kaufman). 1 = straight line, 0 = no progress."""
    if len(closes) < 2:
        return None
    path = sum(abs(b - a) for a, b in itertools.pairwise(closes))
    if path == 0:
        return 0.0
    return abs(closes[-1] - closes[0]) / path


def wilder_atr(candles: Sequence[Candle], n: int = ATR_BARS) -> float | None:
    """Average true range with Wilder smoothing (in ticks). Needs n + 1 candles."""
    if len(candles) < n + 1:
        return None
    trs = []
    for prev, c in itertools.pairwise(candles):
        trs.append(max(c.h - c.l, abs(c.h - prev.c), abs(c.l - prev.c)))
    atr = sum(trs[:n]) / n
    for tr in trs[n:]:
        atr = (atr * (n - 1) + tr) / n
    return atr


def median(xs: Sequence[float]) -> float:
    s = sorted(xs)
    m = len(s) // 2
    return float(s[m]) if len(s) % 2 else (s[m - 1] + s[m]) / 2


# ------------------------------------------------------------------------------- summaries
@dataclass(frozen=True, slots=True)
class Summary:
    symbol: str
    t: int
    seq: int
    bid: int
    ask: int
    last: int  # mid
    period: str
    ref: int | None
    ref_t: int | None
    open: int | None
    high: int | None
    low: int | None
    volume: int
    volatility: float | None
    spark: tuple[int, ...]
    spark_step_ms: int

    def to_json(self, fmt: PriceFormat) -> dict[str, object]:
        f = fmt.format
        absolute, pct = change(float(self.last), None if self.ref is None else float(self.ref))
        return {
            "symbol": self.symbol,
            "t": self.t,
            "seq": self.seq,
            "bid": f(self.bid),
            "ask": f(self.ask),
            "mid": f(self.last),
            "last": f(self.last),
            "spread": f(self.ask - self.bid),
            "period": self.period,
            "ref_price": None if self.ref is None else f(self.ref),
            "ref_t": self.ref_t,
            "change": None if absolute is None else f(round(absolute)),
            "change_pct": None if pct is None else round(pct, 4),
            "open": None if self.open is None else f(self.open),
            "high": None if self.high is None else f(self.high),
            "low": None if self.low is None else f(self.low),
            "volume": self.volume,
            "volatility": None if self.volatility is None else round(self.volatility, 6),
            "spark": [f(p) for p in self.spark],
            "spark_step_ms": self.spark_step_ms,
        }


def summarize(src: MarketSource, symbol: str, period: str = DEFAULT_PERIOD) -> Summary | None:
    """Summary of ``symbol`` at the market's current simulated time (``None`` before any tick)."""
    if period not in PERIODS:
        raise ValueError(f"unknown period {period!r}")
    tick = src.last_tick(symbol)
    if tick is None:
        return None
    now = tick.t
    # 1m candles covering the last 24h + one more minute for the 24h reference.
    m1 = src.closed_candles(symbol, Timeframe.M1, 1442)
    forming = src.forming_candle(symbol, Timeframe.M1)
    start = period_start(period, now)
    ref = reference_close(m1, start)
    # The period's candles start right after the reference candle, so nothing is left out.
    first = start if ref is None else ref[1]
    window = [c for c in m1 if c.t >= first]
    if forming is not None and forming.t >= first:
        window.append(forming)
    o: int | None = None
    h: int | None = None
    lo: int | None = None
    vol_sum = 0
    # Only a window that covers the whole period gets a range (no partial "24h high").
    if window and ref is not None:
        o, h, lo = window[0].o, max(c.h for c in window), min(c.l for c in window)
        vol_sum = sum(c.v for c in window)
    day_closes = [float(c.c) for c in m1 if c.t >= now - DAY]
    volatility = realised_vol([*day_closes, float(tick.mid)])
    # Sparkline: the last 24 simulated hours as 30-minute closes, then the latest mid.
    spark_tf = Timeframe.M30
    spark = [c.c for c in src.closed_candles(symbol, spark_tf, 48) if c.t >= now - DAY]
    spark.append(tick.mid)
    return Summary(
        symbol=symbol,
        t=tick.t,
        seq=tick.seq,
        bid=tick.bid,
        ask=tick.ask,
        last=tick.mid,
        period=period,
        ref=None if ref is None else ref[0],
        ref_t=None if ref is None else ref[1],
        open=o,
        high=h,
        low=lo,
        volume=vol_sum,
        volatility=volatility,
        spark=tuple(spark),
        spark_step_ms=spark_tf.ms,
    )


# ------------------------------------------------------------------------------- conditions
def _label(value: float | None, rules: Sequence[tuple[float, str]], above: str) -> str:
    if value is None:
        return "insufficient_data"
    for limit, name in rules:
        if value < limit:
            return name
    return above


def conditions(src: MarketSource, symbol: str, spec: InstrumentSpec) -> dict[str, object]:
    """Measured market conditions (Learning Assist). Descriptions of the past, not signals.

    volatility  realised vol of the last 4h of 1m returns vs the median hourly realised vol over
                all stored history (at least 24 hours). ratio < 0.8 lower, > 1.25 elevated,
                otherwise moderate.
    direction   efficiency ratio of the last 48 closed 5m candles (4h). >= 0.30 directional
                (up or down by the sign of the net move), <= 0.15 range-like, otherwise mixed.
    atr         ATR(14) of 5m candles, Wilder smoothing, as % of the latest mid.
    spread      current spread vs the median of spreads sampled every simulated minute
                (needs 30 samples). > 1.5x wider than usual, < 0.75x tighter, otherwise typical.
    """
    tick = src.last_tick(symbol)
    m1 = src.closed_candles(symbol, Timeframe.M1, 5000)
    m5 = src.closed_candles(symbol, Timeframe.M5, ER_BARS + 1)
    fmt = spec.price_format
    out: dict[str, object] = {
        "symbol": symbol,
        "t": None if tick is None else tick.t,
        "measured_not_predicted": True,
    }

    # Volatility now vs usual.
    closes = [float(c.c) for c in m1]
    now_vol = realised_vol(closes[-(COND_NOW_MINUTES + 1) :]) if len(closes) > 60 else None
    hourly = []
    for i in range(0, len(closes) - 60, 60):
        v = realised_vol(closes[i : i + 61])
        if v is not None:
            hourly.append(v)
    usual = median(hourly) if len(hourly) >= COND_BASE_MIN_HOURS else None
    ratio = now_vol / usual if now_vol is not None and usual else None
    out["volatility"] = {
        "label": _label(ratio, [(VOL_LOWER, "lower"), (VOL_ELEVATED, "moderate")], "elevated"),
        "now": None if now_vol is None else round(now_vol, 6),
        "usual": None if usual is None else round(usual, 6),
        "ratio": None if ratio is None else round(ratio, 3),
        "window": "last 4 simulated hours vs median hourly volatility of stored history",
    }

    # Direction.
    er_closes = [float(c.c) for c in m5[-ER_BARS:]]
    er = efficiency_ratio(er_closes) if len(er_closes) >= ER_BARS else None
    if er is None:
        direction = "insufficient_data"
    elif er >= ER_DIRECTIONAL:
        direction = "upward" if er_closes[-1] > er_closes[0] else "downward"
    elif er <= ER_RANGE:
        direction = "range"
    else:
        direction = "mixed"
    out["direction"] = {
        "label": direction,
        "efficiency": None if er is None else round(er, 3),
        "net_change": None if er is None else fmt.format(round(er_closes[-1] - er_closes[0])),
        "window": "last 48 closed 5-minute candles (4 simulated hours)",
    }

    # ATR as % of price.
    atr = wilder_atr(src.closed_candles(symbol, Timeframe.M5, 200))
    out["atr"] = {
        "value": None if atr is None else fmt.format(round(atr)),
        "pct": None if atr is None or tick is None else round(atr / tick.mid * 100, 4),
        "window": "ATR(14) on 5-minute candles",
    }

    # Spread now vs usual.
    samples = src.spread_samples(symbol)
    usual_spread = median(samples) if len(samples) >= SPREAD_MIN_SAMPLES else None
    spread_ratio = (
        (tick.ask - tick.bid) / usual_spread if tick is not None and usual_spread else None
    )
    out["spread"] = {
        "label": _label(
            spread_ratio, [(SPREAD_TIGHT, "tighter"), (SPREAD_WIDE, "typical")], "wider"
        ),
        "now": None if tick is None else fmt.format(tick.ask - tick.bid),
        "usual": None if usual_spread is None else fmt.format(round(usual_spread)),
        "ratio": None if spread_ratio is None else round(spread_ratio, 3),
        "window": "median of the spread sampled every simulated minute",
    }
    return out
