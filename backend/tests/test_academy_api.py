"""Academy REST contract against the real app."""

from __future__ import annotations

import json
from typing import Any

from soba.academy.catalog import build
from tests.academykit import catalog, correct_answer, solve
from tests.test_broker_api import MARKET, App, app, new_account  # noqa: F401 (fixture)

ACADEMY_SECRET_NOTE = "the app uses its own master secret; tests read variants from the store"


def _academy(app: App) -> Any:  # noqa: F811
    return app.client.app.state.academy  # type: ignore[attr-defined]


def test_routes_need_auth_and_hide_answers(app: App) -> None:  # noqa: F811
    assert app.client.get("/v1/academy/home").status_code == 401
    assert app.client.get("/v1/academy/curriculum").status_code == 401
    cur = app.get("/v1/academy/curriculum")
    assert len(cur["modules"]) == 10
    les = app.get("/v1/academy/lessons/position-sizing")
    blob = json.dumps(les)
    assert '"answer"' not in blob and '"explanation"' not in blob
    st = app.post("/v1/academy/exercises/position-sizing/x-size/start", {})
    assert st.status_code == 201
    assert "key" not in st.json()["scenario"] and "variant" not in st.json()
    assert app.client.get("/v1/academy/lessons/nope", headers=app.h).status_code == 404


def test_full_lesson_flow_over_rest(app: App) -> None:  # noqa: F811
    lid = "candlestick-anatomy"
    les = catalog().lessons[lid]
    for q in les.questions:
        r = app.post(
            f"/v1/academy/items/{lid}/{q.id}/answer",
            {"answer": correct_answer(q), "client_key": f"c-{q.id}"},
        )
        assert r.status_code == 200, r.text
        again = app.post(
            f"/v1/academy/items/{lid}/{q.id}/answer",
            {"answer": correct_answer(q), "client_key": f"c-{q.id}"},
        )
        assert again.json()["attempt_id"] == r.json()["attempt_id"]
    acad = _academy(app)
    for x in les.exercises:
        st = app.post(f"/v1/academy/exercises/{lid}/{x.id}/start", {}).json()
        row = acad.store.row(
            "SELECT variant FROM academy_attempts WHERE id = ?", (st["attempt_id"],)
        )
        sc = build(acad.secret, x, row["variant"])
        r = app.post(
            f"/v1/academy/attempts/{st['attempt_id']}/submit", {"submission": solve(x, sc)}
        )
        assert r.status_code == 200 and r.json()["result"]["passed"], r.text
    for i in range(len(les.sections)):
        r = app.client.put(
            f"/v1/academy/lessons/{lid}/position", json={"position": i}, headers=app.h
        )
        assert r.status_code == 200, r.text
    assert r.json()["progress"]["status"] == "completed"
    home = app.get("/v1/academy/home")
    assert home["progress"]["completed"] == 1 and home["xp"] > 0
    assert app.get("/v1/academy/mastery")["skills"]
    assert app.get("/v1/academy/streak")["current"] == 1
    # another learner sees none of it
    other = app.client.post("/v1/auth/guest").json()["token"]
    h2 = {"Authorization": f"Bearer {other}"}
    assert app.client.get("/v1/academy/home", headers=h2).json()["xp"] == 0


def test_validation_errors_are_problems(app: App) -> None:  # noqa: F811
    r = app.post("/v1/academy/items/candlestick-anatomy/q-wick/answer", {"answer": "zzz"})
    assert r.status_code == 422 and r.json()["code"] == "invalid_answer"
    r = app.post("/v1/academy/onboarding", {"path": "wizard"})
    assert r.status_code == 422
    r = app.post(
        "/v1/academy/onboarding",
        {"experience": "none", "candles": "basic", "goals": ["charts"], "timezone": "UTC"},
    )
    assert r.status_code == 200 and r.json()["path"] == "beginner"
    r = app.post("/v1/academy/calculators/position_size", {"symbol": "SBX", "equity": "x"})
    assert r.status_code == 422 and r.json()["code"] == "invalid_input"
    ok = app.post(
        "/v1/academy/calculators/position_size",
        {"symbol": "SBX", "equity": "10000", "risk_pct": "1", "entry": "100", "stop": "98"},
    )
    assert ok.status_code == 200 and ok.json()["result"]["quantity"] == "4"


def test_lab_over_rest_never_touches_the_personal_account(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    before = app.get(f"/v1/accounts/{aid}")
    r = app.post("/v1/academy/labs/execution-lab/start", {})
    assert r.status_code == 201, r.text
    lab = r.json()
    sid = lab["id"]
    assert lab["account"]["account"]["id"] != aid
    assert lab["account"]["account"]["id"] not in [
        a["id"] for a in app.get("/v1/accounts")["accounts"]
    ]
    r = app.post(
        f"/v1/academy/labs/sessions/{sid}/orders",
        {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["lab"]["account"]["positions"]
    r = app.post(f"/v1/academy/labs/sessions/{sid}/step", {"seconds": 30})
    assert r.status_code == 200
    after = app.get(f"/v1/accounts/{aid}")
    assert after["positions"] == before["positions"] == []
    assert after["account"]["balance"] == before["account"]["balance"]
    # someone else can't see or trade the session
    other = app.client.post("/v1/auth/guest").json()["token"]
    h2 = {"Authorization": f"Bearer {other}"}
    assert app.client.get(f"/v1/academy/labs/sessions/{sid}", headers=h2).status_code == 404
    planned = app.post("/v1/academy/labs/strategy-lab/start", {})
    assert planned.status_code in (404, 409)
    assert MARKET
