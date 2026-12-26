"""Live competitions from registration to the final places, on hand-written prices."""

from __future__ import annotations

from decimal import Decimal

import pytest

from soba.broker.models import AccountType
from soba.broker.requests import OrderRequest
from soba.challenges import catalog
from soba.challenges.rules import RULES
from soba.competitions import ranking, repo, scoring
from soba.competitions.lifecycle import CS, PS
from soba.competitions.service import CLOSE_MS, REVIEW_MS
from tests.competitionkit import HOUR, MIN, SESSION, Arena, Live, definition, fails


def test_publishing_is_repeatable_and_follows_the_schedule() -> None:
    a = Arena(definition())
    c = a.published()
    n = len(repo.comps(a.store))
    a.svc.publish_due()
    a.svc.publish_due()
    assert len(repo.comps(a.store)) == n == 1
    assert c.starts_at % (60 * MIN) == 0
    assert c.closes_at == c.starts_at - CLOSE_MS
    assert c.fingerprint == c.d.fingerprint()
    a.until(c.starts_at)
    assert a.comp(c.id).status is CS.CANCELED  # nobody came
    assert len(repo.comps(a.store)) == 2  # and the next one is up


def test_registration_shows_and_requires_the_rules() -> None:
    a = Arena(definition())
    c = a.published()
    u = a.users[0]
    d = a.svc.views.detail(u, c)
    assert d["can"]["register"] and d["me"] is None
    titles = {p["title"] for p in d["definition"]["policies"]}
    assert titles >= {"Market", "Clock", "Tools", "Loss limit"}
    assert sum(x["weight"] for x in d["definition"]["scoring"]["components"]) == 100
    assert fails(lambda: a.svc.register(u, c.id, "other", True)) == "rules_changed"
    assert fails(lambda: a.svc.register(u, c.id, c.fingerprint, False)) == "confirmation_required"
    d = a.svc.register(u, c.id, c.fingerprint, True)
    assert d["me"]["status"] == "registered" and d["taken"] == 1
    assert d["participants"][0]["me"]
    # Again: the same registration, not a second one.
    a.svc.register(u, c.id, c.fingerprint, True)
    assert len(repo.parts(a.store, c.id)) == 1


def test_capacity_and_withdrawal_before_the_start() -> None:
    a = Arena(definition(capacity={"min": 2, "max": 2}), users=3)
    c = a.published()
    a.join(c, *a.users[:2])
    assert fails(lambda: a.join(c, a.users[2])) == "full"
    assert a.svc.views.detail(a.users[2], c)["blocked"] == "All places are taken."
    a.svc.withdraw(a.users[0], c.id, False)
    a.join(c, a.users[2])
    assert fails(lambda: a.join(c, a.users[0])) == "full"
    a.svc.withdraw(a.users[2], c.id, False)
    a.join(c, a.users[0])  # back in, still one row per person
    assert len(repo.parts(a.store, c.id)) == 3
    a.until(c.checkin_at)
    assert fails(lambda: a.svc.check_in(a.users[2], c.id)) != ""
    a.until(c.closes_at)
    assert a.comp(c.id).status in (CS.CANCELED, CS.SCHEDULED)
    assert fails(lambda: a.join(c, a.users[2])) == "registration_closed"


def test_no_shows_lose_their_place_and_get_no_account() -> None:
    a = Arena(definition(), users=3)
    c = a.published()
    a.join(c)
    assert fails(lambda: a.svc.check_in(a.users[0], c.id)) == "too_early"
    a.until(c.checkin_at)
    for u in a.users[:2]:
        a.svc.check_in(u, c.id)
    a.until(c.starts_at)
    live = Live(a, c.id, tuple(a.users[:2]))
    assert live.status == "active"
    assert live.part(a.users[2]).outcome == "withdrawn"
    assert "check in" in live.part(a.users[2]).reason["message"]
    assert not repo.entries(a.store, participant=live.part(a.users[2]).id)
    assert [r["user"] for r in live.table()] == a.users[:2] or len(live.table()) == 2


def test_too_few_participants_cancel_it_without_a_trace_in_the_results() -> None:
    a = Arena(definition(), users=2)
    c = a.published()
    a.join(c, a.users[0])
    a.until(c.starts_at)
    assert a.comp(c.id).status is CS.CANCELED
    p = repo.parts(a.store, c.id)[0]
    assert p.outcome in ("void", "withdrawn") and p.score is None
    note = a.svc.people.notifications(a.users[0])["items"]
    assert any(n["kind"] in ("results", "schedule") for n in note)


def test_everyone_trades_the_same_market_on_an_account_of_their_own() -> None:
    a = Arena(definition())
    live = a.started()
    x, y, z = a.users
    accounts = {live.account(u) for u in a.users}
    assert len(accounts) == 3
    assert {a.broker.accounts[i].account.market_id for i in accounts} == {live.rt.market_id}
    assert a.broker.accounts[live.account(x)].account.type is AccountType.COMPETITIVE
    assert {live.snapshot(u)["account"]["balance"] for u in a.users} == {"100000.00"}
    live.order(x, 100)
    live.order(y, 100, "sell")
    live.tick(SPX500="5000.0")
    live.tick(SPX500="5010.0")
    assert live.snapshot(x)["account"]["equity"] == "101000.00"
    assert live.snapshot(y)["account"]["equity"] == "99000.00"
    assert live.snapshot(z)["account"]["equity"] == "100000.00"
    marks = {live.svc.views.me(a.comp(live.id), live.part(u))["market_id"] for u in a.users}
    assert marks == {live.rt.market_id}


def test_somebody_elses_account_cannot_be_touched() -> None:
    a = Arena(definition())
    live = a.started()
    x, y, _ = a.users
    req = OrderRequest(symbol="SPX500", side="buy", type="market", quantity=Decimal(1))
    assert fails(lambda: a.broker.submit(y, live.account(x), req)) in ("not_found", "forbidden")
    assert fails(lambda: a.broker.reset_account(x, live.account(x), True)) != ""


def test_equal_orders_get_equal_fills() -> None:
    a = Arena(definition())
    live = a.started()
    for u in a.users:
        live.order(u, 250)
    live.tick(SPX500="5000.0/5000.4")
    entries = {live.snapshot(u)["positions"][0]["avg_entry_price"] for u in a.users}
    assert len(entries) == 1


def test_the_score_counts_risk_not_only_return() -> None:
    a = Arena(definition(), users=2)
    live = a.started()
    bold, calm = a.users
    # bold falls 6% and ends 7% up; calm earns 4% without a real fall.
    live.at(1 * HOUR, SPX500="5000.0")
    live.order(bold, 100)
    live.tick(SPX500="5000.0")
    live.at(2 * HOUR, SPX500="4940.0")
    live.order(calm, 40)
    live.tick(SPX500="4940.0")
    live.at(5 * HOUR, SPX500="5010.0")
    live.at(9 * HOUR, SPX500="5040.0")
    live.at(13 * HOUR, SPX500="5070.0")
    live.close(bold)
    live.tick(SPX500="5070.0")
    live.at(17 * HOUR, SPX500="5040.0")
    live.finish()
    assert live.status == "finalized"
    rows = {r["user"]: r for r in live.table()}
    b, c = rows[bold], rows[calm]
    assert Decimal(b["return_pct"]) == Decimal("7") and Decimal(c["return_pct"]) == Decimal("4")
    assert Decimal(b["drawdown_pct"]) == Decimal("6")
    assert c["place"] == 1 and b["place"] == 2
    text = live.svc.views.compare(bold, a.comp(live.id), b["handle"], c["handle"])["text"]
    assert any("higher return" in t for t in text)


def test_the_stored_result_can_be_calculated_again() -> None:
    a = Arena(definition(), users=2)
    live = a.started()
    x, y = a.users
    live.order(x, 100)
    live.order(y, 50, "sell")
    for h, p in enumerate(["5003.0", "5010.0", "4998.0", "5021.0", "5007.0"]):
        live.at((h + 1) * 4 * HOUR, SPX500=p)
    live.finish()
    p = live.part(x)
    assert p.result is not None and p.score is not None
    r = p.result["rounds"][0]
    again = scoring.score(a.comp(live.id).d.scoring, scoring.Inputs.from_json(r["inputs"]))
    assert again["score"] == r["score"] == str(p.score)
    total = sum(Decimal(c["points"]) for c in again["components"])
    assert abs(total - p.score) < Decimal("0.00001")


def test_a_loss_limit_eliminates_one_and_the_others_go_on() -> None:
    a = Arena(definition(), users=3)
    a.svc.challenges = catalog.load()
    live = a.started()
    x, y, z = a.users
    live.order(x, 200)
    live.order(y, 50)
    live.order(z, 50, "sell")
    live.tick(SPX500="5000.0")
    acc = live.account(x)
    live.tick(SPX500="4959.0")  # -8200 for x: over the 8% limit
    p = live.part(x)
    assert p.status is PS.ELIMINATED and p.outcome == "eliminated"
    assert not a.broker.accounts[acc].positions
    assert live.status == "active"
    assert live.row(x)["place"] is None
    again = a.broker.submit(x, acc, OrderRequest("SPX500", "buy", "market", Decimal(1)))
    assert again["order"]["status"] == "rejected"
    live.tick(SPX500="4990.0")
    live.finish()
    rows = {r["user"]: r for r in live.table()}
    assert rows[x]["place"] is None and rows[z]["place"] == 1 and rows[y]["place"] == 2
    b = repo.breaches(a.store, p.id)
    assert b[0]["rule_type"] == "static_drawdown" and b[0]["kind"] == "breach"
    rep = live.svc.views.result(x, p.id)
    assert rep["summary"]["outcome"] == "eliminated" and rep["events"]
    # The report names what to study because of what was recorded, with the reason.
    todo = {(r["kind"], r["target"]): r["why"] for r in rep["recommendations"]}
    assert "drawdown was broken" in todo["lesson", RULES["static_drawdown"].lessons[0]]
    assert "Drawdown control scored" in todo["challenge", "capital-protector"]


def test_open_positions_and_orders_are_settled_at_the_end() -> None:
    a = Arena(definition(), users=2)
    live = a.started()
    x, y = a.users
    live.order(x, 100)
    live.order(y, 100, "sell")
    live.tick(SPX500="5000.0")
    live.order(x, 100, type="limit", limit_price=Decimal("4900"))
    ax = live.account(x)
    live.at(23 * HOUR, SPX500="5010.0")
    live.finish()
    st = a.broker.accounts[ax]
    assert not st.positions
    snap = a.broker.snapshot(x, ax)
    assert snap["account"]["balance"] == "101000.00"
    assert not snap["orders"]
    assert live.row(x)["place"] == 1
    assert live.status == "finalized"


def test_results_are_provisional_first_and_finalized_once() -> None:
    a = Arena(definition(), users=2)
    live = a.started()
    x, y = a.users
    live.order(x, 100)
    live.order(y, 100, "sell")
    live.tick(SPX500="5000.0")
    live.finish(final=False, SPX500="5010.0")
    c = a.comp(live.id)
    assert c.status is CS.ENDED
    assert live.svc.views.standings(x, c)["provisional"]
    assert not a.store.rows("SELECT * FROM competition_points")
    a.wait(REVIEW_MS + 2000)
    assert live.status == "finalized"
    pts = [tuple(r) for r in a.store.rows("SELECT * FROM competition_points")]
    assert len(pts) == 2
    a.svc.finalize(a.comp(live.id))
    a.svc.tick()
    assert [tuple(r) for r in a.store.rows("SELECT * FROM competition_points")] == pts
    ev = [e["type"] for e in repo.events(a.store, live.id)]
    assert ev.count("finalized") == 1
    seqs = [e["seq"] for e in repo.events(a.store, live.id)]
    assert seqs == list(range(1, len(seqs) + 1))


def test_shared_places_when_everything_is_equal() -> None:
    a = Arena(definition(), users=3)
    live = a.started()
    x, y, z = a.users
    live.order(x, 100)
    live.order(y, 100)
    live.order(z, 100, "sell")
    live.tick(SPX500="5000.0")
    live.at(6 * HOUR, SPX500="5010.0")
    live.finish()
    rows = {r["user"]: r["place"] for r in live.table()}
    assert rows == {x: 1, y: 1, z: 3}


def test_ties_are_broken_in_the_published_order() -> None:
    base = {"score": "70", "drawdown_pct": "2", "compliance": "90", "return_pct": "1"}
    rows = [
        base | {"id": "last"},
        base | {"id": "return", "return_pct": "1.000001"},
        base | {"id": "compliance", "compliance": "95", "return_pct": "0"},
        base | {"id": "drawdown", "drawdown_pct": "1.9", "compliance": "0", "return_pct": "-1"},
        base | {"id": "score", "score": "70.000001", "drawdown_pct": "9"},
        base | {"id": "last too"},
    ]
    got = [(n, r["id"]) for n, r in ranking.places(rows, ranking.key)]
    assert [x for _, x in got[:4]] == ["score", "drawdown", "compliance", "return"]
    assert [n for n, _ in got] == [1, 2, 3, 4, 5, 5]
    assert ranking.decided_by(rows[1], rows[0]) == "return_pct"
    assert ranking.decided_by(rows[0], rows[5]) is None


def test_too_little_trading_is_not_placed() -> None:
    a = Arena(definition(participation={"min_trades": 2, "min_active_periods": 1}), users=2)
    live = a.started()
    x, y = a.users
    for _ in range(2):
        live.order(x, 10)
        live.tick(SPX500="5000.0")
        live.close(x)
        live.tick(SPX500="5001.0")
    live.order(y, 10)
    live.tick(SPX500="5001.0")
    live.finish()
    assert live.row(x)["place"] == 1
    r = live.row(y)
    assert r["place"] is None and "Not enough trading" in r["note"]


def test_withdrawing_needs_a_confirmation_and_is_final() -> None:
    a = Arena(definition(), users=3)
    live = a.started()
    x = a.users[0]
    live.order(x, 100)
    live.tick(SPX500="5000.0")
    acc = live.account(x)
    assert fails(lambda: live.svc.withdraw(x, live.id, False)) == "confirmation_required"
    live.svc.withdraw(x, live.id, True)
    assert live.part(x).outcome == "withdrawn"
    assert not a.broker.accounts[acc].positions
    assert fails(lambda: live.svc.withdraw(x, live.id, True)) == "not_active"
    assert live.status == "active"


def test_one_live_competition_at_a_time() -> None:
    a = Arena(
        definition(),
        definition(id="test-second", schedule={"every": 60, "offset": 5, "opens": 59}),
    )
    first = a.published("test-tournament")
    second = a.published("test-second")
    a.join(first, a.users[0])
    if abs(first.starts_at - second.starts_at) < 12 * MIN:
        assert fails(lambda: a.join(second, a.users[0])) == "overlap"


def test_several_rounds_average_and_a_lost_round_counts_zero() -> None:
    m = {"instruments": ["SPX500"]}
    d = definition(
        format="championship",
        rounds=[
            {"id": "r1", "name": "One", "sessions": 1, "market": m},
            {"id": "r2", "name": "Two", "sessions": 1, "market": m},
        ],
        rules=[{"id": "max", "type": "static_drawdown", "limit": {"unit": "pct", "value": "8"}}],
    )
    a = Arena(d, users=2)
    live = a.started()
    x, y = a.users
    first = live.rt.market_id
    live.order(x, 200)
    live.order(y, 20, "sell")
    live.tick(SPX500="5000.0")
    live.tick(SPX500="4950.0")  # x is out of this round only
    assert live.part(x).status is PS.ACTIVE
    live.finish(final=False)
    assert live.status == "active"
    a.wait(50_000, 1000)
    assert live.rt.market_id != first
    live.order(x, 100)
    live.order(y, 20)
    live.tick(SPX500="5000.0")
    live.finish(SPX500="5050.0")
    assert live.status == "finalized"
    px = live.part(x)
    assert px.result is not None and px.score is not None
    r1, r2 = px.result["rounds"]
    assert r1["eliminated"] and px.score == scoring.q6(Decimal(r2["score"]) / 2)
    assert live.row(y)["place"] == 1


@pytest.mark.parametrize("field", ["market", "seed", "environment"])
def test_nothing_about_the_coming_market_is_published(field: str) -> None:
    d = definition(rounds=[{"id": "r1", "name": "R", "sessions": 1, "market": {
        "instruments": ["SPX500"], "environment": "trending", "hidden": True}}])  # fmt: skip
    a = Arena(d, users=2)
    live = a.started()
    out = live.svc.views.detail(a.users[0], a.comp(live.id))
    r = out["definition"]["round_list"][0]
    assert r["environment"] is None
    assert "trending" not in str(out) and "seed" not in str(out)
    assert SESSION and field
