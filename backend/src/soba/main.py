"""FastAPI application factory."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from soba import __version__
from soba.api import markets, problems
from soba.config import Settings
from soba.market.candles import Timeframe
from soba.market.clock import SimClock, wall_ms
from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketConfig, MarketRuntime
from soba.streaming.gateway import StreamConnection
from soba.streaming.hub import Hub

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"
DAY_MS = Timeframe.D1.ms


def build_registry(
    settings: Settings, hub: Hub, wall: Callable[[], int] = wall_ms
) -> MarketRegistry:
    """Create the Phase 1 markets and generate their pre-roll history."""
    now = wall()
    registry = MarketRegistry()
    preroll_ms = int(settings.preroll_hours * 3_600_000)
    if settings.genesis_ms is not None:
        genesis = settings.genesis_ms - settings.genesis_ms % 1000
    else:
        days = -(-preroll_ms // DAY_MS)
        genesis = (now // DAY_MS - days) * DAY_MS
    shared = MarketRuntime(
        MarketConfig("global", "Global market (simulated)", "shared", genesis, DEFAULT_INSTRUMENTS),
        settings.master_secret,
        SimClock(now, 1.0, wall),
        hub,
    )
    registry.add(shared)
    if settings.demo_markets:
        demo_genesis = (now - preroll_ms) - (now - preroll_ms) % 60_000
        demo = MarketRuntime(
            MarketConfig(
                "practice-demo",
                f"Practice demo at {settings.demo_speed:g}x (simulated)",
                "personal",
                demo_genesis,
                DEFAULT_INSTRUMENTS,
            ),
            settings.master_secret,
            SimClock(now, settings.demo_speed, wall),
            hub,
        )
        registry.add(demo)
    for rt in registry:
        n = rt.preroll()
        log.info("market %s pre-rolled %d ticks", rt.market_id, n)
    return registry


def create_app(
    settings: Settings | None = None,
    wall: Callable[[], int] = wall_ms,
) -> FastAPI:
    settings = settings or Settings.from_env()
    hub = Hub()
    registry = build_registry(settings, hub, wall)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if settings.autostart:
            for rt in registry:
                rt.start(settings.engine_interval_ms / 1000.0)
        yield
        for rt in registry:
            await rt.stop()

    app = FastAPI(
        title="Soba API (simulated markets)",
        version=__version__,
        description="All prices, instruments and balances are simulated. No real money.",
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.registry = registry
    app.state.hub = hub
    problems.install(app)
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.cors_origins),
            allow_methods=["GET"],
            allow_headers=["*"],
        )
    app.include_router(markets.router)

    @app.websocket("/v1/stream")
    async def stream(ws: WebSocket) -> None:
        await StreamConnection(ws, registry, hub, settings).serve()

    # Serve files in soba/static/ (like chart-view-controls.js) at /static/<name>.
    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    # Tell the browser to re-check the page and its JavaScript on every load. Without this,
    # browsers (Safari especially) can keep running old copies of the chart files for a while
    # after you `git pull`, so a merged change seems to be missing. Re-checking is cheap: when
    # nothing changed, the server answers "304 Not Modified" and the browser uses its copy.
    @app.middleware("http")
    async def no_stale_frontend(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        path = request.url.path
        if path == "/demo" or path.startswith("/static/"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.get("/demo", include_in_schema=False)
    def demo() -> FileResponse:
        return FileResponse(STATIC / "demo.html", media_type="text/html")

    return app


def app_factory() -> FastAPI:
    """Entry point for ``uvicorn --factory soba.main:app_factory``."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app()
