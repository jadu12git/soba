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
from soba.streaming.protocol import candle_json, footprint_json, quote_json

router = APIRouter(prefix="/v1")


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
    return {"markets": [rt.public_info() for rt in _registry(request)], "simulated": True}


@router.get("/markets/{market_id}/instruments")
def list_instruments(request: Request, market_id: str) -> dict[str, object]:
    rt = _market(request, market_id)
    return {
        "market": rt.market_id,
        "instruments": [s.public_dict() for s in rt.config.instruments],
        "simulated": True,
    }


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
