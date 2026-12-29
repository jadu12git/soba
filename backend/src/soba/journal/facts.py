"""Authoritative facts about one journaled trade, read from brokerage records only.

A journal entry is one **closed position**: from the fill that opened it to the fill that closed
the last of it. The broker splits a position into closed slices ("trades") whenever part of it
is closed, so:

* a partial close is a slice; the entry is complete when the position is closed;
* adding to a position changes its average entry; later slices carry the new average;
* a reversal (a sell larger than a long) closes this position and opens a NEW one, which gets
  its own journal entry when it closes;
* several fills of one order are several executions of the same entry.

Nothing here invents a number. Money comes from the broker's trade records (gross, commission,
financing, net); prices come from executions. Values that can't be known are ``None`` and the
reason is given. These functions never write anything.

Planned risk (the "1R" of the R-multiple) is the loss the ORIGINAL stop would have caused:
for each closed slice, the distance from that slice's entry price to the original stop, times
its quantity and the contract multiplier, before costs. It is the broker's own ``planned_risk``
on each trade record. If the position opened without a stop, the first stop loss added later is
used and labelled as such. A stop that was moved later never changes it. Realized R = net P&L
(after costs) / planned risk, so a trade stopped exactly at its stop shows a little worse than
-1R: that difference is the costs.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from soba.broker import calc, money
from soba.broker.instruments import BrokerInstrument
from soba.broker.models import Execution, Order, OrderRole, Position, Trade
from soba.broker.views import execution_json, trade_json

SYSTEM_EXITS = frozenset(
    {
        "liquidation",
        "account_reset",
        "market_reset",
        "market_ended",
        "challenge_breach",
        "challenge_rule",
        "challenge_end",
    }
)
PROTECTIVE_EXITS = frozenset({"stop_loss", "take_profit", "trailing_stop"})
TWO = Decimal("0.01")


def _m(x: Decimal | None) -> str | None:
    return None if x is None else money.money_text(x)


def _r(x: Decimal | None) -> str | None:
    if x is None:
        return None
    q = x.quantize(TWO)
    return str(q if q != 0 else abs(q))  # never "-0.00"


@dataclass(slots=True)
class TradeRecords:
    """Everything the broker stored about one position."""

    position: Position
    trades: list[Trade]  # closed slices, oldest first
    orders: list[Order]  # the opening order and every order attached to the position
    executions: list[Execution]
    events: list[dict[str, Any]]


def summary(pos: Position, trades: list[Trade], inst: BrokerInstrument) -> dict[str, Any]:
    """The numbers shown in lists: cheap (trade records only)."""
    qty = sum((t.quantity for t in trades), money.ZERO)
    gross = sum((t.gross for t in trades), money.ZERO)
    comm = sum((t.commission for t in trades), money.ZERO)
    fin = sum((t.financing for t in trades), money.ZERO)
    net = sum((t.net for t in trades), money.ZERO)
    entry = exit_ = None
    if qty > 0:
        entry = sum((t.entry_price * t.quantity for t in trades), money.ZERO) / qty
        exit_ = sum((inst.price(t.exit_ticks) * t.quantity for t in trades), money.ZERO) / qty
    risk = planned_risk_from_trades(trades)
    last = trades[-1] if trades else None
    dec = max(0, -inst.tick_size.as_tuple().exponent)  # type: ignore[operator]
    return {
        "position_id": pos.id,
        "account_id": pos.account_id,
        "period_id": pos.period_id,
        "market_id": pos.market_id,
        "instance": pos.instance,
        "symbol": pos.symbol,
        "direction": "long" if pos.long else "short",
        "quantity": money.text(qty),
        "entry_price": None if entry is None else _price_text(entry, dec),
        "exit_price": None if exit_ is None else _price_text(exit_, dec),
        "gross_pnl": _m(gross),
        "commission": _m(comm),
        "financing": _m(fin),
        "net_pnl": _m(net),
        "outcome": "profit" if net > 0 else "loss" if net < 0 else "breakeven",
        "opened_sim": pos.opened_sim,
        "closed_sim": last.closed_sim if last else pos.updated_sim,
        "holding_ms": (last.closed_sim if last else pos.updated_sim) - pos.opened_sim,
        "exit_reason": last.exit_reason if last else None,
        "slices": len(trades),
        "planned_risk": _m(risk),
        "r_multiple": None if not risk else _r(net / risk),
        "initial_stop_loss": None
        if pos.initial_sl_ticks is None
        else inst.fmt(pos.initial_sl_ticks),
        "initial_take_profit": (
            None if pos.initial_tp_ticks is None else inst.fmt(pos.initial_tp_ticks)
        ),
    }


def _price_text(x: Decimal, dec: int) -> str:
    """An average price: on the tick grid it looks like any price (4810.0); between ticks it
    gets one more decimal (4800.65)."""
    out = f"{x.quantize(Decimal(1).scaleb(-(dec + 1))):f}"
    return out[:-1] if out.endswith("0") and dec + 1 > 0 else out


def planned_risk_from_trades(trades: list[Trade]) -> Decimal | None:
    """Sum of the broker's planned risk per slice; unknown if any slice has none."""
    if not trades or any(t.planned_risk is None for t in trades):
        return None
    return sum((t.planned_risk for t in trades if t.planned_risk is not None), money.ZERO)


def protection_history(rec: TradeRecords, inst: BrokerInstrument) -> list[dict[str, Any]]:
    """Every stop-loss / take-profit level the position had, in order: set, moved, removed."""
    roles = {
        o.id: o.role for o in rec.orders if o.role in (OrderRole.STOP_LOSS, OrderRole.TAKE_PROFIT)
    }
    out: list[dict[str, Any]] = []
    last: dict[str, str | None] = {}
    for ev in rec.events:
        oid = ev.get("order_id")
        if oid not in roles:
            continue
        role = roles[oid].value
        d = ev["data"]
        if ev["type"] == "order" and d.get("from") is None:
            price = d.get("price")
            if price is None:  # recorded before the broker added prices to this event
                o = next(o for o in rec.orders if o.id == oid)
                touched = any(
                    e["type"] == "order.modified" and e.get("order_id") == oid for e in rec.events
                )
                ticks = o.stop_ticks if role == "stop_loss" else o.limit_ticks
                price = None if touched or ticks is None else inst.fmt(ticks)
            out.append(
                {
                    "sim_t": ev["sim_t"],
                    "seq": ev["seq"],
                    "role": role,
                    "action": "set",
                    "price": price,
                    "previous": last.get(role),
                }
            )
            last[role] = price
        elif ev["type"] == "order.modified":
            out.append(
                {
                    "sim_t": ev["sim_t"],
                    "seq": ev["seq"],
                    "role": role,
                    "action": "moved",
                    "price": d.get("price"),
                    "previous": last.get(role),
                    "trailing": d.get("trailing"),
                }
            )
            last[role] = d.get("price")
        elif ev["type"] == "order" and d.get("to") == "cancelled":
            reason = d.get("reason") or ""
            if reason in (
                "position_closed",
                "oco_sibling_filled",
                "account_reset",
                "market_reset",
                "market_ended",
                "archived",
            ):
                continue
            if reason.startswith("challenge"):  # the system's doing, not the learner's
                continue
            out.append(
                {
                    "sim_t": ev["sim_t"],
                    "seq": ev["seq"],
                    "role": role,
                    "action": "removed",
                    "price": None,
                    "previous": last.get(role),
                }
            )
            last[role] = None
    return out


def _farther(long: bool, old: str | None, new: str | None) -> bool:
    """A stop moved farther from a long's entry is lower (higher for a short)."""
    if old is None or new is None:
        return False
    return Decimal(new) < Decimal(old) if long else Decimal(new) > Decimal(old)


def details(rec: TradeRecords, inst: BrokerInstrument) -> dict[str, Any]:
    """Everything the trade detail page shows from the broker, plus how it was worked out."""
    pos, trades = rec.position, rec.trades
    base = summary(pos, trades, inst)
    entry_order = next((o for o in rec.orders if o.id == pos.open_order_id), None)
    prot = protection_history(rec, inst)
    stops = [p for p in prot if p["role"] == "stop_loss"]
    targets = [p for p in prot if p["role"] == "take_profit"]

    # ---- planned risk: the original stop, or the first stop added after entry -------------
    risk = planned_risk_from_trades(trades)
    basis = "stop_at_entry" if risk is not None else None
    first_stop = next((p for p in stops if p["action"] in ("set", "moved")), None)
    if risk is None and pos.initial_sl_ticks is None and first_stop and first_stop["price"]:
        stop_px = Decimal(first_stop["price"])
        r = money.ZERO
        for t in trades:
            r += -calc.gross_pnl(inst, pos.side, t.entry_price, stop_px, t.quantity)
        if r > 0:
            risk = money.pnl(r)
            basis = "first_stop_after_entry"
    net = sum((t.net for t in trades), money.ZERO)
    risk_note = {
        "stop_at_entry": "Distance from entry to the stop loss set with the order, times the "
        "quantity (before costs).",
        "first_stop_after_entry": "No stop was set with the order; this uses the first stop "
        "loss added after the position opened.",
        None: "Unavailable: no stop loss was recorded, so the original risk is unknown.",
    }[basis]

    # ---- excursions (tick level, executable close prices, only while the position was open)
    last = trades[-1] if trades else None
    mfe_t = last.mfe_ticks if last else None
    mae_t = last.mae_ticks if last else None
    qty = sum((t.quantity for t in trades), money.ZERO)
    entry_avg = Decimal(base["entry_price"]) if base["entry_price"] else None
    stop_dist = None
    if basis and entry_avg is not None:
        stop_price: Decimal | None = None
        if pos.initial_sl_ticks is not None:
            stop_price = inst.price(pos.initial_sl_ticks)
        elif first_stop is not None and first_stop["price"]:
            stop_price = Decimal(first_stop["price"])
        if stop_price is not None:
            stop_dist = abs(entry_avg - stop_price)

    def excursion(ticks: int | None) -> dict[str, Any] | None:
        if ticks is None or entry_avg is None:
            return None
        px = inst.price(ticks)
        dist = (px - entry_avg) * (1 if pos.long else -1)
        return {
            "price": inst.fmt(ticks),
            "distance": f"{dist.normalize():f}",
            "pnl": _m(money.pnl(calc.gross_pnl(inst, pos.side, entry_avg, px, qty))),
            "r": None if not stop_dist else _r(dist / stop_dist),
        }

    # ---- the opening order and its fills ------------------------------------------------
    opening = [e for e in rec.executions if e.order_id == pos.open_order_id]
    plan = entry_order.plan if entry_order else {}
    first_fill = opening[0] if opening else None
    max_qty = pos.initial_qty
    running = money.ZERO
    increases = 0
    for e in rec.executions:
        if e.position_id != pos.id and e.order_id != pos.open_order_id:
            continue
        if e.position_id != pos.id:  # a reversal: this fill closed the old position first
            running += pos.initial_qty
        elif e.side is pos.side:
            running += e.quantity
            if e.order_id != pos.open_order_id:
                increases += 1
        else:
            running -= min(e.quantity, running)
        max_qty = max(max_qty, running)
    reversal = False
    if last and last.exit_execution_id:
        ex = next((e for e in rec.executions if e.id == last.exit_execution_id), None)
        reversal = ex is not None and ex.quantity > last.quantity

    return base | {
        "planned_risk": _m(risk),
        "planned_risk_basis": basis,
        "planned_risk_note": risk_note,
        "r_multiple": None if not risk else _r(net / risk),
        "r_note": "Net P&L after costs ÷ planned risk.",
        "max_quantity": money.text(max_qty),
        "increases": increases,
        "partial_closes": max(0, len(trades) - 1),
        "reversed": reversal,
        "system_exit": base["exit_reason"] in SYSTEM_EXITS,
        "final_stop_loss": stops[-1]["price"] if stops else base["initial_stop_loss"],
        "final_take_profit": targets[-1]["price"] if targets else base["initial_take_profit"],
        "stop_widened": any(
            p["action"] == "moved" and _farther(pos.long, p["previous"], p["price"]) for p in stops
        ),
        "protection": prot,
        "mfe": excursion(mfe_t),
        "mae": excursion(mae_t),
        "excursion_note": "Measured on every simulated tick while the position was open, at the "
        "price you could have closed at (bid for longs, ask for shorts). Nothing after the close "
        "is included. Money is at the full closed quantity.",
        "entry_order": None
        if entry_order is None
        else {
            "id": entry_order.id,
            "type": entry_order.type.value,
            "source": entry_order.source,
            "submitted_sim": entry_order.created_sim,
            "planned_entry": plan.get("entry"),
            "planned_stop_loss": plan.get("stop_loss"),
            "planned_take_profit": plan.get("take_profit"),
            "planned_risk": plan.get("planned_risk"),
            "risk_pct_of_equity": plan.get("risk_pct_of_equity"),
            "equity": plan.get("equity"),
            "quantity": plan.get("quantity") or money.text(entry_order.quantity),
            "est_entry_commission": plan.get("est_entry_commission"),
            "risk_warnings": plan.get("risk_warnings"),
            "journal_plan_id": plan.get("journal_plan_id"),
            "fills": len(opening),
            "first_fill_price": inst.fmt(first_fill.price_ticks) if first_fill else None,
            "slippage_ticks": first_fill.slippage_ticks if first_fill else None,
            "quote_bid": plan.get("quote_bid"),
            "quote_ask": plan.get("quote_ask"),
        },
        "opened_at": rec.executions[0].created_at if rec.executions else None,
        "closed_at": last.created_at if last else None,
        "trades": [trade_json(t, inst) for t in trades],
        "executions": [execution_json(e, inst) for e in rec.executions],
    }


def timeline(rec: TradeRecords, inst: BrokerInstrument, d: dict[str, Any]) -> list[dict[str, Any]]:
    """Broker events about the position, in words. Journal items are merged in by the service."""
    pos = rec.position
    out: list[dict[str, Any]] = []
    dirn = "long" if pos.long else "short"
    for e in rec.executions:
        o = next((x for x in rec.orders if x.id == e.order_id), None)
        role = o.role.value if o else "entry"
        opening = e.side is pos.side
        verb = "Bought" if e.side.value == "buy" else "Sold"
        what = (
            "opened the position"
            if opening and e.order_id == pos.open_order_id
            else "added to the position"
            if opening
            else {"stop_loss": "stop loss filled", "take_profit": "take profit filled"}.get(
                role, "closed (part of) the position"
            )
        )
        if e.position_id != pos.id:
            what += " (the same fill closed the previous position first)"
        slip = (
            f", {e.slippage_ticks} tick{'s' if abs(e.slippage_ticks) != 1 else ''} of slippage"
            if e.slippage_ticks
            else ""
        )
        out.append(
            {
                "sim_t": e.sim_t,
                "at": e.created_at,
                "source": "broker",
                "type": "execution",
                "text": f"{verb} {money.text(e.quantity)} at {inst.fmt(e.price_ticks)}: "
                f"{what}{slip}",
                "price": inst.fmt(e.price_ticks),
            }
        )
    for p in d["protection"]:
        name = "Stop loss" if p["role"] == "stop_loss" else "Take profit"
        if p["action"] == "set":
            text = f"{name} set at {p['price'] or 'a level not recorded'}"
        elif p["action"] == "moved":
            text = f"{name} moved {p['previous'] or '?'} → {p['price']}"
            if p["role"] == "stop_loss" and _farther(pos.long, p["previous"], p["price"]):
                text += " (farther from the entry: more risk)"
        else:
            text = f"{name} removed"
        out.append(
            {
                "sim_t": p["sim_t"],
                "source": "broker",
                "type": f"{p['role']}_{p['action']}",
                "text": text,
                "price": p["price"],
            }
        )
    for i, t in enumerate(rec.trades):
        final = i == len(rec.trades) - 1
        out.append(
            {
                "sim_t": t.closed_sim,
                "at": t.created_at,
                "source": "broker",
                "type": "closed" if final else "partial_close",
                "text": (
                    f"{'Closed' if final else 'Partly closed'} {money.text(t.quantity)} of the "
                    f"{dirn} at {inst.fmt(t.exit_ticks)} ({t.exit_reason.replace('_', ' ')}): "
                    f"net {money.money_text(t.net)}"
                ),
                "price": inst.fmt(t.exit_ticks),
            }
        )
    out.sort(key=lambda x: (x["sim_t"], 0 if x["type"] == "execution" else 1))
    return out
