"""Performance statistics: hand-computed numbers for a small set of closed trades."""

from __future__ import annotations

from decimal import Decimal as D

from soba.broker.models import Side, Trade
from soba.broker.stats import performance
from soba.broker.views import performance_json


def trade(
    n: int,
    net: str,
    *,
    sym: str = "SBX",
    risk: str | None = None,
    sl: bool = False,
    reason: str = "manual",
    hold: int = 60_000,
) -> Trade:
    closed = 1_000_000 + n * 100_000
    return Trade(
        id=f"t{n}",
        account_id="a",
        period_id="p",
        position_id=f"p{n}",
        symbol=sym,
        side=Side.BUY,
        quantity=D(1),
        entry_price=D(100),
        exit_ticks=1000,
        gross=D(net),
        commission=D("1.00"),
        financing=D(0),
        net=D(net),
        opened_sim=closed - hold,
        closed_sim=closed,
        entry_order_id=None,
        exit_order_id=None,
        exit_execution_id=None,
        exit_reason=reason,
        initial_sl_ticks=990 if sl else None,
        initial_tp_ticks=None,
        planned_risk=None if risk is None else D(risk),
        mfe_ticks=None,
        mae_ticks=None,
        created_at=n,
    )


PERIOD = {"id": "p", "number": 1, "initial_balance": "1000"}


def test_empty_period_has_no_ratios() -> None:
    j = performance_json(performance([], D(1000)), PERIOD)
    assert j["trades"] == 0 and j["win_rate"] is None and j["profit_factor"] is None
    assert j["expectancy"] is None and j["max_drawdown"] == "0.00"
    assert j["curve"] == [{"sim_t": 0, "balance": "1000.00"}]


def test_hand_computed_statistics() -> None:
    # Balance path: 1000 -> 1100 -> 1050 -> 970 -> 970 -> 1030 -> 1070
    # Peak 1100, lowest after it 970: drawdown 130 = 11.82 % of 1100.
    trades = [
        trade(1, "100", risk="50", sl=True, reason="take_profit"),
        trade(2, "-50", risk="50", sl=True, reason="stop_loss", hold=120_000),
        trade(3, "-80", sym="KITE"),
        trade(4, "0"),
        trade(5, "60", sym="KITE", risk="40", sl=True),
        trade(6, "40"),
    ]
    # Order must not matter: the curve sorts by close time.
    j = performance_json(performance(list(reversed(trades)), D(1000)), PERIOD)
    assert (j["trades"], j["wins"], j["losses"], j["breakeven"]) == (6, 3, 2, 1)
    assert j["win_rate"] == "50"
    assert j["net_pnl"] == "70.00"
    assert j["gross_profit"] == "200.00" and j["gross_loss"] == "-130.00"
    assert j["profit_factor"] == "1.54"  # 200 / 130
    assert j["avg_win"] == "66.67" and j["avg_loss"] == "-65.00"
    assert j["expectancy"] == "11.67"  # 70 / 6
    assert j["largest_win"] == "100.00" and j["largest_loss"] == "-80.00"
    assert j["max_drawdown"] == "130.00" and j["max_drawdown_pct"] == "11.82"
    assert j["longest_win_streak"] == 2 and j["longest_loss_streak"] == 2
    assert j["avg_holding_ms"] == 70_000  # (5 x 60 s + 120 s) / 6
    assert j["avg_r"] == "0.83" and j["r_trades"] == 3  # (2 - 1 + 1.5) / 3
    assert j["with_stop"] == 3
    assert j["commission"] == "6.00"
    assert j["by_symbol"] == {
        "KITE": {"trades": 2, "wins": 1, "net_pnl": "-20.00"},
        "SBX": {"trades": 4, "wins": 2, "net_pnl": "90.00"},
    }
    assert j["by_exit_reason"] == {"manual": 4, "stop_loss": 1, "take_profit": 1}
    assert [c["balance"] for c in j["curve"]] == [
        "1000.00",
        "1100.00",
        "1050.00",
        "970.00",
        "970.00",
        "1030.00",
        "1070.00",
    ]


def test_only_losses_gives_no_profit_factor_division_error() -> None:
    p = performance([trade(1, "-10"), trade(2, "-20")], D(100))
    assert p.profit_factor == D(0)
    assert p.max_drawdown == D(30) and p.max_drawdown_pct == D("30.0")
