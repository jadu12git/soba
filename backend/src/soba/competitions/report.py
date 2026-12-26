"""A participant's own report, and the comparison of two results.

Every number is read from the finalized result, the account's own records or the rating history.
Strengths, weaknesses and recommendations each name the recorded value they come from; without such
a value nothing is said. Losing money alone is never called a weakness.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from soba.broker.money import money_text
from soba.challenges.rules import RULES
from soba.competitions import catalog, ranking, repo
from soba.competitions.lifecycle import CLOSED, PS
from soba.competitions.repo import Comp, Part

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

STRONG, WEAK = 80, 60
SHORT = {
    "return": "net return",
    "drawdown": "drawdown control",
    "consistency": "consistency",
    "compliance": "rule compliance",
}
PRACTICE = {
    "drawdown": (["drawdown", "position-sizing"], ["capital-protector"]),
    "consistency": (["expectancy", "trading-discipline"], ["consistent-trader"]),
    "compliance": (["planned-risk", "stop-loss-take-profit"], ["risk-master"]),
}


def placed(svc: Competitions, c: Comp) -> int:
    r = svc.store.row(
        "SELECT COUNT(*) AS n FROM competition_participants WHERE competition_id = ? AND "
        "eligible = 1 AND place IS NOT NULL",
        (c.id,),
    )
    return int(r["n"]) if r else 0


def rating_change(svc: Competitions, c: Comp, user: str) -> dict[str, Any] | None:
    from soba.competitions import rating
    from soba.competitions.rating import Rating

    r = svc.store.row(
        "SELECT * FROM competition_rating_history WHERE user_id = ? AND competition_id = ?",
        (user, c.id),
    )
    if r is None:
        return None
    a, b = Rating.from_json(json.loads(r["before"])), Rating.from_json(json.loads(r["after"]))
    return {
        "before": round(a.rating, 1),
        "after": round(b.rating, 1),
        "change": round(b.rating - a.rating, 1),
        "rd_before": round(a.rd, 1),
        "rd_after": round(b.rd, 1),
        "outcome": {1.0: "win", 0.5: "draw", 0.0: "loss"}[r["outcome"]],
        "opponent_rating": round(json.loads(r["opponent"])["rating"]),
        "division_before": rating.division(a, r["number"] - 1)["label"],
        "division_after": rating.division(b, r["number"])["label"],
    }


def season_points(svc: Competitions, c: Comp, user: str) -> dict[str, Any] | None:
    if c.season_id is None:
        return None
    mine = svc.seasons.results(c.season_id, user).get(user, [])
    x = next((x for x in mine if x["competition_id"] == c.id), None)
    if x is None:
        return None
    return x | {"season": svc.seasons.get(c.season_id)["name"]}


def build(svc: Competitions, c: Comp, p: Part, curves: bool = True) -> dict[str, Any]:
    x = p.result or {}
    es = repo.entries(svc.store, participant=p.id)
    breaches = repo.breaches(svc.store, p.id)
    rounds = []
    start = end = fees = Decimal(0)
    trades = with_stop = 0
    win: list[Decimal] = []
    loss: list[Decimal] = []
    for e in es:
        perf = svc.broker.performance(p.user_id, e.account_id, None)
        perf.pop("curve", None)
        start += e.state.initial
        end += e.state.equity
        fees += Decimal(perf["commission"])
        trades += perf["trades"]
        with_stop += perf["with_stop"]
        for q in e.evidence.closed:
            (win if Decimal(q["net"]) > 0 else loss).append(Decimal(q["net"]))
        rounds.append(
            {
                "n": e.round + 1,
                "name": c.d.rounds[e.round].name,
                "status": e.status,
                "account_id": e.account_id,
                "market_id": e.room_id,
                "starting_balance": money_text(e.state.initial),
                "final_balance": money_text(e.state.balance),
                "final_equity": money_text(e.state.equity),
                "result": (x.get("rounds") or [None] * len(c.d.rounds))[e.round],
                "performance": perf,
                "equity": repo.equity(svc.store, e.id, 400) if curves else [],
            }
        )
    strengths, weak = _judged(x, with_stop, trades, win, loss)
    n = placed(svc, c)
    return {
        "participant_id": p.id,
        "competition": catalog.detail(c.d, c.status in CLOSED)
        | {"id": c.id, "status": c.status.value, "starts_at": c.starts_at, "ended_at": c.ended_at},
        "summary": {
            "status": p.status.value,
            "outcome": p.outcome,
            "reason": p.reason.get("message", ""),
            "final": p.status is PS.FINALIZED,
            "attempt": p.attempt,
            "attempts": c.d.attempts,
            "place": p.place if c.mode != "solo" else None,
            "of": n if c.mode != "solo" else None,
            "score": x.get("score"),
            "not_placed": x.get("not_placed"),
            "started_at": p.started_at,
            "ended_at": p.ended_at,
        },
        "financial": {
            "starting_balance": money_text(start),
            "final_equity": money_text(end),
            "net_pnl": money_text(end - start),
            "return_pct": x.get("return_pct"),
            "drawdown_pct": x.get("drawdown_pct"),
            "commission": money_text(fees),
            "trades": trades,
            "with_stop": with_stop,
        }
        if es
        else None,
        "score": {
            "version": x.get("version"),
            "components": x.get("components", []),
            "rounds": len(c.d.rounds),
        },
        "rounds": rounds,
        "rating": rating_change(svc, c, p.user_id),
        "season_points": season_points(svc, c, p.user_id),
        "events": [
            {k: b[k] for k in ("round", "rule_type", "kind", "consequence", "sim_t")}
            | {"title": RULES[b["rule_type"]].default_title, "message": b["audit"].get("message")
               or _breach_text(b["audit"])}
            for b in breaches
        ],
        "strengths": strengths,
        "improve": weak[:2],
        "recommendations": _recommend(svc, weak, breaches),
        "review": _review(x, es, breaches),
        "appeal": svc.integrity.appeal_of(p.id),
        "can_appeal": p.outcome in ("disqualified", "eliminated"),
        "note": "One result in a simulated market says little about future results, here or in "
        "real markets.",
    }  # fmt: skip


def _breach_text(a: dict[str, Any]) -> str:
    if "observed" in a and "threshold" in a:
        o, t = (f"${Decimal(a[k]):,.2f}" for k in ("observed", "threshold"))
        return f"{a.get('measure', 'equity').capitalize()} {o} against a threshold of {t}."
    return ""


def _judged(
    x: dict[str, Any], with_stop: int, trades: int, win: list[Decimal], loss: list[Decimal]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    good, bad = [], []
    for k in sorted(
        (k for k in x.get("components", []) if k["score"] is not None),
        key=lambda k: float(k["score"]),
    ):
        s = float(k["score"])
        row = {"id": k["id"], "title": k["title"], "score": round(s, 1),
               "text": k.get("text") or f"The average of all rounds is {s:.1f}."}  # fmt: skip
        if s >= STRONG:
            good.append(row)
        elif s < WEAK and k["id"] != "return":
            bad.append(row)
    bad.sort(key=lambda r: r["score"])
    if trades and with_stop < trades:
        bad.append(
            {"id": "stops", "title": "Protective stops", "score": None,
             "text": f"{trades - with_stop} of {trades} trades had no stop loss when they were "
             "opened."}
        )  # fmt: skip
    if len(win) >= 2 and len(loss) >= 2:
        w, ls = sum(win) / len(win), -sum(loss) / len(loss)
        if ls > w:
            bad.append(
                {"id": "ratio", "title": "Size of wins and losses", "score": None,
                 "text": f"The average loss (${ls:,.2f}) was larger than the average win "
                 f"(${w:,.2f})."}
            )  # fmt: skip
    return good, bad


def _recommend(
    svc: Competitions, weak: list[dict[str, Any]], breaches: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []

    def add(kind: str, target: str, why: str) -> None:
        if (kind != "challenge" or target in svc.challenges) and not any(
            o["target"] == target for o in out
        ):
            name = svc.challenges[target].name if kind == "challenge" else target
            out.append({"kind": kind, "target": target, "name": name, "why": why})

    for b in breaches:
        info = RULES[b["rule_type"]]
        for lesson in info.lessons[:1]:
            add("lesson", lesson, f"{info.default_title} was broken in this competition.")
    for w in weak:
        if w["id"] == "stops":
            add("lesson", "stop-loss-take-profit", w["text"])
        elif w["id"] == "ratio":
            add("lesson", "reward-to-risk", w["text"])
        elif w["id"] in PRACTICE:
            lessons, challenges = PRACTICE[w["id"]]
            why = f"{w['title']} scored {w['score']} of 100."
            add("lesson", lessons[0], why)
            add("challenge", challenges[0], why)
    return out[:5]


def _review(x: dict[str, Any], es: list[Any], breaches: list[dict[str, Any]]) -> list[str]:
    out = []
    if any(e.evidence.closed for e in es):
        worst = min((q for e in es for q in e.evidence.closed), key=lambda q: Decimal(q["net"]))
        if Decimal(worst["net"]) < 0:
            out.append(
                f"Open your largest loss ({worst['symbol']}, "
                f"-${abs(Decimal(worst['net'])):,.2f}) in the journal and write down whether it "
                "followed your plan."
            )
        out.append("Look at the equity curve and mark where the largest fall began.")
    if breaches:
        out.append("Read the recorded rule events and note what you would check before the order.")
    return out


# --------------------------------------------------------------------------------- comparison
def compare(
    a: dict[str, Any], b: dict[str, Any], weights: list[dict[str, Any]], final: bool
) -> dict[str, Any]:
    """Why ``a`` is ahead of ``b`` (standings rows), from the published numbers of both only."""

    def num(r: dict[str, Any], k: str) -> Decimal | None:
        v = r.get(k)
        return None if v is None else Decimal(str(v))

    parts = []
    ca = {x["id"]: x for x in a["components"]}
    cb = {x["id"]: x for x in b["components"]}
    for w in weights:
        x, y = (
            None if c.get(w["id"]) is None or c[w["id"]]["score"] is None
            else Decimal(c[w["id"]]["score"]) for c in (ca, cb)
        )  # fmt: skip
        parts.append(
            {
                "id": w["id"],
                "title": w["title"],
                "weight": w["weight"],
                "a": None if x is None else round(float(x), 1),
                "b": None if y is None else round(float(y), 1),
                "effect": None if x is None or y is None else round(float((x - y) * w["weight"])
                                                                    / 100, 1),
            }
        )  # fmt: skip
    text: list[str] = []
    na, nb = a["name"], b["name"]
    if a["place"] is None or b["place"] is None:
        for r in (a, b):
            if r["place"] is None:
                text.append(f"{r['name']} has no place. {r['note'] or ''}".strip())
    else:
        by = ranking.decided_by(a, b)
        sa, sb = num(a, "score"), num(b, "score")
        assert sa is not None and sb is not None
        if by is None:
            text.append(f"{na} and {nb} are equal in score, drawdown, compliance and return, so "
                        "they share the place.")  # fmt: skip
        elif by == "score":
            text.append(f"{na} is ahead because of the higher score, {sa:.2f} against {sb:.2f}.")
            lead = max((p for p in parts if p["effect"]), key=lambda p: p["effect"] or 0,
                       default=None)  # fmt: skip
            if lead and lead["effect"] > 0:
                text.append(f"The largest part of that lead is {SHORT[lead['id']]}: {lead['a']} "
                            f"against {lead['b']}, worth about {lead['effect']} "
                            "points.")  # fmt: skip
        else:
            why = {
                "drawdown_pct": "the smaller maximum drawdown",
                "compliance": "the higher rule compliance",
                "return_pct": "the higher net return",
            }[by]
            text.append(f"Both have the same score. {na} is ahead by the published tie-break: "
                        f"{why}.")  # fmt: skip
        ra, rb = num(a, "return_pct"), num(b, "return_pct")
        if ra is not None and rb is not None and rb > ra and by == "score":
            text.append(
                f"{nb} made the higher return ({rb:.2f}% against {ra:.2f}%), but the score also "
                "counts how much was risked and how the rules were kept."
            )
    if not final:
        text.append("The competition isn't final yet, so this can still change.")
    keep = ("name", "handle", "avatar", "place", "score", "return_pct", "drawdown_pct")
    return {
        "a": {k: a[k] for k in keep},
        "b": {k: b[k] for k in keep},
        "components": parts,
        "text": text,
        "final": final,
    }
