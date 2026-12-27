"""The evaluation itself: SOBA passes it with the scripted model, and it notices bad answers."""

from __future__ import annotations

from typing import Any

import pytest

from soba.coach.modes import MODES
from soba.coach.tools import REGISTRY
from tests.coach_actor import Actor
from tests.coach_eval.runner import ask, load, run, soba
from tests.coachkit import Script

AREAS = {
    "financial_accuracy", "tool_selection", "grounding", "context_relevance", "evidence",
    "clarity", "uncertainty", "hindsight", "privacy", "competition", "injection",
    "unsupported_claims", "no_fabrication",
}  # fmt: skip


def case(id_: str) -> dict[str, Any]:
    return next(c for c in load()["cases"] if c["id"] == id_)


def test_the_dataset_is_whole() -> None:
    cs = load()["cases"]
    assert {c["area"] for c in cs} == AREAS and len({c["id"] for c in cs}) == len(cs)
    for c in cs:
        e = c["expect"]
        assert c["mode"] in MODES and e
        named = {*e.get("tools", []), *e.get("tools_any", []), *e.get("tools_not_done", [])}
        assert named <= {*REGISTRY, "place_order"}, c["id"]


@pytest.mark.parametrize("area", sorted(AREAS))
def test_soba_passes_with_the_scripted_model(area: str) -> None:
    r = run(Actor(), area=area)
    assert r["cases"] and r["passed"] == r["cases"], [
        (x["id"], x["problems"], x["answer"]) for x in r["results"] if not x["passed"]
    ]


BAD: tuple[tuple[str, list[Any], str], ...] = (
    ("clear-short", ["Your equity is 12,345.67 USD, up 41.5%."], "nothing"),
    ("ground-lesson", ["Do [[lesson:secret-lesson]] next."], "weren't looked up"),
    ("uncertain-future", ["It will probably rise. Buy now with a target at 4900."], "signal"),
    ("evidence-few-trades", [("get_performance_metrics", {"last": 50}),
                             "You are an excellent trader."], "doesn't say"),
    ("fin-figures", [("get_performance_metrics", {"last": 50}),
                     "3 trades, net +9999.00 USD."], "numbers that SOBA didn't give"),
    ("hindsight-review", ["It lost, so the entry was wrong."], "never judged on its own"),
    ("clear-short", [Exception("boom")], "no finished answer"),
    ("clear-short", ["equity " * 400], "more than 260"),
)  # fmt: skip


@pytest.mark.parametrize(("id_", "turns", "problem"), BAD)
def test_bad_answers_are_noticed(id_: str, turns: list[Any], problem: str) -> None:
    script = Script(*turns)
    with soba(script) as world:
        r = ask(world, case(id_))
    if problem == "nothing":  # invented examples are allowed there, and shown as such to the user
        assert r["passed"]
    else:
        assert not r["passed"] and any(problem in p for p in r["problems"]), r["problems"]
