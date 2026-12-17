"""Journal REST contract against the real app and its synthetic market."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from tests.test_broker_api import MARKET, App, app, new_account  # noqa: F401 (fixture)

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def trade(app: App, aid: str, **extra: Any) -> dict[str, Any]:  # noqa: F811
    """Buy 1 SBX at the market with a stop 30 below, then close it a few seconds later."""
    q = app.get(f"/v1/markets/{MARKET}/instruments/SBX/quote")["quote"]
    sl = f"{float(q['bid']) - 30:.1f}"
    body = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1", "stop_loss": sl}
    r = app.post(f"/v1/accounts/{aid}/orders", body | extra)
    assert r.status_code == 201, r.text
    app.advance()
    (pos,) = app.get(f"/v1/accounts/{aid}")["positions"]
    app.advance(5000)
    r = app.post(f"/v1/accounts/{aid}/positions/{pos['id']}/close", {})
    assert r.status_code == 200, r.text
    app.advance()
    return dict(pos)


def test_auto_entry_chart_and_review_over_rest(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    assert app.client.get("/v1/journal/entries").status_code == 401
    plan = app.post(
        "/v1/journal/plans",
        {
            "account_id": aid,
            "symbol": "SBX",
            "side": "buy",
            "plan": {"reason": "test", "max_risk": "40"},
        },
    )
    assert plan.status_code == 201, plan.text
    pos = trade(app, aid, plan={"journal_plan_id": plan.json()["id"]})
    listing = app.get(f"/v1/journal/entries?account_id={aid}")
    assert listing["total"] == 1 and listing["unreviewed"] == 1
    (e,) = listing["entries"]
    (t,) = app.get(f"/v1/accounts/{aid}/trades")["trades"]
    assert e["facts"]["net_pnl"] == t["net_pnl"] and e["facts"]["position_id"] == pos["id"]
    detail = app.get(f"/v1/journal/entries/{e['id']}")
    assert detail["plan"]["id"] == plan.json()["id"]
    assert detail["facts"]["planned_risk"] is not None
    # the chart comes from the same market instance, with the real fills on it
    ch = app.get(f"/v1/journal/entries/{e['id']}/chart")
    assert ch["available"] and ch["read_only"] and ch["candles"]
    assert ch["instance"] == app.registry.get(MARKET).instance  # type: ignore[union-attr]
    assert {m["kind"] for m in ch["markers"]} == {"entry", "exit"}
    assert all(c["t"] <= ch["closed_sim"] for c in ch["candles"])
    entry_px = Decimal(next(m["price"] for m in ch["markers"] if m["kind"] == "entry"))
    assert entry_px == Decimal(pos["avg_entry_price"])
    # a review never changes money
    before = app.get(f"/v1/accounts/{aid}")["account"]["balance"]
    r = app.client.put(
        f"/v1/journal/entries/{e['id']}/review",
        headers=app.h,
        json={"review": {"lesson": "<script>alert(1)</script>"}, "complete": True},
    )
    assert r.status_code == 200 and r.json()["status"] == "reviewed"
    assert r.json()["review"]["lesson"] == "<script>alert(1)</script>"  # stored as text
    bad = app.client.put(
        f"/v1/journal/entries/{e['id']}/review",
        headers=app.h,
        json={"review": {"net_pnl": "1000"}, "complete": True},
    )
    assert bad.status_code == 422
    assert app.get(f"/v1/accounts/{aid}")["account"]["balance"] == before
    assert app.get(f"/v1/accounts/{aid}/reconcile")["balanced"]


def test_privacy_between_users(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    trade(app, aid)
    (e,) = app.get(f"/v1/journal/entries?account_id={aid}")["entries"]
    note = app.post(
        "/v1/journal/notes",
        {"kind": "emotion", "emotion": "anxious", "body": "private feeling", "account_id": aid},
    )
    assert note.status_code == 201
    img = app.client.post(
        f"/v1/journal/attachments?entry_id={e['id']}&phase=after",
        content=PNG,
        headers=app.h | {"content-type": "image/png"},
    )
    assert img.status_code == 201, img.text
    other = {"Authorization": "Bearer " + app.client.post("/v1/auth/guest").json()["token"]}
    for path in (
        f"/v1/journal/entries/{e['id']}",
        f"/v1/journal/entries/{e['id']}/chart",
        f"/v1/journal/attachments/{img.json()['id']}",
        f"/v1/journal/entries?account_id={aid}",
    ):
        assert app.client.get(path, headers=other).status_code == 404, path
    assert app.client.get("/v1/journal/notes", headers=other).json()["notes"] == []
    assert app.client.get("/v1/journal/entries", headers=other).json()["entries"] == []
    # emotions never appear in brokerage answers
    for path in (f"/v1/accounts/{aid}", f"/v1/accounts/{aid}/trades", f"/v1/accounts/{aid}/stats"):
        assert "private feeling" not in app.client.get(path, headers=app.h).text


def test_attachments_are_checked_and_served_safely(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    trade(app, aid)
    (e,) = app.get(f"/v1/journal/entries?account_id={aid}")["entries"]
    url = f"/v1/journal/attachments?entry_id={e['id']}"
    svg = app.client.post(
        url, content=b"<svg onload=alert(1)/>", headers=app.h | {"content-type": "image/svg+xml"}
    )
    assert svg.status_code == 415
    fake = app.client.post(
        url, content=b"<html></html>", headers=app.h | {"content-type": "image/png"}
    )
    assert fake.status_code == 415
    big = app.client.post(
        url,
        content=b"\x89PNG\r\n\x1a\n" + b"0" * (3 * 1024 * 1024 + 1),
        headers=app.h | {"content-type": "image/png"},
    )
    assert big.status_code == 413
    ok = app.client.post(
        url + "&source=screenshot&phase=during",
        content=PNG,
        headers=app.h | {"content-type": "image/png"},
    )
    aid_ = ok.json()["id"]
    th = app.client.put(
        f"/v1/journal/attachments/{aid_}/thumbnail",
        content=JPEG,
        headers=app.h | {"content-type": "image/jpeg"},
    )
    assert th.status_code == 200 and th.json()["has_thumb"]
    got = app.client.get(f"/v1/journal/attachments/{aid_}", headers=app.h)
    assert got.content == PNG and got.headers["content-type"] == "image/png"
    assert got.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in got.headers["content-security-policy"]
    assert app.client.get(f"/v1/journal/attachments/{aid_}").status_code == 401


def test_export_and_calendar_over_rest(app: App) -> None:  # noqa: F811
    aid = new_account(app)
    trade(app, aid)
    r = app.client.get(f"/v1/journal/export?format=csv&account_id={aid}", headers=app.h)
    assert r.status_code == 200 and "broker_net_pnl" in r.text
    assert "attachment" in r.headers["content-disposition"]
    cal = app.get("/v1/journal/calendar?month=2026-12")
    assert cal["summary"]["trades"] == 1
    ov = app.get(f"/v1/journal/overview?account_id={aid}")
    assert ov["completed"] == 1 and ov["reviewed"] == 0
    assert app.get("/v1/journal/catalog")["rubric"]
