"""Competitions benchmark (not part of the test suite).

One real simulated market with N participants on it, every one holding a position with a stop
loss. The server advances ten times a second; at 120x each turn brings 12 simulated seconds of
every instrument. Timed: that turn for all participants together, the live standings, a
leaderboard of many thousand traders, and settling and finalizing the whole competition.

Run from backend/:  python -m tests.bench_competitions 10 50 100
"""

from __future__ import annotations

import sys
import tempfile
import time
from collections.abc import Callable
from decimal import Decimal
from pathlib import Path
from typing import Any

from soba.broker.requests import OrderRequest
from soba.broker.store import Store
from soba.competitions import markets
from soba.market.clock import SimClock
from tests.competitionkit import Arena, Live, definition
from tests.conftest import SECRET

TURNS = 60
SYMBOLS = ["SPX500", "NAS100", "XAUUSD", "EURUSD"]


def ms(fn: Callable[[], Any]) -> float:
    t = time.perf_counter()
    fn()
    return (time.perf_counter() - t) * 1000


def line(name: str, xs: list[float]) -> None:
    xs = sorted(xs)
    p95 = xs[min(len(xs) - 1, int(len(xs) * 0.95))]
    print(f"  {name:<38} median {xs[len(xs) // 2]:8.2f} ms   p95 {p95:8.2f} ms")


class Real(Arena):
    def build(self, d: Any, i: int, mid: str, solo: bool, until: int | None) -> Any:
        return markets.build(d, i, mid, SECRET, self.hub, self.wall, until)


def room(n: int, symbols: list[str]) -> None:
    print(f"{n} participants, {len(symbols)} instrument{'s' if len(symbols) > 1 else ''}")
    with tempfile.TemporaryDirectory() as tmp:
        d = definition(
            rounds=[{"id": "r1", "name": "R", "sessions": 1, "market": {"instruments": symbols}}],
            capacity={"min": 2, "max": 100},
        )
        a = Real(d, users=n, store=Store(str(Path(tmp) / "bench.db")))
        live: Live = a.started()
        r = live.room
        assert isinstance(r.rt.clock, SimClock)
        for u in a.users:
            q = r.rt.last_tick(symbols[0])
            f = r.rt.specs[symbols[0]].price_format
            req = OrderRequest(symbols[0], "buy", "market", Decimal(10),
                               stop_loss=f.format(int(q.bid * 0.98)))  # fmt: skip
            assert live.svc.broker.submit(u, live.account(u), req)["order"]["status"] == "pending"
        turn = []
        for _ in range(TURNS):
            a.wall.ms += 100
            r.published = a.wall.ms  # the standings are timed on their own below
            turn.append(ms(lambda: a.svc.step(r)))
        held = sum(bool(live.snapshot(u)["positions"]) for u in a.users[:5])
        assert held == min(5, n)
        line("one turn (100 ms of real time)", turn)
        line("live standings, every 2 s", [ms(lambda: a.svc.publish_standings(r)) for _ in "12345"])
        left = r.row.end_sim - r.rt.sim_now_ms

        def rest() -> None:
            wall = left // 120 + 200
            while wall > 0:
                a.wall.ms += min(wall, 20_000)
                wall -= 20_000
                a.svc.step(r)

        print(f"  {'all other turns together':<38} {ms(rest) / 1000:8.1f} s")
        print(f"  {'settling and finalizing':<38} {ms(lambda: a.wait(70_000)):8.0f} ms")
        assert live.status == "finalized"


def board(n: int) -> None:
    a = Arena(definition(format="duel"), users=1)
    with a.store.tx():
        for i in range(n):
            a.store.add_user(f"p{i}", f"t{i}", 0)
            a.store.execute(
                "INSERT INTO competition_ratings VALUES (?,?,?,?,?,?,?,?,?,?)",
                (f"p{i}", 1000 + (i * 7919) % 1500, 80, 0.06, 20, 10, 10, 0, None, a.wall.ms),
            )
    print(f"Leaderboard with {n} traders")
    first = ms(lambda: a.svc.boards.page("p7", "rating"))
    print(f"  {'first page, calculated anew':<38} {first:8.1f} ms")
    line("a page from the cache",
         [ms(lambda k=k: a.svc.boards.page("p7", "rating", offset=k * 50)) for k in range(20)])  # type: ignore[misc]  # fmt: skip


if __name__ == "__main__":
    for arg in sys.argv[1:] or ["10", "50"]:
        room(int(arg), SYMBOLS)
    board(20_000)
