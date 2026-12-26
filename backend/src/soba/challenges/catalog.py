"""Official challenges: JSON files in ``content/``, validated when the server starts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from soba.challenges import objectives, rules
from soba.challenges import schema as s

CONTENT = Path(__file__).parent / "content"


class CatalogError(ValueError):
    pass


def load(folder: Path = CONTENT) -> dict[str, s.Definition]:
    out: dict[str, s.Definition] = {}
    problems: list[str] = []
    for f in sorted(folder.glob("*.json")):
        try:
            d = s.from_json(json.loads(f.read_text()))
        except (ValidationError, ValueError) as e:
            problems.append(f"{f.name}: {e}")
            continue
        if not d.official or d.category == "custom":
            problems.append(f"{f.name}: official challenges can't be custom")
        if d.id in out:
            problems.append(f"{f.name}: the id {d.id} is used twice")
        out[d.id] = d
    if problems:
        raise CatalogError("invalid challenges:\n  " + "\n  ".join(problems))
    order = {x: i for i, x in enumerate(s.DIFFICULTIES)}
    return dict(sorted(out.items(), key=lambda kv: (order[kv[1].difficulty], kv[1].name)))


def major_rules(d: s.Definition) -> list[str]:
    """The restrictions that matter most, for a card. Never a substitute for the full list."""
    p, acc = d.phases[0], d.phase_account(0)
    out = []
    for r in p.rules:
        if isinstance(r, s.FLOOR_RULES):
            out.append(f"{rules.title(r)} {rules.usd(r.limit.money(acc.balance))}")
        elif isinstance(r, s.RiskPerTrade):
            out.append(f"Risk per trade up to {rules.usd(r.limit.money(acc.balance))}")
        elif isinstance(r, s.RequireStop):
            out.append("Stop loss required")
        elif isinstance(r, s.MaxTradesPerSession):
            out.append(f"Up to {r.max} trades per session")
    return out[:5]


def card(d: s.Definition) -> dict[str, Any]:
    acc = d.account
    environments = sorted(
        {
            "hidden" if m.hidden else m.environment
            for m in (d.phase_market(i) for i in range(len(d.phases)))
        }
    )
    first = d.phases[0]
    return {
        "id": d.id,
        "version": d.version,
        "name": d.name,
        "summary": d.summary,
        "category": d.category,
        "category_name": s.CATEGORIES[d.category],
        "difficulty": d.difficulty,
        "official": d.official,
        "learning_objective": d.learning_objectives[0],
        "skills": d.skills,
        "balance": str(acc.balance),
        "est_minutes": d.est_minutes,
        "phases": len(d.phases),
        "instruments": tradable(d, 0),
        "environments": environments,
        "major_rules": major_rules(d),
        "completion": [
            objectives.describe(o, d.phase_account(0).balance)
            for o in first.objectives
            if o.required
        ],
        "prerequisites": d.prerequisites,
        "labs": d.labs,
        "xp": d.rewards.xp,
    }


def tradable(d: s.Definition, i: int) -> list[str]:
    for r in d.phases[i].rules:
        if isinstance(r, s.AllowedInstruments):
            return list(r.symbols)
    return list(d.phase_market(i).instruments)


def _speed_text(c: s.ClockPolicy) -> str:
    fixed = len(c.speeds) == 1
    x = ", ".join(f"{v}x" for v in c.speeds)
    return f"Fixed at {x}" if fixed else f"You can switch between {x}"


SUSPEND_TEXT = {
    "anytime": "You can pause at any time. Positions, orders and all rule values are kept, and no "
    "simulated time passes while paused.",
    "flat_only": "You can pause only with no open positions and no working orders.",
    "never": "This challenge can't be paused once it has begun.",
}
OFFLINE_TEXT = {
    "continue": "If you close SOBA the market keeps running, and every rule stays enforced.",
    "pause_when_flat": "If you close SOBA with a position or order open, the market keeps running "
    "and every rule stays enforced. With nothing open, the attempt pauses by itself after a few "
    "minutes.",
}


def detail(d: s.Definition) -> dict[str, Any]:
    """Everything a learner must be able to read before starting. Nothing is held back except
    the kind of market when a scenario set is meant to be unseen (and that is said)."""
    hour = d.session_start_hour
    phases = []
    for i, p in enumerate(d.phases):
        acc, mkt = d.phase_account(i), d.phase_market(i)
        phases.append(
            {
                "id": p.id,
                "name": p.name,
                "description": p.description,
                "balance": str(acc.balance),
                "currency": acc.currency,
                "leverage": acc.leverage,
                "costs": acc.costs,
                "instruments": tradable(d, i),
                "view_only": [x for x in mkt.instruments if x not in tradable(d, i)],
                "environment": "hidden" if mkt.hidden else mkt.environment,
                "environment_text": "Hidden until this phase is over"
                if mkt.hidden
                else s.ENVIRONMENTS[mkt.environment],
                "max_days": p.max_days,
                "rules": [rules.rule_json(r, acc.balance, hour) for r in p.rules],
                "objectives": [
                    {
                        "id": o.id,
                        "type": o.type,
                        "title": objectives.title(o),
                        "text": objectives.describe(o, acc.balance),
                        "required": o.required,
                        "config": o.model_dump(mode="json"),
                    }
                    for o in p.objectives
                ],
            }
        )
    c = d.clock
    clock = {
        "speeds": c.speeds,
        "default_speed": c.default_speed,
        "speed_text": _speed_text(c),
        "suspend": c.suspend,
        "suspend_text": SUSPEND_TEXT[c.suspend],
        "offline": c.offline,
        "offline_text": OFFLINE_TEXT[c.offline],
        "max_real_days": c.max_real_days,
        "session_text": f"A simulated session is one simulated day and starts at {hour:02d}:00 "
        "simulated UTC. Your device's clock is never used.",
    }
    completion = [
        "Every required objective is reached, with no open positions and no working orders.",
        "No rule with a failing consequence was broken.",
        "If a breach and an objective happen at the same price, the breach counts.",
    ]
    if len(d.phases) > 1:
        completion.append(
            f"{d.needed_phases} of {len(d.phases)} phases must be completed. Each phase has its "
            "own new account and its own market; balances, peaks and drawdowns don't carry over. "
            "You start each phase yourself, and earlier phases stay available for review."
        )
    return card(d) | {
        "description": d.description,
        "learning_objectives": d.learning_objectives,
        "phase_list": phases,
        "phases_required": d.needed_phases,
        "clock": clock,
        "plan": None
        if d.plan is None
        else d.plan.model_dump(mode="json")
        | {"condition_text": d.plan.condition.describe() if d.plan.condition else None},
        "scoring": [
            {"id": x.id, "weight": x.weight, "text": s.CRITERIA[x.id], "min": x.min_evidence}
            for x in d.scoring.criteria
        ],
        "completion_text": completion,
        "failure_text": "When a rule with a failing consequence breaks, working orders are "
        "cancelled and open positions are closed at the next executable price through SOBA's "
        "normal broker. The final equity can therefore differ from the equity at the breach.",
        "expiry_text": [
            f"{p.name}: ends after {p.max_days} simulated sessions. Running out of time is "
            "recorded as expired, not as a rule breach."
            for p in d.phases
        ],
        "restart_text": "You can start a new attempt whenever you like. It gets a new account "
        "and a new market, and earlier attempts are never changed.",
        "money_text": "Virtual capital only. There is no entry fee, no prize and no payout, and "
        "passing doesn't qualify you for any real account.",
    }
