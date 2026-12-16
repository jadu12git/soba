"""Brokerage REST + WebSocket contract, against the real app and its synthetic market."""

from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from soba.main import create_app
from soba.market.registry import MarketRegistry
from tests.conftest import FakeWall
from tests.test_api import make_settings

MARKET = "practice-demo"


class App:
    def __init__(self, client: TestClient, wall: FakeWall) -> None:
        self.client = client
        self.wall = wall
        self.registry: MarketRegistry = client.app.state.registry  # type: ignore[attr-defined]
        r = client.post("/v1/auth/guest")
        assert r.status_code == 201
        self.token = r.json()["token"]
        self.h = {"Authorization": f"Bearer {self.token}"}

    def advance(self, wall_ms: int = 1000) -> None:
        """Move the wall clock; the market generates live ticks and the broker sees each one."""
        self.wall.advance(wall_ms)
        rt = self.registry.get(MARKET)
        assert rt is not None
        self.client.portal.call(rt.advance)  # type: ignore[union-attr]

    def get(self, path: str) -> Any:
        r = self.client.get(path, headers=self.h)
        assert r.status_code == 200, r.text
        return r.json()

    def post(self, path: str, body: dict[str, Any], **headers: str) -> Any:
        return self.client.post(path, json=body, headers=self.h | headers)


@pytest.fixture
def app(fake_wall: FakeWall) -> Iterator[App]:
    application = create_app(make_settings(), wall=fake_wall)
    with TestClient(application) as client:
        a = App(client, fake_wall)
        a.advance()  # first live quotes
        yield a


def new_account(app: App, **kw: Any) -> str:
    r = app.post("/v1/accounts", {"market": MARKET} | kw)
    assert r.status_code == 201, r.text
    aid: str = r.json()["account"]["id"]
    return aid


def test_auth_required_and_ownership(app: App) -> None:
    assert app.client.get("/v1/accounts").status_code == 401
    bad = app.client.get("/v1/accounts", headers={"Authorization": "Bearer soba_nope"})
    assert bad.status_code == 401 and bad.json()["code"] == "unauthorized"
    aid = new_account(app)
    other = app.client.post("/v1/auth/guest").json()["token"]
    r = app.client.get(f"/v1/accounts/{aid}", headers={"Authorization": f"Bearer {other}"})
    assert r.status_code == 404  # someone else's account looks like a missing one


def test_account_defaults_and_specs(app: App) -> None:
    aid = new_account(app)
    acc = app.get(f"/v1/accounts/{aid}")["account"]
    assert acc["balance"] == "10000.00" and acc["equity"] == "10000.00"
    assert acc["margin_level"] is None and acc["margin_level_note"] == "no margin in use"
    assert acc["type"] == "practice" and acc["simulated"] is True
    specs = app.get(f"/v1/markets/{MARKET}/trading-specs")["instruments"]
    sbx = next(i for i in specs if i["symbol"] == "SBX")
    assert sbx["tick_value"] == "1" and sbx["max_leverage"] == "20"
    assert sbx["quantity_unit"] == "contract" and "stop_limit" in sbx["order_types"]
    arc = next(i for i in specs if i["symbol"] == "ARCZEN")
    assert (arc["quote_currency"], arc["conversion_rate"]) == ("ZND", "1")
    r = app.post("/v1/accounts", {"market": MARKET, "leverage": 7})
    assert r.status_code == 422 and r.json()["code"] == "invalid_leverage"


def test_trade_round_trip_over_rest(app: App) -> None:
    aid = new_account(app)
    quote = app.get(f"/v1/markets/{MARKET}/instruments/SBX/quote")["quote"]
    body = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"}
    pv = app.post(f"/v1/accounts/{aid}/orders/preview", body).json()
    assert pv["valid"] and pv["estimated_price"] == quote["ask"]
    r = app.post(f"/v1/accounts/{aid}/orders", body, **{"Idempotency-Key": "abc"})
    assert r.status_code == 201 and r.json()["order"]["status"] == "pending"
    again = app.post(f"/v1/accounts/{aid}/orders", body, **{"Idempotency-Key": "abc"}).json()
    assert again["replayed"] and again["order"]["id"] == r.json()["order"]["id"]
    app.advance()
    snap = app.get(f"/v1/accounts/{aid}")
    (pos,) = snap["positions"]
    ex = app.get(f"/v1/accounts/{aid}/executions")["executions"]
    assert len(ex) == 1 and Decimal(ex[0]["price"]) == Decimal(pos["avg_entry_price"])
    # protection checked against the current bid
    bid = float(pos["mark_price"])
    r = app.client.patch(
        f"/v1/accounts/{aid}/positions/{pos['id']}/protection",
        json={"stop_loss": f"{bid - 50:.1f}", "take_profit": f"{bid + 50:.1f}"},
        headers=app.h,
    )
    assert r.status_code == 200, r.text
    assert len(app.get(f"/v1/accounts/{aid}")["orders"]) == 2
    r = app.post(f"/v1/accounts/{aid}/positions/{pos['id']}/close", {})
    assert r.status_code == 200 and r.json()["role"] == "close"
    app.advance()
    snap = app.get(f"/v1/accounts/{aid}")
    assert snap["positions"] == [] and snap["orders"] == []
    (trade,) = app.get(f"/v1/accounts/{aid}/trades")["trades"]
    assert trade["exit_reason"] == "manual"
    csv = app.client.get(f"/v1/accounts/{aid}/trades.csv", headers=app.h)
    assert csv.status_code == 200 and csv.text.startswith("id,symbol,direction")
    led = app.get(f"/v1/accounts/{aid}/ledger")["entries"]
    assert [e["type"] for e in reversed(led)][:2] == ["initial_capital", "commission"]
    assert app.get(f"/v1/accounts/{aid}/reconcile")["balanced"] is True


def test_errors_are_problem_json(app: App) -> None:
    aid = new_account(app)
    r = app.post(f"/v1/accounts/{aid}/orders", {"symbol": "SBX", "side": "up", "quantity": "1"})
    assert r.status_code == 422 and r.headers["content-type"] == "application/problem+json"
    r = app.post(f"/v1/accounts/{aid}/positions/close-all", {"confirm": False})
    assert r.status_code == 422 and r.json()["code"] == "confirmation_required"
    r = app.client.delete(f"/v1/accounts/{aid}/orders/ord_missing", headers=app.h)
    assert r.status_code == 404


def subscribe_account(ws: WebSocketTestSession, aid: str, token: str) -> dict[str, Any]:
    ws.send_json(
        {"op": "subscribe", "channel": "account", "id": "a1", "account": aid, "token": token}
    )
    assert ws.receive_json()["type"] == "subscribed"
    snap: dict[str, Any] = ws.receive_json()
    assert snap["type"] == "snapshot" and snap["channel"] == "account"
    return snap


def test_scenario_6_websocket_disconnect_and_recover(app: App) -> None:
    aid = new_account(app)
    quote = app.get(f"/v1/markets/{MARKET}/instruments/SBX/quote")["quote"]
    with app.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_account(ws, aid, app.token)
        assert snap["account"]["balance"] == "10000.00"
        app.post(f"/v1/accounts/{aid}/orders", {"symbol": "SBX", "side": "buy", "quantity": "1"})
        msgs = [ws.receive_json() for _ in range(3)]
        assert any(m["type"] == "account_event" for m in msgs)
        last_seq = max(m["event"]["seq"] for m in msgs if m["type"] == "account_event")
    # disconnected: a market order and a far limit fill while nobody watches
    ask = float(quote["ask"])
    app.post(
        f"/v1/accounts/{aid}/orders",
        {
            "symbol": "SBX",
            "side": "buy",
            "type": "limit",
            "quantity": "1",
            "limit_price": f"{ask + 500:.1f}",
        },
    )
    for _ in range(3):
        app.advance()
    with app.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_account(ws, aid, app.token)
    assert len(snap["positions"]) == 1 and snap["positions"][0]["quantity"] == "2"
    assert snap["orders"] == []
    missed = app.get(f"/v1/accounts/{aid}/events?after={last_seq}")["events"]
    assert missed[0]["seq"] == last_seq + 1 and missed[-1]["seq"] == snap["event_seq"]
    assert sum(1 for e in missed if e["type"] == "execution") == 2


def test_account_channel_rejects_bad_token(app: App) -> None:
    aid = new_account(app)
    with app.client.websocket_connect("/v1/stream") as ws:
        ws.send_json(
            {"op": "subscribe", "channel": "account", "id": "a1", "account": aid, "token": "x"}
        )
        msg = ws.receive_json()
        assert msg["type"] == "error" and msg["code"] == "unauthorized"


def test_scenario_8_chart_activity_does_not_touch_the_account(app: App) -> None:
    aid = new_account(app)
    app.post(f"/v1/accounts/{aid}/orders", {"symbol": "SBX", "side": "buy", "quantity": "1"})
    app.advance()
    before = app.get(f"/v1/accounts/{aid}")
    # what the chart does: other timeframes, candle types use these read-only endpoints
    for tf in ("1m", "5m", "1h", "1d"):
        app.get(f"/v1/markets/{MARKET}/instruments/SBX/candles?tf={tf}&limit=50")
        app.get(f"/v1/markets/{MARKET}/instruments/SBX/orderflow?tf={tf}&limit=5")
    after = app.get(f"/v1/accounts/{aid}")
    assert after["positions"] == before["positions"] and after["orders"] == before["orders"]
    assert after["account"]["balance"] == before["account"]["balance"]


def test_stats_follow_closed_trades_and_periods(app: App) -> None:
    aid = new_account(app)
    st = app.get(f"/v1/accounts/{aid}/stats")
    assert st["trades"] == 0 and st["period_number"] == 1
    body = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"}
    assert app.post(f"/v1/accounts/{aid}/orders", body).status_code == 201
    app.advance()
    (pos,) = app.get(f"/v1/accounts/{aid}")["positions"]
    app.post(f"/v1/accounts/{aid}/positions/{pos['id']}/close", {})
    app.advance()
    (trade,) = app.get(f"/v1/accounts/{aid}/trades")["trades"]
    st = app.get(f"/v1/accounts/{aid}/stats")
    assert st["trades"] == 1 and st["net_pnl"] == trade["net_pnl"]
    assert st["curve"][-1]["sim_t"] == trade["closed_sim"]
    first = st["period_id"]
    assert app.post(f"/v1/accounts/{aid}/reset", {"confirm": True}).status_code == 200
    assert app.get(f"/v1/accounts/{aid}/stats")["trades"] == 0
    assert app.get(f"/v1/accounts/{aid}/stats?period={first}")["trades"] == 1
    r = app.client.get(f"/v1/accounts/{aid}/stats?period=nope", headers=app.h)
    assert r.status_code == 404


def test_order_detail_has_history_and_fills(app: App) -> None:
    aid = new_account(app)
    body = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"}
    oid = app.post(f"/v1/accounts/{aid}/orders", body).json()["order"]["id"]
    app.advance()
    d = app.get(f"/v1/accounts/{aid}/orders/{oid}")
    assert d["status"] == "filled"
    assert [h["to"] for h in d["history"]][-2:] == ["pending", "filled"]
    (fill,) = d["fills"]
    assert fill["order_id"] == oid and fill["quantity"] == "1"
    other = new_account(app)
    r = app.client.get(f"/v1/accounts/{other}/orders/{oid}", headers=app.h)
    assert r.status_code == 404
