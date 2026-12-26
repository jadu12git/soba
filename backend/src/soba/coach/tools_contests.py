"""Challenges and competitions: their exact rules at any time, results only when they are final."""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import Field

from soba.coach.tools import Ctx, Denied, In, Out, ref, tool
from soba.competitions import catalog

Id = Annotated[str, Field(max_length=60)]
RULE_KEYS = ("type", "title", "what", "how", "example", "facts", "consequence_text", "lessons")


class ChallengeIn(In):
    challenge_id: Id | None = None
    attempt_id: Id | None = None


@tool("rules", "Reading the challenge's rules", ChallengeIn)
def get_challenge_rules(ctx: Ctx, a: ChallengeIn) -> Out:
    """The exact rules of one challenge in the version that applies: targets, loss limits, drawdown
    (how the floor moves), position limits, consistency, time. Use attempt_id when the user talks
    about an attempt of their own (its version can be older). Without an id: the list of
    challenges. Explain these rules, not how such rules usually work elsewhere."""
    svc = ctx.svc.challenges
    if a.attempt_id:
        v = svc.view(ctx.user, a.attempt_id)  # ownership
        d: Any = v["detail"]
    elif a.challenge_id:
        d = svc.detail(ctx.user, a.challenge_id)
    else:
        rows = svc.catalog(ctx.user)["challenges"]
        keep = ("id", "name", "summary", "difficulty", "major_rules", "completion")
        return Out(
            {"challenges": [{k: c[k] for k in keep} for c in rows]},
            [ref("challenge", c["id"], f"Challenge: {c['name']}") for c in rows],
        )
    return Out(
        {
            "id": d["id"],
            "name": d["name"],
            "version": d["version"],
            "goal": d["learning_objective"],
            "prerequisites": d["prerequisites"],
            "phases": [
                {
                    "name": p["name"],
                    "balance": p["balance"],
                    "leverage": p["leverage"],
                    "instruments": p["instruments"],
                    "max_days": p["max_days"],
                    "rules": [{k: r[k] for k in RULE_KEYS} for r in p["rules"]],
                    "objectives": [
                        {k: o[k] for k in ("title", "text", "required")} for o in p["objectives"]
                    ],
                }
                for p in d["phase_list"]
            ],
        },
        [ref("challenge", d["id"], f"{d['name']}, rules version {d['version']}")],
    )


class AttemptIn(In):
    attempt_id: Id | None = None


@tool("results", "Reading your challenge results", AttemptIn, ("challenges",))
def get_challenge_results(ctx: Ctx, a: AttemptIn) -> Out:
    """The report of an attempt that has ended: outcome, the exact breach with its numbers, rules,
    objectives, trades, strengths. Without an id: the user's finished attempts. An attempt that is
    still running has no report."""
    svc = ctx.svc.challenges
    if a.attempt_id is None:
        ctx.need("challenges")
        rows = svc.history(ctx.user, limit=20)["attempts"]
        keep = ("id", "name", "number", "outcome", "version")
        return Out(
            {"attempts": [{k: r.get(k) for k in keep} for r in rows], "available": bool(rows)},
            [ref("attempt", r["id"], f"{r['name']}, attempt {r['number']}") for r in rows],
        )
    ctx.need("challenges", ("challenge", a.attempt_id))
    if a.attempt_id in ctx.assistance.refs:
        raise ctx.off_limits("This attempt")
    r = svc.report(ctx.user, a.attempt_id)
    row = r["attempt"]
    for p in r.get("phases", []):
        for k in ("equity", "scenario", "account_id", "market_id"):
            p.pop(k, None)
    drop = ("review", "attempt", "fingerprint", "integrity")
    data = {k: v for k, v in r.items() if k not in drop}
    return Out(
        data | {"rules_version": row["version"]},
        [ref("attempt", a.attempt_id, f"{row['name']}, attempt {row['number']}")],
    )


class CompetitionIn(In):
    competition_id: Id


@tool("rules", "Reading the competition's rules", CompetitionIn)
def get_competition_rules(ctx: Ctx, a: CompetitionIn) -> Out:
    """The published rules of a competition: scoring, limits, participation, ties, disconnection.
    It holds no prices, no standings and nothing about other traders' positions."""
    c = ctx.svc.competitions.visible(ctx.user, a.competition_id)
    d = catalog.detail(c.d, False)
    drop = ("fingerprint", "round_list", "lessons", "skills")
    return Out(
        {k: x for k, x in d.items() if k not in drop},
        [ref("competition", c.id, f"{d['name']}, rules version {d['version']}")],
    )


class ResultIn(In):
    participant_id: Id | None = None


@tool("results", "Reading your competition results", ResultIn, ("competitions",))
def get_competition_results(ctx: Ctx, a: ResultIn) -> Out:
    """The user's own final competition results: score parts, return, drawdown, rule events, place,
    rating change. Without an id: the list. Only final results exist here; nothing about other
    traders except how many took part."""
    v = ctx.svc.competitions.views
    if a.participant_id is None:
        ctx.need("competitions")
        items = [x for x in v.history(ctx.user)["items"] if x.get("status") == "finalized"]
        return Out(
            {"results": items[:20], "available": bool(items)},
            [ref("result", x["participant_id"], f"Result: {x['name']}") for x in items[:20]],
        )
    ctx.need("competitions", ("competition", a.participant_id))
    r = v.result(ctx.user, a.participant_id)
    if not r["summary"]["final"]:
        raise Denied("unavailable", "This result isn't final yet. The coach discusses it then.")
    for x in r["rounds"]:
        for k in ("equity", "account_id", "market_id"):
            x.pop(k, None)
    name = r["competition"]["name"]
    keep = ("summary", "financial", "score", "rounds", "rating", "season_points", "events",
            "strengths", "improve", "recommendations", "note")  # fmt: skip
    return Out(
        {"name": name, "rules_version": r["competition"]["version"], **{k: r[k] for k in keep}},
        [ref("result", a.participant_id, f"Result: {name}")],
    )
