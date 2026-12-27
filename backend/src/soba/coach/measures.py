"""What an improvement plan can be measured by, and how.

Each measure counts one documented check of the Trading Journal over finished practice trades. The
model picks a measure from this list; SOBA does the counting, before and after. ``kind`` keeps two
things apart that are easy to mix up: writing things down better, and trading differently.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from soba.analytics.dataset import TradeRow

MIN_TRADES = 5  # fewer measurable trades: "not enough yet"
BASELINE = 20  # the most recent measurable trades before you accept

# In order of risk, not of money lost: when several need work, the first one is suggested first.
MEASURES: dict[str, dict[str, str]] = {
    "risk_within_limit": {
        "title": "Risk stays within your limit",
        "kind": "behaviour",
        "lesson": "position-sizing",
        "challenge": "risk-master",
        "practice": "Work out the position size from your stop and your risk limit before "
        "every order.",
    },
    "stop_at_entry": {
        "title": "Every trade starts with a stop loss",
        "kind": "behaviour",
        "lesson": "stop-loss-take-profit",
        "challenge": "capital-protector",
        "practice": "Decide where your idea is wrong first, and enter the stop with the order.",
    },
    "stop_not_widened": {
        "title": "The stop is never moved farther away",
        "kind": "behaviour",
        "lesson": "stop-loss-take-profit",
        "challenge": "risk-master",
        "practice": "Write down before the entry what would make you move the stop, and to where.",
    },
    "no_rule_warnings": {
        "title": "No warnings from your own rules",
        "kind": "behaviour",
        "lesson": "account-risk-limits",
        "challenge": "capital-protector",
        "practice": "Read the warnings in the ticket and change the order until none are left.",
    },
    "exit_by_plan": {
        "title": "Trades end by a planned order",
        "kind": "behaviour",
        "lesson": "trading-discipline",
        "challenge": "patient-trader",
        "practice": "Let the stop or the target close the trade, and note every exception.",
    },
    "plan_recorded": {
        "title": "A plan is written before the trade",
        "kind": "documentation",
        "lesson": "trading-discipline",
        "challenge": "patient-trader",
        "practice": "Use Plan this trade in the order ticket: reason, invalidation, risk.",
    },
    "review_completed": {
        "title": "Finished trades are reviewed",
        "kind": "documentation",
        "lesson": "journal-fundamentals",
        "challenge": "consistent-trader",
        "practice": "Review each trade in the journal on the day it closed.",
    },
}


def measure(key: str, trades: Sequence[TradeRow]) -> dict[str, Any]:
    """Counts of one measure. Trades where it can't be known are named, not guessed."""
    res = [(t, t.check(key)) for t in trades]
    met = [t for t, r in res if r == "met"]
    missed = [t for t, r in res if r == "not_met"]
    n = len(met) + len(missed)
    return {
        "met": len(met),
        "of": n,
        "pct": round(100 * len(met) / n) if n else None,
        "not_measurable": len(res) - n,
        "enough": n >= MIN_TRADES,
        "missed": [t.entry_id for t in missed][-10:],
    }


def measurable(key: str, trades: Sequence[TradeRow]) -> list[TradeRow]:
    return [t for t in trades if t.check(key) in ("met", "not_met")]


def baseline(key: str, trades: Sequence[TradeRow]) -> dict[str, Any]:
    return measure(key, measurable(key, trades)[-BASELINE:])


def priorities(trades: Sequence[TradeRow]) -> list[dict[str, Any]]:
    """Measures that weren't always met, most important first."""
    out = []
    for key, info in MEASURES.items():
        m = measure(key, trades)
        if m["of"] and m["met"] < m["of"]:
            out.append({"measure": key, "title": info["title"], "kind": info["kind"], **m})
    return out
