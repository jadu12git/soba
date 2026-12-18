"""Deterministic educational insights. A fixed list of rules; each one fires only when its data
condition holds and carries the numbers, sample size, coverage, the trades behind it and its
limits. No language model, no invented statistics, no causal claims, no buy/sell advice.

Every insight: id, category, text, metrics, period, sample, coverage, refs, limitations,
priority (lower = shown first). ``focus`` is ONE suggested area for deliberate practice,
picked from process-related insights in a fixed order, with its evidence.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from soba.analytics import metrics as mx
from soba.analytics.common import money, ratio
from soba.analytics.dataset import TradeRow
from soba.journal import assess

if TYPE_CHECKING:
    from soba.analytics.service import Analytics, Ctx

D = Decimal
ZERO = D(0)
CORRELATION = "Describes what happened in your records; it doesn't show cause and effect."


def _ins(
    c: Ctx,
    iid: str,
    category: str,
    text: str,
    trades: list[TradeRow],
    *,
    metrics: dict[str, Any],
    refs: list[TradeRow] | None = None,
    limitations: list[str] | None = None,
    priority: int = 50,
    coverage: str | None = None,
    focus: str | None = None,
) -> dict[str, Any]:
    return {
        "id": iid,
        "category": category,
        "text": text,
        "metrics": metrics,
        "period": c.window[2],
        "scope": c.scope_label,
        "sample": len(trades),
        "coverage": coverage,
        "refs": [t.entry_id for t in (refs or [])][:200],
        "limitations": limitations or [],
        "priority": priority,
        "focus": focus,
    }


def generate(svc: Analytics, c: Ctx) -> dict[str, Any]:
    tr = c.trades
    out: list[dict[str, Any]] = []
    s = mx.trade_stats([t.net for t in tr])
    rules: list[Callable[[], dict[str, Any] | None]] = []

    def small_sample() -> dict[str, Any] | None:
        if 0 < s.n < mx.MIN_TRADES:
            return _ins(
                c,
                "small_sample",
                "reliability",
                f"You have {s.n} completed trade{'s' if s.n != 1 else ''} in this view. With so "
                "few, strong or weak results may not be representative yet; keep practising "
                "deliberately rather than trading more to grow the sample.",
                tr,
                metrics={"trades": s.n, "threshold": mx.MIN_TRADES},
                priority=5,
                limitations=["There is no number of trades that proves skill."],
            )
        return None

    def no_trades() -> dict[str, Any] | None:
        if s.n == 0:
            return _ins(
                c,
                "no_trades",
                "reliability",
                "No completed trades in this view yet, so there are no performance "
                "observations to make.",
                tr,
                metrics={"trades": 0},
                priority=1,
            )
        return None

    def concentration() -> dict[str, Any] | None:
        if s.n < 3 or s.net <= 0 or s.wins < 1:
            return None
        top = max(tr, key=lambda t: t.net)
        share = mx.pct(top.net, s.net, "1")
        if share is None or share < 50:
            return None
        return _ins(
            c,
            "concentration",
            "performance",
            f"Your largest winning trade accounts for {share}% of your observed net profit in "
            "this period. Without it the net result would be "
            f"{money(s.net - top.net)}.",
            tr,
            metrics={"largest_win": money(top.net), "net": money(s.net), "share_pct": str(share)},
            refs=[top],
            priority=20,
            limitations=[
                "Sensitivity analysis only; the trade stays in every official figure.",
                "Concentration doesn't mean the approach is invalid.",
            ],
        )

    def high_wr_negative() -> dict[str, Any] | None:
        if s.n < 10 or s.win_rate is None or s.expectancy is None:
            return None
        if s.win_rate >= 55 and s.expectancy < 0:
            return _ins(
                c,
                "high_win_rate_negative_expectancy",
                "performance",
                f"You won {s.win_rate}% of trades but the average trade lost "
                f"{money(-s.expectancy)}: the average loss ({money(s.avg_loss)}) is larger "
                f"than the average win ({money(s.avg_win)}). Win rate alone doesn't show "
                "whether trades pay off.",
                tr,
                metrics={
                    "win_rate": str(s.win_rate),
                    "expectancy": money(s.expectancy),
                    "avg_win": money(s.avg_win),
                    "avg_loss": money(s.avg_loss),
                },
                priority=15,
                focus="Review how position sizing and exit rules interact.",
                limitations=[CORRELATION],
            )
        return None

    def payoff() -> dict[str, Any] | None:
        if s.n < 10 or s.payoff is None or s.payoff >= 1:
            return None
        return _ins(
            c,
            "avg_loss_larger",
            "risk",
            f"Your average losing trade ({money(s.avg_loss)}) is larger than your average "
            f"winning trade ({money(s.avg_win)}). Consider reviewing how your position sizing "
            "and exit rules interact.",
            tr,
            metrics={"payoff": ratio(s.payoff)},
            priority=30,
            focus="Review how position sizing and exit rules interact.",
            limitations=["Some strategies accept smaller wins with a high win rate by design."],
        )

    def big_losses() -> dict[str, Any] | None:
        if s.n < 10 or not s.avg_loss or s.largest_loss is None:
            return None
        if -s.largest_loss <= 3 * s.avg_loss:
            return None
        worst = [t for t in tr if t.net < 0 and -t.net > 2 * s.avg_loss]
        return _ins(
            c,
            "unusual_losses",
            "risk",
            f"{len(worst)} losing trade{'s were' if len(worst) != 1 else ' was'} more than "
            f"twice your average loss ({money(s.avg_loss)}); the largest was "
            f"{money(s.largest_loss)}. Examining those trades may show what was different.",
            tr,
            metrics={"largest_loss": money(s.largest_loss), "avg_loss": money(s.avg_loss)},
            refs=worst,
            priority=25,
            focus="Examine unusually large losses.",
        )

    def no_stops() -> dict[str, Any] | None:
        if s.n < 5:
            return None
        none = [t for t in tr if t.planned_risk is None]
        if len(none) * 10 < s.n * 3:
            return None
        return _ins(
            c,
            "no_stop",
            "risk",
            f"{len(none)} of {s.n} trades had no stop loss recorded, so their planned risk and "
            "R-multiple are unknown.",
            tr,
            metrics={"without_stop": len(none), "trades": s.n},
            refs=none,
            priority=12,
            coverage=f"R-multiples available for {s.n - len(none)} of {s.n} trades.",
            focus="Set a stop loss with every order so risk is defined before entry.",
        )

    def reviews() -> dict[str, Any] | None:
        if s.n < 5:
            return None
        rv = sum(1 for t in tr if t.reviewed)
        if rv * 2 >= s.n:
            return None
        return _ins(
            c,
            "review_rate",
            "process",
            f"You reviewed {rv} of {s.n} completed trades. Reviews are what the behaviour and "
            "learning analytics are built on.",
            tr,
            metrics={"reviewed": rv, "trades": s.n},
            refs=[t for t in tr if not t.reviewed],
            priority=10,
            focus="Review trades more regularly.",
        )

    def risk_consistency() -> dict[str, Any] | None:
        rp = [t.risk_pct for t in tr if t.risk_pct is not None]
        if len(rp) < 8:
            return None
        sd = mx.stdev([float(x) for x in rp])
        m = float(sum(rp, ZERO) / len(rp))
        if sd is None or m == 0 or sd / m < 0.75:
            return None
        return _ins(
            c,
            "risk_consistency",
            "risk",
            f"Your planned risk per trade varied from {min(rp)}% to {max(rp)}% of equity "
            f"(variation {round(sd / m, 2)}). Inconsistent risk lets a few trades dominate "
            "results.",
            tr,
            metrics={
                "min_pct": str(min(rp)),
                "max_pct": str(max(rp)),
                "cv": round(sd / m, 3),
                "trades": len(rp),
            },
            priority=18,
            coverage=f"{len(rp)} of {s.n} trades had a measurable risk %.",
            focus="Improve planned risk consistency.",
        )

    def recurring_mistake() -> dict[str, Any] | None:
        reviewed = [t for t in tr if t.reviewed]
        rows = [{"id": t.entry_id, "tag_ids": t.tag_ids} for t in reviewed]
        tags = [dict(v) for v in c.ds.tags.values() if not v.get("archived")]
        sug = assess.suggest_objective(rows, tags)
        if not sug:
            return None
        hits = [t for t in reviewed[-12:] if sug["tag_id"] in t.tag_ids]
        label = c.ds.tags[sug["tag_id"]]["label"]
        return _ins(
            c,
            "recurring_mistake",
            "behavior",
            f"{sug['evidence']} Investigating when “{label}” happens could be a useful focus.",
            reviewed,
            metrics={"tag": label, "count": len(hits), "of": len(reviewed[-12:])},
            refs=hits,
            priority=8,
            focus=f"Investigate recurring “{label}” tags.",
            limitations=["Based on tags you chose; untagged trades aren't counted.", CORRELATION],
        )

    def setups_small() -> dict[str, Any] | None:
        g: dict[str, list[TradeRow]] = {}
        for t in tr:
            if t.setup_id:
                g.setdefault(t.setup_id, []).append(t)
        small = [(k, v) for k, v in g.items() if len(v) < mx.MIN_TRADES]
        if not small or len(g) < 1:
            return None
        k, v = min(small, key=lambda kv: len(kv[1]))
        name = c.ds.setups.get(k, {}).get("name", "a setup")
        return _ins(
            c,
            "setup_sample",
            "reliability",
            f"Trades associated with your “{name}” setup currently have only {len(v)} "
            "observation" + ("s" if len(v) != 1 else "") + ". There is insufficient evidence "
            "for a reliable performance comparison.",
            v,
            metrics={"setup": name, "trades": len(v), "threshold": mx.MIN_TRADES},
            refs=v,
            priority=35,
            focus="Collect more observations before evaluating a setup.",
        )

    def adherence_change() -> dict[str, Any] | None:
        if len(tr) < 20:
            return None
        half = len(tr) // 2
        a, b = tr[:half], tr[half:]

        def rate(ts: list[TradeRow]) -> tuple[Decimal | None, int]:
            sc = [t.check("risk_within_limit") for t in ts]
            sc = [x for x in sc if x in ("met", "not_met")]
            return mx.pct(sum(1 for x in sc if x == "met"), len(sc), "1"), len(sc)

        (ra, na), (rb, nb) = rate(a), rate(b)
        if ra is None or rb is None or na < 5 or nb < 5 or abs(rb - ra) < 15:
            return None
        word = "increased" if rb > ra else "decreased"
        return _ins(
            c,
            "risk_adherence_change",
            "learning",
            f"Your recorded risk rule adherence {word} from {ra}% to {rb}% between the "
            f"earlier and later halves of these trades ({na} and {nb} trades with a measurable "
            "risk).",
            tr,
            metrics={"earlier": str(ra), "later": str(rb), "n_earlier": na, "n_later": nb},
            priority=40,
            limitations=["An observed change, not a guarantee."],
        )

    def costs() -> dict[str, Any] | None:
        gp = sum((t.gross for t in tr if t.gross > 0), ZERO)
        cost = sum((t.commission + t.financing for t in tr), ZERO)
        if s.n < 10 or gp <= 0 or cost * 10 < gp * 3:
            return None
        return _ins(
            c,
            "costs",
            "costs",
            f"Commission and financing ({money(cost)}) equal {mx.pct(cost, gp, '1')}% of your "
            "gross winning trades. Frequent trading pays costs on every round trip.",
            tr,
            metrics={"costs": money(cost), "gross_profit": money(gp)},
            priority=45,
        )

    def disciplined_losses() -> dict[str, Any] | None:
        from soba.analytics.service import _cell

        dl = [t for t in tr if _cell(t) == "disciplined_loss"]
        vp = [t for t in tr if _cell(t) == "violation_profit"]
        if not vp or s.n < 5:
            return None
        return _ins(
            c,
            "profit_with_violations",
            "process",
            f"{len(vp)} profitable trade{'s' if len(vp) != 1 else ''} broke a rule you set or "
            f"your own plan, while {len(dl)} loss{'es' if len(dl) != 1 else ''} followed it. A "
            "good outcome doesn't validate the decision behind it.",
            tr,
            metrics={"violation_profit": len(vp), "disciplined_loss": len(dl)},
            refs=vp,
            priority=22,
        )

    rules = [
        no_trades,
        small_sample,
        recurring_mistake,
        reviews,
        no_stops,
        high_wr_negative,
        risk_consistency,
        concentration,
        disciplined_losses,
        big_losses,
        payoff,
        setups_small,
        adherence_change,
        costs,
    ]
    for rule in rules:
        x = rule()
        if x is not None:
            out.append(x)
    out.sort(key=lambda i: i["priority"])
    focus = next((i for i in out if i.get("focus")), None)
    return {
        "items": out,
        "focus": None
        if focus is None
        else {
            "text": focus["focus"],
            "because": focus["text"],
            "insight_id": focus["id"],
            "refs": focus["refs"],
            "note": "One area at a time. This is a suggestion from your records, not an "
            "instruction, and never a trade signal.",
        },
        "engine": "Rule-based (no AI). Rules and thresholds: docs/analytics/METHOD.md.",
    }
