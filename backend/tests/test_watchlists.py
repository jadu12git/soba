"""Watchlists, sections, favorites, recents and preferences (Market Watch persistence)."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from soba.broker.store import Store
from soba.main import create_app
from soba.watchlists.service import DEFAULT_SYMBOLS, WatchlistError, Watchlists
from tests.conftest import FakeWall
from tests.test_api import make_settings

ALL = ("SBX", "ARCZEN", "KITE", "OREX", *DEFAULT_SYMBOLS)


@pytest.fixture
def svc(fake_wall: FakeWall) -> Watchlists:
    store = Store()
    for u in ("alice", "bob"):
        store.add_user(u, f"hash-{u}", 0)
    return Watchlists(store, ALL, fake_wall)


def symbols(w: dict[str, Any]) -> list[str]:
    return [i["symbol"] for i in w["items"]]


def test_default_watchlist_is_created_once(svc: Watchlists) -> None:
    lists = svc.lists("alice")
    assert [w["name"] for w in lists] == ["My Watchlist"]
    w = svc.get("alice", lists[0]["id"])
    assert symbols(w) == list(DEFAULT_SYMBOLS)
    assert svc.prefs("alice")["last_watchlist"] == w["id"]
    # Customise: remove everything, then delete it. It never comes back.
    for s in DEFAULT_SYMBOLS:
        svc.remove_item("alice", w["id"], s)
    assert svc.get("alice", w["id"])["items"] == []
    assert len(svc.lists("alice")) == 1  # an empty list is allowed and stays empty
    svc.delete("alice", w["id"])
    assert svc.lists("alice") == []
    assert svc.lists("alice") == []


def test_default_only_uses_instruments_the_server_runs(fake_wall: FakeWall) -> None:
    store = Store()
    store.add_user("u", "h", 0)
    small = Watchlists(store, ("SBX", "EURUSD", "BTCUSD"), fake_wall)
    w = small.get("u", small.lists("u")[0]["id"])
    assert symbols(w) == ["EURUSD", "BTCUSD"]


def test_create_rename_duplicate_delete(svc: Watchlists) -> None:
    fx = svc.create("alice", "  Forex   practice ", ["EURUSD", "GBPUSD"])
    assert fx["name"] == "Forex practice" and symbols(fx) == ["EURUSD", "GBPUSD"]
    with pytest.raises(WatchlistError) as e:
        svc.create("alice", "forex PRACTICE")  # names are unique per user, any case
    assert e.value.code == "name_taken"
    for bad in ("", "   ", "x" * 41, "tab\there"[:3] + "\x07", 5):
        with pytest.raises(WatchlistError):
            svc.create("alice", bad)
    renamed = svc.rename("alice", fx["id"], "Scalping Practice")
    assert renamed["name"] == "Scalping Practice"
    svc.add_section("alice", fx["id"], "Majors")
    sec = svc.get("alice", fx["id"])["sections"][0]
    svc.set_layout("alice", fx["id"], ["GBPUSD"], [{"id": sec["id"], "symbols": ["EURUSD"]}])
    copy = svc.duplicate("alice", fx["id"])
    assert copy["name"] == "Scalping Practice copy"
    assert symbols(copy) == ["GBPUSD", "EURUSD"]
    assert copy["sections"][0]["name"] == "Majors" and copy["sections"][0]["id"] != sec["id"]
    eur = next(i for i in copy["items"] if i["symbol"] == "EURUSD")
    assert eur["section_id"] == copy["sections"][0]["id"]
    assert svc.duplicate("alice", fx["id"])["name"] == "Scalping Practice copy 2"
    svc.delete("alice", fx["id"])
    names = [w["name"] for w in svc.lists("alice")]
    assert "Scalping Practice" not in names and "Scalping Practice copy" in names


def test_items_add_remove_duplicates_and_unknown_symbols(svc: Watchlists) -> None:
    w = svc.create("alice", "Mine")
    w = svc.add_item("alice", w["id"], "xauusd")
    assert symbols(w) == ["XAUUSD"]
    with pytest.raises(WatchlistError) as e:
        svc.add_item("alice", w["id"], "XAUUSD")
    assert e.value.code == "already_listed"
    with pytest.raises(WatchlistError) as e:
        svc.add_item("alice", w["id"], "USDJPY")  # not an instrument Soba runs
    assert e.value.code == "unknown_symbol"
    with pytest.raises(WatchlistError) as e:
        svc.remove_item("alice", w["id"], "EURUSD")
    assert e.value.status == 404


def test_layout_reorders_moves_between_sections_and_reorders_sections(svc: Watchlists) -> None:
    w = svc.create("alice", "Org", ["EURUSD", "GBPUSD", "XAUUSD", "BTCUSD"])
    w = svc.add_section("alice", w["id"], "Metals")
    w = svc.add_section("alice", w["id"], "Crypto")
    metals, crypto = (s["id"] for s in w["sections"])
    w = svc.set_layout(
        "alice",
        w["id"],
        ["GBPUSD", "EURUSD"],
        [{"id": crypto, "symbols": ["BTCUSD"]}, {"id": metals, "symbols": ["XAUUSD"]}],
    )
    assert symbols(w) == ["GBPUSD", "EURUSD", "BTCUSD", "XAUUSD"]
    assert [s["name"] for s in w["sections"]] == ["Crypto", "Metals"]
    assert {i["symbol"]: i["section_id"] for i in w["items"]} == {
        "GBPUSD": None, "EURUSD": None, "BTCUSD": crypto, "XAUUSD": metals,
    }  # fmt: skip
    # Every item and section must be listed exactly once.
    for ungrouped, sections in (
        (["GBPUSD"], [{"id": crypto, "symbols": ["BTCUSD"]}, {"id": metals, "symbols": []}]),
        (["GBPUSD", "GBPUSD", "EURUSD"], [{"id": crypto, "symbols": ["BTCUSD", "XAUUSD"]},
                                          {"id": metals, "symbols": []}]),
        (["GBPUSD", "EURUSD"], [{"id": crypto, "symbols": ["BTCUSD", "XAUUSD"]}]),
    ):  # fmt: skip
        with pytest.raises(WatchlistError):
            svc.set_layout("alice", w["id"], ungrouped, sections)
    # Collapse, rename, and delete a section while keeping its instruments.
    w = svc.update_section("alice", w["id"], crypto, name="Coins", collapsed=True)
    assert w["sections"][0] == {**w["sections"][0], "name": "Coins", "collapsed": True}
    w = svc.delete_section("alice", w["id"], crypto)
    assert "BTCUSD" in symbols(w) and [s["name"] for s in w["sections"]] == ["Metals"]
    w = svc.delete_section("alice", w["id"], metals, keep_items=False)
    assert "XAUUSD" not in symbols(w)


def test_users_cannot_see_or_change_each_others_watchlists(svc: Watchlists) -> None:
    w = svc.create("alice", "Private", ["EURUSD"])
    for call in (
        lambda: svc.get("bob", w["id"]),
        lambda: svc.rename("bob", w["id"], "Mine now"),
        lambda: svc.add_item("bob", w["id"], "BTCUSD"),
        lambda: svc.remove_item("bob", w["id"], "EURUSD"),
        lambda: svc.delete("bob", w["id"]),
        lambda: svc.duplicate("bob", w["id"]),
        lambda: svc.add_section("bob", w["id"], "x"),
        lambda: svc.update_prefs("bob", {"last_watchlist": w["id"]}),
    ):
        with pytest.raises(WatchlistError) as e:
            call()
        assert e.value.status == 404
    assert symbols(svc.get("alice", w["id"])) == ["EURUSD"]
    assert all(x["name"] != "Private" for x in svc.lists("bob"))


def test_favorites_recents_and_prefs(svc: Watchlists) -> None:
    p = svc.update_prefs("alice", {"favorites": ["btcusd", "EURUSD", "BTCUSD"]})
    assert p["favorites"] == ["BTCUSD", "EURUSD"]
    for s in ("EURUSD", "XAUUSD", "EURUSD"):
        p = svc.note_viewed("alice", s)
    assert p["recents"] == ["EURUSD", "XAUUSD"] and p["last_symbol"] == "EURUSD"
    store = svc.store
    for i in range(30):
        store.add_user(f"u{i}", f"h{i}", 0)
    many = Watchlists(store, [f"S{i}" for i in range(30)])
    for i in range(30):  # bounded, newest first, no duplicates
        p = many.note_viewed("u0", f"S{i}")
    p = many.note_viewed("u0", "S25")
    assert len(p["recents"]) == 20 == len(set(p["recents"]))
    assert p["recents"][:3] == ["S25", "S29", "S28"]
    # Favorites don't depend on watchlist membership.
    w = svc.lists("alice")[0]
    svc.remove_item("alice", w["id"], "BTCUSD")
    assert "BTCUSD" in svc.prefs("alice")["favorites"]
    p = svc.update_prefs(
        "alice",
        {"columns": ["last", "bid", "ask"], "sort": {"key": "change_pct", "dir": "desc"},
         "period": "day", "details_open": False},
    )  # fmt: skip
    assert p["columns"] == ["last", "bid", "ask"] and p["period"] == "day"
    for bad in (
        {"columns": ["pnl"]},
        {"sort": {"key": "random", "dir": "asc"}},
        {"period": "week"},
        {"favorites": ["NOPE"]},
        {"colour": "red"},
    ):
        with pytest.raises(WatchlistError):
            svc.update_prefs("alice", bad)
    assert svc.prefs("bob")["favorites"] == []  # isolated per user


def test_survives_a_restart(tmp_path: Path, fake_wall: FakeWall) -> None:
    path = tmp_path / "w.db"
    store = Store(path)
    store.add_user("u", "h", 0)
    a = Watchlists(store, ALL, fake_wall)
    w = a.create("u", "Keep", ["EURUSD", "XAUUSD"])
    a.add_section("u", w["id"], "S")
    a.update_prefs("u", {"favorites": ["XAUUSD"], "last_watchlist": w["id"]})
    store.close()
    b = Watchlists(Store(path), ALL, fake_wall)
    names = [x["name"] for x in b.lists("u")]
    assert "Keep" in names and "My Watchlist" not in names  # no default after customising
    assert symbols(b.get("u", w["id"])) == ["EURUSD", "XAUUSD"]
    assert b.prefs("u")["favorites"] == ["XAUUSD"] and b.prefs("u")["last_watchlist"] == w["id"]


# --------------------------------------------------------------------------------- HTTP
@pytest.fixture
def client(fake_wall: FakeWall) -> Iterator[TestClient]:
    app = create_app(make_settings(instruments=("SBX", "EURUSD", "XAUUSD")), wall=fake_wall)
    with TestClient(app) as c:
        yield c


def guest(c: TestClient) -> dict[str, str]:
    token = c.post("/v1/auth/guest").json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_http_watchlists_need_auth_and_check_ownership(client: TestClient) -> None:
    assert client.get("/v1/watchlists").status_code == 401
    a, b = guest(client), guest(client)
    body = client.get("/v1/watchlists", headers=a).json()
    first = body["watchlists"][0]
    assert first["name"] == "My Watchlist" and first["count"] == 2  # EURUSD, XAUUSD here
    assert body["prefs"]["last_watchlist"] == first["id"]
    wid = first["id"]
    assert client.get(f"/v1/watchlists/{wid}", headers=b).status_code == 404
    assert client.delete(f"/v1/watchlists/{wid}", headers=b).status_code == 404
    r = client.post(f"/v1/watchlists/{wid}/items", json={"symbol": "SBX"}, headers=a)
    assert r.status_code == 201 and [i["symbol"] for i in r.json()["items"]][-1] == "SBX"
    r = client.post(f"/v1/watchlists/{wid}/items", json={"symbol": "BTCUSD"}, headers=a)
    assert r.status_code == 422 and r.json()["code"] == "unknown_symbol"  # not running here
    r = client.post(f"/v1/watchlists/{wid}/items", json={"symbol": "SBX"}, headers=a)
    assert r.status_code == 409
    r = client.post("/v1/watchlists", json={"name": "Two", "symbols": ["SBX"]}, headers=a)
    assert r.status_code == 201
    two = r.json()["id"]
    r = client.post(f"/v1/watchlists/{two}/sections", json={"name": "Index"}, headers=a)
    sid = r.json()["sections"][0]["id"]
    r = client.put(
        f"/v1/watchlists/{two}/layout",
        json={"ungrouped": [], "sections": [{"id": sid, "symbols": ["SBX"]}]},
        headers=a,
    )
    assert r.status_code == 200 and r.json()["items"][0]["section_id"] == sid
    r = client.patch("/v1/market-prefs", json={"favorites": ["SBX"], "period": "1h"}, headers=a)
    assert r.json()["favorites"] == ["SBX"] and r.json()["period"] == "1h"
    assert client.patch("/v1/market-prefs", json={"nope": 1}, headers=a).status_code == 422
    r = client.post("/v1/market-prefs/viewed", json={"symbol": "EURUSD"}, headers=a)
    assert r.json()["recents"] == ["EURUSD"]
    r = client.put("/v1/watchlists/order", json={"ids": [two, wid]}, headers=a)
    assert [w["id"] for w in r.json()["watchlists"]] == [two, wid]
    assert client.delete(f"/v1/watchlists/{two}", headers=a).status_code == 204
    assert client.get("/v1/market-prefs", headers=b).json()["favorites"] == []


def test_watchlist_actions_never_touch_trades(client: TestClient, fake_wall: FakeWall) -> None:
    """Scenario 5 (server side): remove the instrument and delete the list; the position and
    its protective order stay, and the account doesn't change."""
    h = guest(client)
    rt = client.app.state.registry.get("global")  # type: ignore[attr-defined]
    fake_wall.advance(1_000)
    client.portal.call(rt.advance)  # type: ignore[union-attr]  # first live quotes
    acc = client.post("/v1/accounts", json={"market": "global"}, headers=h).json()
    aid = acc["account"]["id"]
    q = client.get("/v1/markets/global/instruments/XAUUSD/quote").json()["quote"]
    stop = f"{float(q['bid']) - 20:.2f}"
    r = client.post(
        f"/v1/accounts/{aid}/orders",
        json={"symbol": "XAUUSD", "side": "buy", "type": "market", "quantity": "0.01",
              "stop_loss": stop},
        headers=h,
    )  # fmt: skip
    assert r.status_code in (200, 201), r.text
    fake_wall.advance(2_000)
    client.portal.call(rt.advance)  # type: ignore[union-attr]
    before = client.get(f"/v1/accounts/{aid}", headers=h).json()
    assert [p["symbol"] for p in before["positions"]] == ["XAUUSD"]
    assert any(o["symbol"] == "XAUUSD" for o in before["orders"])  # the stop loss
    wid = client.get("/v1/watchlists", headers=h).json()["watchlists"][0]["id"]
    assert client.delete(f"/v1/watchlists/{wid}/items/XAUUSD", headers=h).status_code == 200
    assert client.delete(f"/v1/watchlists/{wid}", headers=h).status_code == 204
    after = client.get(f"/v1/accounts/{aid}", headers=h).json()
    assert after["positions"] == before["positions"]
    assert after["orders"] == before["orders"]
    assert after["account"]["balance"] == before["account"]["balance"]
