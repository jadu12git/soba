"""Community benchmark (not part of the test suite).

A community in a file, filled through the same services the API uses: people who follow each other,
posts spread over 60 days, comments and reactions. Timed over HTTP inside one process (so without
a network): reading, searching and writing.
The people and texts are generated for the measurement and exist only in a temporary file.

Run from backend/:  python -m tests.bench_community 1000 5000
"""

from __future__ import annotations

import random
import sys
import tempfile
import time
from collections.abc import Callable
from typing import Any

from fastapi.testclient import TestClient

from soba.community.catalog import TAGS
from soba.community.service import Community
from soba.main import create_app
from tests.communitykit import DEMO, Kit
from tests.conftest import FakeWall
from tests.test_api import make_settings

PEOPLE = 200
WORDS = [
    "structure", "swing", "higher", "lower", "spread", "stop", "target", "risk", "plan", "journal",
    "patience", "range", "breakout", "candle", "volume", "average", "entry", "exit", "review",
    "question", "evidence", "scenario", "drawdown", "size", "session",
]  # fmt: skip
DAY = 86_400_000


def line(name: str, fn: Callable[[], Any], n: int = 30) -> None:
    xs = []
    for _ in range(n):
        t = time.perf_counter()
        fn()
        xs.append((time.perf_counter() - t) * 1000)
    xs.sort()
    print(f"  {name:<44} median {xs[n // 2]:7.1f} ms   p95 {xs[int(n * 0.95)]:7.1f} ms")


def words(rnd: random.Random, n: int) -> str:
    return " ".join(rnd.choice(WORDS) for _ in range(n))


def run(posts: int) -> None:
    rnd, start = random.Random(7), 1_797_156_000_000
    wall = FakeWall(start - 60 * DAY)
    app = create_app(make_settings(instruments=("SBX",)), wall=wall)
    with tempfile.TemporaryDirectory() as tmp, TestClient(app) as client:
        kit = Kit(client, wall)
        s = kit.state
        kit.svc = s.community = svc = Community(
            f"{tmp}/bench.db", s.broker, s.registry, s.journal, s.analytics, s.academy,
            s.challenges, s.competitions, s.hub, frozenset(), wall, 1_000_000,
        )  # fmt: skip
        svc.loop = None  # nobody listens while it is being filled
        svc.public_markets = frozenset({"global", DEMO})
        tags = list(TAGS)[:8]
        people = [kit.person("Bench") for _ in range(PEOPLE)]
        for p in people:
            for q in rnd.sample(people, 15):
                if p is not q:
                    svc.people.follow(p.id, q.handle)
        t0, ids = time.perf_counter(), []
        for i in range(posts):
            wall.ms = start - 60 * DAY + i * 60 * DAY // posts
            who = rnd.choice(people).id
            b = {"type": "question" if i % 5 == 0 else "discussion", "body": words(rnd, 60),
                 "title": f"{words(rnd, 5)} {i}", "tags": [rnd.choice(tags)]}  # fmt: skip
            pid = svc.posts.create(who, b)["id"]
            ids.append(pid)
            if i % 4 == 0:
                for q in rnd.sample(people, 3):
                    svc.talk.add(q.id, pid, {"body": words(rnd, 20)})
                    if q.id != who:
                        svc.talk.react(q.id, "post", pid, "helpful")
        wall.ms = start
        took = time.perf_counter() - t0
        print(f"{PEOPLE} people, {posts} posts, filled in {took:.0f} s")
        me, busy = people[0], ids[-1]
        for n in range(200):
            svc.talk.add(people[n % PEOPLE].id, busy, {"body": f"{words(rnd, 15)} {n}"})
        line("Home, recommended", lambda: me.get("/feed/discover"))
        line("Home, newest", lambda: me.get("/feed/latest"))
        line("Following", lambda: me.get("/feed/following"))
        line("Explore", lambda: me.get("/explore"))
        line("Search, a common word", lambda: me.get("/search?q=structure"))
        line("Search, two words", lambda: me.get("/search?q=patience+drawdown"))
        line("One post", lambda: me.get(f"/posts/{busy}"))
        line("Its comments (200 in total)", lambda: me.get(f"/posts/{busy}/comments"))
        line("A profile", lambda: me.get(f"/people/{people[1].handle}"))
        line("Write a post", lambda: me.write(body=words(rnd, 60)))
        line("Write a comment", lambda: me.say(busy, words(rnd, 20)))
        line("Share a frozen chart", lambda: me.chart())


if __name__ == "__main__":
    for arg in sys.argv[1:] or ["1000", "5000"]:
        run(int(arg))
