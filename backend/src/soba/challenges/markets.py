"""Private market instances for challenge phases.

Each phase gets its own :class:`MarketRuntime`: the same synthetic engine as every SOBA market,
with a random, unguessable market id. The price series follows from that id and the server's
secret, so nobody can choose or predict it, it never reacts to the learner's positions, and the
server can rebuild it exactly after a restart. Environments only change the engine's published
kind of parameters (how long regimes last, how strong volatility is); they never script a path.
"""

from __future__ import annotations

import dataclasses
from collections.abc import Callable
from decimal import Decimal

from soba.broker.market_adapter import RuntimeMarket
from soba.challenges import schema as s
from soba.market.clock import SimClock
from soba.market.instruments import InstrumentSpec
from soba.market.params import ProcessParams
from soba.market.runtime import MarketConfig, MarketRuntime, Publisher

HOUR = 3_600_000
DAY = 24 * HOUR
CALENDAR_START = 1_893_974_400_000  # Monday 2030-01-07 00:00 UTC: challenges' own calendar
PREROLL_MS = 2 * DAY
HISTORY = 10_000  # candles per timeframe kept in memory


def environment(p: ProcessParams, env: str) -> ProcessParams:
    r = dataclasses.replace
    vol = p.annual_vol
    if env == "trending":
        return r(
            p,
            mean_duration_s=(5400.0, 5 * 3600.0, 5 * 3600.0, 1200.0),
            transitions=(
                (0.0, 0.46, 0.46, 0.08),
                (0.55, 0.0, 0.30, 0.15),
                (0.55, 0.30, 0.0, 0.15),
                (0.40, 0.30, 0.30, 0.0),
            ),
            trend_drift_sigma=p.trend_drift_sigma * 1.4,
            false_breakout_prob=p.false_breakout_prob * 0.7,
        )
    if env == "ranging":
        return r(
            p,
            mean_duration_s=(8 * 3600.0, 2400.0, 2400.0, 1200.0),
            trend_drift_sigma=p.trend_drift_sigma * 0.7,
            false_breakout_prob=min(0.9, p.false_breakout_prob * 1.5),
        )
    if env == "low_volatility":
        return r(
            p,
            annual_vol=vol * 0.6,
            slow_vol_sd=p.slow_vol_sd * 0.7,
            shock_rate_per_day=p.shock_rate_per_day * 0.3,
        )
    if env == "high_volatility":
        return r(
            p,
            annual_vol=vol * 1.7,
            shock_rate_per_day=p.shock_rate_per_day * 1.5,
            liquidity_sd=p.liquidity_sd * 1.2,
        )
    if env == "changing_volatility":
        return r(
            p,
            annual_vol=vol * 1.2,
            slow_vol_half_life_s=3600.0,
            slow_vol_sd=min(1.0, p.slow_vol_sd * 2.0),
            mean_duration_s=(2 * 3600.0, 5400.0, 5400.0, 3600.0),
        )
    if env == "news_shocks":
        return r(
            p,
            shock_rate_per_day=max(4.0, p.shock_rate_per_day * 6),
            shock_size_hourly_sigma=p.shock_size_hourly_sigma * 1.6,
        )
    return p


def instrument_specs(setup: s.MarketSetup, account: s.AccountConfig) -> tuple[InstrumentSpec, ...]:
    factor = {"standard": Decimal(1), "none": Decimal(0), "double": Decimal(2)}[account.costs]
    out = []
    for sym in setup.instruments:
        spec = s.INSTRUMENTS[sym]
        t = spec.trading
        if factor != 1:
            t = dataclasses.replace(
                t,
                commission_per_unit=t.commission_per_unit * factor,
                commission_rate=t.commission_rate * factor,
            )
        out.append(
            dataclasses.replace(spec, params=environment(spec.params, setup.environment), trading=t)
        )
    return tuple(out)


def start_time(d: s.Definition) -> int:
    return CALENDAR_START + d.session_start_hour * HOUR


def build(
    d: s.Definition,
    index: int,
    market_id: str,
    secret: bytes,
    hub: Publisher,
    wall: Callable[[], int],
    speed: int,
    until: int | None = None,
) -> MarketRuntime:
    """Create a phase's market with its history, paused at the phase start (or at ``until``, when
    it is rebuilt after a restart). CPU-bound and free of shared state: runs in a thread."""
    start = start_time(d)
    at = max(start, until or start)
    cfg = MarketConfig(
        market_id,
        f"{d.name}: phase {index + 1}" if len(d.phases) > 1 else d.name,
        "challenge",
        start - PREROLL_MS,
        instrument_specs(d.phase_market(index), d.phase_account(index)),
        HISTORY,
    )
    rt = MarketRuntime(cfg, secret, SimClock(at, float(speed), wall, paused=True), hub)
    rt.preroll()
    return rt


class ArchivedMarket:
    """Stands in for a phase's market when it isn't running: a finished phase, or one that is
    still being rebuilt after a restart. It has no prices, so the broker refuses every order."""

    def __init__(
        self, market_id: str, instance: str, specs: tuple[InstrumentSpec, ...], sim: int
    ) -> None:
        self.market_id = market_id
        self.instance = instance
        self.specs = {x.symbol: x for x in specs}
        self.kind = "challenge"
        self._sim = sim

    def sim_now(self) -> int:
        return self._sim

    def paused(self) -> bool:
        return True


__all__ = ["ArchivedMarket", "RuntimeMarket", "build", "instrument_specs", "start_time"]
