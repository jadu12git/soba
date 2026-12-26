"""Deterministic fixtures for competition tests.

``Arena`` is one server with a hand-moved clock. Its competitions run on the challenge tests' fake
market: every price is written in the test, so scores, places and ratings can be checked by hand.
SPX500 is used most: 1 unit = 1 USD per index point and no commission.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any

from soba.broker.requests import OrderRequest
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.challenges.markets import PREROLL_MS, instrument_specs
from soba.competitions import repo
from soba.competitions import schema as s
from soba.competitions.markets import START
from soba.competitions.service import Competitions
from soba.market.registry import MarketRegistry
from soba.streaming.hub import Hub
from tests.brokerkit import Wall
from tests.challengekit import QUOTES, FakeRuntime
from tests.conftest import SECRET

MIN = 60_000
HOUR = 60 * MIN
SESSION = 1440 * MIN
ADMIN = "u-admin"


def definition(
    rules: list[dict[str, Any]] | None = None, *, format: str = "tournament", **kw: Any
) -> s.CompetitionDef:
    raw: dict[str, Any] = {
        "id": f"test-{format}",
        "version": 1,
        "name": f"Test {format}",
        "summary": "For tests",
        "description": "For tests",
        "format": format,
        "difficulty": "beginner",
        "skills": ["risk"],
        "learning_objectives": ["Test"],
        "account": {"balance": "100000", "leverage": 20},
        "speed": 120,
        "rounds": [
            {"id": "r1", "name": "Round 1", "sessions": 1,
             "market": {"instruments": ["SPX500", "NAS100"]}}
        ],
        "rules": rules
        or [{"id": "max", "type": "static_drawdown", "limit": {"unit": "pct", "value": "8"}}],
        "scoring": {"components": [
            {"id": "return", "weight": 40}, {"id": "drawdown", "weight": 30},
            {"id": "consistency", "weight": 20}, {"id": "compliance", "weight": 10},
        ]},
        "participation": {"min_trades": 1, "min_active_periods": 1},
        "capacity": {"min": 2, "max": 20},
    }  # fmt: skip
    if format in ("tournament", "championship"):
        raw["schedule"] = {"every": 60, "offset": 0, "opens": 59, "checkin": 10}
    if format == "practice":
        raw["ranked"] = False
        raw["schedule"] = {"every": 60, "offset": 0, "opens": 59, "checkin": 10}
    if format == "assessment":
        raw["attempts"] = 3
        raw["capacity"] = {"min": 1, "max": 1}
    if format == "duel":
        raw["capacity"] = {"min": 2, "max": 2}
    return s.from_json(raw | kw)


class Clock:
    """Simulated time = where the test has moved it."""

    def __init__(self, rt: Fake) -> None:
        self.rt, self.paused, self.speed = rt, True, 120.0

    def now_ms(self) -> int:
        return self.rt.sim_now_ms

    def freeze(self, sim: int) -> None:
        self.rt.sim_now_ms = sim


class Fake(FakeRuntime):
    def __init__(self, d: s.CompetitionDef, index: int, mid: str, sim: int) -> None:
        from soba.market.runtime import MarketConfig

        self.market_id = mid
        specs = instrument_specs(d.rounds[index].market, d.account)
        self.config = MarketConfig(mid, d.name, "competition", START - PREROLL_MS, specs)
        self.instance = f"{mid}:0:abc"
        self.specs = {x.symbol: x for x in specs}
        self.sim_now_ms = sim
        self.clock = Clock(self)  # type: ignore[assignment]
        self.listeners, self.candles, self.last = [], {}, {}
        self.quoted = {x: QUOTES[x] for x in self.specs}
        for sym in self.specs:
            self.last[sym] = self.make(sym, *QUOTES[sym].split("/"), seq=1, t=sim)


class Arena:
    def __init__(
        self, *defs: s.CompetitionDef, users: int = 3, store: Store | None = None,
        wall: Wall | None = None, **kw: Any,
    ) -> None:  # fmt: skip
        self.wall = wall or Wall()
        self.store = store or Store(":memory:")
        self.users = [f"u-{i}" for i in range(users)]
        for u in [*self.users, ADMIN]:
            if self.store.user_for_token(f"h-{u}") is None:
                self.store.add_user(u, f"h-{u}", self.wall.ms)
        self.broker = Broker(self.store, [], None, self.wall)
        self.hub = Hub()
        self.registry = MarketRegistry()
        self.markets: list[Fake] = []
        self.svc = Competitions(
            self.broker, self.registry, self.hub, SECRET, self.wall, admins=frozenset({ADMIN}),
            official={d.id: d for d in defs}, builder=self.build, **kw,
        )  # type: ignore[arg-type]  # fmt: skip

    def build(self, d: s.CompetitionDef, i: int, mid: str, solo: bool, until: int | None) -> Any:
        rt = Fake(d, i, mid, until or START)
        self.markets.append(rt)
        return rt

    # -------------------------------------------------------------------------------- time
    def wait(self, ms: int, step: int = 30_000) -> None:
        """Let real time pass; the loop runs like it would on the server."""
        while ms > 0:
            d = min(ms, step)
            self.wall.ms += d
            ms -= d
            self.svc.tick()

    def until(self, t: int) -> None:
        self.wait(max(0, t - self.wall.ms))

    # ------------------------------------------------------------------------- competitions
    def published(self, def_id: str = "") -> repo.Comp:
        self.svc.tick()
        rows = [
            c for c in repo.comps(self.store)
            if (not def_id or c.d.id == def_id) and c.status.value in ("published",
                                                                       "registration_open")
        ]  # fmt: skip
        self.until(rows[0].opens_at)
        return self.comp(rows[0].id)

    def join(self, c: repo.Comp, *users: str) -> None:
        for u in users or self.users:
            self.svc.register(u, c.id, c.fingerprint, True)

    def started(self, *users: str, def_id: str = "") -> Live:
        """A competition with everyone checked in and its market running."""
        c = self.published(def_id)
        who = users or tuple(self.users)
        self.join(c, *who)
        self.until(c.checkin_at)
        for u in who:
            self.svc.check_in(u, c.id)
        self.until(c.starts_at)
        return Live(self, c.id, who)

    def comp(self, cid: str) -> repo.Comp:
        c = repo.comp(self.store, cid)
        assert c is not None
        return c


class Live:
    """A running competition, seen by its participants."""

    def __init__(self, arena: Arena, cid: str, who: tuple[str, ...]) -> None:
        self.arena, self.id, self.who = arena, cid, who

    @property
    def svc(self) -> Competitions:
        return self.arena.svc

    @property
    def room(self) -> Any:
        return next(r for r in self.svc.rooms.values() if r.comp_id == self.id)

    @property
    def rt(self) -> Fake:
        return self.room.rt  # type: ignore[no-any-return]

    @property
    def status(self) -> str:
        return self.arena.comp(self.id).status.value

    def tick(self, dt: int = 1000, **quotes: str) -> None:
        """New prices for everybody at the same simulated moment."""
        room = self.room
        rt: Fake = room.rt
        t = rt.sim_now_ms + dt
        self.arena.wall.ms += max(1, dt // 120)
        rt.sim_now_ms = t
        for sym, q in (quotes or {"SPX500": self.price("SPX500")}).items():
            bid, _, ask = q.partition("/")
            k = rt.make(sym, bid, ask or bid, rt.last[sym].seq + 1, t)
            rt.last[sym], rt.quoted[sym] = k, q
            for fn in rt.listeners:
                fn(rt.market_id, sym, [k])
        room.turned = 0  # the test moved the clock; the server didn't stand still
        self.svc.step(room)

    def at(self, t: int, **quotes: str) -> None:
        """Prices at ``t`` ms after the start of the round."""
        self.tick(START + t - self.rt.sim_now_ms, **quotes)

    def price(self, sym: str) -> str:
        return self.rt.quoted[sym]

    def account(self, user: str) -> str:
        me = self.svc.views.detail(user, self.arena.comp(self.id))["me"]
        assert me["account_id"], me
        return str(me["account_id"])

    def order(self, user: str, qty: int | str = 100, side: str = "buy", **kw: Any) -> Any:
        kw = {"symbol": "SPX500", "type": "market"} | kw
        req = OrderRequest(side=side, quantity=Decimal(str(qty)), **kw)
        return self.svc.broker.submit(user, self.account(user), req)

    def close(self, user: str, symbol: str = "SPX500") -> None:
        aid = self.account(user)
        rows = self.svc.broker.snapshot(user, aid)["positions"]
        pos = next(p for p in rows if p["symbol"] == symbol)
        self.svc.broker.close_position(user, aid, pos["id"], None)

    def snapshot(self, user: str) -> dict[str, Any]:
        out: dict[str, Any] = self.svc.broker.snapshot(user, self.account(user))
        return out

    def finish(self, final: bool = True, **quotes: str) -> None:
        """Let the round run to its end, and the results become final."""
        d = self.arena.comp(self.id).d
        i = self.room.row.round
        self.at(d.rounds[i].sessions * SESSION, **quotes)
        self.svc.tick()
        if final:
            self.arena.wait(40_000)

    def table(self) -> list[dict[str, Any]]:
        return self.svc.standings(self.arena.comp(self.id))

    def row(self, user: str) -> dict[str, Any]:
        return next(r for r in self.table() if r["user"] == user)

    def part(self, user: str) -> repo.Part:
        ps = repo.parts(self.arena.store, self.id)
        return next(p for p in ps if p.user_id == user)


def fails(fn: Callable[[], Any]) -> str:
    """The error code of a refused request."""
    from soba.broker.errors import BrokerError

    try:
        fn()
    except BrokerError as e:
        return e.code
    raise AssertionError("the request was accepted")
