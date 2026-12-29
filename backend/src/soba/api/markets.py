"""Public market-data REST endpoints (read-only)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, Request

from soba import ENGINE_VERSION, __version__
from soba.api.problems import Problem
from soba.market.candles import Timeframe
from soba.market.depth import depth_json
from soba.market.instruments import InstrumentSpec
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketRuntime
from soba.market.search import search_instruments
from soba.market.summary import DEFAULT_PERIOD, PERIODS, conditions, summarize
from soba.streaming.protocol import candle_json, footprint_json, quote_json

router = APIRouter(prefix="/v1")
PRIVATE = ("challenge", "competition", "practice")


def _registry(request: Request) -> MarketRegistry:
    reg: MarketRegistry = request.app.state.registry
    return reg


def _market(request: Request, market_id: str) -> MarketRuntime:
    rt = _registry(request).get(market_id)
    if rt is None:
        raise Problem(404, "unknown_market", f"No market {market_id}")
    return rt


def _instrument(rt: MarketRuntime, symbol: str) -> InstrumentSpec:
    spec = rt.specs.get(symbol)
    if spec is None:
        raise Problem(404, "unknown_symbol", f"No instrument {symbol} in market {rt.market_id}")
    return spec


@router.get("/health")
def health() -> dict[str, object]:
    return {"status": "ok", "version": __version__, "engine_version": ENGINE_VERSION}


@router.get("/markets")
def list_markets(request: Request) -> dict[str, object]:
    """Markets anyone can open. A market of a challenge, a competition or one person's
    practice is only named to the people who trade in it."""
    shared = [rt for rt in _registry(request) if rt.config.kind not in PRIVATE]
    return {"markets": [rt.public_info() for rt in shared], "simulated": True}


@router.get("/markets/{market_id}/instruments")
def list_instruments(
    request: Request,
    market_id: str,
    q: Annotated[str, Query(max_length=40)] = "",
    category: Annotated[str, Query(max_length=20)] = "",
) -> dict[str, object]:
    """Instruments of a market. ``q`` searches symbol, name and category (case-insensitive,
    partial); ``category`` keeps one asset class (fx, commodity, index, crypto). Best matches
    first when searching."""
    rt = _market(request, market_id)
    specs = list(rt.config.instruments)
    if q or category:
        specs = search_instruments(specs, q, category)
    return {
        "market": rt.market_id,
        "instruments": [s.public_dict() for s in specs],
        "simulated": True,
    }


def _symbols(rt: MarketRuntime, raw: str) -> list[str]:
    if not raw:
        return list(rt.specs)
    out = list(dict.fromkeys(s.strip().upper() for s in raw.split(",") if s.strip()))
    for sym in out:
        _instrument(rt, sym)
    return out


def _period(period: str) -> str:
    if period not in PERIODS:
        raise Problem(422, "unknown_period", f"Period must be one of {', '.join(PERIODS)}")
    return period


@router.get("/markets/{market_id}/summaries")
def get_summaries(
    request: Request,
    market_id: str,
    symbols: Annotated[str, Query(max_length=2600)] = "",
    period: Annotated[str, Query(max_length=4)] = DEFAULT_PERIOD,
) -> dict[str, object]:
    """Market Watch rows: latest quote, change since the reference period, range, volatility.

    Prices are simulated mid prices; see soba.market.summary for every definition."""
    rt = _market(request, market_id)
    period = _period(period)
    out = []
    for sym in _symbols(rt, symbols):
        summary = summarize(rt, sym, period)
        if summary is not None:
            out.append(summary.to_json(rt.specs[sym].price_format))
    return {
        "market": rt.market_id,
        "status": "paused" if rt.clock.paused else "running",
        "sim_now": rt.sim_now_ms,
        "period": period,
        "reference": "mid",
        "summaries": out,
        "simulated": True,
    }


@router.get("/markets/{market_id}/instruments/{symbol}/conditions")
def get_conditions(request: Request, market_id: str, symbol: str) -> dict[str, object]:
    """Measured market conditions (descriptions of what already happened, not predictions)."""
    rt = _market(request, market_id)
    spec = _instrument(rt, symbol)
    return {"market": rt.market_id, **conditions(rt, symbol, spec), "simulated": True}


@router.get("/markets/{market_id}/instruments/{symbol}/candles")
def get_candles(
    request: Request,
    market_id: str,
    symbol: str,
    tf: Annotated[str, Query(max_length=4)] = "1m",
    limit: Annotated[int, Query(ge=1, le=1000)] = 500,
    before: Annotated[int | None, Query(ge=0)] = None,
) -> dict[str, object]:
    rt = _market(request, market_id)
    spec = _instrument(rt, symbol)
    try:
        timeframe = Timeframe.parse(tf)
    except ValueError:
        raise Problem(422, "unknown_timeframe", f"No timeframe {tf}") from None
    fmt = spec.price_format
    closed = rt.closed_candles(symbol, timeframe, limit, before)
    forming = rt.forming_candle(symbol, timeframe) if before is None else None
    return {
        "market": rt.market_id,
        "symbol": symbol,
        "tf": timeframe.code,
        "candles": [candle_json(c, fmt) for c in closed],
        "forming": candle_json(forming, fmt) if forming is not None else None,
        "simulated": True,
    }


@router.get("/markets/{market_id}/instruments/{symbol}/orderflow")
def get_orderflow(
    request: Request,
    market_id: str,
    symbol: str,
    tf: Annotated[str, Query(max_length=4)] = "1m",
    limit: Annotated[int, Query(ge=1, le=1000)] = 100,
    row: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
    rows: Annotated[int, Query(ge=2, le=200)] = 12,
) -> dict[str, object]:
    """Simulated buy/sell volume per price level for recent candles (row 0 = automatic size)."""
    rt = _market(request, market_id)
    spec = _instrument(rt, symbol)
    try:
        timeframe = Timeframe.parse(tf)
    except ValueError:
        raise Problem(422, "unknown_timeframe", f"No timeframe {tf}") from None
    fmt = spec.price_format
    size = row or rt.auto_row(symbol, timeframe, rows)
    closed = rt.closed_candles(symbol, timeframe, limit)
    forming_c = rt.forming_candle(symbol, timeframe)
    forming = rt.footprint(symbol, timeframe, forming_c.t, size) if forming_c else None
    return {
        "market": rt.market_id,
        "symbol": symbol,
        "tf": timeframe.code,
        "row": size,
        "row_size": fmt.format(size),
        "footprints": [
            footprint_json(f, fmt) for f in rt.footprints(symbol, timeframe, closed, size)
        ],
        "forming": footprint_json(forming, fmt) if forming is not None else None,
        "simulated": True,
    }


@router.get("/markets/{market_id}/instruments/{symbol}/depth")
def get_depth(request: Request, market_id: str, symbol: str) -> dict[str, object]:
    """The simulated order book behind the latest quote (sizes in quantity units)."""
    rt = _market(request, market_id)
    spec = _instrument(rt, symbol)
    tick = rt.last_tick(symbol)
    return {
        "market": rt.market_id,
        "symbol": symbol,
        "depth": None
        if tick is None
        else depth_json(rt.depth(symbol, tick.seq, tick.bid, tick.ask), spec),
        "simulated": True,
    }


@router.get("/markets/{market_id}/instruments/{symbol}/quote")
def get_quote(request: Request, market_id: str, symbol: str) -> dict[str, object]:
    rt = _market(request, market_id)
    spec = _instrument(rt, symbol)
    tick = rt.last_tick(symbol)
    return {
        "market": rt.market_id,
        "symbol": symbol,
        "quote": quote_json(tick, spec.price_format) if tick is not None else None,
        "simulated": True,
    }
