"""Pure financial formulas. No state, no I/O, so each one is easy to test by hand.

For a linear instrument (all current SOBA instruments):

    gross P&L (long)  = (exit - entry) x quantity x contract_multiplier x conversion_rate
    gross P&L (short) = (entry - exit) x quantity x contract_multiplier x conversion_rate
    notional          = price x quantity x contract_multiplier x conversion_rate
    commission        = commission_per_unit x quantity + commission_rate x notional   (each fill)
    margin rate       = max(instrument initial margin rate, 1 / account leverage)
    initial margin    = notional x margin rate
    maintenance       = initial margin x instrument maintenance_ratio

Leverage never multiplies P&L: P&L depends only on the exposure (quantity x multiplier).
Leverage only changes how much of the account is set aside as margin to hold that exposure.
"""

from __future__ import annotations

from decimal import Decimal

from soba.broker import money
from soba.broker.instruments import BrokerInstrument
from soba.broker.models import Side


def notional(inst: BrokerInstrument, qty: Decimal, price: Decimal) -> Decimal:
    return price * qty * inst.multiplier * inst.conversion_rate


def gross_pnl(
    inst: BrokerInstrument, side: Side, entry: Decimal, exit_: Decimal, qty: Decimal
) -> Decimal:
    """Unrounded gross P&L of closing ``qty`` of a position held in direction ``side``."""
    move = exit_ - entry if side is Side.BUY else entry - exit_
    return move * qty * inst.multiplier * inst.conversion_rate


def commission(inst: BrokerInstrument, qty: Decimal, price: Decimal) -> Decimal:
    t = inst.trading
    raw = t.commission_per_unit * qty + t.commission_rate * notional(inst, qty, price)
    return money.fee(raw)


def margin_rate(inst: BrokerInstrument, leverage: int) -> Decimal:
    return max(inst.trading.margin_rate, Decimal(1) / Decimal(leverage))


def initial_margin(inst: BrokerInstrument, qty: Decimal, price: Decimal, leverage: int) -> Decimal:
    return money.margin(notional(inst, qty, price) * margin_rate(inst, leverage))


def maintenance_margin(
    inst: BrokerInstrument, qty: Decimal, price: Decimal, leverage: int
) -> Decimal:
    raw = notional(inst, qty, price) * margin_rate(inst, leverage) * inst.trading.maintenance_ratio
    return money.margin(raw)


def weighted_avg(q1: Decimal, p1: Decimal, q2: Decimal, p2: Decimal) -> Decimal:
    return money.avg_price((q1 * p1 + q2 * p2) / (q1 + q2))


def close_price_ticks(side: Side, bid: int, ask: int) -> int:
    """Executable price to close a position: longs sell at the bid, shorts buy at the ask."""
    return bid if side is Side.BUY else ask


def fill_price_ticks(side: Side, bid: int, ask: int) -> int:
    """Executable price for an order: buys pay the ask, sells receive the bid."""
    return ask if side is Side.BUY else bid


def margin_level(equity: Decimal, used: Decimal) -> Decimal | None:
    """Equity / used margin x 100, or None when no margin is used (unrestricted)."""
    if used <= 0:
        return None
    return (equity / used * 100).quantize(Decimal("0.01"))


def risk_per_unit(
    inst: BrokerInstrument, entry: Decimal, stop: Decimal, spread: Decimal
) -> Decimal:
    """Estimated loss of ONE unit if the stop is hit: price distance, one spread, commission
    on entry and exit. The same rule as the chart's Long/Short position planner (risk.js)."""
    dist = abs(entry - stop) * inst.multiplier * inst.conversion_rate
    t = inst.trading
    comm = 2 * t.commission_per_unit + t.commission_rate * (entry + stop) * inst.multiplier
    return dist + max(spread, Decimal(0)) * inst.multiplier * inst.conversion_rate + comm


def size_for_risk(
    inst: BrokerInstrument, budget: Decimal, entry: Decimal, stop: Decimal, spread: Decimal
) -> Decimal:
    """Largest quantity whose estimated loss at the stop is <= ``budget`` (rounded DOWN to the
    quantity step; 0 if even the minimum size risks too much)."""
    unit = risk_per_unit(inst, entry, stop, spread)
    if unit <= 0 or budget <= 0:
        return money.ZERO
    qty = money.floor_to_step(budget / unit, inst.trading.quantity_step)
    qty = min(qty, inst.trading.max_quantity)
    return qty if qty >= inst.trading.min_quantity else money.ZERO
