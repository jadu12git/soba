"""Deterministic fixtures for broker tests: a fake market and hand-written quotes.

Tests feed exact bid/ask prices, so every expected number can be worked out by hand.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from soba.broker.requests import OrderRequest, ProtectionRequest, TrailingRequest
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.market.depth import Depth, Level
from soba.market.engine import Tick
from soba.market.instruments import DEFAULT_INSTRUMENTS, InstrumentSpec

USER = "usr_alice"
OTHER = "usr_bob"
T0 = 1_797_156_000_000


class FakeMarket:
    def __init__(self, market_id: str = "test", instance: str = "test:0:abc") -> None:
        self.market_id = market_id
        self.instance = instance
        self.kind = "personal"
        self.specs: dict[str, InstrumentSpec] = {s.symbol: s for s in DEFAULT_INSTRUMENTS}
        self.now = T0
        self.is_paused = False

    def sim_now(self) -> int:
        return self.now

    def paused(self) -> bool:
        return self.is_paused


class DepthMarket(FakeMarket):
    """A fake market with a hand-written order book: ``sizes[symbol]`` are the sizes of the
    levels from the best price outwards, one tick apart, the same on both sides."""

    def __init__(self, sizes: dict[str, list[str]], **kw: Any) -> None:
        super().__init__(**kw)
        self.sizes = {k: [Decimal(x) for x in v] for k, v in sizes.items()}

    def depth(self, symbol: str, seq: int, bid: int, ask: int) -> Depth:
        sizes = self.sizes[symbol]
        return Depth(
            seq,
            tuple(Level(bid - i, s) for i, s in enumerate(sizes)),
            tuple(Level(ask + i, s) for i, s in enumerate(sizes)),
        )


class Wall:
    def __init__(self) -> None:
        self.ms = T0

    def __call__(self) -> int:
        return self.ms


class Sim:
    def __init__(self, store: Store | None = None, market: FakeMarket | None = None) -> None:
        self.wall = Wall()
        self.market = market or FakeMarket()
        self.store = store or Store(":memory:")
        if self.store.user_for_token("h-alice") is None:
            self.store.add_user(USER, "h-alice", T0)
            self.store.add_user(OTHER, "h-bob", T0)
        self.broker = Broker(self.store, [self.market], None, self.wall)
        self.seq: dict[str, int] = {}

    def reopen(self) -> Sim:
        """A new broker on the same database (a backend restart)."""
        s = Sim.__new__(Sim)
        s.wall, s.market, s.store, s.seq = self.wall, self.market, self.store, self.seq
        s.broker = Broker(self.store, [self.market], None, self.wall)
        return s

    def tick(self, symbol: str, bid: str, ask: str, dt_ms: int = 1000) -> Tick:
        spec = self.market.specs[symbol]
        fmt = spec.price_format
        self.market.now += dt_ms
        self.wall.ms += dt_ms
        seq = self.seq.get(symbol, 0) + 1
        self.seq[symbol] = seq
        b, a = fmt.to_ticks(bid), fmt.to_ticks(ask)
        t = Tick(seq, self.market.now, b, a, (a + b) // 2, 10, 5)
        self.broker.on_ticks(self.market.market_id, symbol, [t])
        return t

    def account(self, balance: str = "10000", leverage: int = 20, user: str = USER) -> str:
        snap = self.broker.create_account(
            user, self.market.market_id, "Test", Decimal(balance), leverage
        )
        aid: str = snap["account"]["id"]
        return aid

    def order(
        self, aid: str, user: str = USER, key: str | None = None, **kw: Any
    ) -> dict[str, Any]:
        if "quantity" in kw and kw["quantity"] is not None:
            kw["quantity"] = Decimal(str(kw["quantity"]))
        if "trailing" in kw and isinstance(kw["trailing"], tuple):
            kw["trailing"] = TrailingRequest(kw["trailing"][0], Decimal(kw["trailing"][1]))
        out: dict[str, Any] = self.broker.submit(user, aid, OrderRequest(**kw), key)
        return out

    def protect(self, aid: str, pid: str, **kw: Any) -> dict[str, Any]:
        trailing = kw.pop("trailing", None)
        if isinstance(trailing, tuple):
            trailing = TrailingRequest(trailing[0], Decimal(trailing[1]))
        fields = set(kw)
        if trailing is not None:
            fields.add("trailing")
        req = ProtectionRequest(frozenset(fields), trailing=trailing, **kw)
        out: dict[str, Any] = self.broker.set_protection(USER, aid, pid, req)
        return out

    def snap(self, aid: str) -> dict[str, Any]:
        out: dict[str, Any] = self.broker.snapshot(USER, aid)
        return out

    def summary(self, aid: str) -> dict[str, Any]:
        return self.snap(aid)["account"]

    def position(self, aid: str, symbol: str) -> dict[str, Any] | None:
        for p in self.snap(aid)["positions"]:
            if p["symbol"] == symbol:
                return dict(p)
        return None

    def ledger(self, aid: str) -> list[tuple[str, str]]:
        rows = self.broker.ledger(USER, aid, None, 1000, 0)
        return [(r["type"], r["amount"]) for r in reversed(rows)]

    def trades(self, aid: str) -> list[dict[str, Any]]:
        return list(reversed(self.broker.trades(USER, aid, None, 1000, 0)))
