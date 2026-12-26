"""Challenges through the real app: REST contract, live channel, and what the journal, the
analytics and the Academy make of an attempt."""

from __future__ import annotations

from typing import Any

from soba.challenges import custom
from soba.challenges.service import Challenges
from tests.test_broker_api import (  # noqa: F401 (fixture)
    MARKET,
    App,
    app,
    new_account,
    subscribe_account,
)

CFG: dict[str, Any] = custom.DEFAULT | {
    "name": "API test challenge",
    "account": {"balance": "100000", "leverage": 20},
    "market": {"instruments": ["SPX500"], "environment": "mixed"},
    "risk": {"static_drawdown": {"limit": {"unit": "amount", "value": "5000"}}},
    "objectives": {"min_trades": 2},
    "speeds": [60, 600],
    "suspend": "anytime",
    "offline": "continue",
}


def svc(app: App) -> Challenges:  # noqa: F811
    c: Challenges = app.client.app.state.challenges  # type: ignore[attr-defined]
    return c


def begin(app: App, key: str = "key-00001", cfg: dict[str, Any] = CFG) -> dict[str, Any]:  # noqa: F811
    t = app.post("/v1/challenges/templates", {"config": cfg})
    assert t.status_code == 201, t.text
    body = {
        "challenge_id": t.json()["id"],
        "version": 1,
        "accept_rules": True,
        "client_key": key,
    }
    r = app.post("/v1/challenges/attempts", body)
    assert r.status_code == 201, r.text
    again = app.post("/v1/challenges/attempts", body)
    assert again.json()["id"] == r.json()["id"]
    a = app.post(f"/v1/challenges/attempts/{r.json()['id']}/begin", {})
    assert a.json()["status"] == "active"
    out: dict[str, Any] = a.json()
    return out


def step(app: App, aid: str, wall_ms: int = 1000) -> None:  # noqa: F811
    app.wall.advance(wall_ms)
    run = svc(app).running.get(aid)
    if run is not None:
        app.client.portal.call(svc(app).step, run)  # type: ignore[union-attr]


def trade(app: App, a: dict[str, Any]) -> None:  # noqa: F811
    acc = a["phase_list"][-1]["account_id"]
    r = app.post(
        f"/v1/accounts/{acc}/orders",
        {"symbol": "SPX500", "side": "buy", "type": "market", "quantity": "1"},
    )
    assert r.status_code == 201, r.text
    step(app, a["id"])
    pos = app.get(f"/v1/accounts/{acc}/positions")["positions"]
    assert pos, r.text
    r = app.post(f"/v1/accounts/{acc}/positions/{pos[0]['id']}/close", {})
    assert r.status_code == 200, r.text
    step(app, a["id"])


def test_catalog_and_detail_show_every_rule(app: App) -> None:  # noqa: F811
    assert app.client.get("/v1/challenges/catalog").status_code == 401
    cat = app.get("/v1/challenges/catalog")
    assert len(cat["challenges"]) == 11
    d = app.get("/v1/challenges/catalog/evaluation-100k")
    rules = d["phase_list"][0]["rules"]
    assert {"daily_loss", "static_drawdown"} & {r["type"] for r in rules}
    for r in rules:
        assert r["title"] and r["what"] and r["how"] and r["consequence"]
    assert app.client.get("/v1/challenges/catalog/none", headers=app.h).status_code == 404


def test_attempt_trades_stay_out_of_personal_records(app: App) -> None:  # noqa: F811
    """Scenario 20: every trade belongs to its attempt; practice statistics don't move."""
    mine = new_account(app)
    a = begin(app)
    acc = a["phase_list"][0]["account_id"]
    trade(app, a)
    assert app.get(f"/v1/challenges/attempts/{a['id']}")["status"] == "active"
    trade(app, a)
    v = app.get(f"/v1/challenges/attempts/{a['id']}")
    assert v["status"] == "passed", v["live"]

    j = "/v1/journal/entries"
    assert app.get(j)["total"] == 0
    for scope in (acc, f"attempt:{a['id']}", f"challenge:{a['challenge_id']}", "challenges"):
        assert app.get(f"{j}?account_id={scope}")["total"] == 2, scope
    assert app.get("/v1/journal/overview")["completed"] == 0
    assert app.client.get(f"{j}?account_id=attempt:nope", headers=app.h).status_code == 404

    an = "/v1/analytics/performance"
    assert app.get(an)["meta"]["trades"] == 0
    for scope in (acc, f"attempt:{a['id']}", "challenges"):
        assert app.get(f"{an}?account_id={scope}")["meta"]["trades"] == 2, scope
    assert app.get(f"/v1/analytics/overview?account_id={mine}&period=all")["meta"]["trades"] == 0

    links = app.get("/v1/challenges/links")["accounts"]
    assert links[acc]["attempt_id"] == a["id"] and mine not in links
    rep = app.get(f"/v1/challenges/attempts/{a['id']}/report")
    assert rep["outcome"]["status"] == "passed" and rep["official"] is False
    # a private challenge earns no XP and no achievement
    rewards = app.get("/v1/challenges/achievements")
    assert rewards["xp"] == 0 and not any(x["earned_at"] for x in rewards["achievements"])

    kinds = {
        k: app.get(f"/v1/challenges/attempts/{a['id']}/phases/1/timeline?kind={k}")["events"]
        for k in ("challenge", "orders", "positions")
    }
    assert all(kinds.values())
    seqs = [e["seq"] for e in kinds["orders"]]
    assert seqs == sorted(seqs)
    c = app.get(f"/v1/challenges/attempts/{a['id']}/phases/1/candles?symbol=SPX500&tf=1m")
    end = v["phase_list"][0]["result"]["sim_end"]
    assert c["candles"] and c["candles"][-1]["time"] * 1000 + 60_000 <= end


def test_live_channel_carries_the_challenge(app: App) -> None:  # noqa: F811
    a = begin(app)
    acc = a["phase_list"][0]["account_id"]
    with app.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_account(ws, acc, app.token)
    ch = snap["account"]["challenge"]
    assert ch["attempt_id"] == a["id"] and ch["floors"][0]["threshold"] == "95000.00"


def test_manipulation_is_refused(app: App) -> None:  # noqa: F811
    """Scenario 22, over HTTP."""
    a = begin(app)
    aid, acc = a["id"], a["phase_list"][0]["account_id"]
    r = app.post(f"/v1/accounts/{acc}/reset", {"confirm": True, "initial_balance": "1000000"})
    assert r.status_code in (409, 422), r.text
    r = app.client.put(
        f"/v1/challenges/templates/{a['challenge_id']}", json={"config": CFG}, headers=app.h
    )
    assert r.status_code == 200  # the template may change, the attempt doesn't
    for path in ("rules", "peak", "status", "result"):
        r = app.post(f"/v1/challenges/attempts/{aid}/{path}", {"value": 1})
        assert r.status_code in (404, 405)
    r = app.post(f"/v1/challenges/attempts/{aid}/speed", {"speed": 60, "peak_equity": "1"})
    assert r.status_code == 422
    r = app.post("/v1/accounts", {"market": a["phase_list"][0]["market_id"]})
    assert r.status_code == 422 and r.json()["code"] == "challenge_market"
    other = app.client.post("/v1/auth/guest").json()["token"]
    h = {"Authorization": f"Bearer {other}"}
    for path in ("", "/report", "/breaches", "/phases/1/equity"):
        assert app.client.get(f"/v1/challenges/attempts/{aid}{path}", headers=h).status_code == 404
    assert app.post(f"/v1/challenges/attempts/{aid}/withdraw", {}).status_code == 422
    v = app.post(f"/v1/challenges/attempts/{aid}/withdraw", {"confirm": True}).json()
    assert v["status"] == "withdrawn"
    assert app.post(f"/v1/challenges/attempts/{aid}/begin", {}).status_code == 409
    # private markets aren't listed for anyone
    assert "challenge" not in {m["kind"] for m in app.get("/v1/markets")["markets"]}


def test_rejected_configuration_lists_errors(app: App) -> None:  # noqa: F811
    """Scenario 14."""
    bad = CFG | {
        "objectives": {"trading_days": 9},
        "max_days": 3,
        "risk": {"overnight_insurance": True},
    }
    r = app.post("/v1/challenges/validate", {"config": bad})
    assert r.status_code == 200 and not r.json()["valid"]
    r = app.post("/v1/challenges/templates", {"config": bad})
    assert r.status_code == 422 and r.json()["code"] == "invalid_configuration"
    assert r.json()["errors"][0]["message"]
    ok = app.post(
        "/v1/challenges/validate",
        {"config": CFG, "path": ["100000", "104000", "session", "96000", "95000"]},
    ).json()
    assert ok["valid"] and ok["simulation"][-1]["breached"] == ["static_drawdown"]


def test_rewards_come_once_and_only_from_official_attempts(app: App) -> None:  # noqa: F811
    """Scenario 21 and reward integrity. An official attempt is ended by a real breach."""
    s = svc(app)
    body = {
        "challenge_id": "capital-protector",
        "version": s.official["capital-protector"].version,
        "accept_rules": True,
        "accept_plan": True,
        "client_key": "official-1",
    }
    a = app.post("/v1/challenges/attempts", body).json()
    app.post(f"/v1/challenges/attempts/{a['id']}/begin", {})
    run = s.running[a["id"]]
    st = s.broker.accounts[run.account_id]

    def broken() -> None:
        """Hand the guard an equity on the trailing threshold, as a loss would."""
        g = run.guard
        rid = next(r for r in g.phase.rules if r.type in ("static_drawdown", "trailing_drawdown"))
        st.balance = min(f.threshold for f in g._floors() if f.rule.id == rid.id)
        with s.broker.lock, s.broker._atomic(st):
            g._dirty = True
            g.after_time(st, run.rt.sim_now_ms, [])
        s.step(run)

    app.client.portal.call(broken)  # type: ignore[union-attr]
    v = app.get(f"/v1/challenges/attempts/{a['id']}")
    assert v["status"] == "failed", v["live"]
    recs = app.get("/v1/academy/recommendations")["items"]
    mine = [r for r in recs if r["evidence"].get("source") == "challenge"]
    assert any(r["target_id"] == "account-risk-limits" for r in mine)
    assert all(r["evidence"]["attempts"] == [a["id"]] for r in mine)

    words = {
        "worked": "I kept the size small and wrote the plan first.",
        "change": "",
        "lessons": "",
    }
    path = f"/v1/challenges/attempts/{a['id']}/review"
    xp = []
    for _ in range(3):
        r = app.client.put(path, json=words, headers=app.h)
        assert r.status_code == 200, r.text
        xp.append(app.get("/v1/challenges/achievements")["xp"])
    assert xp[0] >= 20 and len(set(xp)) == 1
    got = {
        x["id"] for x in app.get("/v1/challenges/achievements")["achievements"] if x["earned_at"]
    }
    assert got == {"challenge-review"}


def test_concurrent_starts_make_one_attempt(app: App) -> None:  # noqa: F811
    from concurrent.futures import ThreadPoolExecutor

    t = app.post("/v1/challenges/templates", {"config": CFG}).json()
    body = {
        "challenge_id": t["id"],
        "version": 1,
        "accept_rules": True,
        "client_key": "double-click",
    }
    with ThreadPoolExecutor(3) as ex:
        rs = list(ex.map(lambda _: app.post("/v1/challenges/attempts", body), range(3)))
    assert {r.status_code for r in rs} == {201} and len({r.json()["id"] for r in rs}) == 1
    n = svc(app).store.row("SELECT COUNT(*) AS n FROM challenge_attempts")
    assert n is not None and n["n"] == 1
    assert len(svc(app).running) == 1


def test_practice_account_is_unchanged_by_a_challenge(app: App) -> None:  # noqa: F811
    mine = new_account(app)
    before = app.get(f"/v1/accounts/{mine}")
    a = begin(app)
    trade(app, a)
    after = app.get(f"/v1/accounts/{mine}")
    assert after["account"] == before["account"]
    assert app.get("/v1/markets")["markets"][0]["id"] in ("global", MARKET)
