"""Randomised check of the broker's bookkeeping rules.

A seeded random trader places market, limit, stop and stop-limit orders (with and without stop
loss / take profit / trailing stops), modifies and cancels them, closes positions in full and in
part, and lets prices wander and sometimes jump (gaps). After every step the account must still
obey the rules that hold no matter what happened:

* the balance equals the sum of the ledger, and the trades + fills rebuild it (reconcile);
* equity = balance + open P&L, free margin = equity - used margin - reserved margin;
* positions have a positive quantity that is a multiple of the quantity step;
* every protective order (stop loss / take profit) belongs to an open position;
* the account's event numbers have no gaps;
* the balance never goes below zero (negative-balance protection);
* a restart (a new broker on the same database) shows exactly the same account.

Seeds are fixed, so a failure is reproducible. Rejections are fine (the random trader often
asks for silly things); the rules above must hold anyway.
"""

from __future__ import annotations

import random
from decimal import Decimal
from pathlib import Path

import pytest

from soba.broker.errors import BrokerError
from soba.broker.store import Store
from soba.market.depth import Depth, Level, build_depth
from tests.brokerkit import USER, FakeMarket, Sim

SYMBOLS = ("SBX", "OREX", "KITE")


class ThinBookMarket(FakeMarket):
    """The real depth model, made ten times thinner, so partial fills happen all the time."""

    def depth(self, symbol: str, seq: int, bid: int, ask: int) -> Depth:
        spec = self.specs[symbol]
        step = spec.trading.quantity_step
        d = build_depth(spec, b"invariants" * 4, seq, bid, ask)

        def thin(levels: tuple[Level, ...]) -> tuple[Level, ...]:
            return tuple(Level(lv.price, max(step, (lv.size / 10 // step) * step)) for lv in levels)

        return Depth(seq, thin(d.bids), thin(d.asks))


class Walk:
    """Random bid/ask paths in whole ticks; occasionally a gap of many ticks."""

    def __init__(self, sim: Sim, rng: random.Random) -> None:
        self.sim, self.rng = sim, rng
        self.mid: dict[str, int] = {}
        self.size: dict[str, Decimal] = {}
        for s in SYMBOLS:
            spec = sim.market.specs[s]
            self.size[s] = spec.tick_size
            self.mid[s] = spec.initial_price_ticks

    def price(self, symbol: str, ticks: int) -> str:
        size = self.size[symbol]
        return str((Decimal(ticks) * size).quantize(size))

    def step(self, symbol: str) -> None:
        r = self.rng.random()
        move = self.rng.randint(-60, 60) if r < 0.05 else self.rng.randint(-6, 6)  # 5% gaps
        self.mid[symbol] = max(10, self.mid[symbol] + move)
        spread = self.rng.randint(1, 4)
        bid = self.mid[symbol]
        self.sim.tick(symbol, self.price(symbol, bid), self.price(symbol, bid + spread))

    def near(self, symbol: str, lo: int, hi: int) -> str:
        return self.price(symbol, max(1, self.mid[symbol] + self.rng.randint(lo, hi)))


def act(sim: Sim, walk: Walk, aid: str, rng: random.Random) -> None:
    """One random trading action. Rejected or invalid requests are part of the test."""
    snap = sim.snap(aid)
    sym = rng.choice(SYMBOLS)
    spec = sim.market.specs[sym]
    step = spec.trading.quantity_step
    qty = step * rng.randint(1, 3) * (10 if step < 1 else 1)
    roll = rng.random()
    try:
        if roll < 0.40:
            kind = rng.choice(("market", "market", "limit", "stop", "stop_limit"))
            side = rng.choice(("buy", "sell"))
            up = 1 if side == "buy" else -1
            kw: dict[str, object] = {"symbol": sym, "side": side, "type": kind, "quantity": qty}
            if kind == "limit":
                kw["limit_price"] = (
                    walk.near(sym, -20 * up, 2 * up) if up > 0 else walk.near(sym, -2, 20)
                )
            if kind in ("stop", "stop_limit"):
                kw["stop_price"] = walk.near(sym, 2, 20) if up > 0 else walk.near(sym, -20, -2)
            if kind == "stop_limit":
                kw["limit_price"] = walk.near(sym, 3, 25) if up > 0 else walk.near(sym, -25, -3)
            if rng.random() < 0.6:
                kw["stop_loss"] = walk.near(sym, -40, -8) if up > 0 else walk.near(sym, 8, 40)
            if rng.random() < 0.5:
                kw["take_profit"] = walk.near(sym, 8, 40) if up > 0 else walk.near(sym, -40, -8)
            if rng.random() < 0.15 and "stop_loss" in kw:
                kw["trailing"] = ("ticks", str(rng.randint(5, 30)))
            sim.order(aid, key=f"k{rng.random()}", **kw)
        elif roll < 0.55 and snap["positions"]:
            p = rng.choice(snap["positions"])
            part = None
            if rng.random() < 0.4:
                ps = sim.market.specs[p["symbol"]].trading.quantity_step
                part = max(ps, (Decimal(p["quantity"]) / 2 // ps) * ps)
            sim.broker.close_position(USER, aid, p["id"], part)
        elif roll < 0.70 and snap["positions"]:
            p = rng.choice(snap["positions"])
            long = p["direction"] == "long"
            s = p["symbol"]
            sim.protect(
                aid,
                p["id"],
                stop_loss=walk.near(s, -40, -5) if long else walk.near(s, 5, 40),
                take_profit=walk.near(s, 5, 40) if long else walk.near(s, -40, -5),
            )
        elif roll < 0.80 and snap["orders"]:
            o = rng.choice(snap["orders"])
            sim.broker.cancel_order(USER, aid, o["id"])
        elif roll < 0.85:
            sim.broker.close_all(USER, aid, True, None)
    except BrokerError:
        pass  # an invalid request is answered with an error and must change nothing


def check(sim: Sim, aid: str) -> dict[str, object]:
    snap = sim.snap(aid)
    a = snap["account"]
    rec = sim.broker.reconcile(USER, aid)
    assert rec["balanced"], rec
    bal, unr, eq = Decimal(a["balance"]), Decimal(a["unrealized_pnl"]), Decimal(a["equity"])
    assert eq == bal + unr
    free = Decimal(a["free_margin"])
    assert free == eq - Decimal(a["used_margin"]) - Decimal(a["reserved_margin"])
    assert bal >= 0
    open_ids = set()
    for p in snap["positions"]:
        q = Decimal(p["quantity"])
        step = sim.market.specs[p["symbol"]].trading.quantity_step
        assert q > 0 and q % step == 0, p
        open_ids.add(p["id"])
    qty = {p["id"]: Decimal(p["quantity"]) for p in snap["positions"]}
    for o in snap["orders"]:
        if o["role"] in ("stop_loss", "take_profit"):
            assert o["position_id"] in open_ids, o
            assert Decimal(o["remaining_quantity"]) == qty[o["position_id"]], o
    seqs = [e["seq"] for e in sim.store.events(aid, 0, 1_000_000)]
    assert seqs == list(range(1, len(seqs) + 1))
    return snap


@pytest.mark.parametrize("book", ["touch", "thin"])
@pytest.mark.parametrize("seed", [1, 2, 3, 4, 5, 6])
def test_random_trading_keeps_the_books_straight(seed: int, book: str, tmp_path: Path) -> None:
    rng = random.Random(seed)
    # "touch": unlimited size at the best price; "thin": a real but thin order book
    market = ThinBookMarket() if book == "thin" else FakeMarket()
    sim = Sim(Store(tmp_path / "b.db"), market)
    aid = sim.account(
        balance=str(rng.choice((2000, 10000, 50000))), leverage=rng.choice((5, 20, 100))
    )
    walk = Walk(sim, rng)
    for s in SYMBOLS:
        walk.step(s)
    for i in range(300):
        act(sim, walk, aid, rng)
        walk.step(rng.choice(SYMBOLS))
        snap = check(sim, aid)
        if i % 100 == 99:
            # A restart must show exactly the same account. The server saves the latest prices
            # when it shuts down (main.py), so open positions keep their value.
            sim.broker.save_marks()
            again = sim.reopen()
            assert again.snap(aid) == snap
            sim = walk.sim = again  # the old broker is gone: only the new one sees prices
    trades_seen = len(sim.trades(aid))
    assert trades_seen >= 5  # the random trader really traded
