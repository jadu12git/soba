"""Educational assessments: process checks, observations and simple tag analysis.

Rules here are deterministic and explainable. Each check says what it looked at; anything that
can't be known from the records is "unavailable" and left out of the count, never guessed.

The process summary is kept apart from the financial outcome on purpose: a planned loss can be
a well-run trade, and a profit can come from breaking your own rules.

Rubric (published to users as RUBRIC):

* objective checks are worked out from brokerage and journal records: each is met, not met, or
  unavailable. The summary is "N of M checks met", where M leaves out unavailable checks;
* your own answers (plan adherence, emotional influence...) are shown as your assessment, next
  to the checks, and never turned into objective results;
* the outcome (net P&L, R-multiple) is shown separately and never changes a check.
"""

from __future__ import annotations

from collections import Counter
from decimal import Decimal
from typing import Any

MIN_SAMPLE = 5  # fewer reviewed trades than this: "not enough reviewed trades yet"

RUBRIC: list[dict[str, str]] = [
    {
        "key": "plan_recorded",
        "label": "Trading plan documented",
        "rule": "A pre-trade plan was saved in the journal and linked to the order.",
    },
    {
        "key": "stop_at_entry",
        "label": "Stop loss at entry",
        "rule": "The order that opened the position carried a stop loss.",
    },
    {
        "key": "risk_within_limit",
        "label": "Planned risk within your limit",
        "rule": "Risk at the stop, as a % of equity when the order was sent, is at or below the "
        "per-trade limit in your practice rules (or journal settings). Unavailable when no "
        "limit is set or there was no stop.",
    },
    {
        "key": "no_rule_warnings",
        "label": "No practice-rule warnings",
        "rule": "The broker raised none of your configured practice-rule warnings (risk per "
        "trade, daily loss, positions, exposure, leverage, stop required) for the order.",
    },
    {
        "key": "stop_not_widened",
        "label": "Stop never moved farther away",
        "rule": "The stop loss was never moved farther from the entry after the position opened. "
        "Unavailable when there was no stop.",
    },
    {
        "key": "exit_by_plan",
        "label": "Exit by a planned order",
        "rule": "The position was closed by its stop loss, take profit or trailing stop. A manual "
        "exit is unavailable here (only you know whether it followed your exit plan; see "
        "your assessment); a liquidation is not met.",
    },
    {
        "key": "review_completed",
        "label": "Review completed",
        "rule": "You completed the review of this trade.",
    },
]

SUBJECTIVE = {
    "plan_adherence": "Did the trade follow your plan?",
    "entry_justified": "Was the entry justified by your rules?",
    "emotional_influence": "Was the decision emotionally influenced?",
    "exit_appropriate": "Was the exit appropriate?",
    "setup_conditions_met": "Were your setup conditions met?",
}


def _check(key: str, result: str, evidence: str) -> dict[str, str]:
    label = next(r["label"] for r in RUBRIC if r["key"] == key)
    return {"key": key, "label": label, "result": result, "evidence": evidence}


def objective_checks(
    d: dict[str, Any], *, plan: dict[str, Any] | None, reviewed: bool, limit_pct: Decimal | None
) -> list[dict[str, str]]:
    """Checks from records. ``d`` = facts.details(); ``limit_pct`` = your per-trade risk limit."""
    out = []
    eo = d.get("entry_order") or {}
    out.append(
        _check("plan_recorded", "met", "A pre-trade plan is linked to this trade.")
        if plan
        else _check(
            "plan_recorded",
            "not_met",
            "No plan was recorded. That doesn't mean the trade was impulsive, only that it "
            "wasn't written down.",
        )
    )
    if d.get("initial_stop_loss"):
        out.append(_check("stop_at_entry", "met", f"Stop loss {d['initial_stop_loss']} at entry."))
    elif d.get("planned_risk_basis") == "first_stop_after_entry":
        out.append(
            _check("stop_at_entry", "not_met", "The stop was added after the position opened.")
        )
    else:
        out.append(_check("stop_at_entry", "not_met", "No stop loss was recorded at any point."))

    pct = eo.get("risk_pct_of_equity")
    if limit_pct is None:
        out.append(_check("risk_within_limit", "unavailable", "No per-trade risk limit is set."))
    elif pct is None:
        out.append(
            _check(
                "risk_within_limit",
                "unavailable",
                "The risk wasn't measurable when the order was sent (no stop, or an older order).",
            )
        )
    else:
        ok = Decimal(pct) <= limit_pct
        out.append(
            _check(
                "risk_within_limit",
                "met" if ok else "not_met",
                f"Risk at the stop was {pct}% of equity; your limit is {limit_pct}%.",
            )
        )

    warns = eo.get("risk_warnings")
    if warns is None:
        out.append(
            _check(
                "no_rule_warnings", "unavailable", "Warnings weren't recorded for this older order."
            )
        )
    else:
        rules = [w for w in warns if str(w.get("code", "")).startswith("limit_")]
        out.append(
            _check(
                "no_rule_warnings",
                "not_met" if rules else "met",
                "; ".join(w["message"] for w in rules)
                if rules
                else "No practice-rule warning was raised.",
            )
        )

    has_stop = bool(d.get("initial_stop_loss") or d.get("planned_risk_basis"))
    if not has_stop:
        out.append(_check("stop_not_widened", "unavailable", "There was no stop to move."))
    elif d.get("stop_widened"):
        moves = [
            f"{p['previous']} → {p['price']}"
            for p in d.get("protection", [])
            if p["role"] == "stop_loss" and p["action"] == "moved"
        ]
        out.append(
            _check(
                "stop_not_widened",
                "not_met",
                "The stop was moved farther from the entry: " + ", ".join(moves),
            )
        )
    else:
        out.append(_check("stop_not_widened", "met", "The stop never moved farther away."))

    reason = d.get("exit_reason")
    if reason in ("stop_loss", "take_profit", "trailing_stop"):
        out.append(
            _check("exit_by_plan", "met", f"Closed by its {str(reason).replace('_', ' ')} order.")
        )
    elif reason == "liquidation":
        out.append(_check("exit_by_plan", "not_met", "The margin policy closed the position."))
    elif reason == "challenge_breach":
        out.append(
            _check("exit_by_plan", "not_met", "A challenge rule broke, which closed the position.")
        )
    elif reason in ("challenge_rule", "challenge_end"):
        out.append(
            _check(
                "exit_by_plan", "unavailable", "Closed by the challenge's time or session rules."
            )
        )
    elif reason in ("account_reset", "market_reset", "market_ended"):
        out.append(_check("exit_by_plan", "unavailable", "Closed by an account or market reset."))
    else:
        out.append(
            _check(
                "exit_by_plan",
                "unavailable",
                "Closed manually: compare it with your exit plan in your assessment.",
            )
        )
    out.append(
        _check(
            "review_completed",
            "met" if reviewed else "not_met",
            "Review completed." if reviewed else "Not reviewed yet.",
        )
    )
    return out


def process_summary(checks: list[dict[str, str]]) -> dict[str, Any]:
    scored = [c for c in checks if c["result"] in ("met", "not_met")]
    met = sum(1 for c in scored if c["result"] == "met")
    return {
        "met": met,
        "of": len(scored),
        "unavailable": [c["key"] for c in checks if c["result"] == "unavailable"],
        "text": f"{met} of {len(scored)} checks met"
        + (f" ({len(checks) - len(scored)} unavailable)" if len(scored) < len(checks) else ""),
        "insufficient": len(scored) < 3,
    }


def subjective(review: dict[str, Any]) -> list[dict[str, str]]:
    """Your answers, labelled as yours."""
    return [
        {"key": k, "question": q, "answer": str(review[k])}
        for k, q in SUBJECTIVE.items()
        if review.get(k)
    ]


def observations(
    d: dict[str, Any], checks: list[dict[str, str]], prev: dict[str, Any] | None
) -> list[dict[str, str]]:
    """Plain-language observations, each backed by a record. ``prev`` = the previous closed
    trade on the same account (facts summary), used only to ask a question, never to label."""
    res = {c["key"]: c for c in checks}
    out: list[dict[str, str]] = []
    net = Decimal(d["net_pnl"]) if d.get("net_pnl") else Decimal(0)
    risk_ok = res["risk_within_limit"]["result"] == "met"
    stop_ok = res["stop_at_entry"]["result"] == "met"
    rule_broken = res["no_rule_warnings"]["result"] == "not_met"
    if net < 0 and (risk_ok or stop_ok) and not rule_broken:
        what = (
            "the recorded risk stayed within your limit"
            if risk_ok
            else "it had a stop loss from the start"
        )
        out.append(
            {
                "kind": "process",
                "level": "ok",
                "text": f"This trade resulted in a loss, but {what}. A planned loss can be "
                "part of a sound process.",
            }
        )
    if net > 0 and rule_broken:
        out.append(
            {
                "kind": "process",
                "level": "warn",
                "text": "This trade was profitable, but it broke a practice rule you set: "
                f"{res['no_rule_warnings']['evidence']} A profit doesn't make the "
                "process sound.",
            }
        )
    if net > 0 and res["risk_within_limit"]["result"] == "not_met":
        out.append(
            {
                "kind": "process",
                "level": "warn",
                "text": "This trade was profitable, but its recorded risk exceeded your "
                "per-trade limit.",
            }
        )
    if d.get("exit_reason") == "stop_loss" and d.get("r_multiple") is not None:
        out.append(
            {
                "kind": "risk",
                "level": "ok",
                "text": f"Your stop closed the trade at {d['r_multiple']}R. Beyond -1R is "
                "costs or slippage; the loss stayed close to the size you planned.",
            }
        )
    if d.get("stop_widened"):
        out.append(
            {
                "kind": "risk",
                "level": "warn",
                "text": "The stop was moved farther from the entry after the position "
                "opened, which increased the risk beyond the original plan. Was the "
                "reason written down?",
            }
        )
    if d.get("planned_risk") is None:
        out.append(
            {
                "kind": "risk",
                "level": "info",
                "text": "R-multiple unavailable: no stop loss was set, so the original "
                "risk is unknown.",
            }
        )
    gross = Decimal(d["gross_pnl"]) if d.get("gross_pnl") else Decimal(0)
    if gross > 0 >= net:
        out.append(
            {
                "kind": "costs",
                "level": "info",
                "text": f"The price moved your way (gross {d['gross_pnl']}), but costs of "
                f"{d['commission']} turned it into {d['net_pnl']}.",
            }
        )
    if d.get("increases"):
        out.append(
            {
                "kind": "risk",
                "level": "info",
                "text": f"The position was increased {d['increases']} time(s) after it "
                "opened. Was that part of your plan?",
            }
        )
    if d.get("system_exit"):
        out.append(
            {
                "kind": "exit",
                "level": "info",
                "text": "The system closed this position "
                f"({str(d['exit_reason']).replace('_', ' ')}), not your own "
                "decision.",
            }
        )
    mfe = d.get("mfe")
    if mfe and mfe.get("r") is not None and Decimal(mfe["r"]) > 0:
        out.append(
            {
                "kind": "hindsight",
                "level": "info",
                "text": f"At its best the trade was {mfe['r']}R in your favour. This "
                "describes what happened; it wasn't knowable at the time.",
            }
        )
    if res["plan_recorded"]["result"] == "not_met":
        out.append(
            {
                "kind": "plan",
                "level": "info",
                "text": "No pre-trade plan was recorded. A short plan makes it easier to "
                "compare what you intended with what you did.",
            }
        )
    if prev and d.get("quantity") and prev.get("quantity"):
        bigger = Decimal(d["quantity"]) > Decimal(prev["quantity"]) * Decimal("1.5")
        after_loss = prev.get("outcome") == "loss"
        soon = (
            d.get("opened_at") is not None
            and prev.get("closed_at") is not None
            and 0 <= d["opened_at"] - prev["closed_at"] <= 15 * 60_000
        )
        if bigger and after_loss and soon:
            out.append(
                {
                    "kind": "pattern",
                    "level": "question",
                    "text": "Possible pattern to reflect on: this position was more than "
                    "1.5x the size of the previous one and opened within 15 minutes "
                    "of a loss. Only you know why. Was the size part of your plan?",
                }
            )
    return out


# ------------------------------------------------------------------------- tag analysis
def tag_analysis(
    reviewed: list[dict[str, Any]], tags: list[dict[str, Any]], recent_n: int = 10
) -> dict[str, Any]:
    """How often each tag was recorded in REVIEWED trades (the denominator), with outcomes.

    ``reviewed``: [{id, tag_ids, net_pnl, r_multiple, symbol, setup, closed_at}], newest last.
    """
    n = len(reviewed)
    rows = []
    recent = reviewed[-recent_n:]
    for tag in tags:
        hits = [e for e in reviewed if tag["id"] in e["tag_ids"]]
        if not hits:
            continue
        rs = [Decimal(e["r_multiple"]) for e in hits if e.get("r_multiple") is not None]
        nets = [Decimal(e["net_pnl"]) for e in hits if e.get("net_pnl") is not None]
        recent_hits = sum(1 for e in recent if tag["id"] in e["tag_ids"])
        earlier = reviewed[:-recent_n]
        earlier_hits = sum(1 for e in earlier if tag["id"] in e["tag_ids"])
        rows.append(
            {
                "tag_id": tag["id"],
                "label": tag["label"],
                "kind": tag["kind"],
                "category": tag["category"],
                "count": len(hits),
                "of": n,
                "share": round(len(hits) / n * 100, 1) if n else None,
                "text": f"{tag['label']} was recorded in {len(hits)} of your {n} reviewed trades.",
                "avg_net": None
                if not nets
                else str((sum(nets, Decimal(0)) / len(nets)).quantize(Decimal("0.01"))),
                "avg_r": None
                if not rs
                else str((sum(rs, Decimal(0)) / len(rs)).quantize(Decimal("0.01"))),
                "r_count": len(rs),
                "symbols": dict(Counter(e["symbol"] for e in hits).most_common(5)),
                "setups": dict(Counter(e["setup"] for e in hits if e.get("setup")).most_common(5)),
                "recent": {"count": recent_hits, "of": len(recent)},
                "earlier": {"count": earlier_hits, "of": len(earlier)},
            }
        )
    rows.sort(key=lambda r: (-r["count"], r["label"]))
    return {
        "reviewed": n,
        "insufficient": n < MIN_SAMPLE,
        "note": (
            f"Based on {n} reviewed trades. Frequencies describe what you recorded; they don't "
            "show cause and effect."
            + (" With so few trades, treat them as a hint, not a conclusion." if n < 20 else "")
        ),
        "mistakes": [r for r in rows if r["kind"] == "mistake"],
        "positives": [r for r in rows if r["kind"] == "positive"],
    }


def suggest_objective(
    reviewed: list[dict[str, Any]], tags: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """One improvement objective, only when a mistake tag recurs among recent reviewed trades:
    recorded in at least 3 of the last 12 reviewed trades and at least a quarter of them."""
    recent = reviewed[-12:]
    if len(recent) < MIN_SAMPLE:
        return None
    best = None
    for tag in tags:
        if tag["kind"] != "mistake":
            continue
        c = sum(1 for e in recent if tag["id"] in e["tag_ids"])
        if c >= 3 and c * 4 >= len(recent) and (best is None or c > best[1]):
            best = (tag, c)
    if best is None:
        return None
    tag, c = best
    return {
        "tag_id": tag["id"],
        "description": OBJECTIVE_TEXT.get(tag.get("builtin") or "", f"Reduce: {tag['label']}"),
        "evidence": f"You recorded “{tag['label']}” in {c} of your last {len(recent)} reviewed "
        "trades.",
        "text": f"You recorded “{tag['label']}” in {c} of your last {len(recent)} reviewed "
        "trades. Consider focusing your next practice sessions on it.",
    }


OBJECTIVE_TEXT = {
    "early_entry": "Wait for my predefined entry conditions",
    "chased": "Enter only at the price my plan defines",
    "no_confirmation": "Wait for confirmation before entering",
    "no_setup": "Only take trades from my playbook",
    "ignored_plan": "Follow my written plan on every trade",
    "excess_risk": "Use consistent planned risk",
    "oversized": "Size every position from my planned risk",
    "no_stop": "Set a stop loss with every order",
    "widened_stop": "Stop moving protective orders farther away without a reason",
    "early_exit": "Let trades reach my planned exit",
    "fomo": "Skip trades I didn't plan",
    "revenge": "Pause after a loss before the next trade",
    "overtrading": "Take only the trades my plan allows",
    "off_strategy": "Avoid taking trades outside my playbook",
}
