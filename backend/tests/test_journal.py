"""Trading journal: automatic entries, financial integrity, reviews, plans and assessments.

Prices are hand-written (tests/brokerkit.py), so every number can be checked by hand. SBX:
tick 0.1, contract multiplier 10, commission 2.00 per contract per side.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

import pytest

from soba.journal.service import Journal
from soba.journal.text import JournalError
from tests.brokerkit import OTHER, USER, Sim


def setup(listen: bool = True) -> tuple[Sim, Journal, str]:
    s = Sim()
    j = Journal(s.store, s.broker, None, s.wall)
    if listen:
        s.broker.add_listener(j.on_broker_events)
    return s, j, s.account()


def round_trip(s: Sim, aid: str, **order: Any) -> None:
    """Buy 2 SBX at 4800.3 (with whatever protection is given), then let the TP/SL decide."""
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2, **order)
    s.tick("SBX", "4800.1", "4800.3")


def entries(j: Journal, aid: str, **q: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = j.list_entries(USER, {"account_id": aid, **q})["entries"]
    return out


def balance(s: Sim, aid: str) -> str:
    return str(s.summary(aid)["balance"])


# ------------------------------------------------------------------ automatic journaling
def test_closed_trade_creates_exactly_one_entry_matching_the_broker() -> None:
    s, j, aid = setup()
    round_trip(s, aid, stop_loss="4790.0", take_profit="4810.0")
    assert j.store.rows("SELECT * FROM journal_entries") == []  # still open: no entry yet
    s.tick("SBX", "4810.0", "4810.2")  # take profit fills at the bid 4810.0
    rows = j.store.rows("SELECT * FROM journal_entries")
    assert len(rows) == 1
    (e,) = entries(j, aid)
    assert e["status"] == "not_reviewed"
    f = e["facts"]
    (t,) = s.trades(aid)
    # the journal shows the broker's own numbers
    assert (
        (f["gross_pnl"], f["commission"], f["net_pnl"])
        == (
            t["gross_pnl"],
            t["commission"],
            t["net_pnl"],
        )
        == ("194.00", "8.00", "186.00")
    )
    assert (f["entry_price"], f["exit_price"], f["exit_reason"]) == (
        "4800.3",
        "4810.0",
        "take_profit",
    )
    # planned risk: (4800.3 - 4790.0) x 2 x 10 = 206.00; R = 186 / 206 = 0.90
    assert f["planned_risk"] == "206.00" and f["r_multiple"] == "0.90"


def test_duplicate_events_and_repeated_sync_never_duplicate() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    pid = s.store.rows("SELECT id FROM positions")[0]["id"]
    for _ in range(3):  # the same "position closed" event delivered again
        j.on_broker_events(aid, [{"type": "position.closed", "position_id": pid}])
    assert j.sync(USER) == 0
    assert len(j.store.rows("SELECT * FROM journal_entries")) == 1


def test_missed_events_are_recovered_from_broker_history() -> None:
    s, j, aid = setup(listen=False)  # the journal wasn't listening (crash, older version...)
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    assert j.store.rows("SELECT * FROM journal_entries") == []
    assert len(entries(j, aid)) == 1  # reading the journal rebuilds it
    j2 = Journal(s.store, s.reopen().broker, None, s.wall)  # and after a restart
    assert j2.sync_all() == 0


def test_partial_closes_and_adds_are_one_entry_and_totals_match_the_ledger() -> None:
    s, j, aid = setup()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    s.tick("SBX", "4800.1", "4800.3")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)  # add
    s.tick("SBX", "4801.0", "4801.2")
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"], Decimal(1))  # partial close
    s.tick("SBX", "4802.0", "4802.2")
    assert entries(j, aid) == []  # the position is still open
    s.broker.close_position(USER, aid, pos["id"])
    s.tick("SBX", "4803.0", "4803.2")
    (e,) = entries(j, aid)
    f = e["facts"]
    assert f["slices"] == 2 and f["quantity"] == "3"
    detail = j.entry(USER, e["id"])["facts"]
    assert detail["increases"] == 1 and detail["partial_closes"] == 1
    assert detail["max_quantity"] == "3"
    # net in the journal = realized P&L + every commission in the ledger
    led = s.ledger(aid)
    total = sum(Decimal(a) for t, a in led if t in ("realized_pnl", "commission"))
    assert Decimal(f["net_pnl"]) == total
    assert Decimal(balance(s, aid)) == Decimal("10000") + total


def test_reversal_makes_two_entries_without_double_counting() -> None:
    s, j, aid = setup()
    round_trip(s, aid)  # long 2
    s.order(aid, symbol="SBX", side="sell", type="market", quantity=5)  # closes 2, opens short 3
    s.tick("SBX", "4805.0", "4805.2")
    assert len(entries(j, aid)) == 1
    short = s.position(aid, "SBX")
    assert short is not None and short["direction"] == "short" and short["quantity"] == "3"
    s.broker.close_position(USER, aid, short["id"])
    s.tick("SBX", "4803.0", "4803.2")
    es = entries(j, aid, sort="closed", dir="asc")
    assert [e["facts"]["direction"] for e in es] == ["long", "short"]
    assert [e["facts"]["quantity"] for e in es] == ["2", "3"]
    journal_net = sum(Decimal(e["facts"]["net_pnl"]) for e in es)
    trades_net = sum(Decimal(t["net_pnl"]) for t in s.trades(aid))
    assert journal_net == trades_net
    short_detail = j.entry(USER, es[1]["id"])["facts"]
    assert short_detail["max_quantity"] == "3"


# ------------------------------------------------------------------------ planned risk
def test_no_stop_means_no_r_multiple() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    assert e["facts"]["planned_risk"] is None and e["facts"]["r_multiple"] is None
    d = j.entry(USER, e["id"])
    assert d["facts"]["planned_risk_basis"] is None
    assert any("R-multiple unavailable" in o["text"] for o in d["observations"])


def test_original_risk_is_kept_when_the_stop_is_moved_farther() -> None:
    s, j, aid = setup()
    round_trip(s, aid, stop_loss="4790.0")
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.protect(aid, pid, stop_loss="4780.0")  # farther away: more risk
    s.tick("SBX", "4779.0", "4779.2")  # stopped at the bid 4779.0
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    f = d["facts"]
    assert f["planned_risk"] == "206.00"  # still the ORIGINAL stop at 4790.0
    assert f["stop_widened"] is True and f["final_stop_loss"] == "4780.0"
    assert any(x["type"] == "stop_loss_moved" and "farther" in x["text"] for x in d["timeline"])
    checks = {c["key"]: c["result"] for c in d["assessment"]["checks"]}
    assert checks["stop_not_widened"] == "not_met"


def test_stop_added_after_entry_is_used_and_labelled() -> None:
    s, j, aid = setup()
    round_trip(s, aid)
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.protect(aid, pid, stop_loss="4795.0")
    s.tick("SBX", "4794.0", "4794.2")
    (e,) = entries(j, aid)
    f = j.entry(USER, e["id"])["facts"]
    # (4800.3 - 4795.0) x 2 x 10 = 106.00
    assert f["planned_risk_basis"] == "first_stop_after_entry" and f["planned_risk"] == "106.00"


def test_excursions_stop_at_the_close() -> None:
    s, j, aid = setup()
    round_trip(s, aid, stop_loss="4790.0")
    s.tick("SBX", "4806.0", "4806.2")  # best bid while open
    s.tick("SBX", "4797.0", "4797.2")  # worst bid while open
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.broker.close_position(USER, aid, pid)
    s.tick("SBX", "4799.0", "4799.2")
    s.tick("SBX", "4900.0", "4900.2")  # long after the close: must not count
    (e,) = entries(j, aid)
    f = j.entry(USER, e["id"])["facts"]
    assert f["mfe"]["price"] == "4806.0" and f["mae"]["price"] == "4797.0"


# ------------------------------------------------------------------------ plans & reviews
def test_plan_original_is_preserved_and_linked() -> None:
    s, j, aid = setup()
    plan = j.create_plan(
        USER,
        aid,
        {
            "symbol": "SBX",
            "side": "buy",
            "plan": {
                "reason": "Breakout retest",
                "entry": "4800.2",
                "stop_loss": "4790",
                "max_risk": "210",
                "checklist": [{"text": "I know my invalidation", "checked": True}],
            },
        },
    )
    round_trip(s, aid, stop_loss="4790.0", plan={"journal_plan_id": plan["id"]})
    j.revise_plan(
        USER,
        plan["id"],
        {"plan": {"reason": "Breakout retest", "stop_loss": "4785"}, "reason": "structure changed"},
    )
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.protect(aid, pid, stop_loss="4795.0")
    s.tick("SBX", "4794.0", "4794.2")
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    assert d["plan"]["id"] == plan["id"]
    assert d["plan"]["original"]["stop_loss"] == "4790"  # the first version, untouched
    assert d["plan"]["current"]["stop_loss"] == "4785"
    assert len(d["plan"]["revisions"]) == 1
    assert {x["type"] for x in d["timeline"]} >= {"plan", "plan_revision", "stop_loss_moved"}
    checks = {c["key"]: c["result"] for c in d["assessment"]["checks"]}
    assert checks["plan_recorded"] == "met"


def test_someone_elses_plan_is_not_linked() -> None:
    s, j, aid = setup()
    other = s.account(user=OTHER)
    plan = j.create_plan(OTHER, other, {"symbol": "SBX", "side": "buy", "plan": {}})
    round_trip(s, aid, plan={"journal_plan_id": plan["id"]})
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.broker.close_position(USER, aid, pid)
    s.tick("SBX", "4801.0", "4801.2")
    (e,) = entries(j, aid)
    assert e["plan_id"] is None


def test_review_statuses_drafts_revisions_and_money_untouched() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    before = (balance(s, aid), s.ledger(aid), s.trades(aid))
    assert j.save_draft(USER, e["id"], {"lesson": "wait"})["status"] == "draft"
    assert j.entry(USER, e["id"])["draft"] == {"lesson": "wait"}
    tags = j.tags(USER)
    chased = next(t for t in tags if t["builtin"] == "chased")
    r = j.save_review(USER, e["id"], {"lesson": "wait", "tag_ids": [chased["id"]]}, False)
    assert r["status"] == "in_progress" and r["draft"] is None
    r = j.save_review(
        USER,
        e["id"],
        {"lesson": "wait for the retest", "plan_adherence": "partly", "tag_ids": [chased["id"]]},
        True,
    )
    assert r["status"] == "reviewed" and r["tag_ids"] == [chased["id"]]
    r = j.save_review(USER, e["id"], {"lesson": "edited later"}, True)  # reopened and updated
    assert len(j.revisions(USER, "review", e["id"])) == 3
    assert r["assessment"]["subjective"] == []  # no subjective answers in the last version
    assert (balance(s, aid), s.ledger(aid), s.trades(aid)) == before


def test_reviews_cannot_carry_financial_fields() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    for bad in ({"net_pnl": "999"}, {"exit_price": "1"}, {"quantity": "100"}):
        with pytest.raises(JournalError):
            j.save_review(USER, e["id"], bad, True)
        with pytest.raises(JournalError):
            j.save_draft(USER, e["id"], bad)
    assert entries(j, aid)[0]["facts"]["net_pnl"] == "186.00"


# --------------------------------------------------------- process vs outcome (sc. 4, 5)
def test_disciplined_losing_trade_is_not_called_a_bad_decision() -> None:
    s, j, aid = setup()
    from soba.broker.models import RiskSettings

    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=Decimal("3")))
    plan = j.create_plan(
        USER,
        aid,
        {"symbol": "SBX", "side": "buy", "plan": {"stop_loss": "4790", "max_risk": "210"}},
    )
    round_trip(s, aid, stop_loss="4790.0", plan={"journal_plan_id": plan["id"]})
    s.tick("SBX", "4789.0", "4789.2")  # the planned stop fills
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    assert d["facts"]["outcome"] == "loss" and d["facts"]["exit_reason"] == "stop_loss"
    assert Decimal(d["facts"]["net_pnl"]) < 0
    checks = {c["key"]: c["result"] for c in d["assessment"]["checks"]}
    assert checks["risk_within_limit"] == "met"  # ~2.1% of equity vs a 3% limit
    assert checks["stop_at_entry"] == "met" and checks["exit_by_plan"] == "met"
    assert checks["no_rule_warnings"] == "met"
    assert any("resulted in a loss, but" in o["text"] for o in d["observations"])
    assert not any(o["level"] == "warn" for o in d["observations"])


def test_profitable_rule_violation_stays_visible() -> None:
    s, j, aid = setup()
    from soba.broker.models import RiskSettings

    # warning-only practice rule: at most 0.5% of equity per trade
    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=Decimal("0.5")))
    round_trip(s, aid, stop_loss="4790.0", take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    assert d["facts"]["net_pnl"] == "186.00"  # the profit is recorded exactly
    checks = {c["key"]: c for c in d["assessment"]["checks"]}
    assert checks["no_rule_warnings"]["result"] == "not_met"
    assert "per-trade limit" in checks["no_rule_warnings"]["evidence"]
    assert checks["risk_within_limit"]["result"] == "not_met"
    assert any("profitable, but" in o["text"] for o in d["observations"])
    assert d["assessment"]["outcome"]["outcome"] == "profit"


def test_missing_information_is_unavailable_not_failed() -> None:
    s, j, aid = setup()
    round_trip(s, aid)
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.broker.close_position(USER, aid, pid)
    s.tick("SBX", "4801.0", "4801.2")
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    checks = {c["key"]: c["result"] for c in d["assessment"]["checks"]}
    assert checks["risk_within_limit"] == "unavailable"  # no limit set
    assert checks["stop_not_widened"] == "unavailable"  # no stop to move
    assert checks["exit_by_plan"] == "unavailable"  # manual exit: only you know
    s_ = d["assessment"]["summary"]
    assert s_["of"] == 4 and "unavailable" in s_["text"]


def test_bigger_position_after_a_loss_is_a_question_not_a_label() -> None:
    s, j, aid = setup()
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    s.tick("SBX", "4800.1", "4800.3")
    s.broker.close_position(USER, aid, s.position(aid, "SBX")["id"])  # type: ignore[index]
    s.tick("SBX", "4790.0", "4790.2")  # a loss
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    s.tick("SBX", "4790.1", "4790.3")
    s.broker.close_position(USER, aid, s.position(aid, "SBX")["id"])  # type: ignore[index]
    s.tick("SBX", "4791.0", "4791.2")
    last = entries(j, aid)[0]
    d = j.entry(USER, last["id"])
    obs = [o for o in d["observations"] if o["kind"] == "pattern"]
    assert len(obs) == 1 and obs[0]["level"] == "question" and "Only you know" in obs[0]["text"]
    assert d["tag_ids"] == []  # nothing tagged on your behalf


# ----------------------------------------------------------------- reset and isolation
def test_account_reset_keeps_the_journal_and_separates_periods() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    j.save_review(USER, e["id"], {"lesson": "kept"}, True)
    s.broker.reset_account(USER, aid, True)
    assert entries(j, aid) == []  # the new period starts empty
    all_periods = j.list_entries(USER, {"account_id": aid, "period_id": "all"})
    assert [x["id"] for x in all_periods["entries"]] == [e["id"]]
    old = e["facts"]["period_id"]
    scope = j.list_entries(USER, {"account_id": aid, "period_id": old})["scope"]
    assert scope["archived"] is True and "archived" in scope["label"]
    assert j.entry(USER, e["id"])["review"]["lesson"] == "kept"


def test_other_users_cannot_see_or_touch_your_journal() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    note = j.add_note(USER, {"kind": "quick", "body": "private", "account_id": aid})
    pos_id = e["facts"]["position_id"]
    img = j.upload(USER, b"\x89PNG\r\n\x1a\n" + b"0" * 100, "image/png", {"position_id": pos_id})
    for call in (
        lambda: j.entry(OTHER, e["id"]),
        lambda: j.save_review(OTHER, e["id"], {"lesson": "x"}, True),
        lambda: j.list_entries(OTHER, {"account_id": aid}),
        lambda: j.update_note(OTHER, note["id"], {"body": "x"}),
        lambda: j.attachment_bytes(OTHER, img["id"]),
        lambda: j.chart(OTHER, e["id"]),
        lambda: j.create_plan(OTHER, aid, {"symbol": "SBX", "side": "buy", "plan": {}}),
        lambda: j.upload(OTHER, b"\x89PNG\r\n\x1a\n", "image/png", {"position_id": pos_id}),
    ):
        with pytest.raises(JournalError) as err:
            call()
        assert err.value.status == 404
    assert j.list_entries(OTHER, {})["entries"] == []
    assert j.notes(OTHER, {}) == []


def test_attachment_type_and_size_checks() -> None:
    s, j, aid = setup()
    round_trip(s, aid)
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    for data, mime in (
        (b"<svg onload=alert(1)>", "image/svg+xml"),
        (b"<html>", "image/png"),  # says PNG, isn't
        (b"\xff\xd8\xff" + b"0" * 10, "image/png"),
        (b"\x89PNG\r\n\x1a\n" + b"0" * (3 * 1024 * 1024), "image/png"),
    ):
        with pytest.raises(JournalError):
            j.upload(USER, data, mime, {"position_id": pid})
    ok = j.upload(
        USER,
        b"\xff\xd8\xff\xe0" + b"1" * 50,
        "image/jpeg",
        {
            "position_id": pid,
            "phase": "during",
            "source": "screenshot",
            "meta": json.dumps({"tf": "5m", "description": "retest"}),
        },
    )
    assert ok["phase"] == "during" and ok["meta"]["tf"] == "5m"
    assert j.attachment_bytes(USER, ok["id"])[1] == "image/jpeg"


# --------------------------------------------------------------- notes, sessions, days
def test_open_position_notes_carry_time_and_price() -> None:
    s, j, aid = setup()
    round_trip(s, aid)
    pid = s.position(aid, "SBX")["id"]  # type: ignore[index]
    s.tick("SBX", "4804.0", "4804.2")
    n = j.add_note(
        USER, {"kind": "position", "position_id": pid, "body": "At resistance, tempted to close"}
    )
    assert n["price"] == "4804.0" and n["sim_t"] == s.market.now
    assert j.open_position(USER, pid)["notes"][0]["id"] == n["id"]
    s.broker.close_position(USER, aid, pid)
    s.tick("SBX", "4805.0", "4805.2")
    (e,) = entries(j, aid)
    d = j.entry(USER, e["id"])
    kinds = [x["source"] for x in d["timeline"]]
    assert "journal" in kinds and "broker" in kinds
    assert entries(j, aid, q="tempted")[0]["id"] == e["id"]  # notes are searchable


def test_session_association_and_finishing_leaves_trading_alone() -> None:
    s, j, aid = setup()
    ses = j.start_session(USER, aid, {"objective": "Wait for confirmation"})
    with pytest.raises(JournalError):
        j.start_session(USER, aid, {})  # one active session at a time
    j.add_note(USER, {"kind": "session", "body": "Choppy market", "account_id": aid})
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    round_trip(s, aid)  # stays open
    done = j.finish_session(USER, ses["id"], {"went_well": "Waited", "learned": "patience"})
    assert done["status"] == "completed"
    assert done["summary"]["trades"] == 1 and len(done["notes"]) == 1
    assert s.position(aid, "SBX") is not None  # still open: finishing changed nothing


def test_calendar_uses_practice_dates_in_your_time_zone() -> None:
    s, j, aid = setup()
    # wall clock T0 = 2026-12-13 10:00 UTC; in Pacific/Auckland (UTC+13) that is the 13th 23:00
    j.update_prefs(USER, {"timezone": "Pacific/Auckland"})
    round_trip(s, aid)
    s.tick("SBX", "4800.5", "4800.7", dt_ms=3_600_000)  # +1h: the 14th, 00:00 in Auckland
    s.broker.close_position(USER, aid, s.position(aid, "SBX")["id"])  # type: ignore[index]
    s.tick("SBX", "4801.0", "4801.2")
    cal = j.calendar(USER, "2026-12", aid, None)
    days = {d["day"]: d for d in cal["days"] if d["trades"]}
    assert list(days) == ["2026-12-14"]
    assert days["2026-12-14"]["result"] in ("profit", "loss", "breakeven")
    assert cal["summary"]["trades"] == 1
    with pytest.raises(JournalError):
        j.update_prefs(USER, {"timezone": "Mars/Olympus"})


def test_daily_journal_without_trades_and_weekly_review() -> None:
    _s, j, _aid = setup()
    d = j.save_day(
        USER,
        "2026-12-13",
        {"before": {"objective": "Only observe"}, "after": {"learned": "Watching is practice too"}},
    )
    assert d["data"]["before"]["objective"] == "Only observe" and d["trades"] == []
    with pytest.raises(JournalError):
        j.save_day(USER, "2026-12-13", {"before": {"net_pnl": "5"}})
    w = j.save_week(USER, "2026-W50", {"improved": "patience", "next_focus": "stops"})
    assert w["answers"]["improved"] == "patience" and w["trades"] == 0


# --------------------------------------------------------------- analysis & objectives
def test_mistake_frequency_uses_reviewed_trades_as_denominator() -> None:
    s, j, aid = setup()
    for _ in range(8):
        round_trip(s, aid)
        s.broker.close_position(USER, aid, s.position(aid, "SBX")["id"])  # type: ignore[index]
        s.tick("SBX", "4801.0", "4801.2")
    es = entries(j, aid, sort="closed", dir="asc")
    assert len(es) == 8
    chased = next(t for t in j.tags(USER) if t["builtin"] == "chased")
    for i, e in enumerate(es[:6]):  # 6 reviewed, 2 never reviewed
        j.save_review(USER, e["id"], {"tag_ids": [chased["id"]] if i < 4 else []}, True)
    a = j.analysis(USER, aid, None)
    (row,) = a["mistakes"]
    assert (row["count"], row["of"]) == (4, 6)
    assert row["text"] == "Chased price was recorded in 4 of your 6 reviewed trades."
    sug = a["suggestion"]
    assert sug is not None and "4 of your last 6 reviewed trades" in sug["text"]
    obj = j.create_objective(
        USER, {"description": sug["description"], "tag_id": sug["tag_id"], "source": "suggested"}
    )
    assert obj["current"] is True and obj["source"] == "suggested"
    assert j.overview(USER, aid, None)["objective"]["id"] == obj["id"]
    j.update_prefs(USER, {"dismissed_suggestions": [sug["tag_id"]]})
    assert j.analysis(USER, aid, None)["suggestion"] is None


def test_small_samples_are_flagged() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    j.save_review(USER, e["id"], {}, True)
    a = j.analysis(USER, aid, None)
    assert a["insufficient"] is True and a["suggestion"] is None


# ------------------------------------------------------------------- playbook & export
def test_playbook_setups_starters_duplicate_and_trade_association() -> None:
    s, j, aid = setup()
    t = j.templates(USER, "setup")
    assert {x["key"] for x in t["starters"]} >= {"breakout_retest", "trend_pullback"}
    mine = j.duplicate_template(USER, "setup", "breakout_retest")
    copy = j.duplicate_template(USER, "setup", mine["id"])
    assert copy["name"].endswith("(copy)")
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    j.save_review(USER, e["id"], {"setup_id": mine["id"]}, True)
    det = j.setup_detail(USER, mine["id"])
    assert det["stats"]["trades"] == 1 and det["stats"]["net_pnl"] == "186.00"
    j.archive_template(USER, "setup", mine["id"], True)
    assert mine["id"] not in [x["id"] for x in j.templates(USER, "setup")["mine"]]
    assert entries(j, aid, setup_id=mine["id"])[0]["id"] == e["id"]


def test_export_formats_separate_facts_from_words() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (e,) = entries(j, aid)
    j.save_review(USER, e["id"], {"lesson": '=HYPERLINK("x")'}, True)
    body, mime = j.export(USER, "csv", aid, None)
    assert mime == "text/csv" and "'=HYPERLINK" in body and "broker_net_pnl" in body
    doc = json.loads(j.export(USER, "json", aid, None)[0])
    assert doc["entries"][0]["broker_record"]["net_pnl"] == "186.00"
    assert doc["entries"][0]["journal"]["review"]["lesson"].startswith("=HYPERLINK")
    md, _ = j.export(USER, "md", aid, None)
    assert "Broker record" in md


def test_legacy_browser_journal_is_imported_once() -> None:
    s, j, aid = setup()
    round_trip(s, aid, take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")
    (t,) = s.trades(aid)
    r = j.import_legacy(USER, [{"trade_id": t["id"], "note": "old note", "rating": "followed"}])
    assert r["imported"] == 1
    (e,) = entries(j, aid)
    assert e["status"] == "in_progress"
    assert j.entry(USER, e["id"])["review"] == {"notes": "old note", "plan_adherence": "followed"}
    assert j.import_legacy(USER, [{"trade_id": t["id"], "note": "again"}])["imported"] == 0


def test_list_filters_sorting_and_unknown_values() -> None:
    s, j, aid = setup()
    round_trip(s, aid, stop_loss="4790.0", take_profit="4810.0")
    s.tick("SBX", "4810.0", "4810.2")  # +0.90R
    round_trip(s, aid, take_profit="4810.0")  # no stop: R unknown
    s.tick("SBX", "4810.0", "4810.2")
    by_r = entries(j, aid, sort="r", dir="desc")
    assert [e["facts"]["r_multiple"] for e in by_r] == ["0.90", None]  # unknown goes last
    assert len(entries(j, aid, r_min="0")) == 1  # unknown R is not treated as 0
    assert len(entries(j, aid, outcome="profit")) == 2
    assert len(entries(j, aid, status="reviewed")) == 0
    with pytest.raises(JournalError):
        j.list_entries(USER, {"account_id": aid, "sort": "nope"})
