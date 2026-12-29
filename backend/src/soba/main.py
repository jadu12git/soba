"""FastAPI application factory."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from soba import __version__
from soba.academy.catalog import Catalog
from soba.academy.labs import LabEnvironment
from soba.academy.service import Academy
from soba.analytics.service import Analytics
from soba.api import academy as academy_api
from soba.api import analytics as analytics_api
from soba.api import broker as broker_api
from soba.api import challenges as challenges_api
from soba.api import coach as coach_api
from soba.api import community as community_api
from soba.api import competitions as competitions_api
from soba.api import journal as journal_api
from soba.api import markets, problems
from soba.api import settings as settings_api
from soba.api import watchlists as watchlists_api
from soba.broker.auth import Identity, RateLimiter
from soba.broker.market_adapter import RuntimeMarket
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.challenges.repo import AttemptRow
from soba.challenges.service import Challenges
from soba.coach.provider import Provider
from soba.coach.service import Coach
from soba.community.service import Community
from soba.competitions.service import Competitions
from soba.config import Settings
from soba.journal.service import Journal
from soba.market.candles import Timeframe
from soba.market.clock import SimClock, wall_ms
from soba.market.instruments import DEFAULT_INSTRUMENTS, InstrumentSpec
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketConfig, MarketRuntime
from soba.practice.service import PracticeMarkets
from soba.settings.owners import owners as setting_owners
from soba.settings.personal import Personal
from soba.settings.registry import PATH as REGISTRY_JSON
from soba.settings.service import SettingsService
from soba.streaming.gateway import StreamConnection
from soba.streaming.hub import Hub
from soba.watchlists.service import Watchlists

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"
DAY_MS = Timeframe.D1.ms


def build_registry(
    settings: Settings, hub: Hub, wall: Callable[[], int] = wall_ms
) -> MarketRegistry:
    """Create the Phase 1 markets and generate their pre-roll history."""
    now = wall()
    registry = MarketRegistry()
    instruments = select_instruments(settings.instruments)
    preroll_ms = int(settings.preroll_hours * 3_600_000)
    if settings.genesis_ms is not None:
        genesis = settings.genesis_ms - settings.genesis_ms % 1000
    else:
        days = -(-preroll_ms // DAY_MS)
        genesis = (now // DAY_MS - days) * DAY_MS
    shared = MarketRuntime(
        MarketConfig("global", "Global market", "shared", genesis, instruments),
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
                f"Practice demo at {settings.demo_speed:g}x",
                "personal",
                demo_genesis,
                instruments,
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


def select_instruments(symbols: tuple[str, ...]) -> tuple[InstrumentSpec, ...]:
    """The catalog instruments named in ``symbols`` (all of them when it's empty)."""
    if not symbols:
        return DEFAULT_INSTRUMENTS
    known = {s.symbol: s for s in DEFAULT_INSTRUMENTS}
    unknown = [s for s in symbols if s not in known]
    if unknown:
        raise ValueError(f"unknown instruments in SOBA_INSTRUMENTS: {', '.join(unknown)}")
    return tuple(known[s] for s in dict.fromkeys(symbols))


def create_app(
    settings: Settings | None = None,
    wall: Callable[[], int] = wall_ms,
    coach_provider: Provider | None = None,  # tests put a scripted model here
) -> FastAPI:
    settings = settings or Settings.from_env()
    hub = Hub()
    registry = build_registry(settings, hub, wall)
    store = Store(settings.broker_db)
    broker = Broker(store, [RuntimeMarket(rt) for rt in registry], hub, wall)
    for rt in registry:
        rt.add_tick_listener(broker.on_ticks)
    # Challenges first: it makes the markets of earlier attempts known to the broker again, which
    # the journal and the analytics need to read those attempts' trades.
    challenges = Challenges(broker, registry, hub, settings.master_secret, wall)
    competitions = Competitions(
        broker, registry, hub, settings.master_secret, wall,
        admins=frozenset(settings.admin_users),
        executor=ThreadPoolExecutor(2, thread_name_prefix="competition-market"),
    )  # fmt: skip
    # Personal practice markets: private, with a speed their owner controls.
    practice = PracticeMarkets(
        broker, registry, hub, settings.master_secret, next(iter(registry)).config.instruments, wall
    )
    # The journal listens to the broker (after each commit) and writes only journal tables.
    journal = Journal(store, broker, registry, wall)
    broker.add_listener(journal.on_broker_events)
    broker.discipline = journal.discipline
    journal.sync_all()
    # Performance analytics records equity observations after each brokerage operation and, while
    # positions are open, on live ticks (throttled). It only reads brokerage and journal records.
    analytics = Analytics(store, broker, journal, registry, wall)
    broker.add_listener(analytics.recorder.on_broker_events)
    for rt in registry:
        rt.add_tick_listener(analytics.recorder.on_ticks)
    challenges.tick_listeners.append(analytics.recorder.on_ticks)
    competitions.tick_listeners.append(analytics.recorder.on_ticks)
    practice.tick_listeners.append(analytics.recorder.on_ticks)
    analytics.recorder.compact()
    # The Academy reads its versioned content once at start (an invalid curriculum stops the
    # server, like a failed migration). Labs trade on a separate lab broker and database.
    labs = LabEnvironment(settings.master_secret, settings.academy_lab_db, wall)
    academy = Academy(store, Catalog.load(), labs, settings.master_secret, wall)
    academy.expire_labs()

    def after_challenge(a: AttemptRow, _report: dict[str, Any]) -> None:
        academy.sync_challenges(a.user_id)

    challenges.on_ended.append(after_challenge)
    challenges.finish_pending()
    competitions.challenges = {k: d for k, d in challenges.official.items() if d.official}
    competitions.learned = academy.lessons_completed
    competitions.earned = academy.competition_achievements

    def after_competition(user: str) -> None:
        for e in academy.sync_competitions(user, competitions.views.lessons_from(user)):
            if e["type"] == "achievement.unlocked":
                data = {"title": "Achievement earned", "text": e["title"]}
                competitions.people.notify(user, f"achievement:{e['id']}", "results", data)

    competitions.on_rewarded.append(after_competition)
    # The AI coach comes last: it reads through all the others and none of them knows about it.
    coach = Coach(
        broker, registry, journal, analytics, academy, challenges, competitions, settings.coach,
        wall, coach_provider, frozenset(settings.admin_users),
    )  # fmt: skip
    # The community has its own database. If that can't be opened, everything else still starts.
    community: Community | None = None
    try:
        community = Community(
            settings.community_db, broker, registry, journal, analytics, academy, challenges,
            competitions, hub,
            frozenset(settings.admin_users) | frozenset(settings.community_moderators), wall,
            settings.community_rate_factor,
        )  # fmt: skip
    except Exception:
        log.exception("the community is off: its database could not be opened")
    coach.community = community
    identity = Identity(store, wall)
    watchlists = Watchlists(store, {s for rt in registry for s in rt.specs}, wall)
    # Settings come last and nothing depends on them: without them, trading and every protection
    # work as always and the page shows its defaults.
    settings_service: SettingsService | None = None
    personal: Personal | None = None
    try:
        settings_service = SettingsService(
            store, setting_owners(watchlists, journal, analytics, academy, challenges,
                                  competitions, coach, community), hub, wall,
        )  # fmt: skip
        personal = Personal(
            broker, identity, settings_service, practice, challenges, competitions, coach,
            community, labs, wall,
        )  # fmt: skip
    except Exception:
        log.exception("settings are off: they could not be loaded")

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if settings.autostart:
            for rt in registry:
                rt.start(settings.engine_interval_ms / 1000.0)
        runner = asyncio.create_task(challenges.run_forever(), name="challenges")
        contests = asyncio.create_task(competitions.run_forever(), name="competitions")
        personal_markets = asyncio.create_task(practice.run_forever(), name="practice")
        if settings_service is not None:
            settings_service.loop = asyncio.get_running_loop()
        cleaner = asyncio.create_task(coach.run_forever(), name="coach")
        social = None
        if community is not None:
            community.loop = asyncio.get_running_loop()
            social = asyncio.create_task(community.run_forever(), name="community")
        yield
        if social is not None:
            social.cancel()
            await asyncio.gather(social, return_exceptions=True)
        runner.cancel()
        contests.cancel()
        cleaner.cancel()
        personal_markets.cancel()
        await asyncio.gather(runner, contests, cleaner, personal_markets, return_exceptions=True)
        await practice.shutdown()
        await coach.shutdown()
        await competitions.shutdown()
        await challenges.shutdown()
        for rt in registry:
            await rt.stop()
        broker.save_marks()

    app = FastAPI(
        title="Soba API (simulated markets)",
        version=__version__,
        description="All prices, instruments and balances are simulated. No real money.",
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.registry = registry
    app.state.hub = hub
    app.state.broker = broker
    app.state.watchlists = watchlists
    app.state.journal = journal
    app.state.analytics = analytics
    app.state.academy = academy
    app.state.challenges = challenges
    app.state.challenge_locks = {}
    app.state.competitions = competitions
    app.state.coach = coach
    app.state.community = community
    app.state.challenge_builds = asyncio.Semaphore(2)  # markets built at once; the rest wait
    app.state.practice = practice
    app.state.practice_locks = {}
    app.state.settings_service = settings_service
    app.state.personal = personal
    app.state.identity = identity
    app.state.link_limiter = RateLimiter(rate=1 / 6, burst=10, wall=wall)
    app.state.export_limiter = RateLimiter(rate=1 / 120, burst=3, wall=wall)
    app.state.rate_limiter = RateLimiter(wall=wall)
    problems.install(app)
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.cors_origins),
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
            allow_headers=["*"],
        )
    app.include_router(markets.router)
    app.include_router(broker_api.router)
    app.include_router(watchlists_api.router)
    app.include_router(journal_api.router)
    app.include_router(analytics_api.router)
    app.include_router(academy_api.router)
    app.include_router(challenges_api.router)
    app.include_router(competitions_api.router)
    app.include_router(coach_api.router)
    app.include_router(community_api.router)
    app.include_router(settings_api.router)

    @app.websocket("/v1/stream")
    async def stream(ws: WebSocket) -> None:
        await StreamConnection(
            ws,
            registry,
            hub,
            settings,
            broker,
            app.state.identity,
            competitions,
            app.state.community,
        ).serve()

    # Serve files in soba/static/ (like chart-view-controls.js) at /static/<name>.
    #
    # The demo page loads them from a "versioned" folder instead: /static/v/<version>/<name>,
    # where <version> is a fingerprint of every file in static/. When any file changes and the
    # server restarts, the fingerprint changes, so every URL is new and the browser MUST download
    # fresh copies. (Safari kept running old cached JavaScript after a `git pull` otherwise.)
    # Imports inside the scripts are relative ("./chart-types.js"), so they stay in the same
    # versioned folder automatically.
    version = static_version()
    app.mount(f"/static/v/{version}", StaticFiles(directory=STATIC), name="static-versioned")
    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    demo_html = (STATIC / "demo.html").read_text().replace('"/static/', f'"/static/v/{version}/')
    # The definitions of the settings come with the page: it can show them without waiting, and
    # there is one list for the server and the browser.
    demo_html = demo_html.replace("/*registry*/", REGISTRY_JSON.read_text().replace("</", "<\\/"))

    # The page itself must also never come from the cache, or it would point at old versions.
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
    def demo() -> HTMLResponse:
        return HTMLResponse(demo_html)

    @app.get("/", include_in_schema=False)
    def home() -> RedirectResponse:
        return RedirectResponse("/demo")

    return app


def static_version() -> str:
    """Short fingerprint of everything in static/ (changes whenever any file there changes)."""
    h = hashlib.sha256()
    for f in sorted(STATIC.rglob("*")):
        if f.is_file():
            h.update(f.relative_to(STATIC).as_posix().encode())
            h.update(f.read_bytes())
    return h.hexdigest()[:12]


def app_factory() -> FastAPI:
    """Entry point for ``uvicorn --factory soba.main:app_factory``."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app()
