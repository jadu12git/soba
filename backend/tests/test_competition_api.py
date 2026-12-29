"""Competitions through the real app: REST contract, live channel, real markets, and what the
journal, the analytics and the Academy make of a result."""

from __future__ import annotations

import json
import time
from typing import Any

from soba.competitions.service import Competitions
from tests.test_broker_api import (  # noqa: F401 (fixture)
    App,
    app,
    new_account,
    subscribe_account,
)

V = "/v1/competitions"
CFG = {
    "name": "API club", "instruments": ["SPX500"], "start_in": 5, "participants": 3,
    "require_stop": False, "risk_per_trade": 0, "speed": 240,
}  # fmt: skip


class Person:
    def __init__(self, app: App) -> None:  # noqa: F811
        self.app = app
        self.token = app.client.post("/v1/auth/guest").json()["token"]
        self.h = {"Authorization": f"Bearer {self.token}"}

    def get(self, path: str, status: int = 200) -> Any:
        r = self.app.client.get(path, headers=self.h)
        assert r.status_code == status, r.text
        return r.json()

    def post(self, path: str, body: Any = None, status: int = 200) -> Any:
        r = self.app.client.post(path, json=body, headers=self.h)
        assert r.status_code == status, r.text
        return r.json()

    def order(self, acc: str, side: str, qty: str) -> None:
        body = {"symbol": "SPX500", "side": side, "type": "market", "quantity": qty}
        self.post(f"/v1/accounts/{acc}/orders", body, 201)


def svc(app: App) -> Competitions:  # noqa: F811
    c: Competitions = app.client.app.state.competitions  # type: ignore[attr-defined]
    return c


def wait(app: App, ms: int, step: int = 20_000) -> None:  # noqa: F811
    """Move the wall clock and let the service work, as its own loop would."""
    while ms > 0:
        d = min(ms, step)
        app.wall.advance(d)
        ms -= d
        app.client.portal.call(svc(app).pump)  # type: ignore[union-attr]


def until(app: App, fn: Any, step: int = 1000) -> None:  # noqa: F811
    """Wait for work in the background threads (building a market)."""
    end = time.monotonic() + 60
    while not fn():
        assert time.monotonic() < end, "it took too long"
        time.sleep(0.05)
        wait(app, step)


def private(app: App) -> tuple[Person, Person, dict[str, Any]]:  # noqa: F811
    x, y = Person(app), Person(app)
    c = x.post(f"{V}/private", {"config": CFG}, 201)
    seen = y.get(f"{V}/private/lookup?code={c['code']}")
    body = {
        "code": c["code"],
        "fingerprint": seen["definition"]["fingerprint"],
        "accept_rules": True,
    }
    y.post(f"{V}/private/join", body)
    wait(app, 240_000 - 10_000)
    for p in (x, y):
        if p.get(f"{V}/{c['id']}")["can"]["check_in"]:
            p.post(f"{V}/{c['id']}/checkin")
    until(app, lambda: x.get(f"{V}/{c['id']}")["status"] == "active", 5000)
    return x, y, x.get(f"{V}/{c['id']}")


def test_catalog_shows_real_competitions_only(app: App) -> None:  # noqa: F811
    assert app.client.get(f"{V}/catalog").status_code == 401
    wait(app, 2000)
    cat = app.get(f"{V}/catalog")
    names = {i["def_id"] for i in cat["items"]}
    assert {"gold-masters", "assess-defense", "first-run"} <= names
    assert all(i["count"] == 0 for i in cat["items"])  # nobody is invented
    gold = next(i for i in cat["items"] if i["def_id"] == "gold-masters")
    d = app.get(f"{V}/{gold['id']}")
    assert d["definition"]["rule_list"] and d["definition"]["policies"]
    only = app.get(f"{V}/catalog?ranked=false&format=practice")["items"]
    assert only and all(not i["ranked"] for i in only)
    assert app.get(f"{V}/overview")["path"]["next"] == "lessons"
    boards = app.get(f"{V}/boards")["boards"]
    assert {b["id"] for b in boards} >= {"rating", "risk", "instrument:XAUUSD"}
    assert all(b["total"] == 0 for b in boards)
    for b in boards:
        assert app.get(f"{V}/boards/{b['id']}")["method"]
    assert app.client.get(f"{V}/nope", headers=app.h).status_code == 404


def test_a_private_competition_over_rest_and_websocket(app: App) -> None:  # noqa: F811
    x, y, d = private(app)
    cid, z = d["id"], Person(app)
    ax, ay = (p.get(f"{V}/{cid}")["me"]["account_id"] for p in (x, y))
    market = d["me"]["market_id"]
    assert ax != ay and market == y.get(f"{V}/{cid}")["me"]["market_id"]
    # A stranger sees nothing of it.
    z.get(f"{V}/{cid}", 404)
    z.get(f"{V}/{cid}/standings", 404)
    z.get(f"/v1/accounts/{ax}", 404)
    assert market not in json.dumps(z.get("/v1/markets"))

    x.order(ax, "buy", "20")
    y.order(ay, "sell", "20")
    wait(app, 4000, 1000)
    fx, fy = (p.get(f"/v1/accounts/{a}/executions")["executions"][0] for p, a in ((x, ax), (y, ay)))
    assert fx["sim_t"] == fy["sim_t"] and fx["price"] > fy["price"]  # ask and bid, one moment

    with app.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_account(ws, ax, x.token)["account"]
        assert snap["competition"]["competition_id"] == cid and snap["type"] == "competitive"
        ws.send_json({"op": "subscribe", "channel": "competitions", "id": "c1",
                      "competition": cid, "token": z.token})  # fmt: skip
        assert _next(ws, "error")["code"] == "not_found"
        ws.send_json({"op": "subscribe", "channel": "competitions", "id": "c2",
                      "competition": cid, "token": y.token})  # fmt: skip
        first = _next(ws, "snapshot")
        assert first["standings"]["provisional"] and first["competition"]["id"] == cid
        wait(app, 5000, 1000)
        m = _next(ws, "competition")
        while m["kind"] != "standings":
            m = _next(ws, "competition")
        assert len(m["data"]["rows"]) == 2 and "user" not in m["data"]["rows"][0]

    wait(app, d["ends_at"] - app.wall() + 5000, 10_000)
    wait(app, 90_000, 10_000)
    t = x.get(f"{V}/{cid}/standings")
    assert t["status"] == "finalized" and not t["provisional"] and t["total"] == 2
    assert not x.get(f"/v1/accounts/{ax}")["positions"]
    rx = x.get(f"{V}/results")["items"][0]
    rep = x.get(f"{V}/results/{rx['participant_id']}")
    assert rep["financial"]["starting_balance"] == "50000.00" and rep["rounds"][0]["equity"]
    assert rep["season_points"] is None and rep["rating"] is None
    y.get(f"{V}/results/{rx['participant_id']}", 404)
    a, b = (r["handle"] for r in t["rows"])
    assert x.get(f"{V}/{cid}/compare?a={a}&b={b}")["text"]

    # The journal and the analytics know it by its own scopes only.
    j, pid = "/v1/journal/entries", rx["participant_id"]
    assert x.get(j)["total"] == 0
    for scope in (ax, f"entry:{pid}", f"contest:{cid}", "competitions"):
        assert x.get(f"{j}?account_id={scope}")["total"] == 1, scope
        got = x.get(f"/v1/analytics/performance?account_id={scope}")
        assert got["meta"]["trades"] == 1, scope
    y.get(f"{j}?account_id=entry:{pid}", 404)
    assert x.get("/v1/analytics/performance")["meta"]["trades"] == 0
    assert x.get(f"{V}/links")["accounts"][ax]["competition_id"] == cid


def _next(ws: Any, type_: str) -> dict[str, Any]:
    for _ in range(200):
        m: dict[str, Any] = ws.receive_json()
        if m["type"] == type_:
            return m
    raise AssertionError(f"no {type_}")


def test_results_cannot_be_sent_or_changed_by_a_client(app: App) -> None:  # noqa: F811
    """There is no route for it, extra fields are refused and the broker keeps its rules."""
    x, _, d = private(app)
    cid, me = d["id"], d["me"]
    acc = me["account_id"]
    call = app.client.request
    for method, path, body in [
        ("PUT", f"{V}/{cid}/standings", {"score": 100}),
        ("POST", f"{V}/{cid}/score", {"score": 100}),
        ("POST", f"{V}/results/{me['participant_id']}", {"score": 100}),
        ("POST", f"{V}/{cid}/withdraw", {"confirm": True, "score": 100}),
        ("PUT", f"{V}/profile", {"rating": 3000}),
        ("POST", f"{V}/admin/competitions/{cid}/cancel", {"reason": "because I am losing"}),
        ("GET", f"{V}/admin/queue", None),
        ("POST", f"/v1/accounts/{acc}/reset", {"confirm": True, "initial_balance": "1000000"}),
        ("PUT", f"/v1/accounts/{acc}/risk-settings", {"max_leverage": 100}),
        ("PUT", f"/v1/accounts/{acc}/name", {"name": "Mine"}),
        ("PUT", f"/v1/accounts/{acc}/archived", {"archived": True}),
        ("PATCH", f"/v1/practice/markets/{me['market_id']}", {"speed": 600}),
        ("POST", f"/v1/practice/markets/{me['market_id']}/step", {"unit": "1h"}),
        ("POST", "/v1/accounts", {"market": me["market_id"]}),
        ("POST", f"/v1/challenges/attempts/{acc}/begin", {}),
    ]:
        r = call(method, path, json=body, headers=x.h)
        assert r.status_code in (404, 405, 409, 422, 403), (path, r.status_code, r.text)
    assert x.get(f"{V}/{cid}")["me"]["status"] == "active"
    assert x.get(f"/v1/accounts/{acc}")["account"]["balance"] == "50000.00"


def test_no_route_gives_prices_from_the_future(app: App) -> None:  # noqa: F811
    x, _, d = private(app)
    market = d["me"]["market_id"]
    rt = svc(app).rooms[market].rt
    wait(app, 3000, 1000)
    now = rt.sim_now_ms
    m = f"/v1/markets/{market}/instruments/SPX500"
    far = now + 6 * 3_600_000
    for path in (
        f"{m}/candles?tf=1m&limit=500",
        f"{m}/candles?tf=1m&limit=500&before={far}",
        f"{m}/candles?tf=1h&limit=500&before={far}",
    ):
        r = app.client.get(path, headers=x.h)
        if r.status_code != 200:
            continue
        for c in r.json()["candles"]:
            assert c["t"] <= now
    assert app.client.get(f"{m}/candles?tf=1m&limit=5", headers=x.h).status_code == 200
    with app.client.websocket_connect("/v1/stream") as ws:
        ws.send_json({"op": "subscribe", "channel": "candles", "id": "k", "market": market,
                      "symbol": "SPX500", "tf": "1m", "history": 1000})  # fmt: skip
        snap = _next(ws, "snapshot")
        assert all(c["t"] <= now for c in snap["candles"])
        assert snap["forming"] is None or snap["forming"]["t"] <= now
    everything = json.dumps([x.get(f"{V}/{d['id']}"), x.get(f"{V}/{d['id']}/events"),
                             x.get(f"{m}/quote")])  # fmt: skip
    for word in ("seed", "volatility_regime", "instance", "secret"):
        assert word not in everything


def test_an_assessment_reaches_the_academy_once(app: App) -> None:  # noqa: F811
    x = Person(app)
    wait(app, 2000)
    items = x.get(f"{V}/catalog?format=practice")["items"]
    c = next(i for i in items if i["mode"] == "solo")
    d = x.get(f"{V}/{c['id']}")
    body = {"fingerprint": d["definition"]["fingerprint"], "accept_rules": True}
    assert x.post(f"{V}/{c['id']}/start", body, 201)["me"]["status"] == "ready"
    until(app, lambda: x.get(f"{V}/{c['id']}")["me"]["status"] == "active")
    me = x.get(f"{V}/{c['id']}")["me"]
    quote = x.get(f"/v1/accounts/{me['account_id']}")
    assert quote["account"]["type"] == "competitive"
    sym = d["instruments"][0]
    q = x.get(f"/v1/markets/{me['market_id']}/instruments/{sym}/quote")["quote"]
    p = float(q["bid"])
    order = {"symbol": sym, "side": "buy", "type": "market", "quantity": "1",
             "stop_loss": f"{p * 0.98:.1f}"}  # fmt: skip
    done = 0
    for _ in range(4):
        r = app.client.post(f"/v1/accounts/{me['account_id']}/orders", json=order, headers=x.h)
        assert r.status_code == 201, r.text
        wait(app, 130_000, 5000)
        for pos in x.get(f"/v1/accounts/{me['account_id']}/positions")["positions"]:
            x.post(f"/v1/accounts/{me['account_id']}/positions/{pos['id']}/close", {})
        # The market is a new random one each time, so now and then the stop loss was faster than
        # we are. Such a trade counts as well.
        made = x.get(f"/v1/accounts/{me['account_id']}/orders/{r.json()['order']['id']}")
        done += made["status"] == "filled"
        wait(app, 3000, 1000)
    wait(app, 700_000, 10_000)
    got = x.get(f"{V}/results")["items"][0]
    assert got["status"] == "finalized" and done == 4, got
    rep = x.get(f"{V}/results/{got['participant_id']}")
    assert rep["summary"]["not_placed"] is None, rep["summary"]
    q_xp = "SELECT key, amount FROM academy_xp WHERE key LIKE 'competition%'"
    rows = [tuple(r) for r in svc(app).store.rows(q_xp)]
    assert rows
    svc(app).rewarded(svc(app).people.by_handle(x.get(f"{V}/profile")["handle"]))
    assert [tuple(r) for r in svc(app).store.rows(q_xp)] == rows  # once, however often it is asked
    ach = [a["id"] for a in rep["achievements"]]
    assert ach == ["first-competition"]
    prof = x.get(f"{V}/profiles/{x.get(f'{V}/profile')['handle']}")
    assert [a["id"] for a in prof["achievements"]] == ach
