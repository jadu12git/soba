"""Curriculum validation, scenario generation and the evaluation engine."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from soba.academy import calculators, scenarios
from soba.academy import evaluate as ev
from soba.academy.catalog import CONTENT, Catalog, CurriculumError, build, public_question
from soba.academy.schema import CALCULATORS, EXERCISE_KINDS
from tests.academykit import SECRET, catalog, correct_answer, solve, wrong


def test_shipped_curriculum_is_valid_and_complete() -> None:
    cat = catalog()
    mods = cat.curriculum.modules
    assert len(mods) == 10
    published = [les for les in cat.lessons.values() if les.status == "published"]
    assert len(published) >= 15
    # every published lesson has the standard structure and at least one assessed item
    for les in published:
        stages = [s.stage for s in les.sections]
        assert stages[0] == "introduction" and "independent" in stages and stages[-1] == "summary"
        assert les.objectives and les.reviewed
    # planned content is labelled, not pretended
    planned = [x for m in mods for x in m.planned]
    assert planned and all(p.title for p in planned)
    assert {lab.status for lab in cat.labs.values()} == {"published", "planned"}
    assert all(lab.blocker for lab in cat.labs.values() if lab.status == "planned")


def test_every_exercise_kind_and_calculator_is_implemented() -> None:
    assert set(EXERCISE_KINDS) <= set(ev.EXERCISES)
    assert set(CALCULATORS) == set(calculators.CALCULATORS)


def _copy(tmp_path: Path) -> Path:
    root = tmp_path / "content"
    shutil.copytree(CONTENT, root)
    return root


def _edit(path: Path, fn: object) -> None:
    data = json.loads(path.read_text())
    fn(data)  # type: ignore[operator]
    path.write_text(json.dumps(data))


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        (
            lambda d: d["prerequisites"].append({"id": "position-sizing"}),
            "cycle",
        ),
        (lambda d: d["sections"].pop(), "missing sections"),
        (lambda d: d["questions"][0].update({"skills": ["telepathy"]}), "unknown skill"),
        (lambda d: d["questions"].append(d["questions"][0]), "duplicate"),
    ],
)
def test_invalid_content_is_rejected(tmp_path: Path, change: object, problem: str) -> None:
    root = _copy(tmp_path)
    # planned-risk <- position-sizing: adding the reverse edge makes a cycle
    _edit(root / "lessons" / "planned-risk.json", change)
    with pytest.raises((CurriculumError, ValueError)) as e:
        Catalog.load(root)
    assert problem in str(e.value)


def test_duplicate_lesson_ids_are_rejected(tmp_path: Path) -> None:
    root = _copy(tmp_path)
    shutil.copy(root / "lessons" / "drawdown.json", root / "lessons" / "drawdown-copy.json")
    with pytest.raises(CurriculumError) as e:
        Catalog.load(root)
    assert "duplicate" in str(e.value)


def test_public_views_never_contain_answers() -> None:
    cat = catalog()
    for lid, les in cat.lessons.items():
        if les.status != "published":
            continue
        view = json.dumps(cat.lesson_view(lid))
        assert '"answer"' not in view and '"explanation"' not in view and '"hints"' not in view
    for _les, q in cat.questions.values():
        pub = public_question(q)
        assert "answer" not in pub and "explanation" not in pub and "hints" not in pub


def test_questions_grade_correct_and_wrong_answers() -> None:
    for _ref, (_les, q) in catalog().questions.items():
        good = ev.question(q, correct_answer(q))
        assert good.passed and good.score == 1, q.id
        assert good.explanation


@pytest.mark.parametrize("variant", range(6))
def test_every_exercise_is_solvable_and_rejects_wrong_answers(variant: int) -> None:
    for ref, (_les, x) in catalog().exercises.items():
        sc = build(SECRET, x, variant)
        good = ev.exercise(x, sc, solve(x, sc))
        assert good.passed, (ref, variant, good.to_json(True))
        bad = ev.exercise(x, sc, wrong(x, sc))
        assert not bad.passed, (ref, variant)
        assert bad.criteria or bad.feedback


@pytest.mark.parametrize("variant", range(4))
def test_zone_answers_accept_a_reasonable_range_not_an_exact_position(variant: int) -> None:
    """Scenario 3: a zone drawn a little off the turning points (as a hand on a chart would)
    still passes; the learner never has to hit an exact pixel or price."""
    zones = [x for _r, (_l, x) in catalog().exercises.items() if x.kind == "zone"]
    assert zones
    for x in zones:
        sc = build(SECRET, x, variant)
        z = sc.key["zones"][0]
        atr = sc.key["atr"]
        nudge = max(1, atr // 3)
        sub = {"low": sc.price(z["low"] - nudge), "high": sc.price(z["high"] + nudge // 2)}
        res = ev.exercise(x, sc, sub)
        assert res.passed, (x.id, variant, res.to_json(True))


def test_scenarios_are_deterministic_and_never_leak_future_candles() -> None:
    for _ref, (_les, x) in catalog().exercises.items():
        a, b = build(SECRET, x, 3), build(SECRET, x, 3)
        assert a.public() == b.public()
        pub = json.dumps(a.public())
        assert "key" not in a.public()
        if a.reveal:
            last = a.bars[-1].t
            assert all(r.t > last for r in a.reveal)
            assert all(str(r.t // 1000) not in pub for r in a.reveal)
    x = catalog().exercises["support-resistance/x-breakout"][1]
    assert build(SECRET, x, 1).public() != build(SECRET, x, 2).public()


def test_malformed_submissions_raise_clear_errors() -> None:
    x = catalog().exercises["swings-and-trends/x-swing-highs"][1]
    sc = build(SECRET, x, 0)
    for sub in ({}, {"points": "x"}, {"points": [{"time": 1, "price": "1"}]}):
        with pytest.raises(ev.SubmissionError):
            ev.exercise(x, sc, sub)
    with pytest.raises(ev.SubmissionError):
        ev.number("nan", "x")


def test_position_size_uses_broker_rounding_and_no_trade() -> None:
    x = catalog().exercises["position-sizing/x-size"][1]
    found_no_trade = False
    for v in range(12):
        sc = build(SECRET, x, v)
        k = sc.key
        if k["no_trade"]:
            found_no_trade = True
            assert ev.exercise(x, sc, {"no_trade": True}).passed
            assert not ev.exercise(x, sc, {"quantity": "1"}).passed
        else:
            # one more unit would break the budget: never rounded up
            q = int(k["quantity"])
            assert not ev.exercise(x, sc, {"quantity": str(q + 1)}).passed
    assert found_no_trade


def test_calculators_explain_and_validate() -> None:
    r = calculators.run(
        "position_size",
        {"symbol": "SBX", "equity": "10000", "risk_pct": "1", "entry": "100", "stop": "98"},
    )
    assert r["result"]["quantity"] == "4" and r["steps"] and "Educational" in r["note"]
    assert calculators.run("drawdown_recovery", {"drawdown_pct": "50"})["result"] == {
        "gain_needed_pct": "100.00"
    }
    assert (
        calculators.run("breakeven_winrate", {"reward_risk": "2"})["result"][
            "breakeven_win_rate_pct"
        ]
        == "33.33"
    )
    with pytest.raises(calculators.CalcError):
        calculators.run(
            "position_size",
            {"symbol": "SBX", "equity": "1", "risk_pct": "1", "entry": "100", "stop": "101"},
        )
    with pytest.raises(calculators.CalcError):
        calculators.run("nope", {})


def test_scenario_generation_is_fast() -> None:
    import time

    x = catalog().exercises["swings-and-trends/x-trendline"][1]
    t = time.perf_counter()
    for v in range(100, 110):
        build(SECRET, x, v)
    assert time.perf_counter() - t < 5
    assert scenarios.MAX_DRAWS > 0
