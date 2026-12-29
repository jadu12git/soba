"""Test kit of the community: one real app per module, a fresh community per test.

Starting the app generates market history and takes seconds; a new ``Community`` on an empty
database takes milliseconds. People, accounts, trades and markets are real.
"""

from __future__ import annotations

import io
import itertools
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from soba.community.service import Community
from soba.main import create_app
from tests.conftest import FakeWall
from tests.test_api import make_settings

V = "/v1/community"
DEMO = "practice-demo"
HOUR = 3_600_000
DAY = 24 * HOUR
_names = itertools.count(1)


class Person:
    def __init__(self, kit: Kit, name: str, joined: bool = True, **profile: Any) -> None:
        self.kit = kit
        r = kit.client.post("/v1/auth/guest").json()
        self.id: str = r["user_id"]
        self.token: str = r["token"]
        self.h = {"Authorization": f"Bearer {self.token}"}
        self.name = f"{name}_{next(_names)}"
        self.account: str | None = None
        if joined:
            me = self.post("/me", {"username": self.name, "guidelines": 1}, 200)
            self.handle: str = me["card"]["handle"]
        if profile:
            self.patch("/me", profile)

    def call(self, method: str, path: str, body: Any, status: int, **headers: str) -> Any:
        url = path if path.startswith("/v1") else V + path
        r = self.kit.client.request(method, url, json=body, headers=self.h | headers)
        assert r.status_code == status, f"{method} {url}: {r.status_code} {r.text}"
        return r.json() if r.content and "json" in r.headers.get("content-type", "") else r

    def get(self, path: str, status: int = 200) -> Any:
        return self.call("GET", path, None, status)

    def post(self, path: str, body: Any = None, status: int = 201, **headers: str) -> Any:
        return self.call("POST", path, body, status, **headers)

    def put(self, path: str, body: Any, status: int = 200) -> Any:
        return self.call("PUT", path, body, status)

    def patch(self, path: str, body: Any, status: int = 200) -> Any:
        return self.call("PATCH", path, body, status)

    def delete(self, path: str, status: int = 204) -> Any:
        return self.call("DELETE", path, None, status)

    # ------------------------------------------------------------------------------- shortcuts
    def write(self, title: str = "A thought", body: str = "", status: int = 201, **kw: Any) -> Any:
        n = next(_names)
        data = {"type": "discussion", "title": title, "body": body or f"Some words, number {n}."}
        return self.post("/posts", data | kw, status)

    def say(self, post: str, body: str, status: int = 201, **kw: Any) -> Any:
        return self.post(f"/posts/{post}/comments", {"body": body} | kw, status)

    def react(self, post: str, reaction: str | None = "helpful", status: int = 200) -> Any:
        return self.put(f"/posts/{post}/reaction", {"reaction": reaction}, status)

    def follow(self, other: Person, on: bool = True) -> Any:
        return self.put(f"/people/{other.handle}/follow", {"on": on})

    def block(self, other: Person, on: bool = True) -> Any:
        return self.put(f"/people/{other.handle}/block", {"on": on})

    def ids(self, feed: str = "latest", **q: str) -> list[str]:
        query = "&".join(f"{k}={v}" for k, v in q.items())
        return [p["id"] for p in self.get(f"/feed/{feed}?{query}")["items"]]

    def chart(self, status: int = 201, **kw: Any) -> Any:
        return self.post(
            "/attachments/chart", {"market": DEMO, "symbol": "SBX", "tf": "5m"} | kw, status
        )

    def idea(self, title: str = "Rising swings", **kw: Any) -> Any:
        body = {"type": "idea", "title": title, "body": f"Idea {next(_names)} on this chart.",
                "attachments": [self.chart()["id"]]}  # fmt: skip
        return self.post("/posts", body | kw)

    def picture(self, purpose: str = "post", raw: bytes | None = None, status: int = 201) -> Any:
        r = self.kit.client.post(
            f"{V}/media?purpose={purpose}", content=raw or png(), headers=self.h
        )
        assert r.status_code == status, r.text
        return r.json()

    def trade(self, symbol: str = "SBX") -> str:
        """A finished simulated trade with a stop, through the broker. Returns the entry id."""
        if self.account is None:
            self.account = self.post("/v1/accounts", {"market": DEMO})["account"]["id"]
        acc = f"/v1/accounts/{self.account}"
        self.kit.advance()  # the broker refuses a price that is old
        bid = float(self.get(f"/v1/markets/{DEMO}/instruments/{symbol}/quote")["quote"]["bid"])
        self.post(f"{acc}/orders", {"symbol": symbol, "side": "buy", "type": "market",
                                    "quantity": "1", "stop_loss": f"{bid - 400:.1f}"})  # fmt: skip
        for _ in range(20):  # the fill comes with the next price, after the latency
            self.kit.advance(300)
            if found := self.get(acc)["positions"]:
                break
        assert found, self.get(f"{acc}/orders")
        (pos,) = found
        self.post(f"{acc}/positions/{pos['id']}/close", {}, 200)
        self.kit.advance()
        entry: str = self.get("/v1/journal/entries")["entries"][0]["id"]
        return entry


class Kit:
    def __init__(self, client: TestClient, wall: FakeWall) -> None:
        self.client, self.wall = client, wall
        self.state: Any = client.app.state  # type: ignore[attr-defined]
        self.svc: Community = self.state.community
        self.moderators: set[str] = set()

    def fresh(self, rate_factor: int = 50) -> None:
        s = self.state
        old = self.svc
        self.moderators = set()
        self.svc = Community(
            ":memory:", s.broker, s.registry, s.journal, s.analytics, s.academy, s.challenges,
            s.competitions, s.hub, frozenset(), self.wall, rate_factor,
        )  # fmt: skip
        self.svc.loop = old.loop
        self.svc.public_markets = frozenset({"global", DEMO})
        s.community = self.svc

    def person(self, name: str = "Ana", **profile: Any) -> Person:
        return Person(self, name, **profile)

    def moderator(self, name: str = "Mods") -> Person:
        p = Person(self, name.replace("Mod", "Judge"))
        self.svc.moderators = self.svc.moderators | {p.id}
        return p

    def advance(self, ms: int = 1000) -> None:
        self.wall.advance(ms)
        rt = self.state.registry.get(DEMO)
        self.client.portal.call(rt.advance)  # type: ignore[union-attr]

    def later(self, ms: int) -> None:
        """Real time passes without moving the market (much faster)."""
        self.wall.advance(ms)


def png(size: tuple[int, int] = (60, 40), fmt: str = "PNG", **kw: Any) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, (255, 122, 26)).save(out, fmt, **kw)
    return out.getvalue()


@pytest.fixture(scope="module")
def running() -> Iterator[Kit]:
    wall = FakeWall(1_797_156_000_000)
    app = create_app(make_settings(instruments=("SBX", "ARCZEN")), wall=wall)
    with TestClient(app) as client:
        kit = Kit(client, wall)
        kit.advance()
        yield kit


@pytest.fixture
def kit(running: Kit) -> Kit:
    running.fresh()
    return running
