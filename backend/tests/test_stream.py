"""WebSocket contract (P1-10, P1-11). The market is driven by a fake clock."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from soba.main import create_app
from soba.market.registry import MarketRegistry
from tests.conftest import FakeWall
from tests.test_api import make_settings

FORBIDDEN_KEYS = {"seed", "state", "regime", "params", "rng", "visits", "shocks"}


class Harness:
    def __init__(self, client: TestClient, wall: FakeWall) -> None:
        self.client = client
        self.wall = wall
        self.registry: MarketRegistry = client.app.state.registry  # type: ignore[attr-defined]

    def advance(self, wall_ms: int, market: str = "global") -> None:
        """Move the wall clock and let the market catch up, on the app's event loop."""
        self.wall.advance(wall_ms)
        rt = self.registry.get(market)
        assert rt is not None
        self.client.portal.call(rt.advance)  # type: ignore[union-attr]

    def sim_now(self, market: str = "global") -> int:
        rt = self.registry.get(market)
        assert rt is not None
        return rt.clock.now_ms()


@pytest.fixture
def harness(fake_wall: FakeWall) -> Iterator[Harness]:
    app = create_app(make_settings(max_subscriptions=3, max_pending_finals=50), wall=fake_wall)
    with TestClient(app) as client:
        yield Harness(client, fake_wall)


def recv(ws: WebSocketTestSession) -> dict[str, Any]:
    msg = ws.receive_json()
    assert isinstance(msg, dict)
    return msg


def subscribe_candles(
    ws: WebSocketTestSession,
    sid: str = "c1",
    tf: str = "1m",
    history: int = 5,
    market: str = "global",
) -> dict[str, Any]:
    ws.send_json(
        {
            "op": "subscribe",
            "channel": "candles",
            "id": sid,
            "market": market,
            "symbol": "SBX",
            "tf": tf,
            "history": history,
        }
    )
    assert recv(ws) == {"type": "subscribed", "id": sid, "simulated": True}
    snap = recv(ws)
    assert snap["type"] == "snapshot" and snap["id"] == sid and snap["seq"] == 0
    return snap


def assert_no_leak(msg: dict[str, Any], now: int) -> None:
    def walk(obj: Any) -> None:
        if isinstance(obj, dict):
            assert not (FORBIDDEN_KEYS & set(obj)), obj
            if "t" in obj:
                assert obj["t"] <= now
            for v in obj.values():
                walk(v)
        elif isinstance(obj, list):
            for v in obj:
                walk(v)

    walk(msg)


def test_snapshot_then_contiguous_updates(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_candles(ws, history=5)
        assert len(snap["candles"]) == 5
        forming_t = snap["forming"]["t"]
        assert_no_leak(snap, harness.sim_now())

        harness.advance(150_000)  # crosses two 1m boundaries
        msgs = [recv(ws) for _ in range(3)]
        assert [m["seq"] for m in msgs] == [1, 2, 3]
        assert [(m["candle"]["t"], m["final"]) for m in msgs] == [
            (forming_t, True),
            (forming_t + 60_000, True),
            (forming_t + 120_000, False),
        ]
        for m in msgs:
            assert_no_leak(m, harness.sim_now())

        harness.advance(1_000)
        m = recv(ws)
        assert m["seq"] == 4 and m["final"] is False and m["candle"]["t"] == forming_t + 120_000


def test_final_candle_matches_rest_history(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        subscribe_candles(ws, tf="5m")
        harness.advance(600_000)
        finals = []
        while True:
            m = recv(ws)
            if not m["final"]:
                break
            finals.append(m["candle"])
        rest = harness.client.get(
            f"/v1/markets/global/instruments/SBX/candles?tf=5m&limit={len(finals)}"
        ).json()["candles"]
        assert finals == rest


def test_quotes_channel(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        ws.send_json(
            {
                "op": "subscribe",
                "channel": "quotes",
                "id": "q",
                "market": "global",
                "symbol": "KITE",
            }
        )
        assert recv(ws)["type"] == "subscribed"
        snap = recv(ws)
        assert snap["quote"]["t"] == harness.sim_now()
        harness.advance(10_000)
        m = recv(ws)
        assert m == {"type": "quote", "id": "q", "seq": 1, "quote": m["quote"]}
        assert m["quote"]["t"] == harness.sim_now()  # coalesced to the latest tick
        assert float(m["quote"]["bid"]) < float(m["quote"]["ask"])


def test_unsubscribe_stops_updates(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        subscribe_candles(ws, "a")
        subscribe_candles(ws, "b", tf="1h")
        ws.send_json({"op": "unsubscribe", "id": "a"})
        assert recv(ws) == {"type": "unsubscribed", "id": "a"}
        harness.advance(2_000)
        m = recv(ws)
        assert m["id"] == "b" and m["seq"] == 1
        ws.send_json({"op": "ping"})
        assert recv(ws)["type"] == "pong"  # nothing from "a" arrived before the pong


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        ("not json", "bad_request"),
        (json.dumps([1, 2]), "bad_request"),
        (json.dumps({"op": "dance"}), "bad_request"),
        (json.dumps({"op": "subscribe", "channel": "candles", "id": "x"}), "bad_request"),
        (
            json.dumps(
                {
                    "op": "subscribe",
                    "channel": "candles",
                    "id": "x",
                    "market": "zzz",
                    "symbol": "SBX",
                    "tf": "1m",
                }
            ),
            "unknown_market",
        ),
        (
            json.dumps(
                {
                    "op": "subscribe",
                    "channel": "candles",
                    "id": "x",
                    "market": "global",
                    "symbol": "ZZZ",
                    "tf": "1m",
                }
            ),
            "unknown_symbol",
        ),
        (
            json.dumps(
                {
                    "op": "subscribe",
                    "channel": "candles",
                    "id": "x",
                    "market": "global",
                    "symbol": "SBX",
                    "tf": "7m",
                }
            ),
            "unknown_timeframe",
        ),
        (
            json.dumps(
                {
                    "op": "subscribe",
                    "channel": "candles",
                    "id": "bad id!",
                    "market": "global",
                    "symbol": "SBX",
                    "tf": "1m",
                }
            ),
            "bad_request",
        ),
        (
            json.dumps(
                {
                    "op": "subscribe",
                    "channel": "candles",
                    "id": "x",
                    "market": "global",
                    "symbol": "SBX",
                    "tf": "1m",
                    "history": 5000,
                }
            ),
            "bad_request",
        ),
        (json.dumps({"op": "unsubscribe", "id": "never"}), "unknown_subscription"),
        ("x" * 5000, "too_large"),
    ],
)
def test_bad_requests_get_errors_not_disconnects(harness: Harness, payload: str, code: str) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        ws.send_text(payload)
        m = recv(ws)
        assert m["type"] == "error" and m["code"] == code
        ws.send_json({"op": "ping"})
        assert recv(ws)["type"] == "pong"


def test_duplicate_id_and_subscription_limit(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        subscribe_candles(ws, "a")
        ws.send_json(
            {
                "op": "subscribe",
                "channel": "candles",
                "id": "a",
                "market": "global",
                "symbol": "SBX",
                "tf": "5m",
            }
        )
        assert recv(ws)["code"] == "duplicate_id"
        subscribe_candles(ws, "b")
        subscribe_candles(ws, "c")
        ws.send_json(
            {
                "op": "subscribe",
                "channel": "candles",
                "id": "d",
                "market": "global",
                "symbol": "SBX",
                "tf": "5m",
            }
        )
        assert recv(ws)["code"] == "too_many_subscriptions"


def test_slow_consumer_is_disconnected(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        subscribe_candles(ws)
        harness.advance(60 * 60_000)  # 60 closed 1m candles > limit of 50 pending
        with pytest.raises(WebSocketDisconnect) as exc:
            while True:
                recv(ws)
        assert exc.value.code == 4008


def test_fast_market_streams_in_simulated_time(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_candles(ws, market="practice-demo", tf="1m")
        harness.advance(2_000, market="practice-demo")  # 2 s wall = 120 s simulated at 60x
        msgs = [recv(ws) for _ in range(3)]
        assert [m["final"] for m in msgs] == [True, True, False]
        assert msgs[-1]["candle"]["t"] == snap["forming"]["t"] + 120_000
        for m in msgs:
            assert_no_leak(m, harness.sim_now("practice-demo"))


def test_heartbeat(fake_wall: FakeWall) -> None:
    app = create_app(make_settings(heartbeat_s=0.05, demo_markets=False), wall=fake_wall)
    with TestClient(app) as client, client.websocket_connect("/v1/stream") as ws:
        assert recv(ws)["type"] == "heartbeat"


def subscribe_orderflow(
    ws: WebSocketTestSession, sid: str = "of1", tf: str = "1m", history: int = 5, row: int = 0
) -> dict[str, Any]:
    ws.send_json(
        {
            "op": "subscribe",
            "channel": "orderflow",
            "id": sid,
            "market": "global",
            "symbol": "SBX",
            "tf": tf,
            "history": history,
            "row": row,
        }
    )
    assert recv(ws) == {"type": "subscribed", "id": sid, "simulated": True}
    snap = recv(ws)
    assert snap["type"] == "snapshot" and snap["channel"] == "orderflow" and snap["seq"] == 0
    return snap


def _volume(fp: dict[str, Any]) -> int:
    return sum(r[1] + r[2] for r in fp["rows"])


def test_orderflow_channel_matches_candles(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        candles = subscribe_candles(ws, sid="c", tf="5m", history=5)
        flow = subscribe_orderflow(ws, tf="5m", history=5)
        assert flow["row"] >= 1 and flow["row_size"]
        assert_no_leak(flow, harness.sim_now())
        assert [f["t"] for f in flow["footprints"]] == [c["t"] for c in candles["candles"]]
        for fp, c in zip(flow["footprints"], candles["candles"], strict=True):
            assert _volume(fp) == c["v"] and fp["complete"] is True
            prices = [float(r[0]) for r in fp["rows"]]
            assert prices == sorted(prices)
            assert float(c["l"]) - 1 < prices[0] <= float(c["l"])  # bottom row holds the low
        assert flow["forming"]["t"] == candles["forming"]["t"]

        harness.advance(400_000)  # closes the forming 5m candle
        by_type: dict[str, list[dict[str, Any]]] = {"candle": [], "orderflow": []}
        while not (by_type["candle"] and not by_type["candle"][-1]["final"]) or not (
            by_type["orderflow"] and not by_type["orderflow"][-1]["final"]
        ):
            m = recv(ws)
            by_type[m["type"]].append(m)
        assert [m["seq"] for m in by_type["orderflow"]] == list(
            range(1, len(by_type["orderflow"]) + 1)
        )
        for cm, fm in zip(by_type["candle"], by_type["orderflow"], strict=True):
            assert cm["final"] == fm["final"]
            assert cm["candle"]["t"] == fm["footprint"]["t"]
            assert cm["candle"]["v"] == _volume(fm["footprint"])
            assert_no_leak(fm, harness.sim_now())


def test_orderflow_fixed_row_and_errors(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_orderflow(ws, tf="15m", row=7, history=2)
        assert snap["row"] == 7
        for fp in snap["footprints"]:
            ticks = [round(float(r[0]) / 0.1) for r in fp["rows"]]  # SBX tick size is 0.1
            assert all(t % 7 == 0 for t in ticks)
        ws.send_json(
            {"op": "subscribe", "channel": "orderflow", "id": "x", "market": "global",
             "symbol": "SBX", "tf": "9m"}
        )  # fmt: skip
        err = recv(ws)
        assert err["type"] == "error" and err["code"] == "unknown_timeframe"
