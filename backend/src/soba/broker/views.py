"""JSON shapes for brokerage records (REST and WebSocket share them).

Prices are decimal strings on the instrument's grid; money has two decimals; quantities are
plain decimal strings; times are simulated ms (``*_sim``) or server wall ms (``*_at``).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from soba.broker.instruments import BrokerInstrument
from soba.broker.models import Execution, LedgerEntry, Order, Position, Trade
from soba.broker.money import money_text, text
from soba.broker.stats import Performance


def _p(inst: BrokerInstrument, ticks: int | None) -> str | None:
    return None if ticks is None else inst.fmt(ticks)


def order_json(o: Order, inst: BrokerInstrument) -> dict[str, Any]:
    return {
        "id": o.id,
        "account_id": o.account_id,
        "period_id": o.period_id,
        "symbol": o.symbol,
        "side": o.side.value,
        "type": o.type.value,
        "role": o.role.value,
        "tif": o.tif.value,
        "status": o.status.value,
        "quantity": text(o.quantity),
        "filled_quantity": text(o.filled_qty),
        "remaining_quantity": text(o.remaining),
        "limit_price": _p(inst, o.limit_ticks),
        "stop_price": _p(inst, o.stop_ticks),
        "stop_loss": _p(inst, o.sl_ticks),
        "take_profit": _p(inst, o.tp_ticks),
        "trailing": o.trailing.to_json() if o.trailing else None,
        "expire_at": o.expire_at,
        "reduce_only": o.reduce_only,
        "position_id": o.position_id,
        "oco_group": o.oco_group,
        "avg_fill_price": None if o.avg_fill is None else text(o.avg_fill),
        "reject_code": o.reject_code,
        "reject_message": o.reject_message,
        "cancel_reason": o.cancel_reason,
        "source": o.source,
        "client_order_id": o.client_order_id,
        "created_sim": o.created_sim,
        "updated_sim": o.updated_sim,
        "created_at": o.created_at,
        "updated_at": o.updated_at,
    }


def position_json(
    p: Position,
    inst: BrokerInstrument,
    mark_ticks: int | None,
    unrealized: Decimal | None,
    margin: Decimal | None,
    sl: int | None,
    tp: int | None,
    trailing: dict[str, str] | None,
) -> dict[str, Any]:
    return {
        "id": p.id,
        "account_id": p.account_id,
        "symbol": p.symbol,
        "direction": "long" if p.long else "short",
        "quantity": text(p.quantity),
        "quantity_unit": inst.trading.quantity_unit,
        "avg_entry_price": text(p.avg_price),
        "mark_price": _p(inst, mark_ticks),
        "mark_basis": "bid" if p.long else "ask",
        "unrealized_pnl": None if unrealized is None else money_text(unrealized),
        "margin": None if margin is None else money_text(margin),
        "initial_margin": money_text(p.initial_margin),
        "stop_loss": _p(inst, sl),
        "take_profit": _p(inst, tp),
        "trailing": trailing,
        "realized_pnl": money_text(p.realized),
        "commissions": money_text(p.commissions),
        "initial_stop_loss": _p(inst, p.initial_sl_ticks),
        "initial_take_profit": _p(inst, p.initial_tp_ticks),
        "opened_sim": p.opened_sim,
        "updated_sim": p.updated_sim,
        "status": p.status,
    }


def execution_json(e: Execution, inst: BrokerInstrument) -> dict[str, Any]:
    return {
        "id": e.id,
        "order_id": e.order_id,
        "position_id": e.position_id,
        "symbol": e.symbol,
        "side": e.side.value,
        "quantity": text(e.quantity),
        "price": inst.fmt(e.price_ticks),
        "commission": money_text(e.commission),
        "realized_pnl": money_text(e.realized),
        "slippage_ticks": e.slippage_ticks,
        "reason": e.reason,
        "quote_seq": e.quote_seq,
        "sim_t": e.sim_t,
        "created_at": e.created_at,
    }


def trade_json(t: Trade, inst: BrokerInstrument) -> dict[str, Any]:
    return {
        "id": t.id,
        "account_id": t.account_id,
        "period_id": t.period_id,
        "position_id": t.position_id,
        "symbol": t.symbol,
        "direction": "long" if t.side.value == "buy" else "short",
        "quantity": text(t.quantity),
        "entry_price": text(t.entry_price),
        "exit_price": inst.fmt(t.exit_ticks),
        "gross_pnl": money_text(t.gross),
        "commission": money_text(t.commission),
        "financing": money_text(t.financing),
        "net_pnl": money_text(t.net),
        "opened_sim": t.opened_sim,
        "closed_sim": t.closed_sim,
        "holding_ms": t.closed_sim - t.opened_sim,
        "entry_order_id": t.entry_order_id,
        "exit_order_id": t.exit_order_id,
        "exit_execution_id": t.exit_execution_id,
        "exit_reason": t.exit_reason,
        "initial_stop_loss": _p(inst, t.initial_sl_ticks),
        "initial_take_profit": _p(inst, t.initial_tp_ticks),
        "planned_risk": None if t.planned_risk is None else money_text(t.planned_risk),
        "r_multiple": (
            None if not t.planned_risk else str((t.net / t.planned_risk).quantize(Decimal("0.01")))
        ),
        "mfe_price": _p(inst, t.mfe_ticks),
        "mae_price": _p(inst, t.mae_ticks),
    }


def ledger_json(e: LedgerEntry) -> dict[str, Any]:
    return {
        "id": e.id,
        "seq": e.seq,
        "period_id": e.period_id,
        "type": e.type.value,
        "amount": money_text(e.amount),
        "currency": e.currency,
        "balance_after": money_text(e.balance_after),
        "order_id": e.order_id,
        "position_id": e.position_id,
        "execution_id": e.execution_id,
        "sim_t": e.sim_t,
        "created_at": e.created_at,
        "idempotency_key": e.idempotency_key,
        "meta": e.meta,
    }


def performance_json(p: Performance, period: dict[str, Any]) -> dict[str, Any]:
    def m(x: Decimal | None) -> str | None:
        return None if x is None else money_text(x)

    def d(x: Decimal | None) -> str | None:
        return None if x is None else text(x)

    return {
        "period_id": period["id"],
        "period_number": period["number"],
        "initial_balance": money_text(Decimal(period["initial_balance"])),
        "trades": p.trades,
        "wins": p.wins,
        "losses": p.losses,
        "breakeven": p.breakeven,
        "win_rate": d(p.win_rate),
        "net_pnl": money_text(p.net),
        "gross_profit": money_text(p.gross_profit),
        "gross_loss": money_text(p.gross_loss),
        "commission": money_text(p.commission),
        "financing": money_text(p.financing),
        "profit_factor": d(p.profit_factor),
        "avg_win": m(p.avg_win),
        "avg_loss": m(p.avg_loss),
        "expectancy": m(p.expectancy),
        "largest_win": money_text(p.largest_win),
        "largest_loss": money_text(p.largest_loss),
        "max_drawdown": money_text(p.max_drawdown),
        "max_drawdown_pct": text(p.max_drawdown_pct),
        "longest_win_streak": p.longest_win_streak,
        "longest_loss_streak": p.longest_loss_streak,
        "avg_holding_ms": p.avg_holding_ms,
        "avg_r": d(p.avg_r),
        "r_trades": p.r_count,
        "with_stop": p.with_stop,
        "by_symbol": {
            s: {
                "trades": v.trades,
                "wins": v.wins,
                "net_pnl": money_text(v.net),
            }
            for s, v in sorted(p.by_symbol.items())
        },
        "by_exit_reason": dict(sorted(p.by_exit.items())),
        "curve": [{"sim_t": t, "balance": money_text(b)} for t, b in p.curve],
    }
