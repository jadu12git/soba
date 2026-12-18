"""Academy calculators: small, explainable formulas a lesson can embed.

Instrument maths (position size, planned risk, margin, transaction cost) calls the broker's own
``soba.broker.calc`` with the real instrument specs, so a calculator answer always matches what the
trading ticket and the broker would compute. The rest are plain formulas, shown with the inputs
substituted so the learner can follow every step. Every result is an educational estimate for a
simulated market; none is a promise of a future result.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from soba.broker import calc, money
from soba.broker.instruments import BrokerInstrument
from soba.market.instruments import DEFAULT_INSTRUMENTS

SPECS = {s.symbol: s for s in DEFAULT_INSTRUMENTS}
NOTE = "Educational estimate for SOBA's simulated markets. Not a prediction or a promise."


class CalcError(ValueError):
    pass


def _num(
    inp: dict[str, Any],
    key: str,
    lo: Decimal | None = None,
    hi: Decimal | None = None,
    positive: bool = False,
) -> Decimal:
    raw = inp.get(key)
    if raw is None or isinstance(raw, bool) or str(raw).strip() == "":
        raise CalcError(f"{key} is required")
    try:
        v = Decimal(str(raw).strip().replace(",", ""))
    except InvalidOperation:
        raise CalcError(f"{key} must be a number") from None
    if not v.is_finite():
        raise CalcError(f"{key} must be a finite number")
    if positive and v <= 0:
        raise CalcError(f"{key} must be greater than 0")
    if lo is not None and v < lo:
        raise CalcError(f"{key} must be at least {lo}")
    if hi is not None and v > hi:
        raise CalcError(f"{key} must be at most {hi}")
    return v


def _q(v: Decimal, places: str = "0.01") -> str:
    return str(v.quantize(Decimal(places), rounding=ROUND_HALF_UP))


def _inst(inp: dict[str, Any]) -> BrokerInstrument:
    sym = str(inp.get("symbol", "SBX")).upper()
    if sym not in SPECS:
        raise CalcError(f"unknown instrument {sym}")
    return BrokerInstrument(SPECS[sym])


def _side(inp: dict[str, Any]) -> str:
    side = str(inp.get("side", "buy")).lower()
    if side not in ("buy", "sell"):
        raise CalcError("side must be buy or sell")
    return side


def _stop_side(side: str, entry: Decimal, stop: Decimal) -> None:
    if side == "buy" and stop >= entry:
        raise CalcError("a buy's stop must be below the entry")
    if side == "sell" and stop <= entry:
        raise CalcError("a sell's stop must be above the entry")


def position_size(inp: dict[str, Any]) -> dict[str, Any]:
    inst = _inst(inp)
    side = _side(inp)
    equity = _num(inp, "equity", positive=True, hi=Decimal("100000000"))
    pct = _num(inp, "risk_pct", positive=True, hi=Decimal(100))
    entry = _num(inp, "entry", positive=True)
    stop = _num(inp, "stop", positive=True)
    _stop_side(side, entry, stop)
    spread = (
        _num(inp, "spread", lo=Decimal(0)) if inp.get("spread") not in (None, "") else Decimal(0)
    )
    budget = money.pnl(equity * pct / 100)
    unit = calc.risk_per_unit(inst, entry, stop, spread)
    qty = calc.size_for_risk(inst, budget, entry, stop, spread)
    t = inst.trading
    return {
        "result": {
            "quantity": money.text(qty),
            "risk_budget": _q(budget),
            "risk_per_unit": _q(unit, "0.0001"),
            "loss_at_stop": _q(unit * qty),
            "quantity_unit": t.quantity_unit,
        },
        "steps": [
            f"Risk budget = {equity} x {pct}% = {_q(budget)}",
            f"Risk per unit = |{entry} - {stop}| x {inst.multiplier} (multiplier)"
            + (f" + spread {spread}" if spread else "")
            + " + commission on entry and exit"
            + f" = {_q(unit, '0.0001')}",
            f"Quantity = {_q(budget)} / {_q(unit, '0.0001')}, rounded DOWN to the step "
            f"{money.text(t.quantity_step)} = {money.text(qty)}",
        ],
        "warnings": (
            ["Even the minimum size would risk more than the budget: the answer is no trade."]
            if qty == 0
            else []
        ),
        "engine": "soba.broker.calc.size_for_risk (the same code as the trading ticket)",
    }


def planned_risk(inp: dict[str, Any]) -> dict[str, Any]:
    inst = _inst(inp)
    side = _side(inp)
    qty = _num(inp, "quantity", positive=True, hi=Decimal(10_000_000))
    entry = _num(inp, "entry", positive=True)
    stop = _num(inp, "stop", positive=True)
    _stop_side(side, entry, stop)
    spread = (
        _num(inp, "spread", lo=Decimal(0)) if inp.get("spread") not in (None, "") else Decimal(0)
    )
    unit = calc.risk_per_unit(inst, entry, stop, spread)
    out: dict[str, Any] = {
        "result": {"planned_loss": _q(unit * qty), "risk_per_unit": _q(unit, "0.0001")},
        "steps": [
            f"Risk per unit = {_q(unit, '0.0001')} (distance x multiplier + spread + commissions)",
            f"Planned loss = {_q(unit, '0.0001')} x {qty} = {_q(unit * qty)}",
        ],
        "warnings": [],
        "engine": "soba.broker.calc.risk_per_unit",
    }
    if inp.get("equity") not in (None, ""):
        eq = _num(inp, "equity", positive=True)
        out["result"]["pct_of_equity"] = _q(unit * qty / eq * 100)
        out["steps"].append(
            f"As a share of equity = {_q(unit * qty)} / {eq} = {_q(unit * qty / eq * 100)}%"
        )
    return out


def reward_risk(inp: dict[str, Any]) -> dict[str, Any]:
    side = _side(inp)
    entry = _num(inp, "entry", positive=True)
    stop = _num(inp, "stop", positive=True)
    target = _num(inp, "target", positive=True)
    _stop_side(side, entry, stop)
    if (side == "buy" and target <= entry) or (side == "sell" and target >= entry):
        raise CalcError("the target must be on the profit side of the entry")
    risk, reward = abs(entry - stop), abs(target - entry)
    rr = reward / risk
    return {
        "result": {"risk": str(risk), "reward": str(reward), "ratio": _q(rr)},
        "steps": [
            f"Risk = |{entry} - {stop}| = {risk}",
            f"Reward = |{target} - {entry}| = {reward}",
            f"Reward-to-risk = {reward} / {risk} = {_q(rr)} : 1",
        ],
        "warnings": ["Costs are not included; they lower the real ratio slightly."],
    }


def r_multiple(inp: dict[str, Any]) -> dict[str, Any]:
    result = _num(inp, "result")
    risk = _num(inp, "planned_risk", positive=True)
    r = result / risk
    return {
        "result": {"r": _q(r)},
        "steps": [f"R = result / planned risk = {result} / {risk} = {_q(r)}R"],
        "warnings": [],
    }


def margin(inp: dict[str, Any]) -> dict[str, Any]:
    inst = _inst(inp)
    qty = _num(inp, "quantity", positive=True, hi=Decimal(10_000_000))
    price = _num(inp, "price", positive=True)
    lev = int(_num(inp, "leverage", lo=Decimal(1), hi=Decimal(100)))
    notional = calc.notional(inst, qty, price)
    rate = calc.margin_rate(inst, lev)
    im = calc.initial_margin(inst, qty, price, lev)
    mm = calc.maintenance_margin(inst, qty, price, lev)
    return {
        "result": {
            "notional": _q(notional),
            "margin_rate_pct": _q(rate * 100),
            "initial_margin": _q(im),
            "maintenance_margin": _q(mm),
        },
        "steps": [
            f"Notional = {price} x {qty} x {inst.multiplier} = {_q(notional)}",
            f"Margin rate = max(instrument {inst.trading.margin_rate}, 1/{lev}) "
            f"= {_q(rate * 100)}%",
            f"Initial margin = {_q(notional)} x {_q(rate * 100)}% = {_q(im)}",
        ],
        "warnings": ["Margin is collateral held while the position is open, not its risk."],
        "engine": "soba.broker.calc.initial_margin",
    }


def transaction_cost(inp: dict[str, Any]) -> dict[str, Any]:
    inst = _inst(inp)
    qty = _num(inp, "quantity", positive=True, hi=Decimal(10_000_000))
    price = _num(inp, "price", positive=True)
    spread = (
        _num(inp, "spread", lo=Decimal(0)) if inp.get("spread") not in (None, "") else Decimal(0)
    )
    comm = calc.commission(inst, qty, price) * 2
    spread_cost = spread * qty * inst.multiplier * inst.conversion_rate
    return {
        "result": {
            "commission_round_trip": _q(comm),
            "spread_cost": _q(spread_cost),
            "total": _q(comm + spread_cost),
        },
        "steps": [
            f"Commission (entry and exit) = 2 x {_q(comm / 2)} = {_q(comm)}",
            f"Spread cost = {spread} x {qty} x {inst.multiplier} = {_q(spread_cost)}",
        ],
        "warnings": ["Slippage in fast markets can add to this."],
        "engine": "soba.broker.calc.commission",
    }


def drawdown_recovery(inp: dict[str, Any]) -> dict[str, Any]:
    dd = _num(inp, "drawdown_pct", positive=True, hi=Decimal("99.9"))
    need = dd / (100 - dd) * 100
    return {
        "result": {"gain_needed_pct": _q(need)},
        "steps": [
            f"After a {dd}% loss, {100 - dd}% of the account is left",
            f"Gain needed = {dd} / {100 - dd} = {_q(need)}%",
        ],
        "warnings": [],
    }


def expectancy(inp: dict[str, Any]) -> dict[str, Any]:
    wr = _num(inp, "win_rate_pct", lo=Decimal(0), hi=Decimal(100)) / 100
    avg_win = _num(inp, "avg_win", lo=Decimal(0))
    avg_loss = abs(_num(inp, "avg_loss"))
    e = wr * avg_win - (1 - wr) * avg_loss
    return {
        "result": {"expectancy": _q(e)},
        "steps": [f"Expectancy = {wr} x {avg_win} - {1 - wr} x {avg_loss} = {_q(e)} per trade"],
        "warnings": [
            "An average over many trades of the same process. A small sample can mislead."
        ],
    }


def breakeven_winrate(inp: dict[str, Any]) -> dict[str, Any]:
    rr = _num(inp, "reward_risk", positive=True, hi=Decimal(100))
    w = 1 / (1 + rr) * 100
    return {
        "result": {"breakeven_win_rate_pct": _q(w)},
        "steps": [f"Break-even win rate = 1 / (1 + {rr}) = {_q(w)}% (before costs)"],
        "warnings": [],
    }


def losing_streak(inp: dict[str, Any]) -> dict[str, Any]:
    n = int(_num(inp, "losses", lo=Decimal(1), hi=Decimal(50)))
    pct = _num(inp, "risk_pct", positive=True, hi=Decimal(50))
    left = (1 - pct / 100) ** n * 100
    return {
        "result": {"equity_left_pct": _q(left), "drawdown_pct": _q(100 - left)},
        "steps": [
            f"Each loss leaves {100 - pct}% of the account",
            f"After {n} losses: {_q(1 - pct / 100, '0.0001')}^{n} = {_q(left)}% left",
        ],
        "warnings": ["Losing streaks happen even with a positive expectancy."],
    }


def compounding(inp: dict[str, Any]) -> dict[str, Any]:
    start = _num(inp, "start", positive=True, hi=Decimal(100_000_000))
    rate = _num(inp, "return_pct", lo=Decimal(-99), hi=Decimal(100))
    n = int(_num(inp, "periods", lo=Decimal(1), hi=Decimal(240)))
    end = start * (1 + rate / 100) ** n
    return {
        "result": {"end": _q(end)},
        "steps": [f"End = {start} x (1 + {rate}%)^{n} = {_q(end)}"],
        "warnings": [
            "A fixed return every period does not happen in markets; this only shows the "
            "arithmetic."
        ],
    }


CALCULATORS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "position_size": position_size,
    "planned_risk": planned_risk,
    "reward_risk": reward_risk,
    "r_multiple": r_multiple,
    "margin": margin,
    "drawdown_recovery": drawdown_recovery,
    "expectancy": expectancy,
    "breakeven_winrate": breakeven_winrate,
    "transaction_cost": transaction_cost,
    "losing_streak": losing_streak,
    "compounding": compounding,
}


def run(name: str, inp: dict[str, Any]) -> dict[str, Any]:
    fn = CALCULATORS.get(name)
    if fn is None:
        raise CalcError(f"unknown calculator {name}")
    if len(inp) > 12 or any(len(str(v)) > 40 for v in inp.values()):
        raise CalcError("too many or too long inputs")
    out = fn(inp)
    out["calculator"] = name
    out["note"] = NOTE
    return out
