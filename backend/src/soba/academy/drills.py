"""Numerical drills: position sizing, reward-to-risk and trade statistics.

The numbers come from SOBA's authoritative layers, never from a separate formula:

* position sizing uses ``soba.broker.calc.size_for_risk`` / ``risk_per_unit`` with the real
  instrument contract specifications (multiplier, tick size, quantity step, minimum size,
  commission), the same rule the order ticket and the chart's position planner use;
* trade statistics use ``soba.analytics.metrics.trade_stats`` and ``drawdown``, the calculation
  layer behind Performance Analytics.

Each generator returns a :class:`~soba.academy.scenarios.Scenario` with no candles: ``info`` is
the task data shown to the learner and ``key`` the hidden expected answer and working.
"""

from __future__ import annotations

import dataclasses
import random
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from soba.academy.scenarios import EDU, Scenario, seed_for
from soba.analytics import metrics
from soba.broker import calc, money
from soba.broker.instruments import BrokerInstrument
from soba.market.candles import Timeframe
from soba.market.instruments import DEFAULT_INSTRUMENTS, InstrumentSpec

CATALOG: dict[str, InstrumentSpec] = {s.symbol: s for s in DEFAULT_INSTRUMENTS}


def _rng(secret: bytes, ident: str, variant: int) -> random.Random:
    return random.Random(seed_for(secret, ident, variant))


def _q(x: Decimal, places: str = "0.01") -> Decimal:
    return x.quantize(Decimal(places), rounding=ROUND_HALF_UP)


def instrument(symbol: str, costs: bool) -> BrokerInstrument:
    spec = CATALOG[symbol]
    if not costs:
        spec = dataclasses.replace(
            spec,
            trading=dataclasses.replace(
                spec.trading, commission_per_unit=Decimal(0), commission_rate=Decimal(0)
            ),
        )
    return BrokerInstrument(spec)


def _symbols(params: dict[str, Any]) -> list[str]:
    raw = params.get("symbols", ["SBX"])
    return [s for s in (raw if isinstance(raw, list) else [str(raw)]) if s in CATALOG] or ["SBX"]


def gen_position_size(secret: bytes, ident: str, variant: int, params: dict[str, Any]) -> Scenario:
    """Equity, a risk limit, entry and stop: the learner finds the largest quantity whose loss
    at the stop stays within the limit. Some variants (``allow_no_trade``) are built so that even
    the minimum quantity risks too much: then the right answer is not to trade."""
    rng = _rng(secret, ident, variant)
    costs = bool(params.get("costs", False))
    symbol = rng.choice(_symbols(params))
    inst = instrument(symbol, costs)
    spec, t = inst.spec, inst.trading
    equity = Decimal(rng.choice([2_000, 5_000, 10_000, 25_000, 50_000]))
    risk_pct = Decimal(str(rng.choice([0.5, 1, 1, 2])))
    budget = _q(equity * risk_pct / 100)
    side = rng.choice(["buy", "sell"])
    entry_ticks = spec.initial_price_ticks + rng.randint(-200, 200) * max(
        1, spec.initial_price_ticks // 20000
    )
    no_trade = bool(params.get("allow_no_trade")) and variant % 4 == 3
    spread = Decimal(0)
    if costs:
        spread = inst.tick_size * spec.params.base_half_spread_ticks * 2
    # stop distance: a few ATR-like steps of the instrument (in ticks)
    unit_tick = inst.tick_value
    if no_trade:
        # make one minimum lot risk more than the budget
        need = budget / (t.min_quantity * unit_tick)
        dist_ticks = int(need * Decimal(rng.uniform(1.3, 2.5))) + 1
    else:
        # aim for a sensible size: between ~2 and ~40 minimum lots
        lots = rng.randint(2, 40)
        dist_ticks = max(2, int(budget / (unit_tick * t.min_quantity * lots)))
    stop_ticks = entry_ticks - dist_ticks if side == "buy" else entry_ticks + dist_ticks
    entry, stop = inst.price(entry_ticks), inst.price(stop_ticks)
    per_unit = calc.risk_per_unit(inst, entry, stop, spread)
    qty = calc.size_for_risk(inst, budget, entry, stop, spread)
    raw = budget / per_unit if per_unit > 0 else Decimal(0)
    info = {
        "symbol": symbol,
        "name": spec.name,
        "side": side,
        "equity": money.money_text(equity),
        "risk_pct": str(risk_pct),
        "entry": inst.fmt(entry_ticks),
        "stop": inst.fmt(stop_ticks),
        "tick_size": str(inst.tick_size),
        "tick_value": money.text(inst.tick_value),
        "multiplier": str(t.contract_multiplier),
        "quantity_unit": t.quantity_unit,
        "quantity_step": money.text(t.quantity_step),
        "min_quantity": money.text(t.min_quantity),
        "currency": "USD",
        "costs": costs,
        "commission_per_unit": money.text(t.commission_per_unit) if costs else "0",
        "commission_rate": money.text(t.commission_rate) if costs else "0",
        "spread": money.text(spread) if costs else "0",
        "allow_no_trade": bool(params.get("allow_no_trade")),
    }
    key = {
        "quantity": money.text(qty),
        "budget": money.money_text(budget),
        "risk_per_unit": money.text(_q(per_unit, "0.0001")),
        "raw": money.text(_q(raw, "0.0001")),
        "distance": money.text(abs(entry - stop)),
        "loss_at_answer": money.money_text(_q(per_unit * qty)),
        "no_trade": qty == 0,
        "symbol": symbol,
        "costs": costs,
    }
    sc = Scenario("position_size", [], EDU.price_format, Timeframe.M5, info=info, key=key)
    return sc


def check_position_size(key: dict[str, Any], info: dict[str, Any], qty: Decimal) -> dict[str, Any]:
    """Facts about a submitted quantity, from the broker's formulas."""
    inst = instrument(key["symbol"], key["costs"])
    t = inst.trading
    per_unit = Decimal(key["risk_per_unit"])
    return {
        "loss": _q(per_unit * qty),
        "within": per_unit * qty <= Decimal(key["budget"]),
        "on_grid": money.is_multiple(qty, t.quantity_step) and (qty == 0 or qty >= t.min_quantity),
    }


def gen_reward_risk(secret: bytes, ident: str, variant: int, params: dict[str, Any]) -> Scenario:
    rng = _rng(secret, ident, variant)
    side = rng.choice(["buy", "sell"])
    entry = Decimal(rng.randint(9_000, 11_000)) / 100
    risk = Decimal(rng.randint(40, 250)) / 100
    ratio = Decimal(rng.choice(["0.5", "1", "1.5", "2", "2.5", "3"]))
    reward = _q(risk * ratio)
    sign = 1 if side == "buy" else -1
    stop, target = entry - sign * risk, entry + sign * reward
    rr = _q(reward / risk)
    info = {"side": side, "entry": str(entry), "stop": str(stop), "target": str(target)}
    key = {"rr": str(rr), "risk": str(risk), "reward": str(reward)}
    return Scenario("reward_risk", [], EDU.price_format, Timeframe.M5, info=info, key=key)


METRICS = ("win_rate", "expectancy", "profit_factor", "payoff", "max_drawdown")


def gen_trade_stats(secret: bytes, ident: str, variant: int, params: dict[str, Any]) -> Scenario:
    """A short, controlled list of closed trades (net results after costs). The learner computes
    one metric; the answer comes from the Performance Analytics calculation layer."""
    rng = _rng(secret, ident, variant)
    metric = str(params.get("metric", "win_rate"))
    if metric not in METRICS:
        raise ValueError(f"unknown metric {metric}")
    n = int(params.get("trades", rng.randint(8, 12)))
    # Some variants have a high win rate and still lose money (the lesson's point).
    style = variant % 3
    out: list[Decimal] = []
    for _ in range(n):
        if style == 0:  # many small wins, few large losses
            win = rng.random() < 0.75
            out.append(Decimal(rng.randint(20, 80)) if win else -Decimal(rng.randint(150, 320)))
        elif style == 1:  # few large wins
            win = rng.random() < 0.35
            out.append(Decimal(rng.randint(150, 400)) if win else -Decimal(rng.randint(40, 110)))
        else:
            win = rng.random() < 0.5
            out.append(Decimal(rng.randint(40, 200)) if win else -Decimal(rng.randint(40, 200)))
    if not any(x > 0 for x in out):
        out[0] = Decimal(120)
    if not any(x < 0 for x in out):
        out[-1] = Decimal(-90)
    s = metrics.trade_stats(out)
    start = Decimal(10_000)
    pts, eq = [metrics.Point(0, start)], start
    for i, x in enumerate(out, 1):
        eq += x
        pts.append(metrics.Point(i, eq))
    dd = metrics.drawdown(pts)
    values: dict[str, Decimal | None] = {
        "win_rate": s.win_rate,
        "expectancy": None if s.expectancy is None else _q(s.expectancy),
        "profit_factor": None if s.profit_factor is None else _q(s.profit_factor),
        "payoff": None if s.payoff is None else _q(s.payoff),
        "max_drawdown": dd.max,
    }
    answer = values[metric]
    assert answer is not None
    info = {
        "metric": metric,
        "trades": [money.money_text(x) for x in out],
        "start_equity": money.money_text(start),
        "currency": "USD",
    }
    key = {
        "metric": metric,
        "value": str(answer),
        "wins": s.wins,
        "losses": s.losses,
        "n": s.n,
        "net": money.money_text(s.net),
        "gross_profit": money.money_text(s.gross_profit),
        "gross_loss": money.money_text(s.gross_loss),
        "all": {k: (None if v is None else str(v)) for k, v in values.items()},
    }
    return Scenario("trade_stats", [], EDU.price_format, Timeframe.M5, info=info, key=key)


DRILLS = {
    "position_size": gen_position_size,
    "reward_risk": gen_reward_risk,
    "trade_stats": gen_trade_stats,
}
