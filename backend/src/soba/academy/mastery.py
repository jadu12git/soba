"""Documented, deterministic learning rules: mastery, XP, levels, streaks and review scheduling.

Everything here is a pure function of learning records, so each rule can be tested by hand and
explained to the learner (``docs/academy/METHOD.md`` describes the same rules in words).
Nothing here ever reads a trade, a balance, a P&L or time spent in the app.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

# ---------------------------------------------------------------------------------- mastery
MIN_ITEMS = 3  # fewer distinct assessed items than this = insufficient evidence
RECENT = 3  # an item's score is the mean of its last RECENT attempts
KIND_WEIGHT = {"question": 1.0, "exercise": 1.5, "lab_task": 1.5}
BANDS = ((85.0, "strong"), (70.0, "proficient"), (40.0, "developing"), (0.0, "beginning"))


@dataclass(frozen=True)
class Evidence:
    skill: str
    item: str
    item_kind: str
    difficulty: int
    weight: float
    score: float  # 0..1
    created_at: int
    variant: int | None = None


def item_weight(e: Evidence) -> float:
    return e.weight * (1 + 0.5 * (e.difficulty - 1)) * KIND_WEIGHT.get(e.item_kind, 1.0)


def mastery(evidence: list[Evidence]) -> dict[str, Any]:
    """Curriculum mastery for ONE skill from its evidence rows (oldest first).

    Per item: the mean score of its last three attempts (so improvement counts and one lucky
    answer doesn't). Items are weighted by their content weight, difficulty (+50% per level) and
    kind (practical exercises and lab tasks x1.5). Estimate = weighted mean x 100. With fewer
    than three distinct items the estimate is reported as insufficient evidence.
    """
    by_item: dict[str, list[Evidence]] = defaultdict(list)
    for e in evidence:
        by_item[e.item].append(e)
    rows = []
    num = den = 0.0
    for item, es in by_item.items():
        recent = es[-RECENT:]
        s = sum(x.score for x in recent) / len(recent)
        w = item_weight(es[-1])
        num += w * s
        den += w
        rows.append(
            {
                "item": item,
                "kind": es[-1].item_kind,
                "attempts": len(es),
                "score": round(s * 100, 1),
                "weight": round(w, 2),
                "difficulty": es[-1].difficulty,
                "last_at": es[-1].created_at,
                "scenarios_passed": len(
                    {x.variant for x in es if x.variant is not None and x.score >= 1}
                ),
            }
        )
    value = None if den == 0 else round(num / den * 100, 1)
    enough = len(by_item) >= MIN_ITEMS
    band = (
        "insufficient" if not enough or value is None else next(b for t, b in BANDS if value >= t)
    )
    rows.sort(key=lambda r: -int(str(r["last_at"])))
    return {
        "estimate": value if enough else None,
        "provisional": value,
        "items": len(by_item),
        "attempts": len(evidence),
        "band": band,
        "evidence": rows,
        "last_at": max((e.created_at for e in evidence), default=None),
    }


# --------------------------------------------------------------------------------------- XP
# One reward per key: the database key (user, key) makes duplicates impossible.
XP_RULES: dict[str, tuple[int, str]] = {
    "lesson": (50, "Completed a lesson (once per lesson)"),
    "item": (10, "First correct answer to a question or exercise, x difficulty (once per item)"),
    "variant": (5, "Passed an exercise in a NEW scenario (up to 3 scenarios per exercise)"),
    "reflection": (15, "Completed a reflection (once per reflection)"),
    "assessment": (100, "Passed a module check (once per module)"),
    "diagnostic": (20, "Completed the diagnostic (once)"),
    "lab": (75, "Completed a SOBA Lab (once per lab)"),
    "review": (
        5,
        "Correct answer to a question that was due for review (once per item per day, up to 10 a "
        "day)",
    ),
    "challenge": (
        0,
        "Passed an official challenge (once per challenge; the amount is on its card)",
    ),
    "challenge_skill": (
        10,
        "Showed a skill in an official challenge: a criterion scored 80 or more with enough "
        "evidence, whether or not the challenge was passed (once per criterion and challenge)",
    ),
    "challenge_review": (20, "Reviewed an official challenge you finished (once per challenge)"),
    "challenge_improvement": (
        25,
        "Raised your educational score by 10 points or more in a later attempt with the same rules "
        "(once per challenge)",
    ),
    "competition": (
        0,
        "Finished an official competition or assessment with a valid result, whatever the place "
        "(once per kind of competition; the amount is on its card)",
    ),
    "competition_risk": (
        10,
        "Scored 80 or more in drawdown control and 95 or more in rule compliance in an official "
        "competition (once per kind of competition)",
    ),
}
MAX_VARIANT_REWARDS = 3
MAX_REVIEW_REWARDS_PER_DAY = 10


def xp_for_item(difficulty: int) -> int:
    return XP_RULES["item"][0] * max(1, min(3, difficulty))


def level_for(
    levels: list[dict[str, Any]], xp: int, lessons: int, assessments: int
) -> dict[str, Any]:
    """Highest level whose XP, lesson and module-check requirements are all met."""
    reached = levels[0]
    for lv in levels:
        if (
            xp >= lv["min_xp"]
            and lessons >= lv.get("min_lessons", 0)
            and assessments >= lv.get("min_assessments", 0)
        ):
            reached = lv
    i = levels.index(reached)
    nxt = levels[i + 1] if i + 1 < len(levels) else None
    return {
        "current": reached,
        "next": nxt,
        "missing": None
        if nxt is None
        else {
            "xp": max(0, nxt["min_xp"] - xp),
            "lessons": max(0, nxt.get("min_lessons", 0) - lessons),
            "assessments": max(0, nxt.get("min_assessments", 0) - assessments),
        },
    }


# ---------------------------------------------------------------------------------- streaks
def streak(days: list[str], today: str) -> dict[str, Any]:
    """Learning days are local calendar dates with a meaningful learning activity. The current
    streak counts consecutive days ending today, or yesterday if today has no activity yet (so it
    doesn't look broken in the morning). A break simply restarts the count; it never affects
    mastery or XP."""
    have = {date.fromisoformat(d) for d in days}
    t = date.fromisoformat(today)
    cur = 0
    d = t if t in have else t - timedelta(days=1)
    while d in have:
        cur += 1
        d -= timedelta(days=1)
    longest = run = 0
    prev: date | None = None
    for d in sorted(have):
        run = run + 1 if prev is not None and d - prev == timedelta(days=1) else 1
        longest = max(longest, run)
        prev = d
    return {"current": cur, "longest": longest, "days": len(have), "today": t in have}


# ----------------------------------------------------------------------------- spaced review
# Leitner boxes: a correct answer moves an item up one box, a wrong one back to box 1.
INTERVAL_DAYS = (1, 2, 4, 8, 16)
DAY_MS = 86_400_000


def schedule(box: int | None, correct: bool, now: int) -> tuple[int, int]:
    """(new box, due time) after an answer. New items start in box 1 when missed, box 2 when
    answered correctly."""
    if box is None:
        nb = 2 if correct else 1
    else:
        nb = min(len(INTERVAL_DAYS), box + 1) if correct else 1
    return nb, now + INTERVAL_DAYS[nb - 1] * DAY_MS
