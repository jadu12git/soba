"""The evaluation engine: one explainable method per kind of task.

    exact       definitions, numbers (with tolerance and units), order types, candle parts
    range       price zones and levels: any reasonable range is accepted, never one pixel
    geometry    trendlines in logical (candle, price) coordinates, never screen pixels
    event       brokerage tasks: the lab broker's own authoritative events (see labs.py)
    rule        discipline and risk tasks: explicitly stated rules
    reflection  free text: never right or wrong; checked for completeness against a rubric

Every result lists the criteria it checked, which ones were met and why, plus what to review
next. Results never depend on whether a simulated trade made money.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from soba.academy import drills
from soba.academy.scenarios import Bar, Scenario, atr
from soba.academy.schema import (
    Exercise,
    MatchingQuestion,
    MultiQuestion,
    NumericQuestion,
    OrderingQuestion,
    QuestionBase,
    SingleQuestion,
    TrueFalseQuestion,
)


class SubmissionError(ValueError):
    """The submission is malformed (not a wrong answer: nothing is recorded)."""


@dataclass
class Criterion:
    id: str
    label: str
    met: bool | None  # None = not assessed (e.g. a reflection rubric point)
    detail: str = ""

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "label": self.label, "met": self.met, "detail": self.detail}


@dataclass
class Result:
    method: str
    score: float  # 0..1
    passed: bool
    submitted: str  # what the learner submitted, in words
    feedback: str
    criteria: list[Criterion] = field(default_factory=list)
    expected: str = ""  # shown when the item's rules allow it
    explanation: str = ""
    review: str = ""  # glossary concept to review

    def to_json(self, reveal: bool) -> dict[str, Any]:
        return {
            "method": self.method,
            "score": round(self.score, 4),
            "passed": self.passed,
            "verdict": "correct"
            if self.passed
            else ("partly correct" if self.score > 0 else "not yet"),
            "submitted": self.submitted,
            "feedback": self.feedback,
            "criteria": [c.to_json() for c in self.criteria],
            "expected": self.expected if reveal else None,
            "explanation": self.explanation if reveal else None,
            "review": self.review,
        }


NUM_CLEAN = re.compile(r"[\s,$%€£]|usd|USD")


def number(v: Any, what: str = "answer") -> Decimal:
    if isinstance(v, bool) or v is None:
        raise SubmissionError(f"{what} must be a number")
    s = NUM_CLEAN.sub("", str(v))[:40]
    try:
        d = Decimal(s)
    except InvalidOperation:
        raise SubmissionError(f"{what} must be a number") from None
    if not d.is_finite():
        raise SubmissionError(f"{what} must be a finite number")
    return d


def _ok_text(ok: bool) -> str:
    return "Correct." if ok else "Not quite."


# ------------------------------------------------------------------------------- questions
def question(q: QuestionBase, sub: Any) -> Result:
    if isinstance(sub, dict) and set(sub) == {"answer"}:
        sub = sub["answer"]
    if isinstance(q, SingleQuestion):
        ids = {c.id: c for c in q.choices}
        if not isinstance(sub, str) or sub not in ids:
            raise SubmissionError("choose one of the options")
        ok = sub == q.answer
        fb = ids[sub].feedback or _ok_text(ok)
        return Result(
            "exact",
            float(ok),
            ok,
            f"You chose: {ids[sub].text}",
            fb,
            [Criterion("choice", "Chose the best answer", ok)],
            expected=ids[q.answer].text,
            explanation=q.explanation,
            review=q.concept,
        )
    if isinstance(q, MultiQuestion):
        ids = {c.id: c for c in q.choices}
        if (
            not isinstance(sub, list)
            or not sub
            or not all(isinstance(x, str) and x in ids for x in sub)
        ):
            raise SubmissionError("choose at least one option")
        picked, want = set(sub), set(q.answer)
        right, wrong = len(picked & want), len(picked - want)
        score = max(0.0, (right - wrong) / len(want))
        ok = picked == want
        crit = [
            Criterion(
                c.id,
                c.text,
                (c.id in picked) == (c.id in want),
                ("should be selected" if c.id in want else "should not be selected"),
            )
            for c in q.choices
        ]
        missed = len(want - picked)
        fb = (
            _ok_text(ok)
            if ok
            else (
                f"{right} of {len(want)} correct options selected"
                + (
                    f", {wrong} incorrect option{'s' if wrong != 1 else ''} selected"
                    if wrong
                    else ""
                )
                + (f", {missed} missed" if missed else "")
                + "."
            )
        )
        return Result(
            "exact",
            score,
            ok,
            "You chose: " + "; ".join(ids[x].text for x in sub),
            fb,
            crit,
            expected="; ".join(ids[x].text for x in q.answer),
            explanation=q.explanation,
            review=q.concept,
        )
    if isinstance(q, TrueFalseQuestion):
        if not isinstance(sub, bool):
            raise SubmissionError("answer true or false")
        ok = sub == q.answer
        fb = (q.feedback_true if sub else q.feedback_false) or _ok_text(ok)
        return Result(
            "exact",
            float(ok),
            ok,
            f"You answered: {'true' if sub else 'false'}",
            fb,
            [Criterion("tf", "Identified whether the statement is true", ok)],
            expected="true" if q.answer else "false",
            explanation=q.explanation,
            review=q.concept,
        )
    if isinstance(q, NumericQuestion):
        x = number(sub)
        ans = Decimal(q.answer)
        tol = max(Decimal(q.tolerance), abs(ans) * Decimal(q.tolerance_pct) / 100)
        ok = abs(x - ans) <= tol
        fb = _ok_text(ok)
        if not ok:
            for m in q.mistakes:
                if abs(x - Decimal(m.value)) <= max(tol, Decimal("0.000001")):
                    fb = m.feedback
                    break
            else:
                fb = (
                    "Not quite: that's "
                    + ("higher" if x > ans else "lower")
                    + " than the expected value."
                )
        unit = f" {q.unit}" if q.unit else ""
        crit = [Criterion("value", f"Within {tol.normalize():f}{unit} of the expected value", ok)]
        return Result(
            "exact",
            float(ok),
            ok,
            f"You entered: {x.normalize():f}{unit}",
            fb,
            crit,
            expected=f"{ans.normalize():f}{unit}",
            explanation=q.explanation,
            review=q.concept,
        )
    if isinstance(q, OrderingQuestion):
        ids = {c.id: c for c in q.items}
        if not isinstance(sub, list) or sorted(sub) != sorted(ids):
            raise SubmissionError("put every item in order")
        correct = sum(a == b for a, b in zip(sub, q.answer, strict=True))
        ok = correct == len(q.answer)
        crit = [
            Criterion(c, f"Position {i + 1}: {ids[c].text}", sub[i] == c)
            for i, c in enumerate(q.answer)
        ]
        return Result(
            "exact",
            correct / len(q.answer),
            ok,
            "Your order: " + " > ".join(ids[x].text for x in sub),
            _ok_text(ok)
            if ok
            else f"{correct} of {len(q.answer)} items are in the right position.",
            crit,
            expected=" > ".join(ids[x].text for x in q.answer),
            explanation=q.explanation,
            review=q.concept,
        )
    if isinstance(q, MatchingQuestion):
        left = {c.id: c for c in q.left}
        rights = {c.id: c for c in q.right}
        if (
            not isinstance(sub, dict)
            or set(sub) != set(left)
            or not all(v in rights for v in sub.values())
        ):
            raise SubmissionError("match every item")
        crit = [
            Criterion(
                k, left[k].text, sub[k] == q.answer[k], f"matches: {rights[q.answer[k]].text}"
            )
            for k in q.answer
        ]
        correct = sum(bool(c.met) for c in crit)
        ok = correct == len(crit)
        return Result(
            "exact",
            correct / len(crit),
            ok,
            "; ".join(f"{left[k].text} = {rights[v].text}" for k, v in sub.items()),
            _ok_text(ok) if ok else f"{correct} of {len(crit)} matches are right.",
            crit,
            expected="; ".join(f"{left[k].text} = {rights[v].text}" for k, v in q.answer.items()),
            explanation=q.explanation,
            review=q.concept,
        )
    raise SubmissionError("unsupported question")


# ------------------------------------------------------------------------------- exercises
def _bar_index(sc: Scenario, t: Any) -> int:
    try:
        sec = int(t)
    except (TypeError, ValueError):
        raise SubmissionError("each point needs a candle time") from None
    for i, b in enumerate(sc.bars):
        if b.t // 1000 == sec:
            return i
    # a time between candles snaps to the nearest one; outside the chart is an error
    if not sc.bars or sec < sc.bars[0].t // 1000 or sec > sc.bars[-1].t // 1000:
        raise SubmissionError("that point is outside the visible chart")
    return min(range(len(sc.bars)), key=lambda i: abs(sc.bars[i].t // 1000 - sec))


def _price_ticks(sc: Scenario, v: Any, what: str = "price") -> float:
    return float(number(v, what) / sc.fmt.tick_size)


def exercise(ex: Exercise, sc: Scenario, sub: Any) -> Result:
    if not isinstance(sub, dict):
        raise SubmissionError("submission must be an object")
    fn = EXERCISES.get(ex.kind)
    if fn is None:
        raise SubmissionError("unsupported exercise")
    r = fn(ex, sc, sub)
    r.review = r.review or ex.concept
    r.explanation = (
        (r.explanation + "\n\n" + ex.explanation).strip() if r.explanation else ex.explanation
    )
    return r


def ex_candle_ohlc(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    key = sc.key
    crit = []
    for part in ("open", "high", "low", "close"):
        v = sub.get(part)
        if v not in ("A", "B", "C", "D"):
            raise SubmissionError(f"choose a marker for the {part}")
        crit.append(Criterion(part, f"{part.title()} is marker {key[part]}", v == key[part]))
    d = sub.get("direction")
    if d not in ("bullish", "bearish"):
        raise SubmissionError("choose the candle's direction")
    crit.append(
        Criterion(
            "direction",
            f"The candle is {key['direction']}",
            d == key["direction"],
            "close above open = bullish; close below open = bearish",
        )
    )
    n = sum(bool(c.met) for c in crit)
    ok = n == len(crit)
    m = {x["label"]: x["price"] for x in sc.info["markers"]}
    expl = (
        f"High = the highest marker ({key['high']}: {m[key['high']]}), low = the lowest "
        f"({key['low']}: {m[key['low']]}). The open and close are the two body edges: this "
        f"candle is {key['direction']}, so its close ({key['close']}: {m[key['close']]}) is "
        f"{'above' if key['direction'] == 'bullish' else 'below'} its open ({key['open']}: "
        f"{m[key['open']]})."
    )
    return Result(
        "exact",
        n / len(crit),
        ok,
        f"Open {sub['open']}, high {sub['high']}, low {sub['low']}, close {sub['close']}, {d}",
        "All five parts identified." if ok else f"{n} of {len(crit)} parts identified correctly.",
        crit,
        expected=", ".join(f"{p} {key[p]}" for p in ("open", "high", "low", "close"))
        + f", {key['direction']}",
        explanation=expl,
    )


def _swing_text(sc: Scenario, idx: list[int], side: str) -> str:
    return ", ".join(sc.price(sc.bars[i].h if side == "high" else sc.bars[i].l) for i in idx)


def ex_trend(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    v = sub.get("trend")
    if v not in ("up", "down", "range"):
        raise SubmissionError("choose up, down or range")
    k = sc.key
    ok = v == k["trend"]
    names = {"up": "an uptrend", "down": "a downtrend", "range": "no clear trend (range)"}
    expl = (
        f"Last three confirmed swing highs: {_swing_text(sc, k['swing_highs'], 'high')}. "
        f"Last three confirmed swing lows: {_swing_text(sc, k['swing_lows'], 'low')}. "
        f"Under this lesson's rule that is {names[k['trend']]}."
    )
    return Result(
        "exact",
        float(ok),
        ok,
        f"You classified it as {names[v]}",
        _ok_text(ok) + ("" if ok else " Compare the swing highs and lows one by one."),
        [Criterion("trend", "Classified the trend with the lesson's swing rule", ok)],
        expected=names[k["trend"]],
        explanation=expl,
    )


def ex_swing_mark(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    pts = sub.get("points")
    if not isinstance(pts, list) or not 1 <= len(pts) <= 20:
        raise SubmissionError("mark between 1 and 20 points")
    side = sc.key["side"]
    valid = set(sc.key["points"])
    tol = 0.35 * atr(sc.bars)
    need = int(sc.info.get("need", 3))
    good, bad, used = 0, 0, set()
    details = []
    for p in pts:
        if not isinstance(p, dict):
            raise SubmissionError("each point needs a time and a price")
        i = _bar_index(sc, p.get("time"))
        price = _price_ticks(sc, p.get("price"))
        near = [j for j in (i - 1, i, i + 1) if j in valid and j not in used]
        hit = next(
            (
                j
                for j in near
                if abs((sc.bars[j].h if side == "high" else sc.bars[j].l) - price) <= tol
            ),
            None,
        )
        if hit is None:
            bad += 1
            details.append(f"{sc.price(price)}: not a confirmed swing {side} under the rule")
        else:
            good += 1
            used.add(hit)
            details.append(
                f"{sc.price(price)}: matches the swing {side} at "
                f"{sc.price(sc.bars[hit].h if side == 'high' else sc.bars[hit].l)}"
            )
    crit = [
        Criterion(
            "found",
            f"Marked at least {need} confirmed swing {side}s",
            good >= need,
            f"{good} found",
        ),
        Criterion(
            "precise", "At most one mark that is not a swing point", bad <= 1, f"{bad} extra"
        ),
    ]
    ok = all(c.met for c in crit)
    return Result(
        "geometry",
        min(1.0, good / need) * (1.0 if bad <= 1 else 0.5),
        ok,
        f"You marked {len(pts)} point(s)",
        ". ".join(details[:8]) + ("." if details else ""),
        crit,
        expected=f"confirmed swing {side}s at {_swing_text(sc, sorted(valid), side)}",
        explanation=f"A point counts if it is within one candle and {sc.price(tol)} of a "
        f"confirmed swing {side}.",
    )


def ex_zone(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    lo = _price_ticks(sc, sub.get("low"), "zone low")
    hi = _price_ticks(sc, sub.get("high"), "zone high")
    if lo > hi:
        lo, hi = hi, lo
    w = sc.key["atr"]
    # A zone must stay narrow relative to the chart as well as to the ATR, or "the whole chart"
    # would pass on a quiet scenario.
    span = max(b.h for b in sc.bars) - min(b.l for b in sc.bars)
    best: tuple[int, dict[str, Any], list[Criterion]] | None = None
    for z in sc.key["zones"]:
        core_lo, core_hi = z["low"], z["high"]
        mid = (lo + hi) / 2
        core = core_hi - core_lo
        limit = max(core + w, min(3 * w + core, 0.4 * span))
        crit = [
            Criterion(
                "overlap",
                "The zone covers the area where price turned back",
                hi >= core_lo and lo <= core_hi,
                f"swing points between {sc.price(core_lo)} and {sc.price(core_hi)}",
            ),
            Criterion(
                "centre",
                "The zone is centred on those turning points",
                core_lo - 0.75 * w <= mid <= core_hi + 0.75 * w,
            ),
            Criterion(
                "width",
                "The zone is a zone, not most of the chart",
                hi - lo <= limit,
                f"width {sc.price(hi - lo)}; up to about {sc.price(limit)} is reasonable",
            ),
        ]
        n = sum(bool(c.met) for c in crit)
        if best is None or n > best[0]:
            best = (n, z, crit)
    assert best is not None
    n, z, crit = best
    ok = n == 3
    kind = sc.info["side"]
    return Result(
        "range",
        n / 3,
        ok,
        f"Your {kind} zone: {sc.price(lo)} to {sc.price(hi)}",
        ("That zone is a reasonable reading." if ok else "Close, but check the criteria below."),
        crit,
        expected=" or ".join(
            f"about {sc.price(x['low'])} to {sc.price(x['high'])}" for x in sc.key["zones"]
        ),
        explanation=f"{len(z['touches'])} confirmed swing "
        f"{'highs' if kind == 'resistance' else 'lows'} turned within one ATR ({sc.price(w)}) "
        "of each other. Any zone around them is accepted.",
    )


def ex_trendline(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    p1, p2 = sub.get("p1"), sub.get("p2")
    if not isinstance(p1, dict) or not isinstance(p2, dict):
        raise SubmissionError("draw a line with two points")
    i1, i2 = _bar_index(sc, p1.get("time")), _bar_index(sc, p2.get("time"))
    y1, y2 = _price_ticks(sc, p1.get("price")), _price_ticks(sc, p2.get("price"))
    if i1 == i2:
        raise SubmissionError("the two points must be on different candles")
    if i1 > i2:
        i1, i2, y1, y2 = i2, i1, y2, y1
    k = sc.key
    up = k["direction"] == "up"
    w = k["atr"]
    slope = (y2 - y1) / (i2 - i1)
    anchors = set(k["anchors"])

    def near_anchor(i: int, y: float) -> bool:
        for j in (i - 2, i - 1, i, i + 1, i + 2):
            if j in anchors:
                ref = sc.bars[j].l if up else sc.bars[j].h
                if abs(ref - y) <= 0.5 * w:
                    return True
        return False

    def line(i: int) -> float:
        return y1 + slope * (i - i1)

    cross = sum(
        1
        for i in range(i1 + 1, i2)
        if (sc.bars[i].c < line(i) - 0.5 * w if up else sc.bars[i].c > line(i) + 0.5 * w)
    )
    crit = [
        Criterion(
            "direction", f"The line slopes {'up' if up else 'down'}", slope > 0 if up else slope < 0
        ),
        Criterion(
            "anchors",
            f"Both points sit on swing {'lows' if up else 'highs'}",
            near_anchor(i1, y1) and near_anchor(i2, y2),
            f"within two candles and {sc.price(0.5 * w)} of a confirmed swing point",
        ),
        Criterion(
            "respected",
            "Price respected the line between the points",
            cross <= 1,
            f"{cross} candle(s) closed clearly {'below' if up else 'above'} it",
        ),
    ]
    n = sum(bool(c.met) for c in crit)
    return Result(
        "geometry",
        n / 3,
        n == 3,
        f"Line from {sc.price(y1)} to {sc.price(y2)} over {i2 - i1} candles",
        "A valid trendline under the lesson's rules." if n == 3 else "Check the criteria below.",
        crit,
        expected="a rising line through two of the swing lows at "
        f"{_swing_text(sc, sorted(anchors)[-4:], 'low')}"
        if up
        else "a falling line through two of the swing highs at "
        f"{_swing_text(sc, sorted(anchors)[-4:], 'high')}",
        explanation="Lines are checked in candle and price coordinates, so zoom and screen size "
        "never matter.",
    )


def ex_breakout(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    v = sub.get("answer")
    if v not in ("yes", "no"):
        raise SubmissionError("answer yes or no")
    k = sc.key
    ok = v == k["breakout"]
    need = k["zone"]["high"] + 0.25 * k["atr"]
    expl = (
        f"The zone's top is {sc.price(k['zone']['high'])}; a confirmed breakout needs a close at "
        f"or above {sc.price(need)}. The last candle closed at {sc.price(k['close'])}, so "
        + (
            "it is a confirmed breakout under this rule."
            if k["breakout"] == "yes"
            else "it is not (yet) a confirmed breakout under this rule."
        )
        + " What happened next is shown below, but it does not change this answer: you could only "
        "use the candles that existed."
    )
    return Result(
        "rule",
        float(ok),
        ok,
        f"You answered: {v}",
        _ok_text(ok),
        [Criterion("rule", "Applied the stated breakout rule to the last close", ok)],
        expected=k["breakout"],
        explanation=expl,
    )


def ex_position_size(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    k, info = sc.key, sc.info
    no_trade = bool(sub.get("no_trade"))
    qty = Decimal(0) if no_trade else number(sub.get("quantity"), "quantity")
    if qty < 0:
        raise SubmissionError("quantity can't be negative")
    facts = drills.check_position_size(k, info, qty)
    answer = Decimal(k["quantity"])
    unit = info["quantity_unit"]
    if k["no_trade"]:
        ok = no_trade or qty == 0
        crit = [
            Criterion(
                "within",
                "Planned loss stays within the risk limit",
                bool(facts["within"]) or qty == 0,
                f"loss at the stop would be {facts['loss']} USD (limit {k['budget']} USD)",
            ),
            Criterion(
                "no_trade",
                "Recognised that even the minimum size risks too much",
                ok,
                f"minimum {info['min_quantity']} {unit} risks "
                f"{Decimal(k['risk_per_unit']) * Decimal(info['min_quantity']):.2f} USD",
            ),
        ]
        expected = "Don't place this trade (0)"
    else:
        ok = qty == answer and not no_trade
        crit = [
            Criterion(
                "within",
                "Planned loss stays within the risk limit",
                bool(facts["within"]),
                f"loss at the stop: {facts['loss']} USD of {k['budget']} USD allowed",
            ),
            Criterion(
                "grid",
                "Uses the instrument's quantity step and minimum",
                bool(facts["on_grid"]) and not no_trade,
                f"step {info['quantity_step']}, minimum {info['min_quantity']}",
            ),
            Criterion(
                "largest",
                "Largest quantity within the limit",
                qty == answer,
                "smaller is safe but not what was asked"
                if facts["within"] and qty < answer
                else "",
            ),
        ]
        expected = f"{answer.normalize():f} {unit}"
    n = sum(bool(c.met) for c in crit)
    costs = " + spread + commission on entry and exit" if k["costs"] else ""
    expl = (
        f"Risk budget = {info['equity']} x {info['risk_pct']}% = {k['budget']} USD. "
        f"Loss per {unit} at the stop = |entry - stop| x multiplier{costs} = {k['risk_per_unit']} "
        "USD. "
        f"{k['budget']} / {k['risk_per_unit']} = {k['raw']}, rounded DOWN to the step "
        + (
            f"gives {answer.normalize():f}."
            if not k["no_trade"]
            else "is below the minimum quantity, so no trade fits the rule."
        )
    )
    return Result(
        "rule",
        n / len(crit),
        ok,
        "You chose not to trade" if no_trade else f"You entered {qty.normalize():f} {unit}",
        _ok_text(ok) if ok else "Check the criteria below.",
        crit,
        expected=expected,
        explanation=expl,
    )


def ex_reward_risk(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    x = number(sub.get("answer"), "ratio")
    want = Decimal(sc.key["rr"])
    ok = abs(x - want) <= Decimal("0.05")
    return Result(
        "exact",
        float(ok),
        ok,
        f"You entered {x.normalize():f}",
        _ok_text(ok)
        + (
            ""
            if ok or abs(x - 1 / want) > Decimal("0.05")
            else " It looks like risk / reward instead of reward / risk."
        ),
        [Criterion("value", "Reward / risk within 0.05", ok)],
        expected=f"{want.normalize():f} : 1",
        explanation=f"Reward = |target - entry| = {sc.key['reward']}; risk = |entry - stop| = "
        f"{sc.key['risk']}; {sc.key['reward']} / {sc.key['risk']} = {want}.",
    )


NAMES = {
    "win_rate": ("win rate", "%"),
    "expectancy": ("expectancy per trade", "USD"),
    "profit_factor": ("profit factor", ""),
    "payoff": ("payoff ratio", ""),
    "max_drawdown": ("maximum drawdown", "USD"),
}


def ex_trade_stats(ex: Exercise, sc: Scenario, sub: dict[str, Any]) -> Result:
    k = sc.key
    x = number(sub.get("answer"), "answer")
    want = Decimal(k["value"])
    tol = {
        "win_rate": Decimal("0.6"),
        "profit_factor": Decimal("0.02"),
        "payoff": Decimal("0.02"),
    }.get(k["metric"], max(Decimal("0.5"), abs(want) * Decimal("0.005")))
    ok = abs(x - want) <= tol
    name, unit = NAMES[k["metric"]]
    working = {
        "win_rate": f"{k['wins']} winning trades / {k['n']} trades x 100",
        "expectancy": f"net {k['net']} / {k['n']} trades",
        "profit_factor": f"gross profit {k['gross_profit']} / gross loss {k['gross_loss']}",
        "payoff": "average win / average loss",
        "max_drawdown": "largest fall from a running peak of the equity curve (start 10,000)",
    }[k["metric"]]
    a = k["all"]
    note = ""
    if (
        a["win_rate"]
        and a["expectancy"]
        and Decimal(a["win_rate"]) >= 60
        and Decimal(a["expectancy"]) < 0
    ):
        note = (
            f" Notice: a {a['win_rate']}% win rate and still a negative expectancy "
            f"({a['expectancy']} USD per trade)."
        )
    return Result(
        "exact",
        float(ok),
        ok,
        f"You entered {x.normalize():f} {unit}".strip(),
        _ok_text(ok) + note,
        [Criterion("value", f"{name.title()} within {tol} {unit}".strip(), ok)],
        expected=f"{want.normalize():f} {unit}".strip(),
        explanation=f"{name.title()} = {working} = {want}.",
    )


EXERCISES = {
    "candle_ohlc": ex_candle_ohlc,
    "trend_classify": ex_trend,
    "swing_mark": ex_swing_mark,
    "zone": ex_zone,
    "trendline": ex_trendline,
    "breakout_check": ex_breakout,
    "position_size": ex_position_size,
    "reward_risk": ex_reward_risk,
    "trade_stats": ex_trade_stats,
}


def reflection(rubric: list[str], text: str, checked: list[int]) -> Result:
    """Reflections are never marked right or wrong. A reflection counts as complete when it
    has some substance (at least 40 characters) and the learner ticked which rubric points
    their own words cover."""
    if not isinstance(text, str) or len(text) > 4000:
        raise SubmissionError("write up to 4000 characters")
    if not isinstance(checked, list) or not all(
        isinstance(i, int) and 0 <= i < len(rubric) for i in checked
    ):
        raise SubmissionError("invalid rubric selection")
    long_enough = len(text.strip()) >= 40
    crit = [
        Criterion(
            "length", "Written in your own words (at least a couple of sentences)", long_enough
        )
    ]
    crit += [
        Criterion(
            f"r{i}",
            r,
            None if i not in checked else True,
            "you said you covered this" if i in checked else "",
        )
        for i, r in enumerate(rubric)
    ]
    covered = len(set(checked))
    done = long_enough and covered >= max(1, len(rubric) // 2)
    return Result(
        "reflection",
        1.0 if done else 0.0,
        done,
        f"{len(text.strip())} characters, {covered} of {len(rubric)} points covered",
        "Saved. Reflections aren't graded right or wrong; the rubric is a checklist for your own "
        "review."
        if done
        else "Saved as a draft. Add a little more and tick the points you covered to complete it.",
        crit,
    )


def bar_list(sc: Scenario) -> list[Bar]:
    return sc.bars
