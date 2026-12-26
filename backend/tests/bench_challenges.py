"""Trading Challenges benchmark (not part of the test suite).

Runs N challenge attempts at the same time in one server process, each with four account rules
and an open position on its own hand-fed market, and times what one price update costs: the
broker's valuation, the rule check, the equity history and the saved state. It then times the
slower reads (dashboard, timeline, report) and one real simulated market.

Run from backend/:  python -m tests.bench_challenges 1 10 100
"""

from __future__ import annotations

import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from soba.broker.store import Store
from soba.challenges import catalog, markets
from soba.streaming.hub import Hub
from tests.brokerkit import T0
from tests.challengekit import Env, Kit, amount, definition, rule
from tests.conftest import SECRET

TICKS = 200
RULES = [
    rule("daily_loss", limit=amount(2000)),
    rule("static_drawdown", limit=amount(5000)),
    rule("trailing_drawdown", limit=amount(3000)),
    rule("eod_trailing_drawdown", limit=amount(4000)),
]


def ms(fn: Callable[[], Any]) -> float:
    t = time.perf_counter()
    fn()
    return (time.perf_counter() - t) * 1000


def line(name: str, xs: list[float]) -> None:
    xs = sorted(xs)
    p95 = xs[min(len(xs) - 1, int(len(xs) * 0.95))]
    print(f"  {name:<34} median {xs[len(xs) // 2]:8.2f} ms   p95 {p95:8.2f} ms")


def concurrent(n: int) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        env = Env(Store(str(Path(tmp) / "bench.db")))
        kits = []
        for i in range(n):
            user = f"u{i}"
            env.store.add_user(user, f"h{i}", T0)
            k = Kit(definition(RULES), env=env, user=user)
            k.buy(10)
            kits.append(k)
        each: list[float] = []
        t0 = time.perf_counter()
        for step in range(TICKS):
            price = f"{5000 + (step % 40) * 0.5:.1f}"
            for k in kits:
                each.append(ms(lambda k=k, price=price: k.tick(SPX500=price)))  # type: ignore[misc]
        total = time.perf_counter() - t0
        print(f"\n{n} attempts at once, {TICKS} price updates each")
        line("one price update, one attempt", each)
        print(f"  {'updates handled per second':<34} {len(each) / total:8.0f}")
        some = kits[:20]
        line("dashboard", [ms(k.view) for k in some])
        line("equity chart data", [ms(lambda k=k: k.svc.equity(k.user, k.aid, 1)) for k in some])  # type: ignore[misc]
        for k in some:
            k.svc.withdraw(k.user, k.aid, True)
            k.tick(SPX500="5000.0")
        line("report of an ended attempt", [ms(k.report) for k in some])
        assert all(k.status == "withdrawn" for k in some)


def real_market() -> None:
    d = catalog.load()["evaluation-100k"]
    print("\nOne real market (The $100K Evaluation, 3 instruments)")
    made: list[Any] = []
    print(f"  {'build with history':<34} {ms(lambda: made.append(build(d))):15.0f} ms")
    rt = made[0]
    hour = [ms(lambda: rt.advance(rt.sim_now_ms + 3_600_000)) for _ in range(12)]
    line("one simulated hour", hour)


def build(d: Any) -> Any:
    return markets.build(d, 0, "chl-bench", SECRET, Hub(), lambda: T0, 60)


if __name__ == "__main__":
    for arg in sys.argv[1:] or ["1", "10", "100"]:
        concurrent(int(arg))
    real_market()
