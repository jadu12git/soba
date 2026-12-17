"""Shared building blocks: number formatting for JSON, the one group-statistics function every
breakdown uses, and sample-size labels."""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from soba.analytics import metrics as mx
from soba.analytics.dataset import TradeRow

D = Decimal
SMALL = mx.MIN_TRADES  # fewer trades than this in a group: small-sample label


def money(x: Decimal | None) -> str | None:
    return None if x is None else str(mx.q2(x))


def ratio(x: Decimal | float | None, places: str = "0.01") -> str | None:
    if x is None:
        return None
    return str(D(str(x)).quantize(D(places)) + 0)


def pct(x: Decimal | None) -> str | None:
    return None if x is None else str(x)


def sample(n: int, what: str = "trades") -> dict[str, Any]:
    """Sample-size label shown next to every group."""
    if n == 0:
        return {"n": 0, "level": "none", "text": f"No {what} in this scope."}
    if n < 5:
        return {
            "n": n,
            "level": "insufficient",
            "text": f"Only {n} {what}: not enough to read anything into these numbers.",
        }
    if n < SMALL:
        return {
            "n": n,
            "level": "small",
            "text": f"{n} {what}: a small sample, results can "
            "change a lot with the next few trades.",
        }
    return {"n": n, "level": "ok", "text": f"{n} {what}."}


def stats(
    trades: Sequence[TradeRow], tags: dict[str, dict[str, Any]] | None = None, detail: bool = False
) -> dict[str, Any]:
    """Statistics of a group of completed trades (in close order). The same function is used for
    the account, every breakdown row and both sides of a comparison, so a metric always means
    the same thing."""
    s = mx.trade_stats([t.net for t in trades])
    rs = [t.r for t in trades if t.r is not None]
    risks = [t.planned_risk for t in trades if t.planned_risk is not None]
    reviewed = [t for t in trades if t.reviewed]
    lim = [t.check("risk_within_limit") for t in trades]
    lim_scored = [x for x in lim if x in ("met", "not_met")]
    costs = sum((t.commission + t.financing for t in trades), D(0))
    holds = [t.holding_ms for t in trades]
    wr = mx.wilson(s.wins, s.n)
    out: dict[str, Any] = {
        "trades": s.n,
        "sample": sample(s.n),
        "wins": s.wins,
        "losses": s.losses,
        "breakeven": s.breakeven,
        "net": money(s.net),
        "gross_profit": money(s.gross_profit),
        "gross_loss": money(s.gross_loss),
        "win_rate": pct(s.win_rate),
        "win_rate_ci": None if wr is None else {"low": wr[0], "high": wr[1], "level": 95},
        "loss_rate": pct(s.loss_rate),
        "breakeven_rate": pct(s.breakeven_rate),
        "avg_win": money(s.avg_win),
        "avg_loss": money(s.avg_loss),
        "payoff": ratio(s.payoff),
        "profit_factor": ratio(s.profit_factor),
        "profit_factor_note": None
        if s.profit_factor is not None
        else ("No losing trades in this sample." if s.wins else "No trades with a result."),
        "expectancy": money(s.expectancy),
        "expectancy_check": money(s.expectancy_check()),
        "median": money(s.median),
        "largest_win": money(s.largest_win),
        "largest_loss": money(s.largest_loss),
        "longest_win_streak": s.longest_win_streak,
        "longest_loss_streak": s.longest_loss_streak,
        "avg_r": ratio(mx.mean(rs)),
        "median_r": ratio(mx.median(rs)),
        "r_trades": len(rs),
        "r_coverage": mx.pct(len(rs), s.n),
        "avg_planned_risk": money(mx.mean(risks)),
        "avg_holding_ms": None if not holds else sum(holds) // len(holds),
        "costs": money(costs),
        "avg_cost": money(None if not s.n else costs / s.n),
        "reviewed": len(reviewed),
        "review_rate": mx.pct(len(reviewed), s.n),
        "risk_adherence": {
            "met": sum(1 for x in lim_scored if x == "met"),
            "of": len(lim_scored),
            "rate": mx.pct(sum(1 for x in lim_scored if x == "met"), len(lim_scored)),
            "unavailable": s.n - len(lim_scored),
        },
    }
    if detail or tags is not None:
        mist: Counter[str] = Counter()
        pos: Counter[str] = Counter()
        for t in reviewed:
            for tid in t.tag_ids:
                tag = (tags or {}).get(tid)
                if tag is None:
                    continue
                (mist if tag["kind"] == "mistake" else pos)[tid] += 1
        out["top_mistakes"] = [
            {"tag_id": k, "label": (tags or {})[k]["label"], "count": v, "of": len(reviewed)}
            for k, v in mist.most_common(3)
        ]
        out["top_positives"] = [
            {"tag_id": k, "label": (tags or {})[k]["label"], "count": v, "of": len(reviewed)}
            for k, v in pos.most_common(3)
        ]
    if detail:
        mean_ci = mx.mean_interval([t.net for t in trades])
        out["expectancy_ci"] = (
            None
            if mean_ci is None
            else {
                "low": money(mean_ci[0]),
                "high": money(mean_ci[1]),
                "level": 95,
                "note": "Approximate (mean ± 1.96 standard errors); assumes independent trades.",
            }
        )
        prac = [t.practice_holding_ms for t in trades if t.practice_holding_ms is not None]
        out["avg_practice_holding_ms"] = None if not prac else sum(prac) // len(prac)
        out["current_streak"] = (
            None
            if s.current_streak is None
            else {"kind": s.current_streak[0], "length": s.current_streak[1]}
        )
        out["percentiles"] = (
            {str(p): money(mx.percentile([t.net for t in trades], p)) for p in (10, 25, 50, 75, 90)}
            if trades
            else None
        )
        out["cumulative_r"] = ratio(sum(rs, D(0))) if rs else None
        out["best_r"] = ratio(max(rs)) if rs else None
        out["worst_r"] = ratio(min(rs)) if rs else None
        out["commission"] = money(sum((t.commission for t in trades), D(0)))
        out["financing"] = money(sum((t.financing for t in trades), D(0)))
        out["gross_trading"] = money(sum((t.gross for t in trades), D(0)))
    return out


def trade_ref(t: TradeRow) -> dict[str, Any]:
    """A short reference to one trade (for drill-down lists and insight evidence)."""
    return {
        "entry_id": t.entry_id,
        "position_id": t.position_id,
        "symbol": t.symbol,
        "direction": t.direction,
        "net": money(t.net),
        "r": ratio(t.r),
        "closed_sim": t.closed_sim,
        "closed_at": t.closed_at,
        "practice_day": t.practice_day,
        "status": t.status,
    }
