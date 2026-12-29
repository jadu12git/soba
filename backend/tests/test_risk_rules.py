"""Personal risk rules: each one off, warning and enforced, and what they never do."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from soba.broker import risk
from soba.broker.errors import BrokerError
from soba.broker.models import RiskSettings
from soba.broker.requests import OrderRequest
from tests.brokerkit import USER, Sim


@pytest.fixture
def sim() -> Sim:
    s = Sim()
    s.tick("SBX", "100.0", "100.1")
    return s


def rules(sim: Sim, aid: str, **kw: Any) -> dict[str, Any]:
    modes = kw.pop("modes", {})
    s = RiskSettings(**{k: Decimal(v) if isinstance(v, str) and v[0].isdigit() else v
                        for k, v in kw.items()}, modes=modes)  # fmt: skip
    out: dict[str, Any] = sim.broker.update_risk_settings(USER, aid, s)
    return out


def buy(sim: Sim, aid: str, qty: str = "1", side: str = "buy", **kw: Any) -> dict[str, Any]:
    """The order after the next price (where a market order fills)."""
    o = sim.order(aid, symbol="SBX", side=side, type="market", quantity=qty, **kw)
    q = sim.broker.quotes.get("test", "SBX")
    assert q is not None
    fmt = sim.market.specs["SBX"].price_format
    sim.tick("SBX", fmt.format(q.bid), fmt.format(q.ask))
    order: dict[str, Any] = o["order"]
    return order


def warned(sim: Sim, aid: str, qty: str = "1", **kw: Any) -> set[str]:
    p = sim.broker.preview(
        USER,
        aid,
        OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(qty), **kw),
    )
    # an enforced rule answers with the refusal itself
    return {w["code"] for w in p.get("warnings", [])} | {p.get("rule_id") or p.get("reject_code")}


# rule -> (settings, how to break it, warning code)
def _hold(sim: Sim, aid: str) -> None:
    buy(sim, aid)


def _lose(sim: Sim, aid: str) -> None:
    buy(sim, aid, "10")
    sim.tick("SBX", "95.0", "95.1")
    sim.broker.close_position(USER, aid, sim.position(aid, "SBX")["id"])  # type: ignore[index]
    sim.tick("SBX", "95.0", "95.1")


CASES: dict[str, tuple[dict[str, Any], Any, dict[str, Any], str]] = {
    "risk_per_trade": ({"max_risk_pct": "1"}, None, {"qty": "100", "stop_loss": "90.0"},
                       "limit_risk_per_trade"),
    "stop_loss": ({"require_stop_loss": True}, None, {}, "limit_stop_required"),
    "open_risk": ({"max_open_risk_pct": "1"}, _hold, {"stop_loss": "99.0"}, "limit_open_risk"),
    "positions": ({"max_positions": 1}, "other", {}, "limit_positions"),
    "exposure": ({"max_exposure_per_instrument": "150"}, None, {"qty": "2"}, "limit_exposure"),
    "leverage": ({"max_leverage": 1}, None, {"qty": "15"}, "limit_leverage"),
    "trades_per_day": ({"max_trades_per_day": 1}, _lose, {}, "limit_trades_per_day"),
    "daily_loss": ({"max_daily_loss": "20"}, _lose, {}, "limit_daily_loss"),
    "drawdown": ({"max_drawdown": "20"}, _lose, {}, "limit_drawdown"),
    "cooldown": ({"cooldown_minutes": 30, "cooldown_loss": "10"}, _lose, {}, "limit_cooldown"),
    "plan": ({"require_plan": True}, None, {}, "limit_plan"),
    "review": ({"require_review": True}, None, {}, "limit_review"),
}  # fmt: skip


@pytest.mark.parametrize("rule", list(CASES))
@pytest.mark.parametrize("mode", ["off", "warn", "enforce"])
def test_each_rule_in_each_mode(sim: Sim, rule: str, mode: str) -> None:
    values, before, order, code = CASES[rule]
    aid = sim.account()
    sim.broker.discipline = lambda *_: "Something is missing"
    if rule == "cooldown":  # it starts with a loss that happens while it is on
        rules(sim, aid, **values, modes={rule: "warn"})
    if before == "other":
        sim.tick("KITE", "20.00", "20.01")
        sim.order(aid, symbol="KITE", side="buy", type="market", quantity="1")
        sim.tick("KITE", "20.00", "20.01")
    elif before is not None:
        before(sim, aid)
    rules(sim, aid, **values, modes={rule: mode})
    kw = {k: v for k, v in order.items() if k != "qty"}
    qty = order.get("qty", "1")
    found = warned(sim, aid, qty, **kw)
    assert (code in found) is (mode == "warn")
    assert ("risk_limit" in found) is (mode == "enforce"), found
    o = buy(sim, aid, qty, **kw)
    assert (o["status"] == "rejected") is (mode == "enforce"), o
    status = {r["id"]: r for r in sim.broker.risk_status(USER, aid)["rules"]}
    assert status[rule]["mode"] == mode and status[rule]["definition"]


@pytest.mark.parametrize("rule", list(CASES))
def test_no_rule_ever_blocks_closing_or_cancelling(sim: Sim, rule: str) -> None:
    values, _, _, _ = CASES[rule]
    aid = sim.account()
    sim.broker.discipline = lambda *_: "Something is missing"
    buy(sim, aid, "10")
    waiting = sim.order(aid, symbol="SBX", side="buy", type="limit", quantity="1",
                        limit_price="50.0")["order"]  # fmt: skip
    rules(sim, aid, **values, modes={rule: "enforce"})
    assert sim.position(aid, "SBX") and len(sim.snap(aid)["orders"]) == 1  # nothing was touched
    sim.tick("SBX", "90.0", "90.1")
    # a smaller position by an opposite order, a partial close, a cancelled order, a full close
    o = buy(sim, aid, "2", side="sell")
    assert o["status"] != "rejected", o
    pos = sim.position(aid, "SBX")
    assert pos is not None and Decimal(pos["quantity"]) == 8
    sim.broker.close_position(USER, aid, pos["id"], Decimal(3))
    sim.tick("SBX", "90.0", "90.1")
    sim.broker.cancel_order(USER, aid, waiting["id"])
    sim.broker.close_position(USER, aid, pos["id"])
    sim.tick("SBX", "90.0", "90.1")
    assert sim.snap(aid)["positions"] == [] and sim.snap(aid)["orders"] == []


def test_a_waiting_order_that_would_break_a_rule_is_cancelled_at_its_fill(sim: Sim) -> None:
    aid = sim.account()
    o = sim.order(aid, symbol="SBX", side="buy", type="limit", quantity="1", limit_price="99.0")[
        "order"
    ]
    rules(sim, aid, max_drawdown="20", modes={"drawdown": "enforce"})
    sim.order(aid, symbol="SBX", side="buy", type="market", quantity="10")
    sim.tick("SBX", "100.0", "100.1")
    assert sim.position(aid, "SBX") is not None
    sim.tick("SBX", "97.0", "97.1")
    detail = sim.broker.order_detail(USER, aid, o["id"])
    assert detail["status"] == "cancelled" and detail["cancel_reason"] == "risk_rule"


def test_trailing_drawdown_and_the_daily_start_use_live_equity(sim: Sim) -> None:
    aid = sim.account()
    rules(sim, aid, max_drawdown="50", drawdown_type="trailing", max_daily_loss="40",
          daily_loss_basis="equity",
          modes={"drawdown": "enforce", "daily_loss": "warn"})  # fmt: skip
    buy(sim, aid, "10")
    sim.tick("SBX", "110.0", "110.1")  # +99
    sim.tick("SBX", "104.0", "104.1")  # 60 below the highest, still +39 on the day
    got = {r["id"]: r for r in sim.broker.risk_status(USER, aid)["rules"]}
    assert got["drawdown"]["exceeded"] and not got["daily_loss"]["exceeded"]
    sim.broker.save_marks()
    again = sim.reopen()
    got2 = {r["id"]: r for r in again.broker.risk_status(USER, aid)["rules"]}
    assert got2["drawdown"]["current"] == got["drawdown"]["current"]  # survives a restart
    assert buy(sim, aid, "1")["status"] == "rejected"


def test_an_enforced_stop_can_be_moved_but_not_removed(sim: Sim) -> None:
    aid = sim.account()
    rules(sim, aid, require_stop_loss=True, modes={"stop_loss": "enforce"})
    buy(sim, aid, "1", stop_loss="99.0")
    pid = sim.position(aid, "SBX")["id"]  # type: ignore[index]
    sim.protect(aid, pid, stop_loss="98.0")
    with pytest.raises(BrokerError):
        sim.protect(aid, pid, stop_loss=None)


def test_rules_changed_elsewhere_are_not_overwritten(sim: Sim) -> None:
    aid = sim.account()
    v = sim.broker.risk_status(USER, aid)["version"]
    rules(sim, aid, max_positions=3, modes={"positions": "enforce"})
    with pytest.raises(BrokerError) as e:
        sim.broker.update_risk_settings(USER, aid, RiskSettings(), v)
    assert e.value.code == "risk_changed"
    assert sim.broker.risk_status(USER, aid)["settings"]["max_positions"] == 3


def test_a_preview_saves_nothing(sim: Sim) -> None:
    aid = sim.account()
    buy(sim, aid, "10")
    s = RiskSettings(require_stop_loss=True, modes={"stop_loss": "enforce"})
    out = {r["id"]: r for r in sim.broker.risk_status(USER, aid, s)["rules"]}
    assert out["stop_loss"]["exceeded"]
    assert not sim.broker.risk_status(USER, aid)["settings"]["require_stop_loss"]


def test_archived_accounts_take_no_orders_and_keep_their_records(sim: Sim) -> None:
    aid = sim.account()
    buy(sim, aid)
    with pytest.raises(BrokerError):  # something is open
        sim.broker.archive_account(USER, aid, True)
    sim.broker.close_position(USER, aid, sim.position(aid, "SBX")["id"])  # type: ignore[index]
    sim.tick("SBX", "100.0", "100.1")
    sim.broker.archive_account(USER, aid, True)
    assert (
        sim.order(aid, symbol="SBX", side="buy", type="market", quantity="1")["order"]["status"]
        == "rejected"
    )
    assert len(sim.trades(aid)) == 1
    sim.broker.archive_account(USER, aid, False)
    assert buy(sim, aid)["status"] != "rejected"


def test_every_warning_code_belongs_to_a_rule() -> None:
    assert set(risk.CODE_RULE.values()) == set(risk.RULES) == set(CASES)
