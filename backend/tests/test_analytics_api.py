"""Performance analytics REST contract against the real app and its synthetic market."""

from __future__ import annotations

import json
from decimal import Decimal

from tests.test_broker_api import App, app, new_account  # noqa: F401 (fixture)
from tests.test_journal_api import trade

VIEWS = (
    "summary",
    "overview",
    "performance",
    "equity",
    "risk",
    "strategy",
    "market",
    "behavior",
    "learning",
    "insights",
    "trades",
    "calendar",
)


def test_views_reports_and_privacy(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    assert app.client.get(f"/v1/analytics/overview?account_id={aid}").status_code == 401
    for _ in range(2):
        trade(app, aid)
    for view in VIEWS:
        r = app.client.get(f"/v1/analytics/{view}?account_id={aid}", headers=app.h)
        assert r.status_code == 200, (view, r.text)
        meta = r.json()["meta"]
        assert meta["version"] and meta["simulated"] and meta["unit"]
    ov = app.get(f"/v1/analytics/overview?account_id={aid}")
    trades = app.get(f"/v1/accounts/{aid}/trades")["trades"]
    assert Decimal(ov["stats"]["net"]) == sum(Decimal(t["net_pnl"]) for t in trades)
    assert ov["stats"]["trades"] == 2
    # the live account comes from the broker's own summary
    acct = app.get(f"/v1/accounts/{aid}")["account"]
    assert ov["live"]["balance"] == acct["balance"]
    # equity observations were recorded by the running app
    eq = app.get(f"/v1/analytics/equity?account_id={aid}")
    assert eq["equity"]["available"] and eq["equity"]["observations"] >= 4
    # validation
    assert app.client.get("/v1/analytics/nope", headers=app.h).status_code == 404
    bad = app.client.get(f"/v1/analytics/overview?account_id={aid}&preset=x", headers=app.h)
    assert bad.status_code == 422
    # another user: 404 for this account, and their own (empty) analytics otherwise
    other = {"Authorization": "Bearer " + app.client.post("/v1/auth/guest").json()["token"]}
    for view in VIEWS:
        r = app.client.get(f"/v1/analytics/{view}?account_id={aid}", headers=other)
        assert r.status_code == 404, view
    r = app.client.get(f"/v1/analytics/report?account_id={aid}", headers=other)
    assert r.status_code == 404
    mine = app.client.get("/v1/analytics/overview", headers=other).json()
    assert mine["stats"]["trades"] == 0
    # reports: every format, private sections only when asked for
    for fmt in ("json", "csv", "md", "html"):
        r = app.client.get(f"/v1/analytics/report?account_id={aid}&format={fmt}", headers=app.h)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "private, no-store"
        assert "imulated" in r.text
    rep = json.loads(app.client.get(f"/v1/analytics/report?account_id={aid}", headers=app.h).text)
    assert rep["format"] == "soba-analytics/1" and rep["simulated"] is True
    assert "emotions" not in rep and "trades" not in rep
    rep = app.client.get(
        f"/v1/analytics/report?account_id={aid}&sections=trades,emotions", headers=app.h
    ).json()
    assert len(rep["trades"]) == 2 and "emotions" in rep and "lesson" not in rep["trades"][0]
    html = app.client.get(f"/v1/analytics/report?account_id={aid}&format=html", headers=app.h)
    assert "default-src 'none'" in html.headers["content-security-policy"]
    assert "<script" not in html.text
    bad = app.client.get("/v1/analytics/report?sections=secret", headers=app.h)
    assert bad.status_code == 422
    # prefs
    r = app.client.patch("/v1/analytics/prefs", json={"layout": "advanced"}, headers=app.h)
    assert r.status_code == 200 and r.json()["layout"] == "advanced"
    assert app.client.get("/v1/analytics/prefs", headers=other).json()["layout"] == "beginner"
    # simulate: too few trades -> unavailable with a reason, nothing changes
    r = app.client.post(
        "/v1/analytics/simulate", json={"filters": {"account_id": aid}}, headers=app.h
    )
    assert r.status_code == 200 and r.json()["available"] is False
    r = app.client.post("/v1/analytics/simulate", json={"risk_pcts": [5]}, headers=app.h)
    assert r.status_code == 422
    assert app.get(f"/v1/accounts/{aid}/reconcile")["balanced"]


def test_no_future_or_hidden_market_data_in_analytics(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    trade(app, aid)
    rt = app.registry.get("practice-demo")
    assert rt is not None
    now_sim = rt.sim_now_ms
    for view in VIEWS:
        body = app.client.get(
            f"/v1/analytics/{view}?account_id={aid}&basis=sim", headers=app.h
        ).text
        assert "seed" not in body.lower() and "regime" not in body.lower()
        for t in _sim_times(json.loads(body)):
            assert t <= now_sim


def _sim_times(obj: object) -> list[int]:
    out: list[int] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("closed_sim", "opened_sim", "sim_t") and isinstance(v, int):
                out.append(v)
            else:
                out += _sim_times(v)
    elif isinstance(obj, list):
        for v in obj:
            out += _sim_times(v)
    return out
