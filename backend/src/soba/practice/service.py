"""Personal practice markets: a market of your own whose speed you control.

The same synthetic engine as every SOBA market, with a random market id, so the price series is
new each time, can't be chosen or predicted and never reacts to what the person trades. Only its
owner can open it, so speeding it up, pausing or stepping affects nobody else. Shared markets,
challenges and competitions keep their own clocks: nothing here can reach them.

Speed only changes how fast simulated time passes. Every tick is still generated and handed to
the broker in order, so orders fill exactly as they would at 1x.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from soba.broker.errors import BrokerError, conflict, invalid, not_found
from soba.broker.market_adapter import RuntimeMarket
from soba.broker.models import ExitReason
from soba.broker.quotes import Quote
from soba.broker.service import DEFAULT_BALANCE, DEFAULT_LEVERAGE, Broker, account_topic
from soba.challenges.markets import ArchivedMarket
from soba.market.clock import SimClock, wall_ms
from soba.market.engine import Tick
from soba.market.instruments import InstrumentSpec
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketConfig, MarketRuntime, Publisher
from soba.practice.scenarios import DIFFICULTIES, SCENARIOS, params

log = logging.getLogger(__name__)
SPEEDS = (0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600)
HISTORY_DAYS = (1, 2, 5)
STEPS = {"tick": 1_000, "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000}
CALENDAR_START = 1_893_974_400_000  # Monday 2030-01-07 00:00 UTC, like challenges
DAY = 86_400_000
MAX_LIVE = 3  # per person; each one is a running market
MAX_LIVE_ALL = 40
MAX_INSTRUMENTS = 4
MAX_KEPT = 12  # ended markets kept in memory so an open chart doesn't go blank
IDLE_MS = 180_000
SAVE_MS = 1_000
STEP_S = 0.05
CANDLES = 10_000


@dataclass(slots=True)
class Live:
    id: str
    user: str
    rt: MarketRuntime
    buffer: dict[str, list[Tick]] = field(default_factory=dict)
    last_seen: int = 0
    saved: int = 0
    task: asyncio.Task[None] | None = None
    ended: bool = False


class PracticeMarkets:
    def __init__(
        self,
        broker: Broker,
        registry: MarketRegistry,
        hub: Publisher,
        secret: bytes,
        instruments: tuple[InstrumentSpec, ...],
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.broker, self.store, self.registry = broker, broker.store, registry
        self.hub, self.secret, self.wall = hub, secret, wall
        self.instruments = {s.symbol: s for s in instruments}
        self.live: dict[str, Live] = {}
        self.kept: list[str] = []
        self.recovering: set[str] = set()  # saved, not running yet since the server started
        self._asked: list[str] = []  # whose owner is back
        self._wake = asyncio.Event()
        self.tick_listeners: list[Callable[[str, str, list[Tick]], None]] = []
        self._autorun = False
        self._attach_archived()

    # ---------------------------------------------------------------------------------- reading
    def options(self) -> dict[str, Any]:
        return {
            "scenarios": [
                {"id": "surprise", "name": "Surprise me",
                 "about": "One of the others, told only after you end the market."},
                *({"id": k, "name": n, "about": t} for k, (n, t) in SCENARIOS.items()),
            ],
            "difficulties": [
                {"id": k, "name": n, "about": t} for k, (n, t) in DIFFICULTIES.items()
            ],
            "speeds": list(SPEEDS),
            "steps": list(STEPS),
            "history_days": list(HISTORY_DAYS),
            "instruments": [
                {"symbol": s.symbol, "name": s.name} for s in self.instruments.values()
            ],
            "max_live": MAX_LIVE,
            "max_instruments": MAX_INSTRUMENTS,
        }  # fmt: skip

    def _row(self, user: str, mid: str) -> Any:
        r = self.store.row("SELECT * FROM practice_markets WHERE id=? AND user_id=?", (mid, user))
        if r is None:
            raise not_found("market")
        return r

    def view(self, r: Any) -> dict[str, Any]:
        cfg = json.loads(r["config"])
        hidden = bool(r["blind"]) and r["status"] == "active"
        live = self.live.get(r["id"])
        accounts = [
            st.account.id for st in self.broker.accounts.values() if st.account.market_id == r["id"]
        ]
        return {
            "id": r["id"], "name": r["name"], "status": r["status"],
            "scenario": None if hidden else cfg["scenario"],
            "difficulty": cfg["difficulty"], "instruments": cfg["instruments"],
            "history_days": cfg["history_days"], "blind": bool(r["blind"]),
            "loading": r["id"] in self.recovering,
            "speed": live.rt.clock.speed if live else r["speed"],
            "paused": live.rt.clock.paused if live else True,
            "started_sim": r["started_sim"], "sim": live.rt.sim_now_ms if live else r["sim"],
            "accounts": accounts, "created_at": r["created_at"], "ended_at": r["ended_at"],
        }  # fmt: skip

    def list(self, user: str) -> dict[str, Any]:
        rows = self.store.rows(
            "SELECT * FROM practice_markets WHERE user_id=? ORDER BY created_at DESC, id LIMIT 50",
            (user,),
        )
        for r in rows:
            if r["id"] in self.recovering:
                self._ask(r["id"])
        return {"markets": [self.view(r) for r in rows]}

    def _ask(self, mid: str) -> None:
        """Bring a saved market back. Only when its owner is here: building one again takes a
        second or two of computing, and a restart should not do that for everybody at once."""
        if mid not in self._asked:
            self._asked.append(mid)
            self._wake.set()

    # --------------------------------------------------------------------------------- starting
    def check(self, user: str, cfg: dict[str, Any]) -> None:
        if cfg["scenario"] != "surprise" and cfg["scenario"] not in SCENARIOS:
            raise invalid("unknown_scenario", "Unknown scenario")
        if cfg["difficulty"] not in DIFFICULTIES:
            raise invalid("unknown_difficulty", "Unknown difficulty")
        if cfg["history_days"] not in HISTORY_DAYS:
            raise invalid("invalid_history", "History can be 1, 2 or 5 market days")
        if cfg["speed"] not in SPEEDS:
            raise invalid("invalid_speed", "This speed isn't offered")
        syms = cfg["instruments"]
        if not syms or len(syms) > MAX_INSTRUMENTS or len(set(syms)) != len(syms):
            raise invalid("invalid_instruments", f"Choose 1 to {MAX_INSTRUMENTS} instruments")
        if any(s not in self.instruments for s in syms):
            raise invalid("invalid_instruments", "Unknown instrument")
        mine = self.store.row(
            "SELECT count(*) FROM practice_markets WHERE user_id=? AND status='active'", (user,)
        )
        if mine is not None and mine[0] >= MAX_LIVE:
            raise conflict(
                "too_many_markets",
                f"You can have {MAX_LIVE} practice markets at a time. End one first",
            )
        if len(self.live) >= MAX_LIVE_ALL:
            raise BrokerError(
                503, "busy", "All practice markets of this server are in use. Try again later"
            )

    def _specs(self, cfg: dict[str, Any]) -> tuple[InstrumentSpec, ...]:
        return tuple(
            dataclasses.replace(s, params=params(s.params, cfg["scenario"], cfg["difficulty"]))
            for s in (self.instruments[x] for x in cfg["instruments"])
        )

    def build(
        self, mid: str, name: str, cfg: dict[str, Any], until: int | None = None
    ) -> MarketRuntime:
        """The slow part (seconds, in a worker thread); touches no shared state."""
        at = max(CALENDAR_START, until or 0)
        genesis = CALENDAR_START - cfg["history_days"] * DAY
        rt = MarketRuntime(
            MarketConfig(mid, name, "practice", genesis, self._specs(cfg), CANDLES),
            self.secret,
            SimClock(at, float(cfg["speed"]), self.wall, paused=True),
            self.hub,
        )
        rt.preroll()
        return rt

    @staticmethod
    def draw(cfg: dict[str, Any]) -> dict[str, Any]:
        """The scenario behind "surprise me". Chosen here; the page is not told."""
        if cfg["scenario"] != "surprise":
            return cfg
        return cfg | {"scenario": secrets.choice(sorted(SCENARIOS))}

    @staticmethod
    def new_id() -> str:
        return f"prc-{secrets.token_hex(12)}"

    def open(
        self, user: str, rt: MarketRuntime, cfg: dict[str, Any], blind: bool,
        balance: Decimal = DEFAULT_BALANCE, leverage: int = DEFAULT_LEVERAGE,
    ) -> dict[str, Any]:  # fmt: skip
        """Register a built market with an account of its own, running."""
        mid, b, account = rt.market_id, self.broker, ""
        with b.lock:
            self.registry.add(rt)
            b.attach_market(RuntimeMarket(rt))
            b.market_owners[mid] = user
            self._seed_quotes(rt)
            try:
                with self.store.tx():
                    self.store.execute(
                        "INSERT INTO practice_markets VALUES (?,?,?,?,?,?,?,?,?,?,?,'active',?,"
                        "NULL)",
                        (mid, user, rt.config.name, json.dumps(cfg), int(blind), rt.instance,
                         rt.config.genesis_ms, rt.sim_now_ms, rt.sim_now_ms, rt.clock.speed, 0,
                         self.wall()),
                    )  # fmt: skip
                    snap = b.create_account(user, mid, rt.config.name, balance, leverage)
                    account = snap["account"]["id"]
            except BaseException:
                if account:
                    b.forget_account(account)
                b.detach_market(mid)
                b.market_owners.pop(mid, None)
                self.registry.remove(mid)
                raise
        rt.resume()
        self._attach(user, rt)
        return self.view(self._row(user, mid))

    def create(self, user: str, name: str, cfg: dict[str, Any], **kw: Any) -> dict[str, Any]:
        """Everything in one go (tests, scripts). The API builds in a thread in between."""
        self.check(user, cfg)
        real = self.draw(cfg)
        rt = self.build(self.new_id(), name, real)
        return self.open(user, rt, real, cfg["scenario"] == "surprise", **kw)

    def _seed_quotes(self, rt: MarketRuntime) -> None:
        for sym in rt.specs:
            t = rt.last_tick(sym)
            if t is not None:
                self.broker.quotes.update(Quote.from_tick(rt.market_id, sym, t, self.wall()))

    def _attach(self, user: str, rt: MarketRuntime) -> Live:
        live = Live(rt.market_id, user, rt, last_seen=self.wall())

        def collect(_mid: str, symbol: str, ticks: list[Tick]) -> None:
            live.buffer.setdefault(symbol, []).extend(ticks)

        rt.add_tick_listener(collect)
        self.live[rt.market_id] = live
        if self._autorun:
            self._spawn(live)
        return live

    # --------------------------------------------------------------------------------- the loop
    async def run_forever(self) -> None:
        self._autorun = True
        for live in list(self.live.values()):
            self._spawn(live)
        while True:
            await self._wake.wait()
            self._wake.clear()
            while self._asked:
                mid = self._asked[0]
                try:
                    if mid in self.recovering:
                        self._recovered(mid, await asyncio.to_thread(self._rebuild, mid))
                except Exception:
                    log.exception("practice market %s could not be restored", mid)
                self._asked.remove(mid)

    def _spawn(self, live: Live) -> None:
        if live.task is None or live.task.done():
            live.task = asyncio.create_task(self._drive(live), name=f"practice:{live.id}")

    async def _drive(self, live: Live) -> None:
        while not live.ended:
            try:
                self.step(live)
            except Exception:
                log.exception("practice market %s: processing failed", live.id)
                live.rt.pause()  # no price may pass that the broker hasn't seen
            await asyncio.sleep(STEP_S)

    async def shutdown(self) -> None:
        self._autorun = False
        tasks = [v.task for v in self.live.values() if v.task is not None]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for live in self.live.values():
            self._save(live)

    def step(self, live: Live, target: int | None = None) -> None:
        if live.ended:
            return
        rt = live.rt
        if not live.buffer:
            rt.advance(target)
        if live.buffer:
            self.broker.on_private_batch(live.id, live.buffer)
            batch, live.buffer = live.buffer, {}
            for sym, ticks in batch.items():
                for fn in self.tick_listeners:
                    fn(live.id, sym, ticks)
        now = self.wall()
        if now - live.saved >= SAVE_MS and not rt.clock.paused:
            self._save(live)
        self._presence(live, now)

    def _presence(self, live: Live, now: int) -> None:
        """Nobody connected for a while: the market waits. Simulated time never passes behind
        its owner's back."""
        if live.rt.clock.paused:
            live.last_seen = now
            return
        count = getattr(self.hub, "subscriber_count", None)
        if count is None or any(
            count(account_topic(st.account.id)) > 0
            for st in self.broker.accounts.values()
            if st.account.market_id == live.id
        ):
            live.last_seen = now
        elif now - live.last_seen >= IDLE_MS:
            live.rt.pause()
            self._save(live)

    def _save(self, live: Live) -> None:
        live.saved = self.wall()
        self.store.execute(
            "UPDATE practice_markets SET sim=?, speed=?, paused=? WHERE id=?",
            (live.rt.sim_now_ms, live.rt.clock.speed, int(live.rt.clock.paused), live.id),
        )

    # --------------------------------------------------------------------------------- controls
    def _mine(self, user: str, mid: str) -> Live:
        r = self._row(user, mid)
        if r["status"] != "active":
            raise conflict("market_ended", "This market has ended")
        live = self.live.get(mid)
        if live is None:
            raise BrokerError(503, "market_loading", "This market is being restored. One moment")
        return live

    def control(
        self, user: str, mid: str, speed: float | None = None, paused: bool | None = None
    ) -> dict[str, Any]:
        live = self._mine(user, mid)
        if speed is not None and speed not in SPEEDS:
            raise invalid("invalid_speed", "This speed isn't offered")
        with self.broker.lock:
            if speed is not None:
                live.rt.set_speed(speed)
            if paused is True:
                live.rt.pause()
            elif paused is False:
                live.rt.resume()
            live.last_seen = self.wall()
            self._save(live)
        return self.view(self._row(user, mid))

    def advance(self, user: str, mid: str, unit: str) -> dict[str, Any]:
        """One tick or one candle further, while paused."""
        live = self._mine(user, mid)
        if unit not in STEPS:
            raise invalid("invalid_step", "Unknown step")
        if not live.rt.clock.paused:
            raise conflict("not_paused", "Pause the market first")
        with self.broker.lock:
            self.step(live)  # up to the moment it was paused
            ms = STEPS[unit]
            now = live.rt.clock.now_ms()
            target = (now // ms + 1) * ms
            live.rt.clock.freeze(target)
            while live.rt.sim_now_ms < target:
                self.step(live, target)
            self._save(live)
        return self.view(self._row(user, mid))

    def rename(self, user: str, mid: str, name: str) -> dict[str, Any]:
        self._row(user, mid)
        clean = " ".join(name.split())[:60]
        if not clean:
            raise invalid("invalid_name", "Give it a name")
        self.store.execute("UPDATE practice_markets SET name=? WHERE id=?", (clean, mid))
        return self.view(self._row(user, mid))

    def end(self, user: str, mid: str) -> dict[str, Any]:
        """Close what is open at the current prices and end the market. Records stay."""
        live = self._mine(user, mid)
        b = self.broker
        with b.lock:
            self.step(live)
            live.ended = True
            live.rt.pause()
            sim = live.rt.sim_now_ms
            with self.store.tx():
                for st in [x for x in b.accounts.values() if x.account.market_id == mid]:
                    if not st.account.retired:
                        with b._atomic(st):
                            b.close_account(st, ExitReason.MARKET_ENDED, "market_ended", sim)
                self._save(live)
                self.store.execute(
                    "UPDATE practice_markets SET status='ended', ended_at=? WHERE id=?",
                    (self.wall(), mid),
                )
            b.flush_events()
            self.live.pop(mid, None)
            b.detach_market(mid)
            b.attach_market(self._archived(self._row(user, mid)))
        self.kept.append(mid)
        while len(self.kept) > MAX_KEPT:
            self.registry.remove(self.kept.pop(0))
        return self.view(self._row(user, mid))

    # --------------------------------------------------------------------------------- recovery
    def _archived(self, r: Any) -> ArchivedMarket:
        specs = tuple(
            self.instruments[x] for x in json.loads(r["config"])["instruments"]
            if x in self.instruments
        )  # fmt: skip
        m = ArchivedMarket(r["id"], r["instance"], specs, r["sim"])
        m.kind = "practice"
        return m

    def _attach_archived(self) -> None:
        for r in self.store.rows("SELECT * FROM practice_markets"):
            self.broker.market_owners[r["id"]] = r["user_id"]
            self.broker.attach_market(self._archived(r))
            if r["status"] == "active":
                self.recovering.add(r["id"])

    def _rebuild(self, mid: str) -> MarketRuntime:
        r = self.store.row("SELECT * FROM practice_markets WHERE id=?", (mid,))
        assert r is not None
        # An order may have been filled after the last saved moment: never go back before it.
        last = self.store.row(
            "SELECT max(e.sim_t) FROM events e JOIN accounts a ON a.id = e.account_id "
            "WHERE a.market_id=?",
            (mid,),
        )
        until = max(int(r["sim"]), int(last[0] or 0) if last else 0)
        cfg = json.loads(r["config"]) | {"speed": r["speed"]}
        return self.build(mid, r["name"], cfg, until)

    def _recovered(self, mid: str, rt: MarketRuntime) -> None:
        """Paused at the moment it was saved: time didn't pass while the server was down."""
        r = self.store.row("SELECT * FROM practice_markets WHERE id=?", (mid,))
        assert r is not None
        with self.broker.lock:
            self.recovering.discard(mid)
            if rt.instance != r["instance"]:  # the server's secret changed: the series is gone
                self.store.execute(
                    "UPDATE practice_markets SET status='lost', ended_at=? WHERE id=?",
                    (self.wall(), mid),
                )
                self._settle_lost(mid, rt.instance)
                return
            self.registry.add(rt)
            self.broker.attach_market(RuntimeMarket(rt))
            self.broker.quotes.reset(mid)
            self._seed_quotes(rt)
            self._save(self._attach(r["user_id"], rt))

    def _settle_lost(self, mid: str, instance: str) -> None:
        """Positions close at the last saved price, by the broker's rule for a market that can't
        go on; the accounts stay readable."""
        b = self.broker
        old = b.markets[mid]
        b.attach_market(ArchivedMarket(mid, instance, tuple(old.specs.values()), old.sim_now()))
        b._settle_stale_instances()
        for st in [x for x in b.accounts.values() if x.account.market_id == mid]:
            if not st.account.retired:
                with b._atomic(st):
                    b.close_account(st, ExitReason.MARKET_RESET, "market_lost", b._sim_now(st))
        b.flush_events()

    def recover_all(self) -> None:
        """Synchronous recovery (tests, scripts)."""
        for mid in sorted(self.recovering):
            self._recovered(mid, self._rebuild(mid))
