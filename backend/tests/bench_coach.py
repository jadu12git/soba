"""AI coach benchmark (not part of the test suite).

What SOBA itself costs around a language model: preparing a question, running the tools, checking
the answer, storing it, and whether four answers at once hold up the event loop that also moves the
markets. The model here is scripted and answers at once, so **no number says anything about the
speed, price or quality of a real one**. Those are measured per answer by the usage records.

Run from backend/:  python -m tests.bench_coach
"""

from __future__ import annotations

import asyncio
import sys
import threading
import time
from typing import Any

from tests.coach_actor import Actor
from tests.coach_eval.runner import EMA, PLAN, soba
from tests.coachkit import Student, World, chart_file, trade_file


def line(name: str, xs: list[float], extra: str = "") -> None:
    xs = sorted(xs)
    p95 = xs[min(len(xs) - 1, int(len(xs) * 0.95))]
    mid = xs[len(xs) // 2]
    print(f"{name:<44} median {mid:7.1f} ms   p95 {p95:7.1f} ms   n {len(xs):>4}   {extra}")


def questions(eid: str) -> list[tuple[str, str, str, list[dict[str, Any]]]]:
    return [
        ("a term, one tool", "general", "What is balance and equity?", []),
        ("this chart, three tools", "chart", "What does this chart show?",
         [chart_file(indicators=[EMA])]),
        ("figures of all trades", "performance", "My performance figures?", []),
        ("trade review, six tools", "trade", "Please review this trade with me.",
         [trade_file(eid)]),
    ]  # fmt: skip


def one(world: World, s: Student, actor: Actor, eid: str, rounds: int) -> None:
    for name, mode, text, files in questions(eid):
        times, sent, turns = [], 0, 0
        for _ in range(rounds):
            world.app.advance(61_000)
            before, t0 = len(actor.requests), time.perf_counter()
            m = s.ask(text, *files, mode=mode)
            times.append((time.perf_counter() - t0) * 1000)
            assert m["status"] == "done", m
            reqs = actor.requests[before:] or actor.requests[-1:]
            turns = m["data"]["steps"].__len__()
            sent = max(len(r.instructions) + len(r.situation) + len(repr(r.tools))
                       + len(repr(r.items)) for r in reqs)  # fmt: skip
        line(name, times, f"{turns} tools, largest request {sent / 1000:.0f}k characters")


async def lag(stop: threading.Event, out: list[float]) -> None:
    while not stop.is_set():
        t0 = time.perf_counter()
        await asyncio.sleep(0.005)
        out.append((time.perf_counter() - t0 - 0.005) * 1000)


def loop_lag(world: World, people: list[tuple[Student, str]], seconds: float) -> None:
    portal = world.app.client.portal
    assert portal is not None
    for label, busy in (
        ("event loop, nobody asks", False),
        ("event loop, 4 answers at once", True),
    ):
        stop, xs, done = threading.Event(), [], [0]
        world.app.advance(61_000)
        probe = portal.start_task_soon(lag, stop, xs)
        end = time.perf_counter() + seconds

        def ask(s: Student, eid: str, end: float = end, done: list[int] = done) -> None:
            qs = questions(eid)
            while time.perf_counter() < end:
                _, mode, text, files = qs[done[0] % len(qs)]
                s.ask(text, *files, mode=mode)
                done[0] += 1

        ts = [threading.Thread(target=ask, args=p) for p in people] if busy else []
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        time.sleep(max(0.0, end - time.perf_counter()))
        stop.set()
        probe.result()
        line(label, xs, f"max {max(xs):.1f} ms, {done[0]} answers in {seconds:.0f} s")


def main(trades: int) -> None:
    actor = Actor()
    with soba(actor) as world:
        world.coach.settings = world.coach.meter.s = type(world.coach.settings)(
            per_minute=100_000, daily_user_tokens=10**9, daily_user_deep=10**6
        )
        people = []
        for i in range(4):
            s = world.student()
            s.allow("trades", "accounts", "journal", "chart")
            acc = s.account()
            eid = s.trade(acc, plan=PLAN)
            for _ in range(trades - 1 if i == 0 else 0):
                s.trade(acc, hold=500)
            people.append((s, eid))
        print(f"One person with {trades} trades, scripted model without any delay\n")
        one(world, people[0][0], actor, people[0][1], 12)
        print()
        loop_lag(world, people, 6)


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 60)
