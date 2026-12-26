"""Academy service: progress, idempotent rewards, mastery, streaks, review, recommendations,
privacy and SOBA Labs isolation."""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

import pytest

from soba.academy.catalog import build
from soba.academy.labs import LabEnvironment
from soba.academy.service import Academy, AcademyError
from soba.broker.requests import OrderRequest, ProtectionRequest
from soba.journal.service import Journal
from tests.academykit import SECRET, catalog, correct_answer, make, solve, wrong
from tests.brokerkit import USER, Sim

A, B = "usr_a", "usr_b"


def _q(lesson: str) -> list[tuple[str, Any]]:
    les = catalog().lessons[lesson]
    return [(f"{lesson}/{q.id}", q) for q in les.questions]


def _finish(a: Academy, user: str, lesson: str) -> dict[str, Any]:
    """Answer every question and exercise correctly and walk to the last section."""
    for ref, q in _q(lesson):
        a.answer(user, ref, correct_answer(q))
    for x in catalog().lessons[lesson].exercises:
        st = a.start_exercise(user, f"{lesson}/{x.id}")
        att = a.store.row("SELECT variant FROM academy_attempts WHERE id = ?", (st["attempt_id"],))
        assert att is not None
        sc = build(SECRET, x, att["variant"])
        a.submit_exercise(user, st["attempt_id"], solve(x, sc))
    n = len(catalog().lessons[lesson].sections)
    out: dict[str, Any] = {}
    for i in range(n):
        out = a.save_position(user, lesson, i)
    return out


# --------------------------------------------------------------------------- progress
def test_lesson_completes_once_and_awards_xp_once() -> None:
    a, _ = make()
    out = _finish(a, A, "candlestick-anatomy")
    assert out["progress"]["status"] == "completed"
    total = a.xp(A)["total"]
    assert any(e["type"] == "xp.awarded" and e["reason"] == "lesson" for e in out["events"])
    # walking through again and re-answering never adds lesson or item XP again (a NEW exercise
    # scenario may add a small variant bonus, capped at 3 variants)
    _finish(a, A, "candlestick-anatomy")
    hist = a.xp(A)["history"]
    assert sum(1 for h in hist if h["reason"] == "lesson") == 1
    assert a.xp(A)["total"] - total <= 5
    assert a.lesson(A, "candlestick-anatomy")["progress"]["status"] == "completed"


def test_position_is_saved_and_lesson_needs_passing_score() -> None:
    a, _ = make()
    les = catalog().lessons["candlestick-anatomy"]
    for i in range(len(les.sections)):
        out = a.save_position(A, "candlestick-anatomy", i)
    # reaching the end without the "your turn" items does not complete the lesson
    assert out["progress"]["status"] == "started"
    assert out["progress"]["position"] == len(les.sections) - 1
    with pytest.raises(AcademyError):
        a.save_position(A, "candlestick-anatomy", 99)


def test_answers_are_idempotent_with_client_key_and_xp_needs_a_correct_answer() -> None:
    a, _ = make()
    (ref, q), *_ = _q("candlestick-anatomy")
    wrong_choice = next(c.id for c in q.choices if c.id != q.answer)
    r1 = a.answer(A, ref, wrong_choice, client_key="k1")
    assert not r1["result"]["passed"] and a.xp(A)["total"] == 0
    r1b = a.answer(A, ref, wrong_choice, client_key="k1")
    assert r1b["attempt_id"] == r1["attempt_id"]
    r2 = a.answer(A, ref, q.answer, client_key="k2")
    assert r2["result"]["passed"]
    gained = a.xp(A)["total"]
    assert gained > 0
    a.answer(A, ref, q.answer, client_key="k3")
    assert a.xp(A)["total"] == gained  # an item pays once
    assert (
        len(
            a.store.rows("SELECT id FROM academy_attempts WHERE user_id = ? AND item = ?", (A, ref))
        )
        == 3
    )


def test_hints_and_reveal_rules() -> None:
    a, _ = make()
    ref, q = next((r, q) for r, q in _q("candlestick-anatomy") if q.hints)
    h = a.hint(A, ref)
    assert h["hints"] == [q.hints[0]]
    with pytest.raises(AcademyError):
        a.reveal(A, ref)  # not before two wrong submissions
    wrong_choice = next(c.id for c in q.choices if c.id != q.answer)
    a.answer(A, ref, wrong_choice)
    a.answer(A, ref, wrong_choice)
    rev = a.reveal(A, ref)
    assert rev["expected"]


def test_exercise_new_variant_each_attempt_and_resubmit_is_stable() -> None:
    a, _ = make()
    ref = "swings-and-trends/x-trend"
    x = catalog().exercises[ref][1]
    s1 = a.start_exercise(A, ref)
    s2 = a.start_exercise(A, ref)
    assert s1["scenario"]["candles"] != s2["scenario"]["candles"]
    assert "key" not in json.dumps(s1) and "variant" not in s1
    # starting again replaces the unsubmitted attempt (no farming of open attempts)
    assert a.store.row("SELECT id FROM academy_attempts WHERE id = ?", (s1["attempt_id"],)) is None
    att = a.store.row("SELECT variant FROM academy_attempts WHERE id = ?", (s2["attempt_id"],))
    assert att is not None
    sc = build(SECRET, x, att["variant"])
    with pytest.raises(AcademyError):
        a.submit_exercise(B, s2["attempt_id"], solve(x, sc))  # someone else's attempt
    r = a.submit_exercise(A, s2["attempt_id"], solve(x, sc))
    assert r["result"]["passed"]
    again = a.submit_exercise(A, s2["attempt_id"], wrong(x, sc))
    assert again["result"] == r["result"]  # a submitted attempt can't be re-graded


def test_reflection_is_saved_not_scored_as_correct() -> None:
    a, _ = make()
    ref = next(iter(r for r in catalog().reflections if r.startswith("trading-discipline/")))
    assert not a.reflect(A, ref, "", [])["result"]["passed"]
    out = a.reflect(A, ref, "I will write my entry, stop and size before I trade.", [0, 1])
    assert out["result"]["passed"] and out["state"]


# ------------------------------------------------------------------------- assessments
def test_assessment_hides_answers_and_submits_once() -> None:
    a, _ = make()
    st = a.start_assessment(A, "fundamentals")
    blob = json.dumps(st)
    assert '"answer"' not in blob and '"explanation"' not in blob
    answers = {}
    for item in st["questions"]:
        _les, q = catalog().questions[item["ref"]]
        answers[item["ref"]] = correct_answer(q)
    r = a.submit_assessment(A, st["attempt_id"], answers)
    assert r["passed"] and r["score"] == 100
    xp = a.xp(A)["total"]
    assert a.submit_assessment(A, st["attempt_id"], {})["score"] == 100
    assert a.xp(A)["total"] == xp


def test_diagnostic_suggests_weak_skills_and_locks_nothing() -> None:
    a, _ = make()
    st = a.start_assessment(A, "diagnostic")
    r = a.submit_assessment(A, st["attempt_id"], {})  # all unanswered
    assert r["score"] == 0 and r["suggested_start"]
    # an advanced lesson opens without its prerequisites
    assert a.lesson(A, "expectancy")["id"] == "expectancy"


# ----------------------------------------------------------------------------- mastery
def test_mastery_needs_evidence_and_ignores_xp() -> None:
    a, _ = make()
    m = {s["id"]: s for s in a.mastery(A)["skills"]}
    assert m["charts"]["band"] == "insufficient" and m["charts"]["estimate"] is None
    _finish(a, A, "candlestick-anatomy")
    m = {s["id"]: s for s in a.mastery(A)["skills"]}
    assert m["charts"]["estimate"] is not None and m["charts"]["estimate"] >= 70
    assert m["risk"]["estimate"] is None  # no risk evidence yet
    # XP alone (e.g. a lab completion) doesn't create mastery
    a._xp(A, "manual:test", 1000, "test", "x")
    m2 = {s["id"]: s for s in a.mastery(A)["skills"]}
    assert m2["risk"]["estimate"] is None


def test_mastery_drops_with_recent_wrong_answers() -> None:
    a, _ = make()
    _finish(a, A, "candlestick-anatomy")
    before = next(s for s in a.mastery(A)["skills"] if s["id"] == "charts")["estimate"]
    for ref, q in _q("candlestick-anatomy"):
        bad = (
            next(c.id for c in q.choices if c.id != q.answer)
            if hasattr(q, "choices")
            else (not q.answer)
        )
        for _ in range(3):
            a.answer(A, ref, [bad] if isinstance(q.answer, list) else bad)
    after = next(s for s in a.mastery(A)["skills"] if s["id"] == "charts")["estimate"]
    assert after < before


# ------------------------------------------------------------------------------ streak
def test_streak_uses_local_days_and_never_punishes() -> None:
    a, clock = make()
    a.update_prefs(A, {"timezone": "America/New_York"})
    (ref, q), *_ = _q("candlestick-anatomy")
    clock.t = 1_797_570_000_000  # 2026-12-18 05:00 UTC = 00:00 New York
    a.answer(A, ref, q.answer)
    clock.days(1)
    a.answer(A, _q("candlestick-anatomy")[1][0], _q("candlestick-anatomy")[1][1].answer)
    s = a.streak(A)
    assert s["current"] == 2 and s["longest"] == 2
    xp = a.xp(A)["total"]
    clock.days(5)
    s = a.streak(A)
    assert s["current"] == 0 and s["longest"] == 2
    assert a.xp(A)["total"] == xp  # a break takes nothing away
    a.update_prefs(A, {"streaks": False})
    assert a.streak(A)["enabled"] is False


# ------------------------------------------------------------------------------ review
def test_missed_question_comes_back_for_review_and_moves_up_boxes() -> None:
    a, clock = make()
    (ref, q), *_ = _q("candlestick-anatomy")
    bad = next(c.id for c in q.choices if c.id != q.answer)
    a.answer(A, ref, bad)
    rv = a.review(A)
    assert ref in [m["ref"] for m in rv["missed"]]
    clock.days(1)
    assert ref in [d["ref"] for d in a.review(A)["due"]]
    a.answer(A, ref, q.answer, context="review")
    assert ref not in [d["ref"] for d in a.review(A)["due"]]
    box = a.store.row("SELECT box FROM academy_reviews WHERE user_id = ? AND item = ?", (A, ref))
    assert box is not None and box["box"] == 2


# --------------------------------------------------------------------- recommendations
def test_recommendations_from_missed_items_can_be_dismissed_and_disabled() -> None:
    a, _ = make()
    for ref, q in _q("candlestick-anatomy")[:3]:
        bad = (
            next(
                c.id
                for c in q.choices
                if c.id not in (q.answer if isinstance(q.answer, list) else [q.answer])
            )
            if hasattr(q, "choices")
            else (not q.answer)
        )
        a.answer(A, ref, [bad] if isinstance(q.answer, list) else bad)
    recs = a.recommendations(A)["items"]
    rec = next(r for r in recs if r["rule"] == "missed_items")
    assert rec["target"]["id"] == "candlestick-anatomy" and rec["evidence"]["items"]
    a.set_recommendation(A, rec["id"], "dismissed")
    recs = a.recommendations(A)["items"]
    assert all(r["id"] != rec["id"] for r in recs if r["status"] == "open")
    a.update_prefs(A, {"recommendations": False})
    out = a.recommendations(A)
    assert out["personalized"] is False and out["items"] == []
    assert out["next_lesson"] is not None


def test_journal_tags_drive_recommendations_without_reading_money() -> None:
    s = Sim()
    j = Journal(s.store, s.broker, None, s.wall)
    s.broker.add_listener(j.on_broker_events)
    aid = s.account()
    for _ in range(2):
        s.tick("SBX", "4800.0", "4800.2")
        s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
        s.tick("SBX", "4800.1", "4800.3")
        s.broker.close_position(USER, aid, s.position(aid, "SBX")["id"])  # type: ignore[index]
        s.tick("SBX", "4801.0", "4801.2")
    tag = next(t for t in j.tags(USER) if t["builtin"] == "no_stop")
    for e in j.list_entries(USER, {"account_id": aid})["entries"]:
        j.save_review(USER, e["id"], {"tag_ids": [tag["id"]]}, True)
    a = Academy(s.store, catalog(), LabEnvironment(SECRET, ":memory:", s.wall), SECRET, s.wall)
    recs = a.recommendations(USER)["items"]
    rec = next(r for r in recs if r["rule"] == "journal_stop_tags")
    assert rec["target"]["id"] == "stop-loss-take-profit"
    assert rec["evidence"]["tags"] == {"no_stop": 2}
    assert "pnl" not in json.dumps(rec).lower()


# ----------------------------------------------------------------------------- privacy
def test_learners_cannot_see_each_others_records() -> None:
    a, _ = make()
    n = a.add_note(A, "my note", "candlestick-anatomy")
    assert a.notes(B) == []
    with pytest.raises(AcademyError):
        a.update_note(B, n["id"], "hacked")
    with pytest.raises(AcademyError):
        a.delete_note(B, n["id"])
    st = a.start_exercise(A, "swings-and-trends/x-trend")
    with pytest.raises(AcademyError):
        a.exercise_attempt(B, st["attempt_id"])
    a.bookmark(A, "lesson", "drawdown", True)
    assert a.bookmarks(B) == [] and len(a.bookmarks(A)) == 1
    _finish(a, A, "candlestick-anatomy")
    assert a.xp(B)["total"] == 0 and a.home(B)["progress"]["completed"] == 0


def test_bookmarks_reject_unknown_targets() -> None:
    a, _ = make()
    with pytest.raises(AcademyError):
        a.bookmark(A, "lesson", "no-such-lesson", True)
    with pytest.raises(AcademyError):
        a.bookmark(A, "glossary", "no-such-term", True)


# -------------------------------------------------------------------------------- labs
def _q_lab(a: Academy, sid: str) -> dict[str, Any]:
    v = a.lab_view(A, sid)
    assert v["quote"] is not None
    return v


def test_execution_lab_uses_the_real_broker_and_is_isolated() -> None:
    s = Sim()  # a personal practice account in the MAIN database
    personal = s.account()
    a = Academy(s.store, catalog(), LabEnvironment(SECRET, ":memory:", s.wall), SECRET, s.wall)
    before = s.broker.snapshot(USER, personal)
    v = a.lab_start(USER, "execution-lab")
    sid = v["id"]
    lab_acc = a._session(USER, sid)["lab_account"]
    # the lab account is unknown to the personal broker and vice versa
    assert lab_acc not in s.broker.accounts and personal not in a.labs.broker.accounts
    assert s.store.row("SELECT id FROM accounts WHERE id = ?", (lab_acc,)) is None
    q = v["quote"]
    bid = Decimal(q["bid"])
    r = a.lab_order(
        USER,
        sid,
        OrderRequest(
            symbol="SBX", side="buy", type="limit", quantity=Decimal(2), limit_price=str(bid - 1)
        ),
    )
    r = a.lab_order(
        USER,
        sid,
        OrderRequest(
            symbol="SBX", side="sell", type="stop", quantity=Decimal(1), stop_price=str(bid - 5)
        ),
    )
    a.lab_cancel(USER, sid, r["order"]["id"])
    r = a.lab_order(
        USER, sid, OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(2))
    )
    (pos,) = r["lab"]["account"]["positions"]
    entry = Decimal(pos["avg_entry_price"])
    a.lab_protect(
        USER,
        sid,
        pos["id"],
        ProtectionRequest(
            fields=frozenset({"stop_loss", "take_profit"}),
            stop_loss=str((entry - 5).quantize(Decimal("0.1"))),
            take_profit=str((entry + 5).quantize(Decimal("0.1"))),
        ),
    )
    out = a.lab_close_position(USER, sid, pos["id"], Decimal(1))
    assert out["status"] == "completed" and all(t["done"] for t in out["tasks"])
    assert s.broker.snapshot(USER, personal) == before  # personal account untouched
    with pytest.raises(AcademyError):
        a.lab_order(
            USER, sid, OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(1))
        )
    with pytest.raises(AcademyError):
        a.lab_view("usr_bob", sid)  # someone else's session


def test_lab_orders_cannot_target_other_symbols_or_accounts() -> None:
    a, _ = make()
    sid = a.lab_start(A, "execution-lab")["id"]
    with pytest.raises(AcademyError):
        a.lab_order(
            A, sid, OrderRequest(symbol="ARCZEN", side="buy", type="market", quantity=Decimal(1))
        )
    with pytest.raises(AcademyError):
        a.lab_step(B, sid, 60)


def test_lab_market_only_moves_when_stepped_and_survives_restart() -> None:
    a, clock = make()
    v = a.lab_start(A, "execution-lab")
    sid, t0 = v["id"], v["sim_now"]
    clock.days(0.01)
    assert a.lab_view(A, sid)["sim_now"] == t0  # wall time passing changes nothing
    v = a.lab_step(A, sid, 120)
    assert v["sim_now"] == t0 + 120_000
    last = v["candles"][-1]
    assert all(c["time"] * 1000 <= v["sim_now"] for c in v["candles"])
    # a "restart": the lab market is dropped and rebuilt from its seed up to the saved time
    a.labs.drop(f"lab-{sid}")
    v2 = a.lab_view(A, sid)
    assert v2["sim_now"] == v["sim_now"] and v2["candles"][-1]["open"] == last["open"]


def test_discipline_lab_rewards_rules_not_profit() -> None:
    a, _ = make()
    # find a session whose level is far above the price (the entry condition rarely occurs)
    d = a.lab_start(A, "discipline-lab")
    sid = d["id"]
    q = d["quote"]
    # violate the plan: buy at once with no stop
    a.lab_order(A, sid, OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(1)))
    a.lab_step(A, sid, 3600)
    f = a.lab_finish(A, sid)
    res = f["result"]
    assert not res["passed"] and res["violations"]
    assert "does not change the assessment" in res["pnl_note"]
    assert q is not None
    # following the plan by not trading is judged on the rules (passes if nothing triggered)
    d2 = a.lab_start(A, "discipline-lab")
    a.lab_step(A, d2["id"], 3600)
    a.lab_step(A, d2["id"], 3600)
    r2 = a.lab_finish(A, d2["id"])["result"]
    assert r2["trades"] == 0
    assert (
        r2["passed"]
        or any(v["id"] == "missed" for v in r2["violations"])
        or r2["condition_occurred"]
    )


def _follow_plan(a: Academy, user: str) -> tuple[str, dict[str, Any]] | None:
    """Start discipline-lab sessions until one shows a 5-minute close above its level, then buy
    once after it with a stop inside the 100 USD budget. Returns (session, finish result).

    Every session has its own random market, and about 4 in 10 never reach the level. So it takes
    many tries before giving up, and it only enters while the 10 minutes it holds are left."""
    for _ in range(40):
        d = a.lab_start(user, "discipline-lab")
        sid = d["id"]
        s = a._session(user, sid)
        level = int(s["state"]["level"])
        rt = a.labs.runtimes[s["lab_market"]]
        for _step in range(22):  # of 24 in a session
            a.lab_step(user, sid, 300)
            closes = [
                c.c
                for c in a.labs.closed_5m(s["lab_market"], "SBX")
                if c.t + 300_000 > int(s["sim_start"])
            ]
            if any(c > level for c in closes):
                tick = rt.last_tick("SBX")
                assert tick is not None
                stop = str(Decimal(tick.mid - 20) / 10)  # SBX: 1 tick = 0.1, so 2.0 below
                a.lab_order(
                    user,
                    sid,
                    OrderRequest(
                        symbol="SBX", side="buy", type="market", quantity=Decimal(1), stop_loss=stop
                    ),
                )
                a.lab_step(user, sid, 600)
                return sid, a.lab_finish(user, sid)["result"]
        a.lab_close(user, sid)
    return None


def test_assessment_follows_the_rules_whatever_the_profit(monkeypatch: pytest.MonkeyPatch) -> None:
    """Scenario 12: following the plan passes even at a loss; a profit with broken rules fails."""
    a, _ = make()
    real = a.labs.broker.summary

    def losing(user: str, acc: str) -> dict[str, Any]:
        return {**real(user, acc), "net_pnl": "-80.00"}

    monkeypatch.setattr(a.labs.broker, "summary", losing)
    found = _follow_plan(a, A)
    assert found is not None, "no session reached its level"
    _sid, res = found
    assert res["pnl"] == "-80.00"
    assert res["passed"], res["violations"]

    def winning(user: str, acc: str) -> dict[str, Any]:
        return {**real(user, acc), "net_pnl": "950.00"}

    monkeypatch.setattr(a.labs.broker, "summary", winning)
    d = a.lab_start(B, "discipline-lab")
    order = a.lab_order(
        B, d["id"], OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(1))
    )["order"]
    assert order["status"] != "rejected"  # buying at once, without a stop: two rules broken
    a.lab_step(B, d["id"], 600)
    bad = a.lab_finish(B, d["id"])["result"]
    assert bad["pnl"] == "950.00"
    assert not bad["passed"]
    assert {r["id"] for r in bad["rules"] if not r["met"]} >= {"stop", "entry"}


def test_active_lab_sessions_are_capped() -> None:
    a, _ = make()
    ids = [a.lab_start(A, "execution-lab")["id"] for _ in range(5)]
    active = [s for s in a.lab_sessions(A) if s["status"] == "active"]
    assert len(active) <= 3 and ids[-1] in [s["id"] for s in active]


def test_exercise_lab_completes_from_graded_attempts() -> None:
    a, _ = make()
    v = a.lab_start(A, "chart-lab")
    sid = v["id"]
    for t in v["tasks"]:
        st = a.lab_task_start(A, sid, t["id"])
        x = catalog().exercises[t["exercise"]][1]
        att = a.store.row("SELECT variant FROM academy_attempts WHERE id = ?", (st["attempt_id"],))
        assert att is not None
        a.submit_exercise(A, st["attempt_id"], solve(x, build(SECRET, x, att["variant"])))
    out = a.lab_refresh(A, sid)
    assert out["status"] == "completed"
    assert any(r["reason"] == "lab" for r in a.xp(A)["history"])
