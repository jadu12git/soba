"""The rule engine with hand-written prices: every threshold below can be checked on paper.

100 units of SPX500 = 100 USD per index point, no commission, zero spread unless written.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from tests.challengekit import DAY, MIN, Kit, amount, definition, pct, rule


# ---------------------------------------------------------------------- static drawdown
def test_static_drawdown_breaches_exactly_at_the_threshold() -> None:
    k = Kit(definition([rule("static_drawdown", limit=amount(5000))]))
    k.buy(100)
    assert k.floor("static_drawdown")["threshold"] == "95000.00"
    k.tick(SPX500="4950.1")
    assert k.status == "active"
    assert k.floor("static_drawdown")["remaining"] == "10.00"
    k.tick(SPX500="4950.0")  # equity exactly 95,000
    v = k.view()
    assert v["status"] == "failed" and v["reason_code"] == "rule_breach"
    b = k.breaches()[0]["audit"]
    assert (b["threshold"], b["observed"], b["beyond"]) == ("95000.00", "95000.00", "0.00")
    assert k.position() is None


def test_static_threshold_never_moves_and_equality_can_be_allowed() -> None:
    k = Kit(definition([rule("static_drawdown", limit=pct(5), equality_breaches=False)]))
    k.buy(100)
    k.tick(SPX500="5040.0")
    assert k.floor("static_drawdown")["threshold"] == "95000.00"
    k.tick(SPX500="4950.0")
    assert k.status == "active"
    k.tick(SPX500="4949.9")
    assert k.status == "failed"


def test_price_gap_keeps_breach_and_liquidation_apart() -> None:
    """A quote jumps far beyond the threshold, with a spread: the breach equity is what was
    observed, and the liquidation fills at the bid of that quote, not at the threshold."""
    k = Kit(definition([rule("static_drawdown", limit=amount(5000))], instruments=["SBX"]))
    k.order(symbol="SBX", quantity=5)
    k.tick(SBX="4800.0")  # 5 contracts x 10 USD per point; 2 USD commission each
    k.tick(SBX="4650.0/4651.0")
    a = k.breaches()[0]["audit"]
    assert a["observed"] == "92490.00"  # 100,000 - 10 entry commission - 5 x 10 x 150
    assert a["beyond"] == "2510.00"
    liq = a["liquidation"]
    assert liq["equity_before"] == "92490.00" and liq["equity_after"] == "92480.00"
    assert liq["executions"][0]["price"] == "4650.0" and liq["commission"] == "10.00"
    assert k.view()["final_balance"] == "92480.00"
    assert any("differs from the equity at the breach" in n for n in k.report()["failure"]["notes"])


# --------------------------------------------------------------------------- daily loss
def test_daily_loss_includes_floating_loss_and_uses_session_reference() -> None:
    """The spec's example: reference 103,000, allowance 1,000, threshold 102,000."""
    k = Kit(definition([rule("daily_loss", limit=amount(1000), reference="session_equity")]))
    assert k.floor("daily_loss")["threshold"] == "99000.00"
    k.buy(100)
    k.tick(SPX500="5030.0")
    assert k.floor("daily_loss")["threshold"] == "99000.00"  # gains extend the room
    k.at(DAY, SPX500="5030.0")  # new session while the position is open
    f = k.floor("daily_loss")
    assert (f["reference"], f["threshold"]) == ("103000.00", "102000.00")
    k.tick(SPX500="5020.1")
    assert k.status == "active"
    k.tick(SPX500="5020.0")
    assert k.status == "failed"
    assert k.breaches()[0]["audit"]["session_equity"] == "103000.00"


def test_daily_loss_reference_variants() -> None:
    d = definition(
        [
            rule("daily_loss", id="bal", limit=amount(1000), reference="session_balance"),
            rule("daily_loss", id="higher", limit=amount(1500), reference="session_higher"),
            rule("daily_loss", id="init", limit=amount(2000), reference="initial"),
            rule(
                "daily_loss",
                id="pct",
                limit=pct(2),
                pct_base="reference",
                reference="session_equity",
            ),
        ]
    )
    k = Kit(d)
    k.buy(100)
    k.at(DAY - 1000, SPX500="5030.0")
    k.at(DAY, SPX500="5030.0")
    assert k.floor("bal")["threshold"] == "99000.00"  # nothing realized yet
    assert k.floor("higher")["threshold"] == "101500.00"
    assert k.floor("init")["threshold"] == "98000.00"
    assert k.floor("pct")["threshold"] == "100940.00"  # 103,000 - 2% of 103,000


def test_daily_loss_without_gain_extension_follows_the_session_high() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000), gains_extend=False)]))
    k.buy(100)
    k.tick(SPX500="5020.0")
    assert k.floor("daily_loss")["threshold"] == "101000.00"
    k.tick(SPX500="5010.0")
    assert k.status == "failed"


def test_daily_loss_counts_commissions() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(30))], instruments=["SBX"]))
    k.order(symbol="SBX", quantity=10)
    k.tick(SBX="4800.0")  # 20 USD commission, no price move
    assert k.floor("daily_loss")["remaining"] == "10.00"
    k.tick(SBX="4799.9")  # -10 USD: 30 in total
    assert k.status == "failed"


def test_daily_loss_on_balance_ignores_floating_loss() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000), measure="balance")]))
    k.buy(100)
    k.tick(SPX500="4980.0")
    assert k.status == "active" and k.floor("daily_loss")["value"] == "100000.00"
    k.close("4980.0")
    assert k.status == "failed"


def test_session_lock_closes_positions_and_unlocks_next_session() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000), consequence="lock_session")]))
    k.buy(100)
    k.order(quantity=1, type="limit", limit_price="4000.0")
    k.tick(SPX500="4989.0")
    assert k.status == "active" and k.live()["restricted"] == "lock"
    snap = k.broker.snapshot(k.user, k.acc)
    assert not snap["positions"] and not snap["orders"]
    out = k.order(quantity=1)["order"]
    assert out["status"] == "rejected" and "next simulated session" in out["reject_message"]
    k.at(DAY, SPX500="4989.0")
    assert k.live()["restricted"] == ""
    assert k.order(quantity=1)["order"]["status"] == "pending"
    assert len(k.breaches()) == 1


def test_restrict_keeps_positions_but_blocks_new_risk() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000), consequence="restrict")]))
    k.buy(100)
    k.tick(SPX500="4989.0")
    assert k.position() is not None
    assert k.order(quantity=1)["order"]["status"] == "rejected"
    k.close("4995.0", qty="50")  # reducing is always possible
    assert k.position()["quantity"] == "50"  # type: ignore[index]
    k.tick(SPX500="4989.0")
    assert len(k.breaches()) == 1  # not recorded again while it stays restricted


# ------------------------------------------------------------------- intraday trailing
def test_intraday_trailing_scenario_from_the_spec() -> None:
    k = Kit(definition([rule("trailing_drawdown", limit=amount(3000))]))
    assert k.floor("trailing_drawdown")["threshold"] == "97000.00"
    k.buy(100, stop_loss="4900.0")
    k.tick(SPX500="5040.0")  # unrealized +4,000
    assert k.floor("trailing_drawdown")["threshold"] == "101000.00"
    k.tick(SPX500="5020.0")
    assert k.floor("trailing_drawdown")["threshold"] == "101000.00"  # never down
    k.tick(SPX500="5009.5")
    assert k.status == "failed"
    f = k.report()["failure"]
    facts = {x["label"]: x["value"] for x in f["facts"]}
    assert facts["Peak account equity"] == "$104,000"
    assert facts["Allowance"] == "$3,000"
    assert facts["Applicable breach threshold"] == "$101,000"
    assert facts["Equity at breach"] == "$100,950"
    assert facts["Amount beyond the threshold"] == "$50"
    assert any("own stop loss" in n for n in f["notes"])


def test_trailing_caps() -> None:
    d = definition(
        [
            rule("trailing_drawdown", id="start", limit=amount(3000), cap={"kind": "initial"}),
            rule(
                "trailing_drawdown",
                id="plus",
                limit=amount(3000),
                cap={"kind": "offset", "offset": "1000"},
            ),
            rule("trailing_drawdown", id="free", limit=amount(3000)),
        ]
    )
    k = Kit(d)
    k.buy(100)
    k.tick(SPX500="5100.0")
    assert k.floor("start")["threshold"] == "100000.00" and k.floor("start")["capped"]
    assert k.floor("plus")["threshold"] == "101000.00"
    assert k.floor("free")["threshold"] == "107000.00"


def test_trailing_on_balance_ignores_unrealized_peaks() -> None:
    k = Kit(definition([rule("trailing_drawdown", limit=amount(3000), peak="balance")]))
    k.buy(100)
    k.tick(SPX500="5040.0")
    assert k.floor("trailing_drawdown")["threshold"] == "97000.00"
    k.close("5040.0")
    assert k.floor("trailing_drawdown")["threshold"] == "101000.00"


# ------------------------------------------------------------------------- end of day
def test_eod_trailing_updates_only_at_the_boundary_but_is_enforced_all_day() -> None:
    k = Kit(definition([rule("eod_trailing_drawdown", limit=amount(3000))]))
    k.buy(100)
    k.tick(SPX500="5060.0")
    k.close("5050.0")
    assert k.floor("eod_trailing_drawdown")["threshold"] == "97000.00"
    k.at(DAY - 1000, SPX500="5050.0")
    assert k.floor("eod_trailing_drawdown")["threshold"] == "97000.00"
    k.at(DAY, SPX500="5050.0")
    assert k.floor("eod_trailing_drawdown")["threshold"] == "102000.00"  # close 105,000
    k.buy(100, "5050.0")
    k.tick(SPX500="5020.1")
    assert k.status == "active"
    k.tick(SPX500="5020.0")  # 102,000 in the middle of the session
    assert k.status == "failed"


def test_eod_reference_with_an_open_position() -> None:
    """At the close an open trade is +4,000. Balance-based trailing ignores it, equity-based
    trailing uses the last prices BEFORE the boundary, not the first ones after it."""
    d = definition(
        [
            rule("eod_trailing_drawdown", id="bal", limit=amount(6000), reference="balance"),
            rule("eod_trailing_drawdown", id="eq", limit=amount(6000), reference="equity"),
        ]
    )
    k = Kit(d)
    k.buy(100)
    k.at(DAY - 1000, SPX500="5040.0")
    k.at(DAY, SPX500="5010.0")
    assert k.floor("bal")["threshold"] == "94000.00"
    assert k.floor("eq")["threshold"] == "98000.00"


def test_eod_threshold_never_falls_after_a_losing_session() -> None:
    k = Kit(definition([rule("eod_trailing_drawdown", limit=amount(5000))]))
    k.buy(100)
    k.close("5020.0")
    k.at(DAY, SPX500="5020.0")
    k.buy(100, "5020.0")
    k.close("5010.0")
    k.at(2 * DAY, SPX500="5010.0")
    assert k.floor("eod_trailing_drawdown")["threshold"] == "97000.00"


# ----------------------------------------------------------------------------- combined
def test_most_restrictive_compatible_floor_and_separate_measures() -> None:
    d = definition(
        [
            rule("daily_loss", limit=amount(1000), reference="session_equity"),
            rule("static_drawdown", limit=amount(5000)),
            rule("trailing_drawdown", limit=amount(3000)),
            rule("static_drawdown", id="bal", limit=amount(500), measure="balance"),
            rule("static_drawdown", id="note", limit=amount(100), consequence="warn"),
        ]
    )
    k = Kit(d)
    k.buy(100)
    k.at(DAY - 1000, SPX500="5030.0")
    k.at(DAY, SPX500="5030.0")
    live = k.live()
    got = {f["id"]: f["threshold"] for f in live["floors"]}
    assert got["daily_loss"] == "102000.00"
    assert got["static_drawdown"] == "95000.00"
    assert got["trailing_drawdown"] == "100000.00"
    # the balance rule and the warning-only rule never become the equity floor
    assert live["effective"] == {"equity": "daily_loss", "balance": "bal"}
    assert live["closest"] == "bal"  # 500 left on balance, 1,000 on equity


def test_simultaneous_breaches_are_all_recorded_and_the_heaviest_decides() -> None:
    d = definition(
        [
            rule("daily_loss", limit=amount(1000), consequence="lock_session"),
            rule("static_drawdown", limit=amount(2000)),
            rule("trailing_drawdown", limit=amount(2000)),
        ]
    )
    k = Kit(d)
    k.buy(100)
    k.tick(SPX500="4970.0")
    v = k.view()
    assert v["status"] == "failed" and v["rule_id"] == "static_drawdown"  # tie: definition order
    rows = k.breaches()
    assert [b["rule_id"] for b in rows] == ["static_drawdown", "trailing_drawdown", "daily_loss"]
    assert [b["audit"]["decisive"] for b in rows] == [True, False, False]
    assert "Broken at the same moment" in " ".join(k.report()["failure"]["notes"])


def test_failure_beats_success_on_the_same_event() -> None:
    """The closing trade reaches the target and, at the same instant, another position breaks
    the daily loss limit."""
    d = definition(
        [rule("daily_loss", limit=amount(1000), measure="equity")],
        [{"id": "tgt", "type": "profit_target", "target": amount(1000)}],
    )
    k = Kit(d)
    k.order(quantity=100, take_profit="5010.0")
    k.order(symbol="NAS100", quantity=20)
    k.tick(SPX500="5000.0", NAS100="18000.0")
    k.tick(SPX500="5010.0", NAS100="17900.0")  # +1,000 realized, -2,000 floating
    v = k.view()
    assert v["status"] == "failed" and v["final_balance"] == "99000.00"


def test_stop_loss_fills_before_the_account_limit_is_checked() -> None:
    k = Kit(definition([rule("static_drawdown", limit=amount(5000))]))
    k.buy(100, stop_loss="4960.0")
    k.tick(SPX500="4960.0")  # stop: -4,000; the limit is not reached
    assert k.status == "active" and k.position() is None


def test_account_limit_comes_before_a_distant_stop() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000))]))
    pv = k.preview(quantity=100, stop_loss="4950.0")
    assert pv["challenge"]["scenario"]["breaches"] == ["Daily loss limit"]
    assert any("before this stop" in w["message"] for w in pv["warnings"])
    k.buy(100, stop_loss="4950.0")
    k.tick(SPX500="4990.0")
    assert k.status == "failed"
    t = k.broker.trades(k.user, k.acc, None, 10, 0)[0]
    assert t["exit_reason"] == "challenge_breach"


def test_margin_stop_out_happens_before_the_challenge_breach() -> None:
    d = definition([rule("static_drawdown", limit=amount(9000))], balance="10000")
    k = Kit(d)
    k.buy(39)  # 195,000 exposure at 20x: 9,750 margin, 4,875 maintenance
    k.tick(SPX500="4760.0")  # equity 640: below maintenance AND below the 1,000 floor
    trades = k.broker.trades(k.user, k.acc, None, 10, 0)
    assert trades[0]["exit_reason"] == "liquidation"
    assert k.status == "failed"
    assert k.breaches()[0]["audit"]["positions"] == []


def test_two_instruments_are_valued_at_the_same_moment() -> None:
    """NAS100 gains what SPX500 loses at the same time: no false breach from valuing one with a
    new price and the other with an old one."""
    k = Kit(definition([rule("static_drawdown", limit=amount(1000))]))
    k.order(quantity=100)
    k.order(symbol="NAS100", quantity=20)
    k.tick(SPX500="5000.0", NAS100="18000.0")
    k.tick(SPX500="4980.0", NAS100="18100.0")
    assert k.status == "active"


# --------------------------------------------------------------------------- objectives
def target(basis: str = "realized_net", **kw: object) -> dict[str, object]:
    return {"id": "tgt", "type": "profit_target", "target": amount(1000), "basis": basis, **kw}


def test_profit_target_needs_realized_profit_and_no_position() -> None:
    k = Kit(definition([], [target()]))
    k.buy(100)
    k.tick(SPX500="5015.0")
    o = k.objective("tgt")
    assert not o["met"] and "must be realized" in o["detail"]
    k.close("5015.0", qty="80")  # realized 1,200 but 20 units still open
    o = k.objective("tgt")
    assert o["met"] and k.status == "active" and "Close open positions" in o["detail"]
    k.close("5015.0")
    v = k.view()
    assert v["status"] == "passed" and v["net"] == "1500.00"
    assert k.broker.accounts[k.acc].account.status.value == "closed"


def test_profit_target_waits_for_working_orders() -> None:
    k = Kit(definition([], [target()]))
    k.buy(100)
    o = k.order(quantity=1, type="limit", limit_price="4000.0")["order"]
    k.close("5010.0")
    assert k.status == "active"
    k.broker.cancel_order(k.user, k.acc, o["id"])
    k.tick(SPX500="5010.0")
    assert k.status == "passed"


def test_profit_target_counts_costs() -> None:
    k = Kit(definition([], [target()], instruments=["SBX"]))
    k.order(symbol="SBX", quantity=10)
    k.tick(SBX="4800.0")
    k.close("4810.0", "SBX")  # +1,000 gross, 40 commission
    assert k.objective("tgt")["value"] == "$960" and k.status == "active"


def test_percentage_and_equity_targets() -> None:
    d = definition([], [target("equity") | {"target": pct(1)}])
    k = Kit(d)
    k.buy(100)
    k.tick(SPX500="5010.0")
    assert k.objective("tgt")["met"] and k.status == "active"
    k.close("5010.0")
    assert k.status == "passed"


def test_target_reached_but_days_missing() -> None:
    d = definition([], [target(), {"id": "days", "type": "trading_days", "min": 2}])
    k = Kit(d)
    k.buy(100)
    k.close("5020.0")
    assert (
        k.objective("tgt")["met"] and k.objective("days")["value"] == "1" and k.status == "active"
    )
    k.at(DAY, SPX500="5020.0")
    assert k.status == "active"
    k.buy(1, "5020.0")
    k.close("5020.0")
    assert k.status == "passed"


def test_consistency_is_a_completion_requirement_not_a_breach() -> None:
    d = definition(
        [],
        [target(), {"id": "cons", "type": "consistency", "max_share_pct": "60", "min_sessions": 2}],
    )
    k = Kit(d)
    assert k.objective("cons")["value"] == "n/a"
    k.buy(100)
    k.close("5020.0")  # +2,000: 100% of the profit in one session
    k.at(DAY, SPX500="5000.0")
    k.buy(100)
    k.close("5010.0")  # +1,000: best session is 2,000 of 3,000 = 66.7%
    assert k.objective("cons")["value"] == "66.7%" and k.status == "active"
    k.buy(100, "5010.0")
    k.close("5015.0")  # +500 more in session 2: 2,000 of 3,500 = 57.1%
    assert k.status == "passed" and not k.breaches()


def test_sessions_complete_only_at_their_end() -> None:
    k = Kit(definition([], [{"id": "sess", "type": "sessions_completed", "min": 1}]))
    k.at(DAY - 1000, SPX500="5000.0")
    assert k.status == "active"
    k.at(DAY, SPX500="5000.0")
    assert k.status == "passed"


def test_expiry_is_not_a_breach_and_closes_positions() -> None:
    k = Kit(definition([], [target()], max_days=1))
    k.buy(10)
    k.at(DAY, SPX500="5001.0")
    v = k.view()
    assert v["status"] == "expired" and v["reason_code"] == "time_limit"
    assert k.breaches() == [] and k.position() is None
    # closed at the last price before the boundary, not at the first one after it
    assert v["final_balance"] == "100000.00"


# ----------------------------------------------------------------------- order rules
def test_order_rules_refuse_without_ending_the_challenge() -> None:
    d = definition(
        [
            rule("allowed_instruments", symbols=["SPX500"]),
            rule("max_position_quantity", limits={"SPX500": "100"}),
            rule("max_order_quantity", limits={"SPX500": "60"}),
            rule("allowed_order_types", types=["market", "limit"]),
        ]
    )
    k = Kit(d)

    def refused(**kw: object) -> str:
        o = k.order(**kw)["order"]
        assert o["status"] == "rejected" and o["reject_code"] == "challenge_rule", o
        return str(o["reject_message"])

    assert "NAS100 can't be traded" in refused(symbol="NAS100", quantity=1)
    assert "limit 60" in refused(quantity=61)
    assert "Stop orders are not" in refused(quantity=1, type="stop", stop_price="5010.0")
    k.buy(60)
    k.order(quantity=30, type="limit", limit_price="4900.0")
    assert "Position size 101" in refused(quantity=11)  # 60 held + 30 waiting + 11
    assert k.status == "active" and len(k.breaches("order")) == 4
    # the account is at its limit, yet reducing always works
    assert k.order(side="sell", quantity=60)["order"]["status"] == "pending"


def test_exposure_leverage_margin_and_position_count() -> None:
    d = definition(
        [
            rule("max_exposure", limit=pct(300)),
            rule("max_leverage", max="2.5"),
            rule("max_margin_usage", max_pct="12"),
            rule("max_positions", max=1),
        ]
    )
    k = Kit(d)
    msg = lambda **kw: k.preview(**kw).get("message", "ok")  # noqa: E731
    assert "Maximum exposure" in msg(quantity=61)  # 305,000
    assert "Leverage used 2.60x" in msg(quantity=52)
    assert "Margin use 12.2%" in msg(quantity=49)  # 245,000 / 20 = 12,250
    k.buy(40)
    assert "2 instruments" in msg(symbol="NAS100", quantity="0.1")
    assert msg(side="sell", quantity=40) == "ok"


def test_risk_per_trade_counts_costs_position_and_waiting_orders() -> None:
    d = definition([rule("risk_per_trade", limit=amount(1000)), rule("require_stop")])
    k = Kit(d)
    assert "needs a stop" in k.preview(quantity=1).get("message", "") or "without a stop" in str(
        k.preview(quantity=1)["message"]
    )
    assert "Planned risk $1,010" in k.preview(quantity=101, stop_loss="4990.0")["message"]
    pos = k.buy(50, stop_loss="4990.0")  # 500 at risk
    assert k.preview(quantity=50, stop_loss="4990.0")["valid"]
    assert "$1,010" in k.preview(quantity=51, stop_loss="4990.0")["message"]
    k.order(quantity=20, type="limit", limit_price="4995.0", stop_loss="4990.0")  # 100 more
    assert not k.preview(quantity=45, stop_loss="4990.0")["valid"]
    # a wider or missing stop is refused through the position's protection too
    for change in ({"stop_loss": "4980.0"}, {"stop_loss": None}):
        with pytest.raises(Exception, match="Protective stop required"):
            k.protect(pos["id"], **change)
    k.protect(pos["id"], stop_loss="4995.0")
    assert len(k.breaches("order")) == 2 and k.status == "active"


def test_modifying_an_order_cannot_bypass_the_rules() -> None:
    from soba.broker.requests import ModifyRequest

    k = Kit(definition([rule("max_position_quantity", limits={"SPX500": "10"})]))
    o = k.order(quantity=10, type="limit", limit_price="4900.0")["order"]
    with pytest.raises(Exception, match="Maximum position size"):
        k.broker.modify_order(k.user, k.acc, o["id"], ModifyRequest(quantity=Decimal(11)))
    k.broker.modify_order(k.user, k.acc, o["id"], ModifyRequest(quantity=Decimal(5)))
    assert k.preview(quantity=5)["valid"] and not k.preview(quantity=6)["valid"]


def test_warn_and_deduct_allow_the_order_but_record_it() -> None:
    d = definition([rule("risk_per_trade", limit=amount(100), consequence="deduct")])
    k = Kit(d)
    out = k.order(quantity=100, stop_loss="4990.0")
    assert out["order"]["status"] == "pending" and out["warnings"]
    b = k.breaches("order")[0]
    assert b["consequence"] == "deduct" and b["audit"]["refused"] is False


def test_trades_per_session_and_window() -> None:
    d = definition(
        [
            rule("max_trades_per_session", max=2),
            rule("trading_window", start="00:00", end="12:00"),
        ]
    )
    k = Kit(d)
    k.buy(1)
    o = k.order(quantity=1, type="limit", limit_price="4000.0")["order"]
    assert "All 2 trades" in k.preview(quantity=1)["message"]
    k.at(12 * 60 * MIN, SPX500="5000.0")  # the window closes: the waiting entry is cancelled
    assert k.broker.order_detail(k.user, k.acc, o["id"])["status"] == "cancelled"
    assert "between 00:00 and 12:00" in k.preview(quantity=1)["message"]
    k.at(DAY, SPX500="5000.0")
    assert k.preview(quantity=1)["valid"]


def test_holding_time_overnight_and_losing_streak() -> None:
    d = definition(
        [
            rule("max_holding", minutes=30),
            rule("no_overnight"),
            rule("consecutive_losses", max=2, consequence="restrict"),
        ]
    )
    k = Kit(d)
    k.buy(10)
    k.tick(30 * MIN, SPX500="5001.0")
    assert k.position() is None and k.breaches()[0]["rule_id"] == "max_holding"
    k.at(DAY - 10 * MIN, SPX500="5001.0")
    k.buy(10, "5001.0")
    k.at(DAY, SPX500="4990.0")
    assert k.position() is None and k.breaches()[1]["rule_id"] == "no_overnight"
    assert k.broker.trades(k.user, k.acc, None, 1, 0)[0]["exit_price"] == "5001.0"
    for _ in range(2):
        k.buy(1, "5000.0")
        k.close("4999.0")
    assert k.live()["restricted"] == "restrict" and k.status == "active"


# --------------------------------------------------------------- warnings, history
def test_warning_is_sent_once_per_approach() -> None:
    k = Kit(definition([rule("static_drawdown", limit=amount(1000))]))
    k.buy(100)
    for p in ("4992.0", "4993.0", "4992.0", "4992.4", "4992.2"):
        k.tick(SPX500=p)
    assert len(k.events("challenge.warning")) == 1
    k.tick(SPX500="4999.0")  # recovered well above the line: armed again
    k.tick(SPX500="4992.0")
    assert len(k.events("challenge.warning")) == 2


def test_equity_history_keeps_steps_and_extremes() -> None:
    k = Kit(definition([rule("trailing_drawdown", limit=amount(3000))]))
    k.buy(100)
    for i in range(90):
        k.tick(SPX500=f"{5000 + (i if i < 40 else 80 - i) * 0.5:.1f}")
    pts = k.svc.equity(k.user, k.aid, 1)["points"]
    thr = [Decimal(p["floors"]["trailing_drawdown"]) for p in pts]
    assert thr == sorted(thr) and thr[0] == 97000
    assert max(Decimal(p["high"]) for p in pts) == Decimal("102000.00")
