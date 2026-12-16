"""Unit tests for the broker: formulas, the state machine, validation and execution rules."""

from __future__ import annotations

import threading
from decimal import Decimal

import pytest

from soba.broker import calc, money
from soba.broker.instruments import InstrumentRegistry
from soba.broker.models import InvalidTransition, Order, OrderStatus, OrderType, Side
from soba.broker.requests import ModifyRequest
from soba.market.instruments import DEFAULT_INSTRUMENTS
from tests.brokerkit import OTHER, USER, Sim

REG = InstrumentRegistry({s.symbol: s for s in DEFAULT_INSTRUMENTS})


def inst(sym: str):  # type: ignore[no-untyped-def]
    i = REG.get(sym)
    assert i is not None
    return i


# ------------------------------------------------------------------ formulas
def test_pnl_long_short_and_multipliers() -> None:
    d = Decimal
    # SBX: 10 per point. Long 2 from 4800.3 to 4810.0 = 9.7 x 2 x 10
    assert calc.gross_pnl(inst("SBX"), Side.BUY, d("4800.3"), d("4810.0"), d(2)) == d("194.0")
    # short OREX 3 from 78.49 to 78.87: -0.38 x 3 x 100
    assert calc.gross_pnl(inst("OREX"), Side.SELL, d("78.49"), d("78.87"), d(3)) == d("-114.00")
    # KITE 0.125 coin, 32000 -> 32100
    assert calc.gross_pnl(inst("KITE"), Side.BUY, d(32000), d(32100), d("0.125")) == d("12.5")
    # tick values: SBX 0.1 x 10 = 1; OREX 0.01 x 100 = 1; ARCZEN 0.00001 per unit
    assert inst("SBX").tick_value == 1 and inst("OREX").tick_value == 1
    assert inst("ARCZEN").tick_value == d("0.00001")


def test_commission_models() -> None:
    d = Decimal
    assert calc.commission(inst("SBX"), d(3), d(4800)) == d("6.00")  # per contract
    assert calc.commission(inst("ARCZEN"), d(10000), d("1.25")) == d("0.30")  # per unit
    # percentage: 0.1% of 0.125 x 32000 = 4.00
    assert calc.commission(inst("KITE"), d("0.125"), d(32000)) == d("4.00")
    # half-up rounding: 0.1% of 0.001 x 32005 = 0.032005 -> 0.03; 0.005 -> 0.01
    assert money.fee(d("0.005")) == d("0.01") and money.pnl(d("0.005")) == d("0.00")


def test_margin_leverage_changes_capital_not_pnl() -> None:
    d = Decimal
    sbx = inst("SBX")
    # instrument max leverage 20 (5%). Account 1:10 needs 10%, account 1:100 is capped at 5%.
    assert calc.initial_margin(sbx, d(1), d(4800), 10) == d("4800.00")
    assert calc.initial_margin(sbx, d(1), d(4800), 100) == d("2400.00")
    assert calc.maintenance_margin(sbx, d(1), d(4800), 100) == d("1200.00")
    # same exposure, same P&L whatever the leverage
    assert calc.gross_pnl(sbx, Side.BUY, d(4800), d(4810), d(1)) == d(100)
    assert money.margin(d("0.001")) == d("0.01")  # margin rounds up


def test_weighted_average_and_risk_sizing() -> None:
    d = Decimal
    assert calc.weighted_avg(d(2), d("4800.0"), d(1), d("4803.0")) == d("4801.000000000000")
    sbx = inst("SBX")
    # risk per contract: 10 points x 10 + commission 2 x 2 = 104 -> 300 buys 2 (rounds down)
    assert calc.risk_per_unit(sbx, d(4800), d(4790), d(0)) == d(104)
    assert calc.size_for_risk(sbx, d(300), d(4800), d(4790), d(0)) == d(2)
    assert calc.size_for_risk(sbx, d(100), d(4800), d(4790), d(0)) == d(0)
    # KITE in 0.001 steps never exceeds the budget
    kite = inst("KITE")
    q = calc.size_for_risk(kite, d(50), d(32000), d(31500), d(0))
    assert q > 0 and calc.risk_per_unit(kite, d(32000), d(31500), d(0)) * q <= 50
    assert money.is_multiple(q, d("0.001"))


def test_margin_level_without_margin_is_unrestricted() -> None:
    assert calc.margin_level(Decimal(100), Decimal(0)) is None
    assert calc.margin_level(Decimal(150), Decimal(100)) == Decimal("150.00")


# ------------------------------------------------------------- state machine
def _order() -> Order:
    return Order("o", "a", "p", "m", "i", "SBX", Side.BUY, OrderType.MARKET, Decimal(1))


def test_state_machine_blocks_invalid_transitions() -> None:
    o = _order()
    for nxt in (
        OrderStatus.SUBMITTED,
        OrderStatus.VALIDATING,
        OrderStatus.ACCEPTED,
        OrderStatus.PENDING,
    ):
        o.transition(nxt)
    o.transition(OrderStatus.FILLED)
    with pytest.raises(InvalidTransition):
        o.transition(OrderStatus.CANCELLED)  # can't cancel a filled order
    with pytest.raises(InvalidTransition):
        o.transition(OrderStatus.FILLED)  # can't fill twice
    e = _order()
    e.status = OrderStatus.EXPIRED
    with pytest.raises(InvalidTransition):
        e.transition(OrderStatus.PENDING)  # can't reopen an expired order


# ------------------------------------------------------------------ validation
@pytest.mark.parametrize(
    ("kw", "code"),
    [
        ({"quantity": "1.5"}, "invalid_quantity"),
        ({"quantity": "0"}, "invalid_quantity"),
        ({"quantity": "101"}, "invalid_quantity"),
        ({"type": "limit", "limit_price": "4790.05"}, "invalid_price_increment"),
        ({"type": "limit"}, "missing_price"),
        ({"type": "stop", "stop_price": "4795.0"}, "invalid_price_increment"),  # buy stop below ask
        ({"stop_loss": "4805.0"}, "invalid_protective_order"),
        ({"take_profit": "4790.0"}, "invalid_protective_order"),
        ({"symbol": "NOPE"}, "instrument_unavailable"),
        ({"tif": "gtd"}, "invalid_expiry"),
        ({"type": "stop", "stop_price": "4810.0", "tif": "ioc"}, "unsupported_order_type"),
        ({"quantity": "50"}, "insufficient_margin"),  # 50 x 4800 x 10 x 5% = 120,000
    ],
)
def test_rejections_are_structured(kw: dict[str, str], code: str) -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    args = {"symbol": "SBX", "side": "buy", "type": "market", "quantity": "1"} | kw
    r = s.order(aid, **args)
    assert r["order"]["status"] == "rejected"
    assert r["order"]["reject_code"] == code and r["order"]["reject_message"]


def test_no_quote_is_rejected_as_stale() -> None:
    s = Sim()
    aid = s.account()
    r = s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    assert r["order"]["reject_code"] == "stale_market_quote"


def test_preview_changes_nothing() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    from soba.broker.requests import OrderRequest

    p = s.broker.preview(
        USER,
        aid,
        OrderRequest("SBX", "buy", "market", Decimal(2), stop_loss="4790.0", take_profit="4830.0"),
    )
    assert p["valid"] and p["estimated_price"] == "4800.2"
    # margin 4800.2 x 2 x 10 x 5% = 4800.20; loss 10.2 x 20 + 4 + 4 = 212; reward 29.8 x 20 - 8
    assert p["margin_required"] == "4800.20"
    assert p["loss_at_stop"] == "212.00" and p["reward_at_target"] == "588.00"
    assert p["risk_reward"] == "2.77" and p["risk_pct_of_equity"] == "2.12"
    assert s.broker.orders(USER, aid, None, 10, 0) == []
    assert s.summary(aid)["balance"] == "10000.00"


def test_risk_based_sizing_rounds_down() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    from soba.broker.requests import OrderRequest, SizingRequest

    # 1% of 10,000 = 100; per contract (4800.2 - 4790.0) x 10 + 4 = 106 -> 0 contracts
    p = s.broker.preview(
        USER,
        aid,
        OrderRequest(
            "SBX",
            "buy",
            "market",
            None,
            stop_loss="4790.0",
            sizing=SizingRequest("risk_percent", Decimal(1)),
        ),
    )
    assert not p["valid"] and p["reject_code"] == "invalid_quantity"
    p = s.broker.preview(
        USER,
        aid,
        OrderRequest(
            "SBX",
            "buy",
            "market",
            None,
            stop_loss="4790.0",
            sizing=SizingRequest("risk_amount", Decimal(330)),
        ),
    )
    assert p["valid"] and p["quantity"] == "3"  # 330 / 106 = 3.1 -> 3


# ------------------------------------------------------------------ execution
def test_order_never_fills_on_a_quote_older_than_itself() -> None:
    s = Sim()
    aid = s.account()
    t = s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.broker.on_ticks("test", "SBX", [t])  # the quote the order was priced on, replayed
    assert s.position(aid, "SBX") is None


def test_buy_and_sell_stop_entries_with_gap() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="stop", quantity=1, stop_price="4805.0")
    s.tick("SBX", "4804.0", "4804.2")
    assert s.position(aid, "SBX") is None
    s.tick("SBX", "4807.0", "4807.2")  # gap through 4805: fills at the ask 4807.2
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["avg_entry_price"] == "4807.2"
    ex = s.broker.executions(USER, aid, None, 1, 0)[0]
    assert ex["slippage_ticks"] == 22  # 2.2 points past the stop


def test_stop_limit_can_stay_unfilled() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    r = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="stop_limit",
        quantity=1,
        stop_price="4805.0",
        limit_price="4806.0",
    )
    s.tick("SBX", "4808.0", "4808.2")  # triggered, but 4808.2 is above the 4806.0 limit
    detail = s.broker.order_detail(USER, aid, r["order"]["id"])
    assert detail["status"] == "triggered" and s.position(aid, "SBX") is None
    s.tick("SBX", "4805.5", "4805.7")  # back within the limit: fills
    assert s.position(aid, "SBX")["avg_entry_price"] == "4805.7"  # type: ignore[index]


def test_sell_limit_never_fills_below_limit() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="sell", type="limit", quantity=1, limit_price="4810.0")
    s.tick("SBX", "4809.9", "4810.1")
    assert s.position(aid, "SBX") is None
    s.tick("SBX", "4812.0", "4812.2")  # gaps up: fills at the better 4812.0
    assert s.position(aid, "SBX")["avg_entry_price"] == "4812"  # type: ignore[index]


def test_gtd_expiry_uses_simulated_time() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    r = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="limit",
        quantity=1,
        limit_price="4700.0",
        tif="gtd",
        expire_at=s.market.now + 2000,
    )
    s.tick("SBX", "4800.0", "4800.2")
    assert s.snap(aid)["orders"]
    s.tick("SBX", "4800.0", "4800.2")  # simulated time reaches the expiry
    assert s.broker.order_detail(USER, aid, r["order"]["id"])["status"] == "expired"


def test_ioc_and_fok_cancel_when_not_marketable() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    a = s.order(
        aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0", tif="ioc"
    )
    b = s.order(
        aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0", tif="fok"
    )
    c = s.order(
        aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4801.0", tif="fok"
    )
    s.tick("SBX", "4800.0", "4800.2")
    get = s.broker.order_detail
    assert get(USER, aid, a["order"]["id"])["cancel_reason"] == "ioc_not_filled"
    assert get(USER, aid, b["order"]["id"])["cancel_reason"] == "fok_not_filled"
    assert get(USER, aid, c["order"]["id"])["status"] == "filled"


def test_increase_reduce_reverse_netting() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    s.tick("SBX", "4800.0", "4800.0")  # long 2 @ 4800.0
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4803.0", "4803.0")  # +1 @ 4803.0 -> avg 4801.0
    assert s.position(aid, "SBX")["avg_entry_price"] == "4801"  # type: ignore[index]
    s.order(aid, symbol="SBX", side="sell", type="market", quantity=5)
    s.tick("SBX", "4806.0", "4806.0")  # closes 3 (+150), opens short 2 @ 4806.0
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["direction"] == "short" and pos["quantity"] == "2"
    assert pos["avg_entry_price"] == "4806"
    (t,) = s.trades(aid)
    assert (t["quantity"], t["gross_pnl"]) == ("3", "150.00")


def test_protection_can_lock_in_profit_beyond_entry() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.tick("SBX", "4820.0", "4820.2")
    # stop ABOVE the 4800.2 entry is fine for a long while the bid is 4820.0
    p = s.protect(aid, pos["id"], stop_loss="4810.0")
    assert p["stop_loss"] == "4810.0"
    with pytest.raises(Exception, match="below the current bid"):
        s.protect(aid, pos["id"], stop_loss="4825.0")
    p = s.protect(aid, pos["id"], stop_loss="breakeven")
    assert p["stop_loss"] == "4800.2"
    s.protect(aid, pos["id"], stop_loss=None)
    assert s.position(aid, "SBX")["stop_loss"] is None  # type: ignore[index]
    assert s.position(aid, "SBX")["initial_stop_loss"] is None  # type: ignore[index]


def test_original_plan_survives_stop_moves() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1, stop_loss="4790.0")
    s.tick("SBX", "4800.0", "4800.2")
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["stop_loss"] == "4790.0"
    s.protect(aid, pos["id"], stop_loss="4795.0")
    s.tick("SBX", "4794.0", "4794.2")
    (t,) = s.trades(aid)
    assert t["initial_stop_loss"] == "4790.0" and t["exit_price"] == "4794.0"
    # planned risk at the original stop: 10.2 x 10 = 102.00
    assert t["planned_risk"] == "102.00"


def test_trailing_stop_only_moves_in_favour() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1, trailing=("ticks", "50"))
    s.tick("SBX", "4800.0", "4800.2")
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["stop_loss"] == "4795.2"  # 50 ticks below the 4800.2 entry
    s.tick("SBX", "4806.0", "4806.2")  # best bid 4806.0 -> stop 4801.0
    assert s.position(aid, "SBX")["stop_loss"] == "4801.0"  # type: ignore[index]
    s.tick("SBX", "4803.0", "4803.2")  # falling: the stop stays
    assert s.position(aid, "SBX")["stop_loss"] == "4801.0"  # type: ignore[index]
    s.tick("SBX", "4800.9", "4801.1")  # bid <= 4801.0: trailing stop fills at 4800.9
    (t,) = s.trades(aid)
    assert (t["exit_reason"], t["exit_price"]) == ("trailing_stop", "4800.9")


def test_short_trailing_percent() -> None:
    s = Sim()
    aid = s.account()
    s.tick("OREX", "80.00", "80.02")
    s.order(aid, symbol="OREX", side="sell", type="market", quantity=1)
    s.tick("OREX", "80.00", "80.02")
    pos = s.position(aid, "OREX")
    assert pos is not None
    s.protect(aid, pos["id"], trailing=("percent", "1"))  # 1% of the ask 80.02 = 80 ticks
    assert s.position(aid, "OREX")["stop_loss"] == "80.82"  # type: ignore[index]
    s.tick("OREX", "79.00", "79.02")  # 1% of 79.02 -> 79 ticks -> 79.81
    assert s.position(aid, "OREX")["stop_loss"] == "79.81"  # type: ignore[index]


def test_simultaneous_stop_and_close_never_overclose() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2, stop_loss="4790.0")
    s.tick("SBX", "4800.0", "4800.2")
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"])
    s.tick("SBX", "4785.0", "4785.2")  # both the stop and the manual close are eligible
    assert s.position(aid, "SBX") is None
    (t,) = s.trades(aid)
    assert t["exit_reason"] == "stop_loss" and t["quantity"] == "2"
    closes = [o for o in s.broker.orders(USER, aid, None, 50, 0) if o["role"] == "close"]
    assert closes[0]["status"] == "cancelled" and closes[0]["cancel_reason"] == "position_closed"
    assert [p for p in s.snap(aid)["positions"]] == []  # no accidental reverse position


def test_cancel_and_modify_rules() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    r = s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0")
    oid = r["order"]["id"]
    out = s.broker.modify_order(USER, aid, oid, ModifyRequest(limit_price="4795.0"))
    assert out["limit_price"] == "4795.0"
    with pytest.raises(Exception, match="tick size"):
        s.broker.modify_order(USER, aid, oid, ModifyRequest(limit_price="4795.05"))
    s.tick("SBX", "4794.0", "4794.2")  # fills
    with pytest.raises(Exception, match="already filled"):
        s.broker.cancel_order(USER, aid, oid)


def test_competing_orders_cannot_double_spend_margin() -> None:
    s = Sim()
    aid = s.account(balance="6000")
    s.tick("SBX", "4800.0", "4800.2")
    results: list[str] = []

    def submit() -> None:
        r = s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0")
        results.append(r["order"]["status"])

    threads = [threading.Thread(target=submit) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    # each needs 2,395.00 reserved; 6,000 holds two
    assert sorted(results) == ["pending", "pending", "rejected", "rejected"]


def test_failed_transaction_rolls_back_everything(monkeypatch: pytest.MonkeyPatch) -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.0", "4800.2")
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"])

    def boom(*a: object) -> None:
        raise RuntimeError("disk full")

    monkeypatch.setattr(s.store, "insert_trade", boom)
    s.tick("SBX", "4810.0", "4810.2")  # the close fails half-way through
    assert s.position(aid, "SBX") is not None  # nothing half-applied
    assert s.summary(aid)["balance"] == "9998.00"
    assert s.broker.executions(USER, aid, None, 10, 0)[0]["reason"] == "entry"
    monkeypatch.undo()
    s.tick("SBX", "4811.0", "4811.2")  # works on the next quote
    assert s.position(aid, "SBX") is None
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_other_users_cannot_see_or_touch_an_account() -> None:
    s = Sim()
    aid = s.account()
    with pytest.raises(Exception, match="not found"):
        s.broker.snapshot(OTHER, aid)
    from soba.broker.requests import OrderRequest

    with pytest.raises(Exception, match="not found"):
        s.broker.submit(OTHER, aid, OrderRequest("SBX", "buy", "market", Decimal(1)))


def test_paused_market_orders_wait_for_resume() -> None:
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.market.is_paused = True
    s.wall.ms += 60_000  # real time passes, simulated time doesn't: the quote is not stale
    r = s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    assert r["order"]["status"] == "pending"
    s.market.is_paused = False
    s.tick("SBX", "4801.0", "4801.2")  # first quote after resume
    assert s.position(aid, "SBX")["avg_entry_price"] == "4801.2"  # type: ignore[index]


def test_practice_risk_rules_warn_or_enforce() -> None:
    from soba.broker.models import RiskSettings

    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=Decimal(1)))
    r = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="limit",
        quantity=1,
        limit_price="4790.0",
        stop_loss="4700.0",
    )
    codes = {w["code"] for w in r["warnings"]}
    assert r["order"]["status"] == "pending" and "limit_risk_per_trade" in codes
    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=Decimal(1), enforce=True))
    r = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="limit",
        quantity=1,
        limit_price="4790.0",
        stop_loss="4700.0",
    )
    assert r["order"]["status"] == "rejected" and r["order"]["reject_code"] == "risk_limit"
    r = s.order(aid, symbol="SBX", side="buy", type="limit", quantity=1, limit_price="4790.0")
    assert "no_stop_loss" in {w["code"] for w in r["warnings"]}


def test_trailing_setting_on_a_pending_entry_does_not_move_its_trigger(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Found by the randomised invariant test: the entry order carries the trailing setting for
    # the stop loss it will create, and it used to be "trailed" itself while pending.
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    stop = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="stop",
        quantity=1,
        stop_price="4810.0",
        stop_loss="4790.0",
        trailing=("ticks", "20"),
    )["order"]
    limit = s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="limit",
        quantity=1,
        limit_price="4780.0",
        stop_loss="4770.0",
        trailing=("ticks", "20"),
    )["order"]
    with caplog.at_level("ERROR"):
        s.tick("SBX", "4795.0", "4795.2")
        s.tick("SBX", "4799.0", "4799.2")
    assert not caplog.records  # the limit entry used to fail with an AssertionError each tick
    orders = {o["id"]: o for o in s.snap(aid)["orders"]}
    assert orders[stop["id"]]["stop_price"] == "4810.0"  # still waiting at its own trigger
    assert orders[stop["id"]]["status"] == "pending"
    assert orders[limit["id"]]["status"] == "pending"


def test_positions_show_the_result_at_their_stop_loss_and_take_profit() -> None:
    # What the chart prints on the SL and TP lines: close the whole position at that price,
    # minus the exit commission (SBX: 10 per point, commission 2.00 per contract).
    s = Sim()
    aid = s.account()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    s.tick("SBX", "4800.0", "4800.2")  # long 2 @ 4800.2
    pos = s.position(aid, "SBX")
    assert pos is not None
    assert pos["pnl_at_stop_loss"] is None and pos["pnl_at_take_profit"] is None
    s.protect(aid, pos["id"], stop_loss="4790.0", take_profit="4830.0")
    pos = s.position(aid, "SBX")
    assert pos is not None
    assert pos["pnl_at_stop_loss"] == "-208.00"  # (4790.0 - 4800.2) x 2 x 10 - 4.00
    assert pos["pnl_at_take_profit"] == "592.00"  # (4830.0 - 4800.2) x 2 x 10 - 4.00
