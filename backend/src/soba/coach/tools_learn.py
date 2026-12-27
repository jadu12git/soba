"""Learning tools: the Academy, the glossary, metric definitions, calculators and your progress."""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import Field

from soba.academy import calculators
from soba.coach.tools import Ctx, In, Out, ref, tool

WORDS = re.compile(r"[a-z0-9]+")
COMMON = (
    "a an and are be by can do does for from how i in is it me my of on or should the this to "
    "was what when why with you your"
)
STOP = frozenset(COMMON.split())


def _words(s: str) -> list[str]:
    # "stops" finds "stop": enough for a few dozen short texts, so no vector database is needed.
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in WORDS.findall(s.lower())]


def score(query: str, title: str, body: str) -> int:
    q = {w for w in _words(query) if w not in STOP}
    t, b = set(_words(title)), set(_words(body))
    return sum(3 * (w in t) + (w in b) for w in q)


def search(ctx: Ctx, query: str) -> dict[str, list[tuple[int, Any]]]:
    """Lessons (published and planned), glossary entries and metrics, best first."""
    cat = ctx.svc.academy.cat
    lessons = []
    for x in cat.lessons.values():
        body = " ".join([x.description, *x.objectives, *x.skills])
        lessons.append((score(query, x.title, body), x))
    planned = [
        (score(query, p.title, ""), p.title) for m in cat.curriculum.modules for p in m.planned
    ]
    terms = [
        (score(query, g.term, f"{g.short} {g.detail}"), g) for g in cat.glossary.values()
    ]  # fmt: skip
    metrics = [
        (score(query, d["label"], d["what"]), (k, d))
        for k, d in ctx.svc.analytics.definitions()["metrics"].items()
    ]

    def best(xs: list[tuple[int, Any]], least: int, n: int) -> list[tuple[int, Any]]:
        return sorted((x for x in xs if x[0] >= least), key=lambda x: -x[0])[:n]

    return {
        "lessons": best(lessons, 1, 5),
        "planned": best(planned, 3, 3),
        "terms": best(terms, 1, 5),
        "metrics": best(metrics, 3, 4),
    }


class Query(In):
    query: Annotated[str, Field(min_length=2, max_length=200)]


@tool("general", "Searching the Trading Academy", Query)
def search_academy_content(ctx: Ctx, a: Query) -> Out:
    """Search the lessons of SOBA's Trading Academy, its glossary and the definitions of SOBA's
    metrics. Use it before you recommend a lesson: only lessons returned here exist. When
    ``planned`` matches but ``lessons`` doesn't, say that the lesson isn't written yet."""
    r = search(ctx, a.query)
    refs = [ref("lesson", x.id, f"Lesson: {x.title}") for _, x in r["lessons"]]
    return Out(
        {
            "lessons": [
                {"id": x.id, "title": x.title, "about": x.description, "minutes": x.minutes,
                 "difficulty": x.difficulty}
                for _, x in r["lessons"]
            ],
            "planned_not_written_yet": [t for _, t in r["planned"]],
            "glossary": [_term(g) for _, g in r["terms"]],
            "metrics": [{"id": k, **d} for _, (k, d) in r["metrics"]],
            "available": any(r.values()),
        },
        refs,
    )  # fmt: skip


def _term(g: Any) -> dict[str, Any]:
    d = {"term": g.term, "short": g.short, "detail": g.detail, "formula": g.formula,
         "example": g.example, "limitations": g.limitations}  # fmt: skip
    return {k: v for k, v in d.items() if v}


@tool("rules", "Looking up the definition", Query)
def look_up_term(ctx: Ctx, a: Query) -> Out:
    """The definition of a trading term or a SOBA metric, exactly as SOBA uses it."""
    r = search(ctx, a.query)
    return Out(
        {
            "glossary": [_term(g) for _, g in r["terms"][:3]],
            "metrics": [{"id": k, **d} for _, (k, d) in r["metrics"][:3]],
            "available": bool(r["terms"] or r["metrics"]),
        }
    )


class LessonIn(In):
    lesson_id: Annotated[str, Field(max_length=80)]


@tool("general", "Reading the lesson", LessonIn)
def get_lesson(ctx: Ctx, a: LessonIn) -> Out:
    """The text of one published Academy lesson, to explain it or answer questions about it.
    Answers to its graded questions are not included, and you must not give them away."""
    cat = ctx.svc.academy.cat
    if not cat.published(a.lesson_id):
        return Out({"available": False, "reason": "There is no published lesson with this id."})
    v = cat.lesson_view(a.lesson_id)
    keep = ("title", "text", "md", "term", "expr", "where", "example", "myth", "reality",
            "caption", "describe", "points")  # fmt: skip
    sections = [
        {
            "title": s["title"],
            "content": [
                {k: b[k] for k in keep if b.get(k)}
                for b in s["blocks"]
                if b["type"] not in ("question", "exercise", "reflection")
            ],
        }
        for s in v["sections"]
    ]
    return Out(
        {"title": v["title"], "objectives": v["objectives"], "sections": sections},
        [ref("lesson", a.lesson_id, f"Lesson: {v['title']}")],
    )


class CalcIn(In):
    calculator: Literal[
        "position_size", "planned_risk", "reward_risk", "r_multiple", "margin",
        "drawdown_recovery", "expectancy", "breakeven_winrate", "transaction_cost",
        "losing_streak", "compounding",
    ]  # fmt: skip
    inputs: dict[str, str | float | int]


@tool("general", "Calculating with SOBA's calculator", CalcIn)
def calculate(ctx: Ctx, a: CalcIn) -> Out:
    """SOBA's calculators. Use them for every calculation; never calculate yourself. ``inputs``:
    position_size {equity, risk_pct, entry, stop, symbol, side}; planned_risk {quantity, entry,
    stop, symbol, side, equity?}; reward_risk {entry, stop, target, side}; r_multiple {result,
    planned_risk}; margin {quantity, price, leverage, symbol}; drawdown_recovery {drawdown_pct};
    expectancy {win_rate_pct, avg_win, avg_loss}; breakeven_winrate {reward_risk}; transaction_cost
    {quantity, price, spread?, symbol}; losing_streak {losses, risk_pct}; compounding {start,
    return_pct, periods}. side is buy or sell and describes the example, not advice."""
    return Out(calculators.run(a.calculator, dict(a.inputs)))


class Nothing(In):
    pass


@tool("general", "Reading your Academy progress", Nothing, ("learning",))
def get_academy_progress(ctx: Ctx, a: Nothing) -> Out:
    """The user's Academy progress: finished lessons, skill estimates from graded answers, the next
    lesson and SOBA's rule-based recommendations."""
    ctx.need("learning")
    ac = ctx.svc.academy
    m, rec = ac.mastery(ctx.user), ac.recommendations(ctx.user)
    done = sorted(ac.lessons_completed(ctx.user))
    nxt = rec["next_lesson"]
    refs = [ref("lesson", nxt["id"], f"Lesson: {nxt['title']}")] if nxt else []
    refs += [
        ref("lesson", r["target"]["id"], f"Lesson: {r['target']['title']}")
        for r in rec["items"]
        if r.get("target_kind") == "lesson" and r.get("target")
    ]
    return Out(
        {
            "completed_lessons": done,
            "skills": [
                {k: s[k] for k in ("id", "title", "estimate", "band", "items")} for s in m["skills"]
            ],
            "method": m["method"],
            "next_lesson": nxt,
            "recommendations": rec["items"],
        },
        refs,
    )


@tool("general", "Reading your objectives", Nothing)
def get_learning_objectives(ctx: Ctx, a: Nothing) -> Out:
    """The user's active improvement plans with their measured progress, and what they chose as
    learning goals."""
    plans = ctx.svc.plans.active(ctx.user, records=ctx.allowed("trades"))
    onb = ctx.svc.privacy.prefs(ctx.user)["onboarding"] or {}
    return Out(
        {"plans": plans, "stated_goals": onb.get("objectives", []),
         "difficult_topics": onb.get("difficult", []), "available": bool(plans or onb)},
        [ref("plan", p["id"], f"Plan: {p['objective']}") for p in plans],
    )  # fmt: skip
