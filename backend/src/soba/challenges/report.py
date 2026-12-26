"""The final report of an attempt, built once from recorded facts and then stored.

Every statement comes from the attempt's own records: the breach audit written at the moment of
the breach, the broker's trades and ledger, the phase state and the evidence. Where there is not
enough evidence the report says so.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from soba.broker.money import money_text as mt
from soba.broker.service import Broker
from soba.challenges import objectives, rules, scoring
from soba.challenges import schema as s
from soba.challenges.repo import AttemptRow, PhaseRow
from soba.challenges.rules import RULES, usd

LEVELS = [
    {
        "id": "stop_loss",
        "title": "Position stop loss",
        "text": "Belongs to one trade. It closes that position when its price is reached. It "
        "knows nothing about the rest of the account.",
    },
    {
        "id": "daily_loss",
        "title": "Daily loss limit",
        "text": "Belongs to the whole account for one simulated session. All open and closed "
        "trades of the session count together, and it starts again with the next session.",
    },
    {
        "id": "static_drawdown",
        "title": "Static maximum drawdown",
        "text": "Belongs to the whole account. A fixed floor below the starting balance that "
        "never moves.",
    },
    {
        "id": "trailing_drawdown",
        "title": "Intraday trailing drawdown",
        "text": "Belongs to the whole account. A floor that follows the highest equity at every "
        "moment, unrealized profit included, so giving back open profit can break it.",
    },
    {
        "id": "eod_trailing_drawdown",
        "title": "End-of-day trailing drawdown",
        "text": "Belongs to the whole account. A floor that only moves up when a session closes, "
        "but is enforced at every moment.",
    },
    {
        "id": "margin",
        "title": "Margin liquidation",
        "text": "The broker's own protection. It closes positions when equity no longer covers "
        "the maintenance margin, whatever the challenge's rules say.",
    },
]


def phase_result(
    d: s.Definition, i: int, st: Any, ev: Any, outcome: str, why: dict[str, Any]
) -> dict[str, Any]:
    """Written with the phase's end, in the same transaction. History lists read only this."""
    dd = st.max_drawdown
    pct = (dd / st.peak_equity * 100).quantize(Decimal("0.01")) if st.peak_equity > 0 else dd
    return {
        "outcome": outcome,
        "reason": why,
        "initial": mt(st.initial),
        "balance": mt(st.balance),
        "equity": mt(st.equity),
        "net": mt(st.balance - st.initial),
        "peak_equity": mt(st.peak_equity),
        "low_equity": mt(st.low_equity),
        "max_drawdown": mt(dd),
        "max_drawdown_pct": str(pct),
        "max_margin_pct": str(st.max_margin_pct),
        "entries": len(ev.entries),
        "closed_trades": len(ev.closed),
        "sessions": len(st.sessions) + 1,
        "sim_start": st.start_sim,
        "sim_end": st.sim,
        "violations": dict(st.violations),
        "objectives": [
            {
                "id": o.id,
                "type": o.type,
                "title": objectives.title(o),
                "required": o.required,
                "met": p.met,
                "value": p.value,
                "target": p.target,
                "detail": p.detail,
            }
            for o, p in ((o, objectives.evaluate(o, st, ev, True)) for o in d.phases[i].objectives)
        ],
    }


def failure(a: AttemptRow, breaches: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Exactly why it failed, from the audit record written at that moment."""
    bid = a.reason.get("breach_id")
    b = next((x for x in breaches if x["id"] == bid), None)
    if b is None:
        return None
    x = b["audit"]
    info = RULES[b["rule_type"]]
    facts: list[dict[str, str]] = []

    def fact(label: str, value: str) -> None:
        facts.append({"label": label, "value": value})

    def money(k: str) -> str:
        return usd(Decimal(x[k]))

    if "allowance" in x:
        measure = x["measure"]
        fact("Starting virtual balance", money("starting_balance"))
        if b["rule_type"] == "trailing_drawdown":
            peak = x["rule"]["peak"]
            fact(f"Peak account {peak}", money(f"peak_{peak}"))
        elif b["rule_type"] in ("daily_loss", "eod_trailing_drawdown"):
            fact(x["reference_name"][0].upper() + x["reference_name"][1:], money("reference"))
        fact("Allowance", money("allowance"))
        fact("Applicable breach threshold", money("threshold"))
        fact(f"{measure.capitalize()} at breach", money("observed"))
        beyond = Decimal(x["beyond"])
        fact("Amount beyond the threshold", usd(beyond) if beyond else "Exactly at the threshold")
        fact("Unrealized P&L at that moment", money("unrealized"))
        liq = x.get("liquidation")
        if liq:
            fact("Equity after positions were closed", usd(Decimal(liq["equity_after"])))
        headline = (
            f"The account's {x['title'].lower()} threshold was breached: {measure} was "
            f"{money('observed')} and the threshold was {money('threshold')}."
        )
    else:
        headline = f"{x['title']}: {x.get('message', '')}"
        fact("Balance", money("balance"))
        fact("Equity", money("equity"))
    notes: list[str] = []
    held = x.get("positions") or []
    stops = [p for p in held if p.get("stop_loss")]
    if "allowance" in x and held:
        if stops:
            names = ", ".join(f"{p['symbol']} at {p['stop_loss']}" for p in stops)
            notes.append(
                f"The position's own stop loss ({names}) had not been reached. The account rule "
                "looks at the whole account, so it can come first."
            )
        else:
            notes.append(
                "The open position had no stop loss, so the account rule was the only limit."
            )
        if Decimal(x["unrealized"]) < 0:
            notes.append(
                "The trade was still open: this rule includes unrealized P&L, so it doesn't wait "
                "for a trade to close."
            )
    if x.get("liquidation") and Decimal(x["liquidation"]["equity_after"]) != Decimal(x["equity"]):
        notes.append(
            "The positions were then closed at the market's executable prices with commissions, "
            "so the final equity differs from the equity at the breach."
        )
    others = [
        o["audit"]["title"]
        for o in breaches
        if o["phase"] == b["phase"] and o["sim_t"] == b["sim_t"] and o["id"] != b["id"]
    ]
    if others:
        notes.append(f"Broken at the same moment: {', '.join(others)}.")
    return {
        "headline": headline,
        "rule_id": b["rule_id"],
        "rule_type": b["rule_type"],
        "title": x["title"],
        "facts": facts,
        "notes": notes,
        "sim_t": b["sim_t"],
        "phase": b["phase"],
        "breach_id": b["id"],
        "how": rules.explain(
            next(r for r in a.definition.phases[b["phase"] - 1].rules if r.id == b["rule_id"]),
            a.definition.phase_account(b["phase"] - 1).balance,
            a.definition.session_start_hour,
        ).how,
        "lessons": list(info.lessons),
        "labs": list(info.labs),
        "levels": LEVELS,
    }


OUTCOME_TEXT = {
    "passed": "Passed: every required objective was reached within the rules.",
    "failed": "Failed: a rule of this challenge was broken.",
    "expired": "Expired: time ran out before every objective was reached. No rule breach.",
    "withdrawn": "Withdrawn: you ended the attempt yourself. No rule breach.",
}


def recommendations(
    a: AttemptRow, ps: list[PhaseRow], breaches: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Lessons and labs, each tied to a recorded event. Never a trade idea, never a guess about
    how the learner felt."""
    out: list[dict[str, Any]] = []

    def add(kind: str, target: str, rule: str, skill: str, why: str, n: int) -> None:
        if not any(o["target"] == target for o in out):
            out.append(
                {
                    "kind": kind,
                    "target": target,
                    "rule": rule,
                    "skill": skill,
                    "why": why,
                    "count": n,
                }
            )

    counts: dict[str, list[dict[str, Any]]] = {}
    for b in breaches:
        counts.setdefault(b["rule_type"], []).append(b)
    decisive = a.reason.get("rule_type")
    for rt, rows in sorted(counts.items(), key=lambda kv: (kv[0] != decisive, -len(kv[1]))):
        account = rows[0]["kind"] == "breach"
        if not account and len(rows) < 2:
            continue  # one refused order is not a pattern
        info = RULES[rt]
        name = info.default_title
        why = (
            f"{name} was breached in '{a.name}'."
            if account
            else f"{name}: {len(rows)} orders didn't fit the limit in '{a.name}'."
        )
        skill = info.concepts[0] if info.concepts else "risk"
        for lesson in info.lessons[:2]:
            add("lesson", lesson, f"challenge_{rt}", skill, why, len(rows))
        for lab in info.labs[:1]:
            add("lab", lab, f"challenge_{rt}", skill, why, len(rows))
    if a.outcome in ("failed", "expired"):
        for p in ps:
            for o in a.definition.phases[p.idx].objectives:
                if o.required and o.id not in p.state.met and o.type in rules.OBJECTIVE_LESSONS:
                    if o.type == "profit_target":
                        continue  # not reaching a profit isn't evidence of a missing skill
                    if o.type == "consistency" and p.state.balance <= p.state.initial:
                        continue
                    add(
                        "lesson",
                        rules.OBJECTIVE_LESSONS[o.type][0],
                        f"challenge_{o.type}",
                        "performance" if o.type == "consistency" else "decisions",
                        f"'{objectives.title(o)}' wasn't reached in '{a.name}'.",
                        1,
                    )
    return out[:6]


def build(
    broker: Broker,
    a: AttemptRow,
    ps: list[PhaseRow],
    breaches: list[dict[str, Any]],
    now: int,
) -> dict[str, Any]:
    d = a.definition
    st = scoring.score(d, ps, breaches)
    phases: list[dict[str, Any]] = []
    for p in ps:
        perf = broker.performance(a.user_id, p.account_id, None)
        perf.pop("curve", None)
        spec = d.phases[p.idx]
        base = d.phase_account(p.idx).balance
        rows = []
        for r in spec.rules:
            mine = [b for b in breaches if b["phase"] == p.idx + 1 and b["rule_id"] == r.id]
            rows.append(
                {
                    **rules.rule_json(r, base, d.session_start_hour),
                    "status": "breached"
                    if any(b["kind"] == "breach" for b in mine)
                    else ("flagged" if mine else "respected"),
                    "events": [
                        {
                            "id": b["id"],
                            "sim_t": b["sim_t"],
                            "kind": b["kind"],
                            "message": b["audit"].get("message")
                            or f"{b['audit']['measure'].capitalize()} "
                            f"{usd(Decimal(b['audit']['observed']))} against a threshold of "
                            f"{usd(Decimal(b['audit']['threshold']))}",
                        }
                        for b in mine
                    ],
                }
            )
        phases.append(
            {
                "n": p.idx + 1,
                "name": spec.name,
                "status": p.status,
                "account_id": p.account_id,
                "market_id": p.market_id,
                "scenario": p.instance.split(":")[-1],
                "environment": d.phase_market(p.idx).environment,
                "result": p.result,
                "performance": perf,
                "rules": rows,
            }
        )
    met = [
        {"phase": x["n"], "title": o["title"], "value": o["value"], "target": o["target"]}
        for x in phases
        for o in x["result"].get("objectives", [])
        if o["met"]
    ]
    unmet = [
        {
            "phase": x["n"],
            "title": o["title"],
            "value": o["value"],
            "target": o["target"],
            "required": o["required"],
        }
        for x in phases
        for o in x["result"].get("objectives", [])
        if not o["met"]
    ]
    shown = [c for c in st["criteria"] if c["score"] is not None and c["score"] >= 80]
    weak = [c for c in st["criteria"] if c["score"] is not None and c["score"] < 60]
    recs = recommendations(a, ps, breaches)
    return {
        "attempt_id": a.id,
        "challenge_id": a.challenge_id,
        "version": a.version,
        "fingerprint": a.fingerprint,
        "official": a.official,
        "name": a.name,
        "number": a.number,
        "created_at": now,
        "outcome": {
            "status": a.outcome,
            "text": OUTCOME_TEXT.get(a.outcome or "", ""),
            "reason": a.reason.get("message", ""),
            "code": a.reason.get("code", ""),
            "phases_completed": sum(1 for p in ps if p.status == "passed"),
            "phases_total": len(d.phases),
            "objectives_met": met,
            "objectives_unmet": unmet,
        },
        "failure": failure(a, breaches),
        "phases": phases,
        "assessment": st,
        "demonstrated": [{"id": c["id"], "title": c["title"], "text": c["text"]} for c in shown],
        "improve": [{"id": c["id"], "title": c["title"], "text": c["text"]} for c in weak],
        "recommendations": recs,
        "integrity": {
            "definition": a.fingerprint,
            "status": "server_verified",
            "note": "Rules, prices, fills and results were all produced by the server.",
        },
        "sample_note": "One attempt in a synthetic market says little about future results, in "
        "SOBA or in real markets.",
    }
