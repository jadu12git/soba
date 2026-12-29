"""Frozen charts, verified records, consent, strategies, and what must never get out."""

from __future__ import annotations

import json
import sqlite3

import pytest

from tests.communitykit import DEMO, HOUR, Kit, kit, running  # noqa: F401

TREND = {
    "id": "d1", "schema": 1, "type": "trend-line", "style": {"color": "#ff7a1a", "width": 2},
    "settings": {}, "name": "My line", "visible": True, "locked": False, "z": 1,
}  # fmt: skip


def line(t: int, p: float) -> dict[str, object]:
    return TREND | {"anchors": [{"t": t - 600_000, "p": p}, {"t": t, "p": p + 1}]}


# ================================================================================== charts
def test_chart_snapshot_is_exact_and_never_changes(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    now = kit.svc.registry.get(DEMO).sim_now_ms  # type: ignore[union-attr]
    ema = {"uid": "i1", "id": "ema", "params": {"length": 20}, "style": {}, "visible": True,
           "pane": "main"}  # fmt: skip
    att = ana.chart(indicators=[ema], drawings=[line(now, 4800.0)],
                    annotations=[{"t": now - 60_000, "text": "Second swing low"}],
                    **{"from": now - 6 * HOUR})  # fmt: skip
    d = att["data"]
    assert d["simulated"] and d["observed"] == now and att["verified"]
    assert d["indicators"] == [ema] and d["drawings"][0]["type"] == "trend-line"
    assert d["annotations"][0]["text"] == "Second swing low"
    assert all(c["t"] < now for c in d["candles"]) and len(d["candles"]) > 60
    # The candles equal the market's own.
    real = {c["t"]: c for c in ana.get(
        f"/v1/markets/{DEMO}/instruments/SBX/candles?tf=5m&limit=100")["candles"]}  # fmt: skip
    shared = [c for c in d["candles"][:-1] if c["t"] in real]
    assert len(shared) > 40 and all(real[c["t"]] == c for c in shared)
    p = ana.write(
        "Range",
        type="idea",
        attachments=[att["id"]],
        fields={"structure": "Sideways", "invalidation": "A close above the range"},
    )
    assert p["symbol"] == "SBX" and p["tf"] == "5m"
    before = ben.get(f"/attachments/{att['id']}")
    for _ in range(5):
        kit.advance(60_000)  # an hour of simulated time each
    assert ben.get(f"/attachments/{att['id']}") == before == att | {"full": True}
    raw = json.dumps(before)
    for word in ("seed", "regime", "instance", "commitment", "balance", ana.id, DEMO):
        assert word not in raw
    with pytest.raises(sqlite3.IntegrityError):
        kit.svc.db.run("UPDATE attachments SET data = '{}' WHERE id = ?", att["id"])
    with pytest.raises(sqlite3.IntegrityError):
        kit.svc.db.run("UPDATE attachments SET verified = 0 WHERE id = ?", att["id"])


def test_future_and_hidden_data_are_rejected(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    now = kit.svc.registry.get(DEMO).sim_now_ms  # type: ignore[union-attr]
    assert ana.chart(422, to=now + 1)["code"] == "future"
    assert ana.chart(422, annotations=[{"t": now + 1, "text": "x"}])["code"] == "future"
    # There is no way to hand in candles, seeds or regimes.
    for extra in ({"candles": []}, {"seed": "1"}, {"regime": "trend"}, {"instance": "x"},
                  {"verified": True}):  # fmt: skip
        assert ana.chart(422, **extra)["code"] == "invalid_request"
    bad = line(now, 1.0) | {"settings": {"seed_commitment": "abc"}}
    assert ana.chart(422, drawings=[bad])["code"] == "hidden_data"
    hidden = {"id": "ema", "params": {"future_regime": 1}}
    assert ana.chart(422, indicators=[hidden])["code"] == "hidden_data"
    assert ana.chart(422, indicators=[{"id": "ema", "values": [1, 2]}])["code"] == "bad_indicator"
    assert ana.chart(422, tf="7m")["code"] == "unknown_timeframe"
    assert ana.chart(404, symbol="NOPE")["code"] == "not_found"
    assert ana.chart(404, market="chl-somebody")["code"] == "not_found"
    note = [{"t": now, "text": "Join my VIP signals group"}]
    assert ana.chart(422, annotations=note)["code"] == "not_allowed"


def test_past_chart_has_no_later_candles(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    now = kit.svc.registry.get(DEMO).sim_now_ms  # type: ignore[union-attr]
    to = now - 2 * HOUR - 90_000
    d = ana.chart(to=to)["data"]
    assert d["last_open"] and d["observed"] == to
    full, last = d["candles"][:-1], d["candles"][-1]
    assert all(c["t"] + 300_000 <= to for c in full) and last["t"] <= to
    # The open candle is rebuilt from complete minutes, not copied from the finished one.
    minutes = [c for c in ana.get(f"/v1/markets/{DEMO}/instruments/SBX/candles?tf=1m&limit=200")[
        "candles"] if last["t"] <= c["t"] and c["t"] + 60_000 <= to]  # fmt: skip
    assert last["c"] == minutes[-1]["c"] and last["v"] == sum(c["v"] for c in minutes)


def test_account_size_is_taken_out_of_drawings(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    now = kit.svc.registry.get(DEMO).sim_now_ms  # type: ignore[union-attr]
    d = line(now, 4800.0) | {
        "type": "long-position",
        "settings": {"balance": 98765, "riskAmount": 432, "qty": 7, "compact": False},
        "note": "private",
    }
    raw = json.dumps(ana.chart(drawings=[d])["data"]["drawings"])
    assert "98765" not in raw and "432" not in raw and "private" not in raw
    assert '"compact": true' in raw


def test_follow_up_keeps_the_original(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    p = ana.idea("I expect a higher high", body="Because the lows are rising.")
    kit.advance(60_000)
    new = ana.chart()["id"]
    q = ana.post(
        f"/posts/{p['id']}/updates",
        {"kind": "invalidated", "body": "The low broke, so I was wrong.", "attachment": new},
    )
    assert (q["title"], q["body"], q["created_at"]) == (p["title"], p["body"], p["created_at"])
    assert q["attachments"] == p["attachments"] and q["edited_at"] is None
    (u,) = q["updates"]
    assert u["kind"] == "invalidated" and u["at"] > p["created_at"]
    assert u["chart"]["data"]["observed"] > p["attachments"][0]["data"]["observed"]
    ben.post(f"/posts/{p['id']}/updates", {"kind": "final", "body": "x"}, 404)
    ana.post(f"/posts/{p['id']}/updates", {"kind": "victory", "body": "x"}, 422)
    with pytest.raises(sqlite3.IntegrityError):
        kit.svc.db.run("UPDATE post_updates SET body = 'I was right'")
    e = ana.patch(f"/posts/{p['id']}", {"title": "I knew it would fall", "body": "Told you."})
    assert e["revisions"][0]["title"] == "I expect a higher high"  # visible to every reader


# ================================================================================== trades
def test_verified_trade_matches_the_broker(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    entry = ana.trade()
    truth = ana.get(f"/v1/journal/entries/{entry}")["facts"]
    att = ana.post("/attachments/trade", {"ref": entry, "fields": [
        "prices", "levels", "quantity", "pnl", "r", "outcome", "chart"]})  # fmt: skip
    f = {x["id"]: x["value"] for x in att["data"]["facts"]}
    assert (f["entry"], f["exit"], f["pnl"]) == (
        truth["entry_price"], truth["exit_price"], truth["net_pnl"])  # fmt: skip
    assert f["quantity"] == truth["quantity"] and f["stop"] == truth["initial_stop_loss"]
    assert att["verified"] and "No real money" in att["data"]["simulated_note"]
    assert "nothing about real trading" in att["data"]["verified_note"]
    assert "When it was opened" in " ".join(att["data"]["not_shared"])
    ana.post("/attachments/trade", {"ref": entry, "fields": [], "pnl": "999999"}, 422)
    ana.post("/attachments/trade", {"ref": entry, "fields": ["balance"]}, 422)
    ben.post("/attachments/trade", {"ref": entry, "fields": ["pnl"]}, 404)
    p = ana.write("One trade", type="trade", attachments=[att["id"]])
    got = ben.get(f"/attachments/{att['id']}")["data"]
    assert got["facts"] == att["data"]["facts"]
    raw = json.dumps(ben.get(f"/posts/{p['id']}")) + json.dumps(got)
    assert ana.account not in raw and entry not in raw and ana.id not in raw


def test_default_trade_share_hides_money(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    entry = ana.trade()
    s = ana.get("/shareable/trade")
    assert s["items"][0]["ref"] == entry
    on = [f["id"] for f in s["fields"] if f["on"]]
    assert "pnl" not in on and "quantity" not in on
    att = ana.post("/attachments/trade", {"ref": entry, "fields": on})
    assert not {x["id"] for x in att["data"]["facts"]} & {"pnl", "costs", "quantity"}
    assert any("dollars" in x for x in att["data"]["not_shared"])


def test_open_positions_cannot_be_shared(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    ana.trade()
    acc = f"/v1/accounts/{ana.account}"
    ana.post(f"{acc}/orders", {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"})
    kit.advance()
    (pos,) = ana.get(acc)["positions"]
    assert len(ana.get("/shareable/trade")["items"]) == 1
    ana.post("/attachments/trade", {"ref": pos["id"], "fields": ["prices"]}, 404)
    assert pos["id"] not in json.dumps(ana.get(f"/people/{ana.handle}"))


def test_private_journal_stays_private(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    entry = ana.trade()
    ana.put(f"/v1/journal/entries/{entry}/review", {"review": {
        "mode": "detailed", "lesson": "Wait for the close.", "did_well": "I kept my stop.",
        "emotion_note": "I was afraid all day.", "notes": "Secret private note."}})  # fmt: skip
    texts = ana.get(f"/journal-texts/{entry}")["items"]
    assert {t["id"] for t in texts} == {"review.lesson", "review.did_well"}
    ben.get(f"/journal-texts/{entry}", 404)
    att = ana.post("/attachments/trade", {"ref": entry, "fields": ["r", "review.lesson"]})
    p = ana.write(
        "What I learned",
        type="lesson",
        attachments=[att["id"]],
        fields={"learned": "Wait for the close."},
    )
    raw = json.dumps(ben.get(f"/posts/{p['id']}")) + json.dumps(
        ben.get(f"/attachments/{att['id']}")
    )
    assert "Wait for the close." in raw
    for private in ("afraid", "Secret", "kept my stop"):
        assert private not in raw
    for path in (f"/v1/journal/entries/{entry}", f"/v1/accounts/{ana.account}"):
        ben.get(path, 404)
    # The post and the journal are two separate records.
    ana.patch(f"/posts/{p['id']}", {"title": "Changed", "fields": {"learned": "Other words"}})
    assert ana.get(f"/v1/journal/entries/{entry}")["review"]["lesson"] == "Wait for the close."
    ana.delete(f"/posts/{p['id']}")
    assert ana.get(f"/v1/journal/entries/{entry}")["review"]["notes"] == "Secret private note."


def test_performance_summary(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    ana.trade()
    ana.trade()
    s = ana.get("/shareable/performance")
    assert [i["ref"] for i in s["items"]] == [ana.account]
    att = ana.post("/attachments/performance", {"ref": ana.account, "fields": ["win_rate", "risk"]})
    d = att["data"]
    assert d["facts"][0]["value"] == 2 and "sample size" in d["facts"][0]["label"]
    assert any("Fewer than 30" in x for x in d["limits"]) and att["verified"]
    ben.post("/attachments/performance", {"ref": ana.account, "fields": []}, 404)
    ana.write("My month", type="achievement", attachments=[att["id"]])
    assert ben.get(f"/people/{ana.handle}")["performance"] == []  # still off in the profile
    ana.patch("/me", {"privacy": {"performance": True}})
    assert len(ben.get(f"/people/{ana.handle}")["performance"]) == 1


def test_records_must_exist(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    for kind in ("trade", "challenge", "competition", "achievement", "strategy", "performance"):
        ana.post(f"/attachments/{kind}", {"ref": "invented_1", "fields": []}, 404)
    ana.post("/attachments/backtest", {"ref": "x"}, 422)  # SOBA has no Strategy Tester


# ============================================================================== strategies
def test_strategy_share_copy_and_compare(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    setup = ana.post("/v1/journal/templates", {"kind": "setup",
        "name": "Range fade", "description": "Trade the edges.", "entry_criteria": ["Third touch"],
        "risk_rules": ["1% at most"], "observations": "My secret statistics"})["id"]  # fmt: skip
    on = ["description", "entry_criteria"]
    locked = ana.post("/attachments/strategy", {"ref": setup, "fields": on})
    assert "My observations" in locked["data"]["not_shared"]
    assert "never places a trade" in locked["data"]["kind_note"]
    a = ana.write("Locked", type="strategy", attachments=[locked["id"]])["id"]
    assert ben.post(f"/posts/{a}/strategy-copy", None, 403)["code"] == "no_copy"
    ben.put(f"/posts/{a}/saved", {"on": True})  # saving is always possible
    free = ana.post("/attachments/strategy", {"ref": setup, "fields": on, "allow_copy": True})
    b = ana.write(
        "Free", type="strategy", attachments=[free["id"]], fields={"limitations": "Fails in trends"}
    )["id"]
    orders = kit.svc.store.row("SELECT COUNT(*) AS n FROM orders")["n"]  # type: ignore[index]
    copy = ben.post(f"/posts/{b}/strategy-copy")
    assert ben.post(f"/posts/{b}/strategy-copy") == copy | {"existing": True}
    ana.post(f"/posts/{b}/strategy-copy", None, 409)
    raw = json.dumps(ben.get("/v1/journal/templates?kind=setup"))
    assert "secret statistics" not in raw and ana.name in raw
    ben.put(
        f"/v1/journal/templates/{copy['setup_id']}",
        {
            "kind": "setup",
            "name": "Range fade",
            "description": "Mine",
            "entry_criteria": ["Third touch"],
        },
    )
    c = ben.get(f"/strategy-copies/{copy['setup_id']}")
    changed = {r["id"]: r["changed"] for r in c["rows"]}
    assert changed["description"] and not changed["entry_criteria"]
    assert c["author"]["handle"] == ana.handle and c["post"] == b
    # The original is untouched, and a fork names its source by itself.
    assert (
        ana.get("/v1/journal/templates?kind=setup")["mine"][0]["description"] == "Trade the edges."
    )
    fork = ben.post("/attachments/strategy", {"ref": copy["setup_id"], "fields": on})
    assert fork["data"]["forked_from"]["author"]["handle"] == ana.handle
    now = kit.svc.store.row("SELECT COUNT(*) AS n FROM orders")["n"]  # type: ignore[index]
    assert now == orders
