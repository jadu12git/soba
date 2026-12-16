"""The mandatory end-to-end trading scenarios, on deterministic hand-written quotes.

Every expected number is worked out by hand in the comments, independently of the code.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

from soba.broker.store import Store
from tests.brokerkit import USER, FakeMarket, Sim


def test_scenario_1_profitable_long_hits_take_profit() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    r = s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    assert r["order"]["status"] == "pending"  # waits for the next quote
    s.tick("SBX", "4800.1", "4800.3")  # buys pay the ask: 4800.3
    pos = s.position(aid, "SBX")
    assert pos is not None
    assert pos["avg_entry_price"] == "4800.3" and pos["quantity"] == "2"
    # commission 2 per contract x 2 = 4.00
    assert s.ledger(aid) == [("initial_capital", "10000.00"), ("commission", "-4.00")]
    # margin: notional at the bid 4800.1 x 2 x 10 = 96,002 x 5% = 4,800.10
    assert pos["margin"] == "4800.10"
    s.protect(aid, pos["id"], stop_loss="4790.0", take_profit="4810.0")
    s.tick("SBX", "4805.0", "4805.2")
    assert s.position(aid, "SBX") is not None
    s.tick("SBX", "4810.0", "4810.2")  # TP: sell limit, bid 4810.0 >= 4810.0
    assert s.position(aid, "SBX") is None
    # gross (4810.0 - 4800.3) x 2 x 10 = 194.00; costs 4 + 4; net 186.00
    assert s.ledger(aid)[1:] == [
        ("commission", "-4.00"),
        ("commission", "-4.00"),
        ("realized_pnl", "194.00"),
    ]
    acc = s.summary(aid)
    assert acc["balance"] == "10186.00" and acc["equity"] == "10186.00"
    assert acc["realized_pnl"] == "194.00" and acc["total_commissions"] == "8.00"
    (t,) = s.trades(aid)
    assert (t["entry_price"], t["exit_price"], t["exit_reason"]) == (
        "4800.3",
        "4810.0",
        "take_profit",
    )
    assert (t["gross_pnl"], t["commission"], t["net_pnl"]) == ("194.00", "8.00", "186.00")
    assert s.snap(aid)["orders"] == []  # the stop loss was cancelled (one cancels the other)
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_scenario_2_losing_short_stopped_out_through_a_gap() -> None:
    s = Sim()
    aid = s.account()
    s.tick("OREX", "78.50", "78.52")
    s.order(aid, symbol="OREX", side="sell", type="market", quantity=3)
    s.tick("OREX", "78.49", "78.51")  # sells receive the bid: 78.49
    pos = s.position(aid, "OREX")
    assert pos is not None and pos["direction"] == "short"
    s.protect(aid, pos["id"], stop_loss="78.80", take_profit="78.00")
    s.tick("OREX", "78.70", "78.72")
    s.tick("OREX", "78.85", "78.87")  # jumps over 78.80: buy stop fills at the ask 78.87
    assert s.position(aid, "OREX") is None
    # gross (78.49 - 78.87) x 3 x 100 = -114.00; commission 2.5 x 3 = 7.50 each side
    (t,) = s.trades(aid)
    assert (t["exit_price"], t["exit_reason"]) == ("78.87", "stop_loss")
    assert (t["gross_pnl"], t["commission"], t["net_pnl"]) == ("-114.00", "15.00", "-129.00")
    execs = s.broker.executions(USER, aid, None, 10, 0)
    assert execs[0]["slippage_ticks"] == 7  # 7 ticks worse than the 78.80 stop
    acc = s.summary(aid)
    assert acc["balance"] == "9871.00" and acc["equity"] == "9871.00"


def test_scenario_3_pending_limit_fills_at_limit_or_better() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    r = s.order(aid, symbol="SBX", side="buy", type="limit", quantity=2, limit_price="4795.0")
    oid = r["order"]["id"]
    s.tick("SBX", "4797.0", "4797.2")
    assert s.position(aid, "SBX") is None
    assert [o["status"] for o in s.snap(aid)["orders"]] == ["pending"]
    # reserved margin: 4795.0 x 2 x 10 x 5% = 4,795.00
    assert s.summary(aid)["reserved_margin"] == "4795.00"
    s.tick("SBX", "4794.6", "4794.8")  # ask 4794.8 <= 4795.0: fills at 4794.8 (better)
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["avg_entry_price"] == "4794.8"
    detail = s.broker.order_detail(USER, aid, oid)
    assert detail["status"] == "filled" and detail["avg_fill_price"] == "4794.8"
    assert [h["to"] for h in detail["history"]] == [
        "created",
        "submitted",
        "validating",
        "accepted",
        "pending",
        "filled",
    ]
    assert s.summary(aid)["reserved_margin"] == "0.00"


def test_scenario_4_partial_close() -> None:
    s = Sim()
    aid = s.account()
    s.tick("ARCZEN", "1.25000", "1.25004")
    s.order(aid, symbol="ARCZEN", side="buy", type="market", quantity=10000)
    s.tick("ARCZEN", "1.25001", "1.25005")  # entry 1.25005, commission 0.00003 x 10,000 = 0.30
    pos = s.position(aid, "ARCZEN")
    assert pos is not None
    s.protect(aid, pos["id"], stop_loss="1.24800", take_profit="1.25400")
    s.broker.close_position(USER, aid, pos["id"], Decimal("4000"))
    s.tick("ARCZEN", "1.25100", "1.25104")  # closes 4,000 at the bid 1.25100
    # gross (1.25100 - 1.25005) x 4,000 = 3.80; entry commission share 0.30 x 0.4 = 0.12;
    # exit commission 0.00003 x 4,000 = 0.12; net 3.56
    (t,) = s.trades(aid)
    assert (t["quantity"], t["gross_pnl"], t["commission"], t["net_pnl"]) == (
        "4000",
        "3.80",
        "0.24",
        "3.56",
    )
    assert t["exit_reason"] == "partial_close"
    pos = s.position(aid, "ARCZEN")
    assert pos is not None and pos["quantity"] == "6000"
    # margin at leverage 20 (5%): 1.25100 x 6,000 x 5% = 375.30
    assert pos["margin"] == "375.30"
    protective = {o["role"]: o["quantity"] for o in s.snap(aid)["orders"]}
    assert protective == {"stop_loss": "6000", "take_profit": "6000"}
    # balance 10,000 - 0.30 - 0.12 + 3.80 = 10,003.38
    assert s.summary(aid)["balance"] == "10003.38"


def test_scenario_5_margin_call_then_liquidation() -> None:
    s = Sim()
    aid = s.account(balance="3000")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")  # long 1 at 4800.2, commission 2
    s.tick("SBX", "4740.0", "4740.2")
    # equity 2,998 + (4740.0 - 4800.2) x 10 = 2,396.00; used 4740 x 10 x 5% = 2,370.00: fine
    assert s.summary(aid)["status"] == "active"
    s.tick("SBX", "4735.0", "4735.2")
    # equity 2,346.00 < used 2,367.50: margin call, new risk blocked
    acc = s.summary(aid)
    assert acc["status"] == "margin_call"
    r = s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    assert r["order"]["status"] == "rejected" and r["order"]["reject_code"] == "account_restricted"
    s.tick("SBX", "4610.0", "4610.2")
    # equity 2,998 - 1,902 = 1,096 < maintenance 4610 x 10 x 5% x 50% = 1,152.50: liquidation
    assert s.position(aid, "SBX") is None
    (t,) = s.trades(aid)
    assert (t["exit_reason"], t["exit_price"], t["gross_pnl"]) == (
        "liquidation",
        "4610.0",
        "-1902.00",
    )
    acc = s.summary(aid)
    assert acc["balance"] == "1094.00" and acc["status"] == "active"
    kinds = [e["type"] for e in s.broker.events(USER, aid, 0, 1000)]
    assert "margin.warning" in kinds and "liquidation" in kinds
    liq = next(e for e in s.broker.events(USER, aid, 0, 1000) if e["type"] == "liquidation")
    assert liq["data"]["equity_after"] == "1094.00"


def test_liquidation_gap_uses_negative_balance_protection() -> None:
    s = Sim()
    aid = s.account(balance="3000")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")
    s.tick("SBX", "4400.0", "4400.2")  # loss 4,002 + 2 + 2 costs: balance would be -1,006
    assert s.summary(aid)["balance"] == "0.00"
    assert s.ledger(aid)[-1] == ("negative_balance_protection", "1006.00")
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_scenario_6_reconnect_restores_authoritative_state() -> None:
    # The browser is gone while the backend keeps processing quotes; a new snapshot plus the
    # events after the last seen sequence number tell the whole story.
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1, stop_loss="4790.0")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="sell", type="limit", quantity=1, limit_price="4820.0")
    seen = s.snap(aid)["event_seq"]
    # ... disconnected: the market moves, the stop loss fires
    s.tick("SBX", "4795.0", "4795.2")
    s.tick("SBX", "4789.9", "4790.1")
    snap = s.snap(aid)
    assert snap["positions"] == []
    missed = s.broker.events(USER, aid, seen, 1000)
    assert [e["seq"] for e in missed] == list(range(seen + 1, snap["event_seq"] + 1))
    assert any(e["type"] == "trade.closed" for e in missed)
    # the sell limit is still working; with no position it would now OPEN a short (netting)
    assert [o["type"] for o in snap["orders"]] == ["limit"]


def test_scenario_7_idempotent_submit_and_replayed_market_event() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    a = s.order(aid, key="k-1", symbol="SBX", side="buy", type="market", quantity=1)
    b = s.order(aid, key="k-1", symbol="SBX", side="buy", type="market", quantity=1)
    assert a["order"]["id"] == b["order"]["id"] and b.get("replayed")
    assert len(s.broker.orders(USER, aid, None, 100, 0)) == 1
    with pytest.raises(Exception, match="different request"):
        s.order(aid, key="k-1", symbol="SBX", side="buy", type="market", quantity=2)
    t = s.tick("SBX", "4800.1", "4800.3")
    s.broker.on_ticks("test", "SBX", [t])  # the same market event again
    s.broker.on_ticks("test", "SBX", [t])
    assert len(s.broker.executions(USER, aid, None, 100, 0)) == 1
    assert s.broker.stats["duplicate_ticks"] == 2
    assert s.position(aid, "SBX")["quantity"] == "1"  # type: ignore[index]


def test_scenario_9_reset_archives_history() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="sell", type="market", quantity=1)
    s.tick("SBX", "4805.0", "4805.2")  # closed: +48.00 gross
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1, stop_loss="4790.0")
    s.tick("SBX", "4805.0", "4805.2")
    s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4700.0")
    old_period = s.summary(aid)["period_id"]
    with pytest.raises(Exception, match="confirm"):
        s.broker.reset_account(USER, aid, confirm=False)
    snap = s.broker.reset_account(USER, aid, confirm=True, initial_balance=Decimal("5000"))
    acc = snap["account"]
    assert acc["balance"] == "5000.00" and acc["period_number"] == 2
    assert snap["positions"] == [] and snap["orders"] == []
    old_trades = s.broker.trades(USER, aid, old_period, 100, 0)
    assert {t["exit_reason"] for t in old_trades} == {"opposite_order", "account_reset"}
    periods = s.broker.periods(USER, aid)
    assert [p["end_reason"] for p in periods] == ["reset", None]
    assert s.broker.trades(USER, aid, acc["period_id"], 100, 0) == []
    cancelled = [o for o in s.broker.orders(USER, aid, old_period, 100, 0) if o["type"] == "limit"]
    assert (
        cancelled[0]["status"] == "cancelled" and cancelled[0]["cancel_reason"] == "account_reset"
    )


def test_scenario_10_reconciliation_after_mixed_trading() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.tick("OREX", "78.50", "78.52")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=3)
    s.order(aid, symbol="OREX", side="sell", type="market", quantity=2)
    s.tick("SBX", "4800.0", "4800.2")  # long 3 @ 4800.2
    s.tick("OREX", "78.50", "78.52")  # short 2 @ 78.50
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"], Decimal("1"))
    s.tick("SBX", "4810.0", "4810.2")  # +98.00 on 1
    s.order(aid, symbol="SBX", side="sell", type="market", quantity=4)  # close 2, reverse 2
    s.tick("SBX", "4790.0", "4790.2")  # (4790.0 - 4800.2) x 2 x 10 = -204.00; short 2 @ 4790.0
    s.tick("OREX", "78.60", "78.62")
    # Independent rebuild: 10,000 + 98 - 204 - commissions
    # SBX commissions: 3x2 + 1x2 + 4x2 = 16; OREX: 2 x 2.5 = 5  -> 9,873.00
    acc = s.summary(aid)
    assert acc["balance"] == "9873.00"
    # unrealized: SBX short 2 from 4790.0 marked at ask 4790.2: -4.00;
    # OREX short 2 from 78.50 at ask 78.62: -24.00
    assert acc["unrealized_pnl"] == "-28.00"
    assert acc["equity"] == "9845.00"
    # used margin: SBX 4790.2 x 2 x 10 x 5% = 4,790.20; OREX 78.62 x 2 x 100 x 10% = 1,572.40
    assert acc["used_margin"] == "6362.60"
    assert acc["free_margin"] == "3482.40"
    level = (Decimal("9845") / Decimal("6362.60") * 100).quantize(Decimal("0.01"))
    assert acc["margin_level"] == str(level)
    rec = s.broker.reconcile(USER, aid)
    assert rec["balanced"] and rec["ledger_sum"] == acc["balance"]


def test_backend_restart_recovers_state(tmp_path: Path) -> None:
    db = tmp_path / "broker.db"
    s = Sim(store=Store(db))
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1, stop_loss="4790.0")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0")
    before = s.snap(aid)
    s.store.close()
    s2 = Sim(store=Store(db), market=s.market)
    s2.seq = s.seq
    after = s2.snap(aid)
    assert after["account"]["balance"] == before["account"]["balance"]
    assert [p["id"] for p in after["positions"]] == [p["id"] for p in before["positions"]]
    assert sorted(o["id"] for o in after["orders"]) == sorted(o["id"] for o in before["orders"])
    # and it keeps trading: the restored stop loss still fires
    s2.tick("SBX", "4795.0", "4795.2")
    s2.tick("SBX", "4789.0", "4789.2")
    # Both the stop (bid 4789.0 <= 4790.0) and the buy limit (ask 4789.2 <= 4790.0) are hit.
    # Protective orders go first: the original long closes, then the limit opens a new long.
    assert s2.position(aid, "SBX") is not None
    trades = s2.trades(aid)
    assert [t["exit_reason"] for t in trades] == ["stop_loss"]


def test_market_instance_change_settles_at_last_saved_price(tmp_path: Path) -> None:
    db = tmp_path / "broker.db"
    s = Sim(store=Store(db))
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4700.0")
    s.tick("SBX", "4812.0", "4812.2")
    s.broker.save_marks()
    s.store.close()
    m2 = FakeMarket(instance="test:999:def")  # the market was regenerated
    s2 = Sim(store=Store(db), market=m2)
    snap = s2.snap(aid)
    assert snap["positions"] == [] and snap["orders"] == []
    (t,) = s2.trades(aid)
    assert (t["exit_reason"], t["exit_price"], t["gross_pnl"]) == (
        "market_reset",
        "4812.0",
        "118.00",
    )
