"""The official competition templates (``content/*.json``) and how a definition is described."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from soba.broker import money
from soba.challenges import rules
from soba.challenges import schema as cs
from soba.challenges.scoring import PENALTY
from soba.competitions import markets, ranking
from soba.competitions import schema as s

CONTENT = Path(__file__).parent / "content"


COSTS = "Counted against the compliance part of the score; trading continues."
ENDS = "Your participation ends: orders are canceled, open positions are closed, no place."
ENDS_ROUND = "The round ends for you: orders are canceled, positions are closed, it counts as 0."


class CatalogError(ValueError):
    pass


def load(folder: Path = CONTENT) -> dict[str, s.CompetitionDef]:
    """All templates; an invalid file stops the server, like a failed migration."""
    out: dict[str, s.CompetitionDef] = {}
    problems = []
    for f in sorted(folder.glob("*.json")):
        try:
            d = s.from_json(json.loads(f.read_text()))
        except (ValidationError, ValueError) as e:
            problems.append(f"{f.name}: {e}")
            continue
        if d.format == "private":
            problems.append(f"{f.name}: private competitions are made by their owner")
        if d.id != f.stem:
            problems.append(f"{f.name}: the id {d.id} doesn't match the file name")
        out[d.id] = d
    if problems:
        raise CatalogError("invalid competitions:\n  " + "\n  ".join(problems))
    return out


def major_rules(d: s.CompetitionDef) -> list[str]:
    out = []
    for r in d.rules:
        if isinstance(r, cs.FLOOR_RULES):
            limit = r.limit.money(d.account.balance)
            pct = limit / d.account.balance * 100
            out.append(f"{rules.title(r)} {rules.usd(limit)} ({pct:.0f}%)")
        elif isinstance(r, cs.RiskPerTrade):
            out.append(f"Risk per trade up to {rules.usd(r.limit.money(d.account.balance))}")
        else:
            out.append(rules.title(r))
    return out


def _environment(r: s.Round, reveal: bool) -> dict[str, Any]:
    hidden = r.market.hidden and not reveal
    return {
        "id": r.id,
        "name": r.name,
        "sessions": r.sessions,
        "instruments": [
            {"symbol": x, "name": cs.INSTRUMENTS[x].name, "class": cs.INSTRUMENTS[x].asset_class}
            for x in r.market.instruments
        ],
        "environment": None if hidden else r.market.environment,
        "environment_text": "Shown when the competition is over"
        if hidden
        else cs.ENVIRONMENTS[r.market.environment],
    }


def card(d: s.CompetitionDef) -> dict[str, Any]:
    return {
        "def_id": d.id,
        "version": d.version,
        "name": d.name,
        "summary": d.summary,
        "format": d.format,
        "format_name": s.FORMATS[d.format],
        "mode": d.mode,
        "ranked": d.ranked,
        "difficulty": d.difficulty,
        "instruments": d.instruments,
        "duration_ms": d.duration_ms,
        "rounds": len(d.rounds),
        "speed": d.speed,
        "balance": money.money_text(d.account.balance),
        "leverage": d.account.leverage,
        "capacity": d.capacity.model_dump(),
        "attempts": d.attempts,
        "rules": major_rules(d)[:4],
        "weights": {c.id: c.weight for c in d.scoring.components},
        "season_weight": str(d.season_weight) if d.ranked else "0",
        "eligibility": d.eligibility.model_dump(),
    }


def detail(d: s.CompetitionDef, reveal: bool = False) -> dict[str, Any]:
    """Everything a participant must be able to read before registering."""
    c = d.scoring
    p = d.participation
    n = len(d.rounds)
    limits = [r for r in d.rules if isinstance(r, cs.FLOOR_RULES) and r.consequence in cs.TERMINAL]
    ending = " or ".join(rules.title(r).lower() for r in limits) or "loss limit"
    return card(d) | {
        "description": d.description,
        "learning_objectives": d.learning_objectives,
        "skills": d.skills,
        "lessons": d.lessons,
        "fingerprint": d.fingerprint(),
        "round_list": [
            _environment(r, reveal) | {"duration_ms": d.round_ms(i)} for i, r in enumerate(d.rounds)
        ],
        "account": {
            "balance": money.money_text(d.account.balance),
            "leverage": d.account.leverage,
            "costs": {
                "standard": "Normal commissions and spreads",
                "none": "No commissions; spreads apply",
                "double": "Twice the normal commissions; spreads apply",
            }[d.account.costs],
        },
        "rule_list": [
            rules.rule_json(r, d.account.balance, 0)
            | {
                "consequence_text": (ENDS_ROUND if n > 1 else ENDS)
                if r.consequence in cs.TERMINAL
                else COSTS
                if r.consequence == "deduct"
                else cs.CONSEQUENCES[r.consequence].replace("the challenge", "the competition")
            }
            for r in d.rules
        ],
        "scoring": {
            "version": c.version,
            "components": [
                {
                    "id": x.id,
                    "title": s.COMPONENTS[x.id],
                    "weight": x.weight,
                    "text": _component_text(c, x.id),
                }
                for x in c.components
            ],
            "missing": "A part without enough data leaves the score and its weight is spread over "
            "the others."
            if c.missing == "reweight"
            else "A part without enough data counts as 0.",
            "ties": [t for _, t in ranking.TIE_BREAKS] + ["Otherwise the place is shared"],
        },
        "participation": {
            "min_trades": p.min_trades,
            "min_active_periods": p.min_active_periods,
            "text": f"To be placed, a result needs at least {p.min_trades} closed "
            f"trade{'s' if p.min_trades != 1 else ''} and positions in at least "
            f"{p.min_active_periods} of the {c.period_minutes // 60}-hour windows"
            + (" of a round." if n > 1 else "."),
        },
        "policies": policies(d, ending),
    }


def _component_text(c: s.ScoreConfig, k: str) -> str:
    if k == "return":
        return (
            f"Net return after costs: {c.return_low:f}% or less scores 0, {c.return_high:f}% or "
            "more scores 100, in a straight line between."
        )
    if k == "drawdown":
        return (
            "The largest fall from an equity peak, open positions included: none scores 100, "
            f"{c.drawdown_zero:f}% or more scores 0."
        )
    if k == "consistency":
        return (
            f"The day is divided into {c.period_minutes // 60}-hour windows. Half of this part is "
            "the share of your active windows that didn't lose, the other half how evenly your "
            f"result is spread over them. It needs at least {c.min_periods} active windows."
        )
    extra = (
        f" Every order the rules refuse costs {c.refused_penalty:f}."
        if c.refused_penalty
        else " Refused orders cost nothing."
    )
    pen = PENALTY
    return (
        f"100 minus points for every recorded rule break: {pen['warn']} for a warning, "
        f"{pen['deduct']} for a marked break, {pen['liquidate']} for a forced close, "
        f"{pen['lock_session']} for a locked session.{extra}"
    )


def policies(d: s.CompetitionDef, ending: str) -> list[dict[str, str]]:
    live = d.mode != "solo"
    several = len(d.rounds) > 1
    out = [
        (
            "Market",
            "Everyone trades the same simulated prices at the same moment. Nobody's orders move "
            "them."
            if live
            else "You get a market nobody has seen. The server picks it from markets whose price "
            f"range is {markets.BAND[0]} to {markets.BAND[1]} times a usual round, so attempts are "
            "comparable, not identical.",
        ),
        (
            "Clock",
            f"Simulated time runs {d.speed} times faster than real time, on the server. Nobody "
            "can pause, rewind or change it.",
        ),
        (
            "Orders",
            "Every order meets the first price after the server received it, for everyone alike. A "
            "slow connection means a later price; the server doesn't correct for that. Each "
            "account has its own copy of the order book, so others can't use up your liquidity.",
        ),
        (
            "Tools",
            "Allowed for everyone: all indicators and drawings, the order ticket and Learning "
            "Assist, which explains rules and scores and never says what to trade. Not available: "
            "replay, pausing and a change of speed. This is for trading by hand; orders sent by a "
            "program are not allowed.",
        ),
        (
            "End",
            "When the time is over, working orders are canceled and open positions are closed at "
            "the last price, with normal costs.",
        ),
        (
            "Loss limit",
            f"Reaching the {ending} closes everything and ends "
            + (
                "that round, which counts as 0."
                if several
                else "your participation without a place."
            ),
        ),
        (
            "Withdrawing",
            {
                "live": "Before the start it has no effect. Afterwards your positions are closed "
                "and you are not placed.",
                "solo": "Your positions are closed and the attempt is used up.",
                "duel": "Leaving a running match counts as a loss.",
            }[d.mode],
        ),
        (
            "Lost connection",
            "The market goes on and your stops, targets and limits stay in force on the server. "
            "Come back any time before the end.",
        ),
        (
            "Server outage",
            "Time stops for everyone and continues from the same moment. After an interruption of "
            f"more than {10 if d.mode == 'duel' else 30} minutes the competition is canceled and "
            "nothing counts."
            if live
            else "Your attempt continues from the same moment.",
        ),
        (
            "Results",
            "Results are provisional until the checks after the end are done, usually within a "
            "minute. If a check needs a person, the result waits for up to 7 days.",
        ),
        (
            "What counts",
            "Unranked: no rating, season points or leaderboards."
            if not d.ranked
            else {
                "duel": "Only the head-to-head rating.",
                "live": f"Season points (weight {d.season_weight:f}) and leaderboards. It never "
                "changes the head-to-head rating.",
                "solo": f"Your best attempt counts for season points (weight {d.season_weight:f}) "
                "and leaderboards. It never changes the head-to-head rating.",
            }[d.mode],
        ),
        ("Money", "Everything is simulated. There are no fees, prizes or payouts."),
    ]
    if live and d.capacity.min > 1 and d.mode == "live":
        out.insert(
            0,
            (
                "Who takes part",
                f"At least {d.capacity.min} checked-in participants are needed, at most "
                f"{d.capacity.max} can register. With fewer it is canceled; SOBA never fills "
                "places with invented traders.",
            ),
        )
    return [{"title": a, "text": b} for a, b in out]
