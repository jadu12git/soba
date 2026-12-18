"""Pure statistical and financial calculations. No I/O, no clocks, no randomness except the
explicitly seeded resampler, so each function can be checked by hand in a test.

Conventions (published in docs/analytics/METHOD.md and in ``definitions.py``):

* Money is ``Decimal`` and rounded to the cent only for display. Ratios are ``Decimal`` too, so
  a reconciliation is exact (sum of trades == ledger) rather than "close".
* **Outcome classes** use the broker's cent precision: net > 0.00 is a win, net < 0.00 a loss,
  exactly 0.00 a break-even. Break-evens count in the denominator of win, loss and break-even
  rates (the three add up to 100%) and are left out of average win / average loss.
* **Streaks** follow the close order (simulated close time, then creation order). A break-even
  ends both a winning and a losing streak.
* A value that can't be computed honestly is ``None`` with a reason, never 0.
"""

from __future__ import annotations

import math
import random
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

ZERO = Decimal(0)
CENT = Decimal("0.01")
HUNDRED = Decimal(100)
Z95 = 1.959963984540054  # two-sided 95% normal quantile
MIN_TRADES = 20  # below this, statistics come with a small-sample warning
MIN_RETURNS = 20  # minimum return observations for Sharpe / Sortino / volatility


def q2(x: Decimal) -> Decimal:
    """Round to 2 places, never showing -0.00."""
    return x.quantize(CENT) + ZERO


def pct(part: Decimal | int, whole: Decimal | int, places: str = "0.1") -> Decimal | None:
    if not whole:
        return None
    return (Decimal(part) / Decimal(whole) * HUNDRED).quantize(Decimal(places)) + ZERO


def outcome_of(net: Decimal) -> str:
    return "win" if net > 0 else "loss" if net < 0 else "breakeven"


# ---------------------------------------------------------------------------- basic statistics
def median(xs: Sequence[Decimal]) -> Decimal | None:
    if not xs:
        return None
    s = sorted(xs)
    n = len(s)
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2


def percentile(xs: Sequence[Decimal], p: float) -> Decimal | None:
    """Linear interpolation between closest ranks (the common "type 7" definition):
    rank = p/100 x (n - 1), 0-based."""
    if not xs:
        return None
    if not 0 <= p <= 100:
        raise ValueError("p must be between 0 and 100")
    s = sorted(xs)
    if len(s) == 1:
        return s[0]
    rank = Decimal(str(p)) / HUNDRED * (len(s) - 1)
    lo = int(rank)
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (rank - lo)


def mean(xs: Sequence[Decimal]) -> Decimal | None:
    return None if not xs else sum(xs, ZERO) / len(xs)


def stdev(xs: Sequence[float]) -> float | None:
    """Sample standard deviation (n - 1)."""
    if len(xs) < 2:
        return None
    m = sum(xs) / len(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def wilson(k: int, n: int, z: float = Z95) -> tuple[float, float] | None:
    """Wilson score interval for a proportion k/n, as percentages. Better than the normal
    approximation for small n and for rates near 0% or 100%."""
    if n <= 0:
        return None
    p = k / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return (round(max(0.0, centre - half) * 100, 1), round(min(1.0, centre + half) * 100, 1))


def mean_interval(xs: Sequence[Decimal], z: float = Z95) -> tuple[Decimal, Decimal] | None:
    """Approximate 95% interval for the mean: mean +- z x sd / sqrt(n). Needs n >= 10. It
    assumes independent trades, which consecutive trades may not be."""
    if len(xs) < 10:
        return None
    sd = stdev([float(x) for x in xs])
    if sd is None:
        return None
    m = sum(xs, ZERO) / len(xs)
    half = Decimal(str(z * sd / math.sqrt(len(xs))))
    return (q2(m - half), q2(m + half))


# --------------------------------------------------------------------------- trade statistics
@dataclass
class TradeStats:
    """Statistics of a list of net trade outcomes (one per completed trade), in close order."""

    n: int = 0
    wins: int = 0
    losses: int = 0
    breakeven: int = 0
    net: Decimal = ZERO
    gross_profit: Decimal = ZERO  # sum of positive net outcomes
    gross_loss: Decimal = ZERO  # sum of |negative net outcomes| (a positive number)
    largest_win: Decimal | None = None
    largest_loss: Decimal | None = None  # most negative
    median: Decimal | None = None
    longest_win_streak: int = 0
    longest_loss_streak: int = 0
    current_streak: tuple[str, int] | None = None
    outcomes: list[Decimal] = field(default_factory=list)

    @property
    def win_rate(self) -> Decimal | None:
        return pct(self.wins, self.n)

    @property
    def loss_rate(self) -> Decimal | None:
        return pct(self.losses, self.n)

    @property
    def breakeven_rate(self) -> Decimal | None:
        return pct(self.breakeven, self.n)

    @property
    def avg_win(self) -> Decimal | None:
        return None if not self.wins else self.gross_profit / self.wins

    @property
    def avg_loss(self) -> Decimal | None:
        """Average losing trade as a positive amount."""
        return None if not self.losses else self.gross_loss / self.losses

    @property
    def payoff(self) -> Decimal | None:
        aw, al = self.avg_win, self.avg_loss
        return None if aw is None or not al else aw / al

    @property
    def profit_factor(self) -> Decimal | None:
        """Gross profit / gross loss. None (not "infinite") with no losing trade."""
        return None if not self.gross_loss else self.gross_profit / self.gross_loss

    @property
    def expectancy(self) -> Decimal | None:
        return None if not self.n else self.net / self.n

    def expectancy_check(self) -> Decimal | None:
        """P(win) x avg win - P(loss) x avg loss. Equal to ``expectancy`` because break-evens
        add 0 to the sum and count in n (tested)."""
        if not self.n:
            return None
        w = Decimal(self.wins) / self.n * (self.avg_win or ZERO)
        lo = Decimal(self.losses) / self.n * (self.avg_loss or ZERO)
        return w - lo


def trade_stats(outcomes: Sequence[Decimal]) -> TradeStats:
    """``outcomes``: net results (after costs) in chronological close order."""
    s = TradeStats(outcomes=list(outcomes))
    run_kind, run = "", 0
    for x in outcomes:
        s.n += 1
        s.net += x
        k = outcome_of(x)
        if k == "win":
            s.wins += 1
            s.gross_profit += x
            s.largest_win = x if s.largest_win is None else max(s.largest_win, x)
        elif k == "loss":
            s.losses += 1
            s.gross_loss += -x
            s.largest_loss = x if s.largest_loss is None else min(s.largest_loss, x)
        else:
            s.breakeven += 1
        if k == run_kind and k != "breakeven":
            run += 1
        else:
            run_kind, run = k, (0 if k == "breakeven" else 1)
        if k == "win":
            s.longest_win_streak = max(s.longest_win_streak, run)
        elif k == "loss":
            s.longest_loss_streak = max(s.longest_loss_streak, run)
    s.median = median(list(outcomes))
    if outcomes:
        s.current_streak = (run_kind, run)
    return s


# ---------------------------------------------------------------------------------- R-multiple
R_BUCKETS: tuple[tuple[str, Decimal | None, Decimal | None], ...] = (
    # (label, lower bound inclusive, upper bound exclusive); None = unbounded
    ("below -2R", None, Decimal(-2)),
    ("-2R to -1R", Decimal(-2), Decimal(-1)),
    ("-1R to 0R", Decimal(-1), ZERO),
    ("0R to 1R", ZERO, Decimal(1)),
    ("1R to 2R", Decimal(1), Decimal(2)),
    ("2R and above", Decimal(2), None),
)


def r_bucket(r: Decimal) -> int:
    """Index in R_BUCKETS. Lower bounds are inclusive, upper bounds exclusive, so exactly -1R
    falls in "-1R to 0R" and exactly 0R in "0R to 1R"."""
    for i, (_label, lo, hi) in enumerate(R_BUCKETS):
        if (lo is None or r >= lo) and (hi is None or r < hi):
            return i
    raise AssertionError("buckets cover every number")


def histogram(values: Sequence[Decimal], bins: int = 12) -> list[dict[str, Any]]:
    """Equal-width bins over [min, max]; the last bin includes the maximum."""
    if not values:
        return []
    lo, hi = min(values), max(values)
    if lo == hi:
        return [{"from": lo, "to": hi, "count": len(values)}]
    width = (hi - lo) / bins
    counts = [0] * bins
    for v in values:
        i = min(bins - 1, int((v - lo) / width))
        counts[i] += 1
    return [
        {"from": lo + width * i, "to": lo + width * (i + 1), "count": c}
        for i, c in enumerate(counts)
    ]


# ------------------------------------------------------------------------- equity & drawdown
@dataclass
class Point:
    t: int  # ms (wall or simulated, never mixed in one series)
    value: Decimal  # equity or balance after the cash flow at this point
    flow: Decimal = ZERO  # external cash flow booked at this point (deposit +, withdrawal -)
    boundary: bool = (
        False  # first point of a new practice period (a reset): its value is fresh capital
    )


def return_index(points: Sequence[Point]) -> list[Decimal]:
    """Cash-flow-adjusted (time-weighted) growth index starting at 1.

    Between two points the sub-period return is (V_i - flow_i) / V_(i-1) - 1: a deposit raises
    the value without being a gain. A period boundary (account reset) starts a new sub-series
    at the same index level, so a reset never erases an earlier drawdown and fresh virtual
    capital is never counted as profit. A non-positive previous value can't produce a return:
    the index is carried forward unchanged.
    """
    out: list[Decimal] = []
    idx = Decimal(1)
    prev: Decimal | None = None
    for p in points:
        if prev is not None and not p.boundary and prev > 0:
            idx = idx * (p.value - p.flow) / prev
        out.append(idx)
        prev = p.value
    return out


@dataclass
class DrawdownPeriod:
    start: int  # time of the peak it fell from
    trough: int
    end: int | None  # recovery time (back to the peak), None = not recovered yet
    peak: Decimal
    low: Decimal
    depth: Decimal  # monetary (peak - low) in the series' unit
    depth_pct: Decimal | None

    def to_json(self) -> dict[str, Any]:
        return {
            "start": self.start,
            "trough": self.trough,
            "end": self.end,
            "recovered": self.end is not None,
            "peak": str(q2(self.peak)),
            "low": str(q2(self.low)),
            "depth": str(q2(self.depth)),
            "depth_pct": None if self.depth_pct is None else str(self.depth_pct),
            "duration_ms": (self.end or self.trough) - self.start,
            "to_trough_ms": self.trough - self.start,
            "recovery_ms": None if self.end is None else self.end - self.trough,
        }


@dataclass
class Drawdown:
    series: list[dict[str, Any]]  # per point: t, value, peak, dd, dd_pct
    current: Decimal | None
    current_pct: Decimal | None
    max: Decimal | None
    max_pct: Decimal | None
    periods: list[DrawdownPeriod]
    underwater_share: Decimal | None  # % of elapsed time spent below a previous peak
    avg_pct: Decimal | None  # mean depth (%) of the drawdown periods
    peak: Decimal | None
    low: Decimal | None


def drawdown(points: Sequence[Point], min_depth_pct: Decimal = Decimal("0.05")) -> Drawdown:
    """Running peak, monetary and percentage drawdown at every observation.

    running peak = highest value observed so far; drawdown = peak - value;
    drawdown % = drawdown / peak x 100 (None when the peak isn't positive).

    With cash flows or several practice periods, the percentage drawdown comes from the
    cash-flow-adjusted return index (``return_index``), and the money figure is the index
    drawdown applied to the peak value. A drawdown period runs from a peak to the first later
    point at or above it; periods shallower than ``min_depth_pct`` are not listed.
    """
    if not points:
        return Drawdown([], None, None, None, None, [], None, None, None, None)
    adjusted = any(p.flow or p.boundary for p in points[1:])
    idx = return_index(points)
    series: list[dict[str, Any]] = []
    periods: list[DrawdownPeriod] = []
    peak_i = 0
    best = idx[0]
    max_dd = ZERO
    max_pct = ZERO
    under_ms = 0
    open_p: DrawdownPeriod | None = None
    for i, p in enumerate(points):
        x = idx[i]
        if x >= best:
            if open_p is not None:
                open_p.end = p.t
                if open_p.depth_pct is None or open_p.depth_pct >= min_depth_pct:
                    periods.append(open_p)
                open_p = None
            best, peak_i = x, i
        dd_pct = ((best - x) / best * HUNDRED) if best > 0 else None
        peak_val = points[peak_i].value
        if adjusted:
            dd_money = peak_val * (best - x) / best if best > 0 else ZERO
        else:
            dd_money = peak_val - p.value
        if dd_money > 0:
            if open_p is None:
                open_p = DrawdownPeriod(
                    points[peak_i].t,
                    p.t,
                    None,
                    peak_val,
                    p.value,
                    dd_money,
                    None if dd_pct is None else dd_pct.quantize(CENT),
                )
            elif dd_money > open_p.depth:
                open_p.trough, open_p.low, open_p.depth = p.t, p.value, dd_money
                open_p.depth_pct = None if dd_pct is None else dd_pct.quantize(CENT)
        if i and series[-1]["dd"] > 0:
            under_ms += p.t - points[i - 1].t
        max_dd = max(max_dd, dd_money)
        if dd_pct is not None:
            max_pct = max(max_pct, dd_pct)
        series.append(
            {
                "t": p.t,
                "value": p.value,
                "peak": peak_val,
                "dd": dd_money,
                "dd_pct": None if dd_pct is None else dd_pct.quantize(CENT),
            }
        )
    if open_p is not None and (open_p.depth_pct is None or open_p.depth_pct >= min_depth_pct):
        periods.append(open_p)
    span = points[-1].t - points[0].t
    last = series[-1]
    depths = [p.depth_pct for p in periods if p.depth_pct is not None]
    return Drawdown(
        series=series,
        current=q2(last["dd"]),
        current_pct=last["dd_pct"],
        max=q2(max_dd),
        max_pct=max_pct.quantize(CENT),
        periods=periods,
        underwater_share=pct(under_ms, span) if span > 0 else None,
        avg_pct=None if not depths else (sum(depths, ZERO) / len(depths)).quantize(CENT),
        peak=max(p.value for p in points),
        low=min(p.value for p in points),
    )


# --------------------------------------------------------------------- risk-adjusted metrics
@dataclass
class RiskAdjusted:
    observations: int
    mean_return_pct: float | None
    volatility_pct: float | None
    sharpe: float | None
    sortino: float | None
    downside_dev_pct: float | None
    reason: str | None


def risk_adjusted(returns: Sequence[float], mar: float = 0.0) -> RiskAdjusted:
    """Per-observation (NOT annualised) ratios of fractional returns.

    sharpe  = mean(r - mar) / sample sd(r)
    sortino = mean(r - mar) / downside deviation, where downside deviation =
              sqrt(mean(min(0, r - mar)^2)) over ALL observations (the target semideviation)
    Needs MIN_RETURNS observations; zero volatility or no downside -> unavailable.
    """
    n = len(returns)
    if n < MIN_RETURNS:
        return RiskAdjusted(
            n,
            None,
            None,
            None,
            None,
            None,
            f"Needs at least {MIN_RETURNS} return observations (has {n}).",
        )
    ex = [r - mar for r in returns]
    m = sum(ex) / n
    sd = stdev(returns) or 0.0
    dd = math.sqrt(sum(min(0.0, x) ** 2 for x in ex) / n)
    reason = None
    if sd == 0:
        reason = "Returns didn't vary, so volatility-based ratios are undefined."
    return RiskAdjusted(
        n,
        round(sum(returns) / n * 100, 4),
        round(sd * 100, 4),
        None if sd == 0 else round(m / sd, 3),
        None if dd == 0 else round(m / dd, 3),
        round(dd * 100, 4),
        reason,
    )


# ------------------------------------------------------------------------------ concentration
def concentration(outcomes: Sequence[Decimal]) -> dict[str, Any]:
    """How much of the net result depends on a few trades. Sensitivity analysis only: no trade
    is removed from any official figure."""
    net = sum(outcomes, ZERO)
    wins = sorted((x for x in outcomes if x > 0), reverse=True)
    losses = sorted(x for x in outcomes if x < 0)
    top1 = wins[0] if wins else None
    top5 = sum(wins[:5], ZERO) if wins else None

    def share(x: Decimal | None) -> Decimal | None:
        if x is None or net <= 0:
            return None
        return pct(x, net)

    def without(drop: Iterable[Decimal]) -> Decimal:
        return net - sum(drop, ZERO)

    return {
        "net": net,
        "largest_win": top1,
        "largest_win_share_of_net": share(top1),
        "top5_wins": top5,
        "top5_wins_share_of_net": share(top5),
        "top5_wins_share_of_gross_profit": None if not wins else pct(top5 or ZERO, sum(wins, ZERO)),
        "largest_losses": losses[:5],
        "net_without_largest_win": None if not wins else without(wins[:1]),
        "net_without_top5_wins": None if not wins else without(wins[:5]),
        "net_without_largest_loss": None if not losses else without(losses[:1]),
        "net_without_both_extremes": None
        if not wins or not losses
        else without([wins[0], losses[0]]),
    }


def group_shares(groups: dict[str, Decimal]) -> list[dict[str, Any]]:
    """Each group's net and its share of the total positive contributions."""
    pos = sum((v for v in groups.values() if v > 0), ZERO)
    return [
        {"key": k, "net": v, "share_of_profits": pct(v, pos) if v > 0 and pos else None}
        for k, v in sorted(groups.items(), key=lambda kv: -kv[1])
    ]


# --------------------------------------------------------------------------- period changes
def change(prev: Decimal | None, cur: Decimal | None, rate: bool) -> dict[str, Any]:
    """Absolute and relative change between two values. For rates (percentages) the absolute
    change is in percentage points. Relative change is undefined for a zero or missing baseline
    and for baselines whose sign differs from the current value."""
    if prev is None or cur is None:
        return {"abs": None, "rel_pct": None, "unit": "pp" if rate else None}
    diff = cur - prev
    rel = None
    if prev != 0 and (prev > 0) == (cur > 0 or cur == 0):
        rel = (diff / abs(prev) * HUNDRED).quantize(Decimal("0.1")) + ZERO
    return {"abs": diff, "rel_pct": rel, "unit": "pp" if rate else None}


# ------------------------------------------------------------------- educational resampling
def block_bootstrap(
    rs: Sequence[float],
    *,
    risk_pct: float,
    trades: int,
    paths: int,
    block: int,
    seed: int,
) -> dict[str, Any]:
    """Hypothetical sequences built by re-drawing blocks of consecutive recorded R-multiples
    (moving-block bootstrap, which keeps short runs of dependence between trades). Each trade
    changes equity by R x risk_pct% of the equity before it (fixed fractional sizing).

    Educational only: a recorded sample is not the future distribution of anything.
    """
    n = len(rs)
    rng = random.Random(seed)
    block = max(1, min(block, n))
    starts = n - block + 1
    finals: list[float] = []
    dds: list[float] = []
    streaks: list[int] = []
    sample_paths: list[list[float]] = []
    f = risk_pct / 100.0
    for k in range(paths):
        seq: list[float] = []
        while len(seq) < trades:
            s = rng.randrange(starts)
            seq.extend(rs[s : s + block])
        seq = seq[:trades]
        eq, peak, worst, run, longest = 1.0, 1.0, 0.0, 0, 0
        curve = [1.0]
        for r in seq:
            eq = max(0.0, eq * (1 + r * f))
            peak = max(peak, eq)
            worst = max(worst, (peak - eq) / peak if peak > 0 else 0.0)
            run = run + 1 if r < 0 else 0
            longest = max(longest, run)
            curve.append(eq)
        finals.append((eq - 1) * 100)
        dds.append(worst * 100)
        streaks.append(longest)
        if k < 20:
            sample_paths.append([round(c, 5) for c in curve])

    def pcts(xs: list[float]) -> dict[str, float]:
        s = sorted(xs)

        def at(p: float) -> float:
            r = p / 100 * (len(s) - 1)
            lo = int(r)
            hi = min(lo + 1, len(s) - 1)
            return round(s[lo] + (s[hi] - s[lo]) * (r - lo), 2)

        return {"p5": at(5), "p25": at(25), "p50": at(50), "p75": at(75), "p95": at(95)}

    return {
        "final_return_pct": pcts(finals),
        "max_drawdown_pct": pcts(dds),
        "longest_losing_streak": pcts([float(x) for x in streaks]),
        "share_paths_losing_pct": round(sum(1 for x in finals if x < 0) / paths * 100, 1),
        "sample_paths": sample_paths,
    }


def group_by(items: Iterable[Any], key: Callable[[Any], Any]) -> dict[Any, list[Any]]:
    out: dict[Any, list[Any]] = {}
    for it in items:
        k = key(it)
        out.setdefault(k, []).append(it)
    return out
