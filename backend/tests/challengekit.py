"""Deterministic fixtures for challenge tests.

``Kit`` puts one challenge phase on a fake market with hand-written prices, through the real
service, broker and guard, so every expected number can be worked out by hand. The S&P-like
instrument SPX500 is used most: 1 unit = 1 USD per index point, 0.1 tick, and no commission.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from soba.broker.requests import OrderRequest, ProtectionRequest, TrailingRequest
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.challenges import schema as s
from soba.challenges.service import Challenges
from soba.market.candles import Candle, Timeframe
from soba.market.depth import Depth, Level
from soba.market.engine import Tick
from soba.market.registry import MarketRegistry
from soba.streaming.hub import Hub
from tests.brokerkit import OTHER, T0, USER, Wall
from tests.conftest import SECRET

DAY = 86_400_000
MIN = 60_000


def amount(x: int | str) -> dict[str, Any]:
    return {"unit": "amount", "value": str(x)}


def pct(x: int | str) -> dict[str, Any]:
    return {"unit": "pct", "value": str(x)}


def rule(type_: str, **kw: Any) -> dict[str, Any]:
    return {"id": kw.pop("id", type_), "type": type_, **kw}


SESSIONS = {"id": "sessions", "type": "sessions_completed", "min": 50}


def definition(
    rules: list[dict[str, Any]] | None = None,
    objectives: list[dict[str, Any]] | None = None,
    *,
    balance: str = "100000",
    instruments: list[str] | None = None,
    max_days: int = 60,
    **kw: Any,
) -> s.Definition:
    raw: dict[str, Any] = {
        "id": "test-challenge",
        "version": 1,
        "name": "Test challenge",
        "summary": "For tests",
        "description": "For tests",
        "category": "risk",
        "difficulty": "beginner",
        "learning_objectives": ["Test"],
        "skills": ["risk"],
        "est_minutes": 10,
        "account": {"balance": balance, "leverage": 20},
        "market": {"instruments": instruments or ["SPX500", "NAS100"]},
        "clock": {"speeds": [60, 300], "default_speed": 60},
        "phases": [
            {
                "id": "p1",
                "name": "Phase 1",
                "max_days": max_days,
                "rules": rules or [],
                "objectives": objectives or [SESSIONS],
            }
        ],
        "scoring": {"criteria": [{"id": "rule_adherence", "weight": 100}], "min_weight": 10},
    }
    return s.from_json(raw | kw)


class FakeClock:
    def __init__(self) -> None:
        self.paused, self.speed = True, 60.0


class FakeRuntime:
    """The parts of MarketRuntime the service uses, moved by hand."""

    n = 0

    def __init__(self, d: s.Definition, index: int, sim: int, quotes: dict[str, str]) -> None:
        from soba.challenges.markets import PREROLL_MS, instrument_specs, start_time
        from soba.market.runtime import MarketConfig

        FakeRuntime.n += 1
        self.market_id = f"chl-fake{FakeRuntime.n}"
        specs = instrument_specs(d.phase_market(index), d.phase_account(index))
        self.config = MarketConfig(
            self.market_id, d.name, "challenge", start_time(d) - PREROLL_MS, specs
        )
        self.instance = f"{self.market_id}:0:abc"
        self.specs = {x.symbol: x for x in specs}
        self.clock = FakeClock()
        self.sim_now_ms = sim
        self.listeners: list[Any] = []
        self.candles: dict[str, list[Candle]] = {}
        self.last: dict[str, Tick] = {}
        for sym in self.specs:
            self.last[sym] = self.make(sym, *quotes[sym].split("/"), seq=1, t=sim)

    def make(self, sym: str, bid: str, ask: str, seq: int, t: int) -> Tick:
        f = self.specs[sym].price_format
        b, a = f.to_ticks(bid), f.to_ticks(ask)
        return Tick(seq, t, b, a, (a + b) // 2, 10, 5)

    def add_tick_listener(self, fn: Any) -> None:
        self.listeners.append(fn)

    def depth(self, sym: str, seq: int, bid: int, ask: int) -> Depth:
        """A bottomless book, so a market order fills completely at the best price."""
        full = Decimal(1_000_000)
        return Depth(seq, (Level(bid, full),), (Level(ask, full),))

    def last_tick(self, sym: str) -> Tick:
        return self.last[sym]

    def closed_candles(
        self, sym: str, tf: Timeframe, limit: int, before: int | None = None
    ) -> list[Candle]:
        rows = [c for c in self.candles.get(sym, []) if before is None or c.t < before]
        return rows[-limit:]

    def advance(self, target: int | None = None) -> int:
        return 0

    def pause(self) -> None:
        self.clock.paused = True

    def resume(self) -> None:
        self.clock.paused = False

    def set_speed(self, v: float) -> None:
        self.clock.speed = v


QUOTES = {
    "SPX500": "5000.0/5000.0",
    "NAS100": "18000.0/18000.0",
    "EURUSD": "1.10000/1.10000",
    "XAUUSD": "2000.00/2000.00",
    "SBX": "4800.0/4800.0",
    "GBPUSD": "1.27000/1.27000",
}


class Kit:
    def __init__(
        self,
        d: s.Definition,
        store: Store | None = None,
        begin: bool = True,
        user: str = USER,
        env: Env | None = None,
    ) -> None:
        self.env = env or Env(store)
        self.user = user
        self.d = d
        self.svc.official[d.id] = d
        self.rt = self.runtime(0)
        v = self.svc.start(user, d.id, d.version, True, f"key-{FakeRuntime.n}", runtime=self.rt)  # type: ignore[arg-type]
        self.aid: str = v["id"]
        self.acc: str = v["phase_list"][0]["account_id"]
        if begin:
            self.svc.begin(user, self.aid)

    def runtime(self, index: int) -> FakeRuntime:
        from soba.challenges.markets import start_time

        return FakeRuntime(self.d, index, start_time(self.d), QUOTES)

    @property
    def svc(self) -> Challenges:
        return self.env.svc

    @property
    def broker(self) -> Broker:
        return self.env.broker

    @property
    def store(self) -> Store:
        return self.env.store

    @property
    def start(self) -> int:
        from soba.challenges.markets import start_time

        return start_time(self.d)

    # ------------------------------------------------------------------ prices
    def tick(self, dt: int = 1000, **quotes: str) -> None:
        """New prices for the named instruments at the same simulated time, ``dt`` later.
        ``tick(SPX500="4999.5/5000.0")`` or one price for a zero spread."""
        t = self.rt.sim_now_ms + dt
        self.env.wall.ms += 1000
        run = self.svc.running.get(self.aid)
        self.rt.sim_now_ms = t
        for sym, q in quotes.items():
            bid, _, ask = q.partition("/")
            k = self.rt.make(sym, bid, ask or bid, self.rt.last[sym].seq + 1, t)
            self.rt.last[sym] = k
            for fn in self.rt.listeners:
                fn(self.rt.market_id, sym, [k])
        if run is not None:
            self.svc.step(run)

    def at(self, t: int, **quotes: str) -> None:
        """Prices at ``t`` ms after the phase started."""
        self.tick(self.start + t - self.rt.sim_now_ms, **quotes)

    # ----------------------------------------------------------------- trading
    def order(self, **kw: Any) -> dict[str, Any]:
        kw = {"symbol": "SPX500", "side": "buy", "type": "market"} | kw
        if kw.get("quantity") is not None:
            kw["quantity"] = Decimal(str(kw["quantity"]))
        if isinstance(kw.get("trailing"), tuple):
            kw["trailing"] = TrailingRequest(kw["trailing"][0], Decimal(kw["trailing"][1]))
        out: dict[str, Any] = self.broker.submit(self.user, self.acc, OrderRequest(**kw))
        return out

    def buy(self, qty: int | str = 100, price: str = "5000.0", **kw: Any) -> dict[str, Any]:
        """A market buy filled at ``price`` on the next tick; returns the position."""
        out = self.order(quantity=qty, **kw)
        assert out["order"]["status"] == "pending", out
        self.tick(**{kw.get("symbol", "SPX500"): price})
        pos = self.position(kw.get("symbol", "SPX500"))
        assert pos is not None
        return pos

    def preview(self, **kw: Any) -> dict[str, Any]:
        kw = {"symbol": "SPX500", "side": "buy", "type": "market"} | kw
        kw["quantity"] = Decimal(str(kw["quantity"]))
        out: dict[str, Any] = self.broker.preview(self.user, self.acc, OrderRequest(**kw))
        return out

    def protect(self, pid: str, **kw: Any) -> dict[str, Any]:
        req = ProtectionRequest(frozenset(kw), **kw)
        out: dict[str, Any] = self.broker.set_protection(self.user, self.acc, pid, req)
        return out

    def close(self, price: str, symbol: str = "SPX500", qty: str | None = None) -> None:
        pos = self.position(symbol)
        assert pos is not None
        q = None if qty is None else Decimal(qty)
        self.broker.close_position(self.user, self.acc, pos["id"], q)
        self.tick(**{symbol: price})

    def position(self, symbol: str = "SPX500") -> dict[str, Any] | None:
        rows = self.broker.snapshot(self.user, self.acc)["positions"]
        return next((p for p in rows if p["symbol"] == symbol), None)

    # ------------------------------------------------------------------- state
    def view(self) -> dict[str, Any]:
        out: dict[str, Any] = self.svc.view(self.user, self.aid)
        return out

    def live(self) -> dict[str, Any]:
        v = self.view()["live"]
        assert v is not None, self.view()["status"]
        out: dict[str, Any] = v
        return out

    def floor(self, rid: str) -> dict[str, Any]:
        out: dict[str, Any] = next(f for f in self.live()["floors"] if f["id"] == rid)
        return out

    def objective(self, oid: str) -> dict[str, Any]:
        out: dict[str, Any] = next(o for o in self.live()["objectives"] if o["id"] == oid)
        return out

    @property
    def status(self) -> str:
        out: str = self.view()["status"]
        return out

    def breaches(self, kind: str = "breach") -> list[dict[str, Any]]:
        return [b for b in self.svc.breaches(self.user, self.aid) if b["kind"] == kind]

    def report(self) -> dict[str, Any]:
        out: dict[str, Any] = self.svc.report(self.user, self.aid)
        return out

    def events(self, prefix: str = "challenge.") -> list[dict[str, Any]]:
        rows = self.store.events(self.acc, 0, 100_000)
        return [e for e in rows if e["type"].startswith(prefix)]


class Env:
    """One server: a store, a broker and a challenge service."""

    def __init__(self, store: Store | None = None) -> None:
        self.wall = Wall()
        self.store = store or Store(":memory:")
        if self.store.user_for_token("h-alice") is None:
            self.store.add_user(USER, "h-alice", T0)
            self.store.add_user(OTHER, "h-bob", T0)
        self.broker = Broker(self.store, [], None, self.wall)
        self.registry = MarketRegistry()
        self.svc = Challenges(self.broker, self.registry, Hub(), SECRET, self.wall)
