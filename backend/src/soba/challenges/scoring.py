"""The educational score: what the evidence shows, apart from the outcome and the profit.

Each challenge weights its own criteria. A criterion scores 0 to 100 from recorded evidence, or
has no score when there is less evidence than its definition asks for. Criteria without a score
are left out and the other weights are scaled up; if too little weight remains, the whole
assessment says "not enough evidence" instead of inventing a number. Profit is never a criterion.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from soba.challenges import schema as s
from soba.challenges.repo import PhaseRow
from soba.challenges.rules import usd

# Points taken off rule adherence for each recorded break, by consequence.
PENALTY = {
    "info": 0,
    "warn": 5,
    "reject": 5,
    "deduct": 10,
    "restrict": 15,
    "liquidate": 15,
    "lock_session": 20,
    "fail_phase": 40,
    "fail": 50,
}


def risk_limit(d: s.Definition, i: int) -> Decimal | None:
    base = d.phase_account(i).balance
    for r in d.phases[i].rules:
        if isinstance(r, s.RiskPerTrade):
            return r.limit.money(base)
    for o in d.phases[i].objectives:
        if isinstance(o, s.RiskCompliance):
            return o.limit.money(base)
    return None


def _risk(d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]) -> tuple[Any, int, str]:
    points, n, stops, within = Decimal(0), 0, 0, 0
    limit = None
    for p in ps:
        limit = risk_limit(d, p.idx)
        for i in p.evidence.entries:
            o = p.evidence.orders[i]
            n += 1
            has = bool(o["stop"])
            stops += has
            ok = o["risk"] is not None and (limit is None or Decimal(o["risk"]) <= limit)
            within += ok
            points += (50 if has else 0) + (50 if ok else 0)
    if n == 0:
        return None, 0, "No entries to assess."
    text = f"{stops} of {n} entries had a stop loss from the start"
    if limit is not None:
        text += f"; {within} of {n} planned to risk {usd(limit)} or less"
    return points / n, n, text + "."


def _adherence(
    d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]
) -> tuple[Any, int, str]:
    activity = sum(len(p.evidence.entries) + len(p.state.sessions) for p in ps) + len(br)
    if activity == 0:
        return None, 0, "Nothing happened that rules apply to."
    lost = sum(PENALTY[b["consequence"]] for b in br)
    text = (
        "No rule was broken."
        if not br
        else f"{len(br)} recorded rule break{'s' if len(br) > 1 else ''}, {min(lost, 100)} points "
        "off (refused orders cost less than account breaches)."
    )
    return max(Decimal(0), Decimal(100 - lost)), activity, text


def _plan(d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]) -> tuple[Any, int, str]:
    good = n = quiet = 0
    for p in ps:
        ev = p.evidence
        for i in ev.entries:
            a = ev.orders[i]["aligned"]
            if a is not None:
                n += 1
                good += bool(a)
        for row in p.state.sessions:
            if row["entries"] == 0 and str(row["n"]) in ev.reviews:
                quiet += 1  # documented patience: a decision, whatever the market did
    total = n + quiet
    if total == 0:
        return None, 0, "No entries and no documented no-trade sessions."
    text = f"{good} of {n} entries while the plan's condition was valid" if n else "No entries"
    if quiet:
        text += f"; {quiet} documented no-trade session{'s' if quiet > 1 else ''}"
    return Decimal((good + quiet) * 100) / total, total, text + "."


def _execution(
    d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]
) -> tuple[Any, int, str]:
    want: list[str] = []
    done: set[str] = set()
    for p in ps:
        for o in d.phases[p.idx].objectives:
            if isinstance(o, s.OrderTasks):
                want += [t for t in o.tasks if t not in want]
        done |= set(p.evidence.tasks)
    got = [t for t in want if t in done]
    if not want or not got:
        return None, 0, "No order tasks completed."
    return Decimal(len(got) * 100) / len(want), len(got), f"{len(got)} of {len(want)} tasks shown."


def _sizing(d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]) -> tuple[Any, int, str]:
    rows = [x for p in ps for x in p.evidence.drills if "correct" in x]
    if not rows:
        return None, 0, "No calculations answered."
    good = sum(1 for x in rows if x["correct"])
    text = f"{good} of {len(rows)} calculations correct."
    return Decimal(good * 100) / len(rows), len(rows), text


def _objectives(
    d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]
) -> tuple[Any, int, str]:
    total = met = 0
    for i, ph in enumerate(d.phases):
        row = next((p for p in ps if p.idx == i), None)
        for o in ph.objectives:
            if o.required:
                total += 1
                met += bool(row and o.id in row.state.met)
    return Decimal(met * 100) / total, 1, f"{met} of {total} required objectives reached."


def _review(d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]) -> tuple[Any, int, str]:
    want = have = 0
    for p in ps:
        for o in d.phases[p.idx].objectives:
            if isinstance(o, s.SessionReviews):
                want += o.min
                have += min(o.min, len(p.evidence.reviews))
            elif isinstance(o, s.FinalReflection):
                want += 1
                have += len(p.evidence.reflection) >= len(o.prompts)
    if want == 0 or have == 0:
        return None, 0, "No reviews written."
    return Decimal(have * 100) / want, have, f"{have} of {want} review steps completed."


def _robust(d: s.Definition, ps: list[PhaseRow], br: list[dict[str, Any]]) -> tuple[Any, int, str]:
    ended = [p for p in ps if p.status in ("passed", "failed", "expired")]
    if not ended:
        return None, 0, "No scenario finished."
    good = sum(1 for p in ended if p.status == "passed")
    return (
        Decimal(good * 100) / len(ended),
        len(ended),
        f"{good} of {len(ended)} finished scenarios completed within the rules.",
    )


EVALUATORS = {
    "risk_management": _risk,
    "rule_adherence": _adherence,
    "plan_adherence": _plan,
    "execution": _execution,
    "sizing": _sizing,
    "objectives": _objectives,
    "review": _review,
    "robustness": _robust,
}


def score(d: s.Definition, ps: list[PhaseRow], breaches: list[dict[str, Any]]) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    weight = 0
    total = Decimal(0)
    for c in d.scoring.criteria:
        value, n, text = EVALUATORS[c.id](d, ps, breaches)
        enough = value is not None and n >= c.min_evidence
        if enough:
            weight += c.weight
            total += value * c.weight
        elif value is not None:
            text += f" Needs at least {c.min_evidence} to be scored."
        rows.append(
            {
                "id": c.id,
                "title": s.CRITERIA[c.id],
                "weight": c.weight,
                "score": int(value.to_integral_value()) if enough else None,
                "evidence": n,
                "text": text,
            }
        )
    ok = weight >= d.scoring.min_weight
    return {
        "score": int((total / weight).to_integral_value()) if ok else None,
        "criteria": rows,
        "weight_with_evidence": weight,
        "min_weight": d.scoring.min_weight,
        "note": "Separate from the outcome and from profit. Criteria without enough evidence are "
        "left out and the other weights are scaled up."
        if ok
        else "Not enough evidence for an overall educational score.",
    }
