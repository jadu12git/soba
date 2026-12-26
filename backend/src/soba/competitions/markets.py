"""The market of a competition round.

The same engine and secret as every SOBA market, with a random id. In a live round there is ONE
such market and every participant trades on it: they see the same quotes at the same moment, and
nobody's orders move the price. A solo attempt gets a market of its own that has never been used
before and never will be again, so nothing about it can be passed on.

Solo markets are also compared with a published band: the server first generates the coming round
in a separate copy and only accepts it when the price range is neither far calmer nor far wilder
than usual. That copy is thrown away at once; the only thing kept is the accepted market id.
"""

from __future__ import annotations

import math
import secrets
from collections.abc import Callable
from decimal import Decimal

from soba.challenges.markets import (
    CALENDAR_START,
    HISTORY,
    PREROLL_MS,
    ArchivedMarket,
    instrument_specs,
)
from soba.competitions.schema import SESSION_MS, CompetitionDef
from soba.market.clock import SimClock
from soba.market.engine import PriceProcess
from soba.market.runtime import MarketConfig, MarketRuntime, Publisher

START = CALENDAR_START
KIND = "competition"
BAND = (Decimal("0.8"), Decimal("3.2"))  # range / one standard deviation of a usual round
TRIES = 6
YEAR_MS = 365 * 86_400_000


def new_id() -> str:
    return f"cmp-{secrets.token_hex(12)}"


def config(d: CompetitionDef, index: int, market_id: str) -> MarketConfig:
    r = d.rounds[index]
    name = d.name if len(d.rounds) == 1 else f"{d.name}: {r.name}"
    return MarketConfig(
        market_id, name, KIND, START - PREROLL_MS, instrument_specs(r.market, d.account), HISTORY
    )


def end_time(d: CompetitionDef, index: int) -> int:
    return START + d.rounds[index].sessions * SESSION_MS


def build(
    d: CompetitionDef,
    index: int,
    market_id: str,
    secret: bytes,
    hub: Publisher,
    wall: Callable[[], int],
    until: int | None = None,
) -> MarketRuntime:
    """The market with its history, paused at the start (or where a restart interrupted it)."""
    clock = SimClock(max(START, until or START), float(d.speed), wall, paused=True)
    rt = MarketRuntime(config(d, index, market_id), secret, clock, hub)
    rt.preroll()
    return rt


def relative_range(rt: MarketRuntime, symbol: str, until: int) -> float:
    """How far the coming prices reach, compared with a usual round of the instrument (1 = one
    standard deviation of its normal volatility). Works on a copy; ``rt`` isn't touched."""
    proc: PriceProcess = rt.fork(symbol)
    lo = hi = first = None
    while proc.next_t <= until:
        for k in proc.advance_to(until, 20_000):
            first = k.mid if first is None else first
            lo = k.mid if lo is None else min(lo, k.mid)
            hi = k.mid if hi is None else max(hi, k.mid)
    if first is None or lo is None or hi is None:
        return 0.0
    sigma = rt.specs[symbol].params.annual_vol * math.sqrt((until - rt.sim_now_ms) / YEAR_MS)
    return math.log(hi / lo) / sigma if lo > 0 else 0.0


def build_solo(
    d: CompetitionDef,
    index: int,
    market_id: str,
    secret: bytes,
    hub: Publisher,
    wall: Callable[[], int],
) -> MarketRuntime:
    """A fresh market inside the difficulty band. ``market_id`` is only the first candidate. After
    ``TRIES`` candidates the last one is used: a start never fails because of the band."""
    rt = build(d, index, market_id, secret, hub, wall)
    for _ in range(TRIES - 1):
        ranges = [relative_range(rt, y, end_time(d, index)) for y in rt.specs]
        if all(float(BAND[0]) <= x <= float(BAND[1]) for x in ranges):
            break
        rt = build(d, index, new_id(), secret, hub, wall)
    return rt


def archived(d: CompetitionDef, index: int, market_id: str, instance: str, sim: int) -> object:
    specs = instrument_specs(d.rounds[index].market, d.account)
    m = ArchivedMarket(market_id, instance, specs, sim)
    m.kind = KIND
    return m
