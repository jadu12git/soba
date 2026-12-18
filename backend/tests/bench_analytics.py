"""Performance-analytics benchmark (not part of the test suite).

Builds an account with N completed trades through the real broker and journal (hand-fed prices,
in-memory SQLite), reviews about 60% of them with tags, then times every analytics view: first
load (cold: rebuilds the trade dataset) and again (warm: cached until a record changes).

Run from backend/:  python -m tests.bench_analytics 100 1000 10000
"""

from __future__ import annotations

import random
import sys
import time
from collections.abc import Callable
from decimal import Decimal as D
from functools import partial
from typing import Any

from soba.analytics import report
from soba.analytics.service import Analytics
from soba.journal.service import Journal
from tests.brokerkit import USER, Sim

VIEWS = (
    "summary", "overview", "performance", "equity", "risk", "strategy", "market", "behavior",
    "learning", "insights", "calendar",
)  # fmt: skip


ADHERENCE = ("followed", "partly", "broke", "no_plan")


def build(n: int, seed: int = 7) -> tuple[Sim, Journal, Analytics, str, float]:
    rnd = random.Random(seed)
    s = Sim()
    j = Journal(s.store, s.broker, None, s.wall)
    a = Analytics(s.store, s.broker, j, None, s.wall)
    s.broker.add_listener(j.on_broker_events)
    s.broker.add_listener(a.recorder.on_broker_events)
    aid = s.account(balance="10000000", leverage=20)
    tags = [t["id"] for t in j.tags(USER) if t["kind"] == "mistake"][:6]
    pos_tags = [t["id"] for t in j.tags(USER) if t["kind"] == "positive"][:4]
    price = D("4800.0")
    t0 = time.perf_counter()
    for i in range(n):
        side = rnd.choice(("buy", "sell"))
        kw: dict[str, Any] = {}
        if rnd.random() < 0.75:
            off = D("30") if side == "buy" else D("-30")
            kw["stop_loss"] = price - off
        s.tick("SBX", f"{price:.1f}", f"{price + D('0.2'):.1f}")
        qty = rnd.choice((1, 1, 2, 3))
        s.order(aid, symbol="SBX", side=side, type="market", quantity=qty, **kw)
        for _ in range(rnd.randint(1, 6)):
            price += D(rnd.randint(-40, 40)) / 10
            price = max(D("100"), price)
            dt = rnd.randint(1000, 60_000)
            s.tick("SBX", f"{price:.1f}", f"{price + D('0.2'):.1f}", dt_ms=dt)
        pos = s.position(aid, "SBX")
        if pos is not None:
            s.broker.close_position(USER, aid, pos["id"])
        s.tick("SBX", f"{price:.1f}", f"{price + D('0.2'):.1f}")
        if i % 500 == 0 and i:
            print(f"  ... {i} trades", flush=True)
    build_s = time.perf_counter() - t0
    # reviews
    ents = []
    start = 0
    while True:
        page = j.list_entries(USER, {"account_id": aid, "limit": 200, "offset": start})["entries"]
        ents += page
        start += 200
        if len(page) < 200:
            break
    for e in ents:
        if rnd.random() < 0.6:
            tg = rnd.sample(tags, rnd.randint(0, 2)) + rnd.sample(pos_tags, rnd.randint(0, 1))
            j.save_review(
                USER,
                e["id"],
                {"plan_adherence": rnd.choice(ADHERENCE), "tag_ids": tg},
                True,
            )
    return s, j, a, aid, build_s


def timed(fn: Callable[[], object]) -> float:
    t = time.perf_counter()
    fn()
    return (time.perf_counter() - t) * 1000


def run(n: int) -> None:
    print(f"\n== {n} trades ==", flush=True)
    _s, _j, a, aid, build_s = build(n)
    q = {"account_id": aid}
    a.loader._cache.clear()
    a._hcache.clear()
    cold = timed(lambda: a.overview(USER, q))
    trades = a.overview(USER, q)["stats"]["trades"]
    print(f"built {trades} trades in {build_s:.1f} s; overview cold {cold:.0f} ms")
    for v in VIEWS:
        fn = getattr(a, v)
        a._hcache.clear()  # each view's own work, not another view's cached history
        first = timed(partial(fn, USER, q))
        again = min(timed(partial(fn, USER, q)) for _ in range(3))
        print(f"  {v:<12} {first:8.1f} ms first, {again:8.1f} ms repeated")
    print(f"  {'drill-down':<12} {timed(lambda: a.trades(USER, q | {'r_bucket': '2'})):8.1f} ms")
    ms = timed(lambda: a.overview(USER, q | {"direction": "long", "symbol": "SBX"}))
    print(f"  {'filtered':<12} {ms:8.1f} ms (overview, 2 trade filters)")
    out = {"json": report.dumps, "csv": report.to_csv, "html": report.to_html}
    for fmt, render in out.items():

        def make(render: Callable[[dict[str, Any]], str] = render) -> str:
            return render(report.build(a, USER, q, list(report.SECTIONS)))

        ms = timed(make)
        print(f"  report {fmt:<5} {ms:8.1f} ms (all sections)")
    body = {"filters": q, "risk_pcts": [0.5, 1.0], "trades": 100, "paths": 500}
    ms = timed(lambda: a.simulate(USER, body))
    print(f"  simulate     {ms:8.1f} ms (500 sequences x 100 trades, 2 risk levels)")


def main(sizes: list[int]) -> None:
    for n in sizes:
        run(n)


if __name__ == "__main__":
    main([int(x) for x in sys.argv[1:]] or [100])
