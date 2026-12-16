"""Performance statistics for one account period, from its closed trades.

Pure functions: they take the trades and the period's starting balance and return numbers.
Everything is based on *closed* trades and their net P&L (after commission and financing),
so the drawdown here is the closed-trade drawdown, not the intra-trade one.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal

from soba.broker import money
from soba.broker.models import Trade

HUNDRED = Decimal(100)


@dataclass
class SymbolStats:
    trades: int = 0
    wins: int = 0
    net: Decimal = money.ZERO


@dataclass
class Performance:
    trades: int = 0
    wins: int = 0
    losses: int = 0
    breakeven: int = 0
    gross_profit: Decimal = money.ZERO  # sum of winning trades' net P&L
    gross_loss: Decimal = money.ZERO  # sum of losing trades' net P&L (zero or negative)
    net: Decimal = money.ZERO
    commission: Decimal = money.ZERO
    financing: Decimal = money.ZERO
    largest_win: Decimal = money.ZERO
    largest_loss: Decimal = money.ZERO
    max_drawdown: Decimal = money.ZERO  # largest peak-to-trough fall of the closed-trade balance
    max_drawdown_pct: Decimal = money.ZERO  # that fall as a % of the peak it fell from
    longest_win_streak: int = 0
    longest_loss_streak: int = 0
    total_holding_ms: int = 0
    r_sum: Decimal = money.ZERO
    r_count: int = 0
    with_stop: int = 0
    by_symbol: dict[str, SymbolStats] = field(default_factory=dict)
    by_exit: dict[str, int] = field(default_factory=dict)
    curve: list[tuple[int, Decimal]] = field(default_factory=list)  # (closed_sim, balance)

    # Derived values; None when they would divide by zero.
    @property
    def win_rate(self) -> Decimal | None:
        return None if not self.trades else _pct(Decimal(self.wins), Decimal(self.trades))

    @property
    def profit_factor(self) -> Decimal | None:
        if self.gross_loss == 0:
            return None
        return (self.gross_profit / -self.gross_loss).quantize(Decimal("0.01"))

    @property
    def avg_win(self) -> Decimal | None:
        return None if not self.wins else money.pnl(self.gross_profit / self.wins)

    @property
    def avg_loss(self) -> Decimal | None:
        return None if not self.losses else money.pnl(self.gross_loss / self.losses)

    @property
    def expectancy(self) -> Decimal | None:
        """Average net P&L per trade."""
        return None if not self.trades else money.pnl(self.net / self.trades)

    @property
    def avg_r(self) -> Decimal | None:
        return None if not self.r_count else (self.r_sum / self.r_count).quantize(Decimal("0.01"))

    @property
    def avg_holding_ms(self) -> int | None:
        return None if not self.trades else self.total_holding_ms // self.trades


def _pct(part: Decimal, whole: Decimal, places: str = "0.1") -> Decimal:
    return (part / whole * HUNDRED).quantize(Decimal(places))


def performance(trades: Sequence[Trade], initial_balance: Decimal) -> Performance:
    """Statistics for ``trades`` (any order) of a period that started with ``initial_balance``."""
    p = Performance()
    balance = peak = initial_balance
    win_run = loss_run = 0
    p.curve.append((min((t.opened_sim for t in trades), default=0), balance))
    for t in sorted(trades, key=lambda t: (t.closed_sim, t.created_at)):
        p.trades += 1
        p.net += t.net
        p.commission += t.commission
        p.financing += t.financing
        p.total_holding_ms += t.closed_sim - t.opened_sim
        sym = p.by_symbol.setdefault(t.symbol, SymbolStats())
        sym.trades += 1
        sym.net += t.net
        p.by_exit[t.exit_reason] = p.by_exit.get(t.exit_reason, 0) + 1
        if t.initial_sl_ticks is not None:
            p.with_stop += 1
        if t.planned_risk:
            p.r_sum += t.net / t.planned_risk
            p.r_count += 1
        if t.net > 0:
            p.wins += 1
            sym.wins += 1
            p.gross_profit += t.net
            p.largest_win = max(p.largest_win, t.net)
            win_run, loss_run = win_run + 1, 0
        elif t.net < 0:
            p.losses += 1
            p.gross_loss += t.net
            p.largest_loss = min(p.largest_loss, t.net)
            win_run, loss_run = 0, loss_run + 1
        else:
            p.breakeven += 1
            win_run = loss_run = 0
        p.longest_win_streak = max(p.longest_win_streak, win_run)
        p.longest_loss_streak = max(p.longest_loss_streak, loss_run)
        balance += t.net
        p.curve.append((t.closed_sim, balance))
        peak = max(peak, balance)
        fall = peak - balance
        if fall > p.max_drawdown:
            p.max_drawdown = fall
            p.max_drawdown_pct = _pct(fall, peak, "0.01") if peak > 0 else money.ZERO
    return p
