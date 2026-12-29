"""Personal practice markets: speed, pause, step, restart, privacy."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient

from soba.broker.errors import BrokerError
from soba.broker.requests import OrderRequest
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.main import create_app
from soba.market.candles import Timeframe
from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.registry import MarketRegistry
from soba.practice.scenarios import DIFFICULTIES, SCENARIOS, params
from soba.practice.service import IDLE_MS, MAX_LIVE, PracticeMarkets
from tests.conftest import SECRET, FakeWall
from tests.test_api import make_settings

T = 1_797_156_000_000
CFG = {"scenario": "balanced", "difficulty": "intermediate", "instruments": ["SBX"],
       "history_days": 1, "speed": 60}  # fmt: skip


class NullHub:
    listeners = 1

    def publish_latest(self, topic: Any, item: Any) -> None: ...
    def publish_final(self, topic: Any, item: Any) -> None: ...
    def subscriber_count(self, topic: Any = None) -> int:
        return self.listeners


class World:
    def __init__(self, store: Store | None = None, secret: bytes = SECRET, ms: int = T) -> None:
        self.wall = FakeWall(ms)
        self.store = store or Store(":memory:")
        if self.store.user_for_token("h") is None:
            self.store.add_user("usr_a", "h", T)
            self.store.add_user("usr_b", "h2", T)
        self.hub = NullHub()
        self.broker = Broker(self.store, [], None, self.wall)
        self.svc = PracticeMarkets(
            self.broker, MarketRegistry(), self.hub, secret, DEFAULT_INSTRUMENTS, self.wall
        )

    def new(self, user: str = "usr_a", **kw: Any) -> dict[str, Any]:
        return self.svc.create(user, "My market", CFG | kw)

    def run(self, mid: str, ms: int, every: int = 50) -> None:
        for _ in range(ms // every):
            self.wall.advance(every)
            self.svc.step(self.svc.live[mid])

    def order(self, m: dict[str, Any], **kw: Any) -> dict[str, Any]:
        base = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": Decimal(1)}
        return self.broker.submit("usr_a", m["accounts"][0], OrderRequest(**(base | kw)))


def candles(w: World, mid: str) -> list[Any]:
    return w.svc.live[mid].rt.closed_candles("SBX", Timeframe.M1, 5000)


def test_speed_pause_and_step() -> None:
    w = World()
    m = w.new()
    start = m["sim"]
    w.run(m["id"], 1000)
    assert w.svc.live[m["id"]].rt.sim_now_ms - start == pytest.approx(60_000, abs=1000)
    v = w.svc.control("usr_a", m["id"], paused=True)
    w.run(m["id"], 2000)
    assert w.svc.live[m["id"]].rt.sim_now_ms == v["sim"]
    one = w.svc.advance("usr_a", m["id"], "tick")
    assert one["sim"] - v["sim"] <= 1000 and one["sim"] % 1000 == 0
    bar = w.svc.advance("usr_a", m["id"], "5m")
    assert bar["sim"] % 300_000 == 0 and 0 < bar["sim"] - one["sim"] <= 300_000
    w.svc.control("usr_a", m["id"], speed=600, paused=False)
    w.run(m["id"], 1000)
    assert w.svc.live[m["id"]].rt.sim_now_ms - bar["sim"] == pytest.approx(600_000, abs=1000)
    with pytest.raises(BrokerError):  # stepping is for a paused market
        w.svc.advance("usr_a", m["id"], "tick")
    with pytest.raises(BrokerError):
        w.svc.control("usr_a", m["id"], speed=1000)


def test_speed_changes_neither_prices_nor_fills() -> None:
    """The same market at 60x and at 600x: identical candles, identical fills."""
    results = []
    for speed in (60, 600):
        w = World()
        real = w.svc.draw(CFG | {"speed": speed})
        rt = w.svc.build("prc-" + "ab" * 12, "Same", real)
        m = w.svc.open("usr_a", rt, real, False)
        w.svc.control("usr_a", m["id"], paused=True)
        q = w.broker.quotes.get(m["id"], "SBX")
        assert q is not None
        fmt = w.svc.live[m["id"]].rt.specs["SBX"].price_format
        w.order(m, stop_loss=fmt.format(q.bid - 300), take_profit=fmt.format(q.ask + 300))
        w.svc.control("usr_a", m["id"], paused=False)
        w.run(m["id"], 600_000 * 6 // speed)
        fills = [(x["price_ticks"], x["sim_t"], x["reason"]) for x in w.store.rows(
            "SELECT price_ticks, sim_t, reason FROM executions ORDER BY sim_t, rowid")]  # fmt: skip
        results.append((candles(w, m["id"])[-50:], fills))
    assert results[0] == results[1] and len(results[0][1]) >= 1


def test_every_market_is_new_and_only_its_owner_can_use_it() -> None:
    w = World()
    a, b = w.new(), w.new()
    assert a["id"] != b["id"] and candles(w, a["id"]) != candles(w, b["id"])
    for call in (
        lambda: w.svc.control("usr_b", a["id"], speed=1),
        lambda: w.svc.advance("usr_b", a["id"], "tick"),
        lambda: w.svc.end("usr_b", a["id"]),
        lambda: w.broker.create_account("usr_b", a["id"]),
    ):
        with pytest.raises(BrokerError) as e:
            call()
        assert e.value.status == 404
    for _ in range(MAX_LIVE - 2):
        w.new()
    with pytest.raises(BrokerError) as e:
        w.new()
    assert e.value.code == "too_many_markets"
    w.new("usr_b")


def test_surprise_stays_hidden_until_the_end() -> None:
    w = World()
    m = w.new(scenario="surprise")
    assert m["blind"] and m["scenario"] is None
    text = json.dumps(w.svc.list("usr_a"))
    assert "genesis" not in text and "instance" not in text
    done = w.svc.end("usr_a", m["id"])
    assert done["scenario"] in SCENARIOS


def test_ending_closes_at_the_current_price_and_keeps_records() -> None:
    w = World()
    m = w.new()
    w.order(m)
    w.run(m["id"], 500)
    assert w.broker.snapshot("usr_a", m["accounts"][0])["positions"]
    w.svc.end("usr_a", m["id"])
    snap = w.broker.snapshot("usr_a", m["accounts"][0])
    assert not snap["positions"] and snap["account"]["status"] == "closed"
    assert w.broker.trades("usr_a", m["accounts"][0], None, 10, 0)[0]["exit_reason"] == (
        "market_ended"
    )
    assert w.broker.reconcile("usr_a", m["accounts"][0])["balanced"]


def test_a_restart_continues_the_same_market_paused() -> None:
    w = World()
    m = w.new()
    w.run(m["id"], 3000)
    w.order(m)
    w.run(m["id"], 100)  # filled, and the server dies before the next save
    before = candles(w, m["id"])
    pos = w.broker.snapshot("usr_a", m["accounts"][0])["positions"]
    assert pos
    again = World(w.store, ms=w.wall.ms + 3_600_000)
    assert again.svc.list("usr_a")["markets"][0]["loading"]
    with pytest.raises(BrokerError) as e:
        again.svc.control("usr_a", m["id"], paused=False)
    assert e.value.code == "market_loading"
    again.svc.recover_all()
    v = again.svc.list("usr_a")["markets"][0]
    assert v["paused"] and not v["loading"]
    assert again.broker.snapshot("usr_a", m["accounts"][0])["positions"][0]["id"] == pos[0]["id"]
    again.svc.control("usr_a", m["id"], paused=False)
    again.run(m["id"], 2000)
    after = candles(again, m["id"])
    assert after[: len(before)] == before and len(after) > len(before)


def test_after_a_restart_only_the_markets_of_people_who_are_back_are_built() -> None:
    w = World()
    mine, other = w.new(), w.new(user="usr_b")
    again = World(w.store, ms=w.wall.ms + 1000)

    async def go() -> None:
        task = asyncio.create_task(again.svc.run_forever())
        await asyncio.sleep(0.05)
        assert again.svc.recovering == {mine["id"], other["id"]}
        again.svc.list("usr_a")
        for _ in range(600):
            if mine["id"] in again.svc.live:
                break
            await asyncio.sleep(0.05)
        task.cancel()
        await again.svc.shutdown()

    asyncio.run(go())
    assert (
        again.svc.recovering == {other["id"]}
        and not again.svc.list("usr_a")["markets"][0]["loading"]
    )


def test_a_market_whose_secret_is_gone_settles_its_account() -> None:
    w = World()
    m = w.new()
    w.order(m)
    w.run(m["id"], 1500)
    w.broker.save_marks()
    again = World(w.store, secret=b"\x02" * 32)
    again.svc.recover_all()
    assert again.svc.list("usr_a")["markets"][0]["status"] == "lost"
    snap = again.broker.snapshot("usr_a", m["accounts"][0])
    assert not snap["positions"] and snap["account"]["status"] == "closed"


def test_nobody_watching_pauses_it() -> None:
    w = World()
    m = w.new(speed=1)
    w.hub.listeners = 0
    w.run(m["id"], IDLE_MS + 2000, every=1000)
    assert w.svc.list("usr_a")["markets"][0]["paused"]


def test_scenarios_and_difficulties_change_parameters_only() -> None:
    base = DEFAULT_INSTRUMENTS[0].params
    seen = {repr(params(base, s, d)) for s in SCENARIOS for d in DIFFICULTIES}
    assert len(seen) == len(SCENARIOS) * len(DIFFICULTIES)
    assert params(base, "balanced", "intermediate") == base


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    app = create_app(make_settings(instruments=("SBX", "KITE")), wall=FakeWall(T))
    with TestClient(app) as c:
        yield c


def test_api(client: TestClient) -> None:
    h = {"Authorization": f"Bearer {client.post('/v1/auth/guest').json()['token']}"}
    other = {"Authorization": f"Bearer {client.post('/v1/auth/guest').json()['token']}"}
    opts = client.get("/v1/practice/options").json()
    assert {s["id"] for s in opts["scenarios"]} == {"surprise", *SCENARIOS}
    body = {"name": "Mine", "instruments": ["SBX", "KITE"], "scenario": "trending",
            "history_days": 1, "speed": 10}  # fmt: skip
    assert client.post("/v1/practice/markets", json=body | {"instruments": ["NOPE"]},
                       headers=h).status_code == 422  # fmt: skip
    m = client.post("/v1/practice/markets", json=body, headers=h).json()
    assert m["speed"] == 10 and not m["paused"] and len(m["accounts"]) == 1
    listed = {x["id"] for x in client.get("/v1/markets").json()["markets"]}
    assert m["id"] not in listed
    url = f"/v1/practice/markets/{m['id']}"
    assert client.patch(url, json={"speed": 600}, headers=other).status_code == 404
    v = client.patch(url, json={"paused": True, "name": "New name"}, headers=h).json()
    assert v["paused"] and v["name"] == "New name"
    assert client.post(f"{url}/step", json={"unit": "1m"}, headers=h).status_code == 200
    # shared markets have no such control, whatever their id
    for mid in ("global", "practice-demo"):
        r = client.patch(f"/v1/practice/markets/{mid}", json={"speed": 1}, headers=h)
        assert r.status_code == 422
    assert client.post(f"{url}/end", headers=h).json()["status"] == "ended"
    assert client.patch(url, json={"speed": 1}, headers=h).json()["code"] == "market_ended"
