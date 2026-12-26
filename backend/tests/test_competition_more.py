"""Matches, ratings, seasons, private competitions, integrity, recovery and leaderboards."""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

import pytest

from soba.broker.requests import OrderRequest
from soba.broker.store import Store
from soba.competitions import repo
from soba.competitions.lifecycle import CS, PS
from soba.competitions.rating import Rating, division, provisional, update
from soba.competitions.seasons import points, quarter
from soba.competitions.service import HOLD_MS
from tests.brokerkit import Wall
from tests.competitionkit import ADMIN, HOUR, Arena, Live, definition, fails

DUEL = definition(format="duel")
DAY = 86_400_000


def match(a: Arena, x: str, y: str) -> Live:
    d = a.svc.official["test-duel"]
    a.svc.duels.join(x, d.id, d.fingerprint(), True)
    a.svc.duels.join(y, d.id, d.fingerprint(), True)
    for _ in range(100):  # far ratings are only paired after a while
        cid = a.svc.duels.status(x)["match"]
        if cid:
            break
        a.svc.duels.status(y)
        a.wait(2000)
    assert cid
    a.wait(16_000, 1000)
    return Live(a, cid, (x, y))


def play(a: Arena, winner: str, loser: str) -> Live:
    live = match(a, winner, loser)
    live.order(winner, 100)
    live.order(loser, 100, "sell")
    live.tick(SPX500="5000.0")
    live.at(5 * HOUR, SPX500="5010.0")
    live.finish()
    return live


# ------------------------------------------------------------------------------------- duels
def test_a_match_pairs_two_waiting_people_and_nobody_else() -> None:
    a = Arena(DUEL)
    x, y, z = a.users
    d = DUEL
    s = a.svc.duels.join(x, d.id, d.fingerprint(), True)
    assert s["waiting"] and s["match"] is None and s["others"] == 0
    a.wait(5000)
    assert not repo.comps(a.store)  # nobody there: no match, no invented opponent
    assert fails(lambda: a.svc.duels.join(y, d.id, "other", True)) == "rules_changed"
    a.svc.duels.join(y, d.id, d.fingerprint(), True)
    s = a.svc.duels.status(x)
    assert not s["waiting"] and s["match"]
    assert fails(lambda: a.svc.visible(z, s["match"])) == "not_found"


def test_who_stops_asking_leaves_the_queue() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    a.svc.duels.join(x, DUEL.id, DUEL.fingerprint(), True)
    a.wait(40_000)
    a.svc.duels.join(y, DUEL.id, DUEL.fingerprint(), True)
    a.wait(1000)
    assert a.svc.duels.status(y)["waiting"] and not repo.comps(a.store)


def test_a_finished_match_changes_both_ratings_once() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    live = play(a, x, y)
    assert live.status == "finalized"
    rx, ry = (a.svc.duels.overview(u) for u in (x, y))
    want = update(Rating(), Rating(), 1.0)
    # Two new players, worked out from Glickman's paper independently of this code.
    assert round(want.rating, 1) == 1662.3 and round(want.rd, 1) == 290.3
    assert rx["rating"] == round(want.rating) and rx["matches"] == ry["matches"] == 1
    assert rx["wins"] == 1 and ry["losses"] == 1
    assert rx["rating"] - 1500 == 1500 - ry["rating"]
    before = [tuple(r) for r in a.store.rows("SELECT * FROM competition_ratings")]
    c = a.comp(live.id)
    a.svc.finalize(c)
    with a.store.tx():
        a.svc.duels.rate(c, repo.parts(a.store, c.id))  # the same completion again
    assert [tuple(r) for r in a.store.rows("SELECT * FROM competition_ratings")] == before
    h = a.svc.duels.history(x)
    assert len(h) == 1 and h[0]["outcome"] == "win" and "user" not in str(h[0]["opponent"])


def test_leaving_a_match_loses_it_and_ends_it_for_both() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    live = match(a, x, y)
    live.order(x, 100)
    live.order(y, 10)
    live.tick(SPX500="5000.0")
    live.tick(SPX500="5040.0")
    a.svc.withdraw(x, live.id, True)
    a.wait(70_000)
    assert live.status == "finalized"
    assert a.svc.duels.overview(y)["wins"] == 1 and a.svc.duels.overview(x)["losses"] == 1


def test_a_match_without_trades_is_no_contest() -> None:
    a = Arena(DUEL)
    live = match(a, *a.users[:2])
    live.finish()
    assert live.status == "finalized"
    assert a.svc.duels.overview(a.users[0])["matches"] == 0


def test_the_same_pair_is_limited_per_day() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    for _ in range(3):
        play(a, x, y)
    d = DUEL
    a.svc.duels.join(x, d.id, d.fingerprint(), True)
    a.svc.duels.join(y, d.id, d.fingerprint(), True)
    a.wait(20_000, 5000)
    assert a.svc.duels.status(x)["match"] is None


def test_divisions_follow_the_rating() -> None:
    assert provisional(4, 80) and division(Rating(1700, 200), 3)["label"] == "Provisional"
    assert division(Rating(1500, 90), 10)["name"] == "Gold"
    d = division(Rating(1590, 90), 10)
    assert d["label"] == "Gold I" and d["next"] == {
        "label": "Platinum III", "points": 10, "note": "",
    }  # fmt: skip
    assert division(Rating(1900, 115), 10)["name"] == "Platinum"  # too uncertain for Diamond
    assert division(Rating(2300, 60), 60)["label"] == "Grandmaster"


# ----------------------------------------------------------------------------------- seasons
def test_season_points_and_archive() -> None:
    assert points(Decimal(1), 1, 11) == 100 and points(Decimal(1), 11, 11) == 20
    assert points(Decimal(1), 1, 1) == 20
    a = Arena(definition(), users=3)
    x, y, z = a.users
    live = a.started()
    live.order(x, 100)
    live.order(y, 20)
    live.order(z, 100, "sell")
    live.tick(SPX500="5000.0")
    live.at(5 * HOUR, SPX500="5010.0")
    live.finish()
    sid = a.comp(live.id).season_id
    assert sid is not None
    table = a.svc.seasons.standings(sid)
    assert [(r["user"], r["rank"], r["points"]) for r in table] == [
        (x, 1, Decimal(100)), (y, 2, Decimal(60)), (z, 3, Decimal(20)),
    ]  # fmt: skip
    _, _, end = quarter(a.wall.ms)
    a.wall.ms = end + 1000
    a.wait(3000, 1000)
    now = a.svc.seasons.current()
    assert now["id"] != sid and now["number"] == 2
    old = a.svc.seasons.get(sid)
    assert old["status"] == "archived"
    kept = a.svc.seasons.archive(sid)
    assert kept is not None and [r["user"] for r in kept] == [x, y, z]
    page = a.svc.boards.page(x, f"season:{sid}")
    assert page["me"]["rank"] == 1 and "archived" in page["method"]
    assert a.svc.boards.page(x, f"season:{now['id']}")["total"] == 0
    notes = a.svc.people.notifications(x)["items"]
    assert sum(1 for n in notes if n["kind"] == "season") == 1


# --------------------------------------------------------------------------------- assessments
def test_assessments_count_the_best_attempt_and_limit_the_number() -> None:
    d = definition(format="assessment", attempts=2)
    a = Arena(d, users=2)
    x, y = a.users
    a.svc.tick()
    c = repo.comps(a.store)[0]
    for price in ("5020.0", "5005.0"):
        a.svc.start_solo(x, c.id, c.fingerprint, True)
        live = Live(a, c.id, (x,))
        live.order(x, 100)
        live.tick(SPX500="5000.0")
        live.at(5 * HOUR, SPX500=price)
        live.finish()
        a.wait(10_000, 1000)
    assert fails(lambda: a.svc.start_solo(x, c.id, c.fingerprint, True)) == "no_attempts"
    page = a.svc.boards.page(y, f"assessment:{d.id}")
    scores = [p.score for p in repo.parts(a.store, c.id)]
    assert page["total"] == 1 and page["rows"][0]["tries"] == 2 and page["me"] is None
    assert None not in scores and page["rows"][0]["value"] == round(float(max(scores)), 1)  # type: ignore[type-var,arg-type]
    pts = a.svc.seasons.results(a.svc.seasons.current()["id"], x)[x]
    assert len(pts) == 1 and Decimal(pts[0]["points"]) == max(scores)  # type: ignore[type-var]
    assert len({m.market_id for m in a.markets}) == 2  # never the same market twice


# ----------------------------------------------------------------------------------- private
CFG = {"name": "Friday club", "instruments": ["SPX500"], "start_in": 15, "participants": 5,
       "require_stop": False, "risk_per_trade": 0}  # fmt: skip


def test_private_competitions_need_the_code_and_change_no_rating() -> None:
    a = Arena(DUEL, users=3)
    x, y, z = a.users
    out = a.svc.private.create(x, CFG)
    code, cid = out["code"], out["id"]
    assert len(code) == 8 and out["me"]["status"] == "registered" and not out["ranked"]
    assert fails(lambda: a.svc.visible(y, cid)) == "not_found"
    assert fails(lambda: a.svc.register(y, cid, a.comp(cid).fingerprint, True)) == "not_found"
    assert fails(lambda: a.svc.private.lookup(y, "WRONGONE")) == "not_found"
    assert cid not in [i["id"] for i in a.svc.views.catalog(z)["items"]]
    seen = a.svc.private.lookup(y, code.lower())
    assert seen["code"] is None and seen["definition"]["rule_list"]
    a.svc.private.join(y, code, a.comp(cid).fingerprint, True)
    c = a.comp(cid)
    a.until(c.checkin_at)
    for u in (x, y):
        a.svc.check_in(u, cid)
    a.until(c.starts_at)
    live = Live(a, cid, (x, y))
    live.order(x, 5)
    live.order(y, 5, "sell")
    live.tick(SPX500="5000.0")
    live.at(5 * HOUR, SPX500="5010.0")
    live.finish()
    assert live.status == "finalized" and live.row(x)["place"] == 1
    for t in ("competition_ratings", "competition_rating_history", "competition_points"):
        assert not a.store.rows(f"SELECT * FROM {t}")
    assert a.svc.boards.page(x, "risk")["total"] == 0
    from soba.competitions import awards

    assert not any(awards.facts(a.store, x).values())


@pytest.mark.parametrize(
    "bad",
    [{"balance": "1"}, {"participants": 99}, {"max_loss": 90}, {"instruments": ["NOPE"]},
     {"name": "x"}, {"ranked": True}, {"instruments": []}, {"max_loss": "NaN"}],
)  # fmt: skip
def test_private_settings_are_checked(bad: dict[str, Any]) -> None:
    a = Arena(DUEL)
    assert fails(lambda: a.svc.private.create(a.users[0], CFG | bad)) == "invalid_config"


def test_the_owner_can_remove_somebody_before_the_start() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    out = a.svc.private.create(x, CFG)
    fp = a.comp(out["id"]).fingerprint
    a.svc.private.join(y, out["code"], fp, True)
    h = a.svc.people.public(y)["handle"]
    assert fails(lambda: a.svc.private.remove(y, out["id"], h)) == "not_allowed"
    a.svc.private.remove(x, out["id"], h)
    assert fails(lambda: a.svc.private.join(y, out["code"], fp, True)) == "removed"


# --------------------------------------------------------------------------------- integrity
def mirrored(a: Arena) -> Live:
    live = a.started()
    x, y, z = a.users
    live.order(z, 10)
    live.tick(SPX500="5000.0")
    for i in range(7):
        side = "buy" if i % 2 else "sell"
        for u in (x, y):
            live.order(u, 10 + i, side)
        live.tick(60_000, SPX500=f"{5000 + i}.0")
    live.at(8 * HOUR, SPX500="5010.0")
    live.finish()
    return live


def test_mirrored_orders_wait_for_a_person() -> None:
    a = Arena(definition())
    live = mirrored(a)
    x, y, z = a.users
    assert live.status == "under_review"
    assert not a.store.rows("SELECT * FROM competition_points")
    assert fails(lambda: a.svc.integrity.queue(x)) == "not_found"
    q = a.svc.integrity.queue(ADMIN)
    assert {f["kind"] for f in q["flags"]} == {"mirrored_orders"} and len(q["flags"]) == 2
    assert fails(lambda: a.svc.integrity.decide(ADMIN, 1, "dismiss", "no")) == "reason_required"
    ids = {f["participant_id"]: f["id"] for f in q["flags"]}
    a.svc.integrity.decide(ADMIN, ids[live.part(x).id], "dismiss", "x traded first, checked")
    a.svc.integrity.decide(ADMIN, ids[live.part(y).id], "uphold", "copied every order of x")
    a.wait(2000)
    assert live.status == "finalized"
    rows = {r["user"]: r for r in live.table()}
    assert rows[y]["place"] is None and rows[y]["outcome"] == "disqualified"
    assert {rows[x]["place"], rows[z]["place"]} == {1, 2}
    log = a.svc.integrity.audit(ADMIN)
    assert {e["action"] for e in log} >= {"flag.dismiss", "flag.uphold", "participant.disqualify"}
    with pytest.raises(Exception, match="append only"):
        a.store.execute("DELETE FROM competition_audit")
    # The appeal: a person decides again, and the calculated result comes back unchanged.
    p = live.part(y)
    assert fails(lambda: a.svc.integrity.appeal(x, p.id, "x" * 30)) == "not_found"
    a.svc.integrity.appeal(y, p.id, "We were sitting in the same class and followed the teacher.")
    assert fails(lambda: a.svc.integrity.appeal(y, p.id, "x" * 30)) == "already_appealed"
    aid = a.svc.integrity.queue(ADMIN)["appeals"][0]["id"]
    score = p.score
    a.svc.integrity.decide_appeal(ADMIN, aid, True, "confirmed by the class teacher")
    p = live.part(y)
    assert p.status is PS.FINALIZED and p.score == score and p.place is not None
    assert len(a.store.rows("SELECT * FROM competition_points")) == 3


def test_an_undecided_review_ends_after_a_week() -> None:
    a = Arena(definition())
    live = mirrored(a)
    a.wall.ms += HOLD_MS + 1000
    a.wait(3000, 1000)
    assert live.status == "finalized"


def test_reported_names() -> None:
    a = Arena(DUEL)
    x, y, _ = a.users
    p = a.svc.people
    assert p.public(x)["name"].startswith("Trader ")
    p.update(x, {"username": "Karim_K"})
    assert fails(lambda: p.update(y, {"username": "kar1mk"})) == "name_taken"
    for bad in ("ab", "1abc", "a b c", "<b>x</b>", "\u041aarim"):
        assert fails(lambda n=bad: p.update(y, {"username": n})) == "invalid_name"  # type: ignore[misc]
    assert fails(lambda: p.update(y, {"username": "S0BA_team"})) == "reserved_name"
    assert fails(lambda: p.update(x, {"username": "Another"})) == "renamed_recently"
    a.svc.integrity.report_name(y, p.public(x)["handle"], "That is my teacher's name")
    f = a.svc.integrity.queue(ADMIN)["flags"][0]
    a.svc.integrity.decide(ADMIN, f["id"], "uphold", "confirmed impersonation")
    assert p.public(x)["name"].startswith("Trader ")


# ----------------------------------------------------------------------------------- privacy
def test_public_data_never_carries_private_data() -> None:
    a = Arena(DUEL)
    x, y, z = a.users
    live = play(a, x, y)
    a.svc.people.update(x, {"visibility": "limited"})
    hx, hy = (a.svc.people.public(u)["handle"] for u in (x, y))
    assert a.svc.views.profile(z, hx).keys() == {
        "handle", "name", "avatar", "me", "visibility", "hidden",
    }  # fmt: skip
    assert not a.svc.views.profile(x, hx)["hidden"]
    shown = [
        a.svc.views.profile(z, hy), a.svc.views.standings(x, a.comp(live.id)),
        a.svc.boards.page(z, "rating"), a.svc.duels.history(x),
        a.svc.views.detail(x, a.comp(live.id)),
    ]  # fmt: skip
    text = json.dumps(shown)
    accounts = [r["account_id"] for r in a.store.rows("SELECT account_id FROM competition_entries")]
    for secret in (*a.users, *accounts):
        assert f'"{secret}"' not in text
    p = live.part(y)
    assert fails(lambda: a.svc.views.result(x, p.id)) == "not_found"


# ---------------------------------------------------------------------------------- recovery
def test_a_restart_continues_everybody_from_the_same_moment(tmp_path: Any) -> None:
    db, wall = tmp_path / "b.db", Wall()
    a = Arena(definition(), users=2, store=Store(str(db)), wall=wall)
    live = a.started()
    x, y = a.users
    live.order(x, 100)
    live.order(y, 50, "sell")
    live.tick(SPX500="5000.0")
    live.at(3 * HOUR, SPX500="5010.0")
    sim, inst = live.rt.sim_now_ms, live.rt.instance
    before = {u: live.snapshot(u)["account"]["equity"] for u in a.users}
    a.store.close()
    wall.ms += 120_000
    b = Arena(definition(), users=2, store=Store(str(db)), wall=wall)
    b.svc.recover()
    again = Live(b, live.id, live.who)
    assert again.status == "active"
    assert again.rt.sim_now_ms == sim and again.rt.instance == inst
    assert again.rt.market_id == live.rt.market_id
    again.rt.quoted["SPX500"] = "5010.0"
    again.tick(SPX500="5010.0")
    assert {u: again.snapshot(u)["account"]["equity"] for u in b.users} == before
    again.finish()
    assert again.status == "finalized" and again.row(x)["place"] == 1
    kinds = [e["type"] for e in repo.events(b.store, live.id)]
    assert "paused" in kinds and "resumed" in kinds


def test_a_long_outage_cancels_for_everybody(tmp_path: Any) -> None:
    db, wall = tmp_path / "b.db", Wall()
    a = Arena(definition(), users=2, store=Store(str(db)), wall=wall)
    live = a.started()
    live.order(a.users[0], 100)
    live.tick(SPX500="5000.0")
    a.store.close()
    wall.ms += 60 * 60_000
    b = Arena(definition(), users=2, store=Store(str(db)), wall=wall)
    b.svc.recover()
    b.wait(2000)
    c = b.comp(live.id)
    assert c.status is CS.CANCELED and "longer than the rules" in c.data["why"]["message"]
    ps = repo.parts(b.store, c.id)
    assert {p.outcome for p in ps} == {"void"} and all(p.place is None for p in ps)
    assert not b.store.rows("SELECT * FROM competition_points")
    for e in (e for p in ps for e in repo.entries(b.store, participant=p.id)):
        assert e.status == "void" and not b.broker.accounts[e.account_id].positions


def test_a_failed_batch_changes_nobody_and_is_repeated(monkeypatch: Any) -> None:
    a = Arena(definition(), users=2)
    live = a.started()
    x, y = a.users
    live.order(x, 100)
    live.order(y, 100, "sell")
    real = a.store.save_account if hasattr(a.store, "save_account") else None
    equity = {u: live.snapshot(u)["account"]["equity"] for u in a.users}
    from soba.competitions import repo as r

    calls = {"n": 0}
    set_room = r.set_room

    def broken(*args: Any, **kw: Any) -> None:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("disk")
        set_room(*args, **kw)

    monkeypatch.setattr("soba.competitions.repo.set_room", broken)
    with pytest.raises(RuntimeError):
        live.tick(SPX500="5010.0")
    assert {u: live.snapshot(u)["account"]["equity"] for u in a.users} == equity
    assert not live.snapshot(x)["positions"]
    assert live.status == "paused_by_system"
    again = OrderRequest("SPX500", "buy", "market", Decimal(1))
    out = a.broker.submit(x, live.account(x), again)
    assert out["order"]["status"] == "rejected"
    a.svc.step(live.room)
    assert live.status == "active"
    assert live.snapshot(x)["positions"] and live.snapshot(y)["positions"]
    assert real is None or callable(real)


def test_a_stalled_server_extends_the_round_for_everybody() -> None:
    """Real engine and clock: a laptop that slept for two minutes must not skip the market."""
    from soba.competitions import markets
    from tests.conftest import SECRET

    a = Arena(definition(speed=60), users=2)
    a.svc.builder = lambda d, i, mid, solo, until: markets.build(  # type: ignore[assignment]
        d, i, mid, SECRET, a.hub, a.wall, until
    )
    live = a.started()
    for _ in range(5):
        a.wall.ms += 1000
        a.svc.pump()
    sim, ends = live.room.row.sim, a.comp(live.id).ends_at
    a.wall.ms += 120_000
    a.svc.pump()
    assert live.room.row.sim - sim < 5_000
    assert a.comp(live.id).ends_at == ends + 120_000
    a.wall.ms += 1000
    a.svc.pump()
    assert sim < live.room.row.sim <= sim + 65_000
    a.wall.ms += 31 * 60_000
    a.svc.pump()
    assert a.comp(live.id).status is CS.CANCELED


# ------------------------------------------------------------------------------ leaderboards
def test_a_large_leaderboard_is_paged_and_rebuilt_from_the_records() -> None:
    a = Arena(DUEL, users=1)
    n = 10_000
    with a.store.tx():
        for i in range(n):
            u = f"p-{i:05}"
            a.store.add_user(u, f"t-{i}", 0)
            a.store.execute(
                "INSERT INTO competition_ratings VALUES (?,?,?,?,?,?,?,?,?,?)",
                (u, 1000 + (i * 7919) % 1500, 80, 0.06, 20, 10, 10, 0, None, a.wall.ms),
            )
    page = a.svc.boards.page("p-00042", "rating", offset=9950, limit=100)
    assert page["total"] == n and len(page["rows"]) == 50
    assert page["me"]["me"] and page["me"]["rank"] <= n
    ranks = [r["rank"] for r in page["rows"]]
    assert ranks == sorted(ranks)
    first = a.svc.boards.page("p-00042", "rating")["rows"]
    a.svc.boards.cache.clear()
    assert a.svc.boards.page("p-00042", "rating")["rows"] == first
    gold = a.svc.boards.page("p-00042", "rating", division="Gold")
    assert 0 < gold["total"] < n and {r["division"] for r in gold["rows"]} == {"Gold"}
    assert fails(lambda: a.svc.boards.page("p-1", "rating", limit=1000)) == "invalid_page"
    assert fails(lambda: a.svc.boards.page("p-1", "nope")) == "not_found"
    few = a.svc.boards.page("p-00001", "rating", members={"p-00001", "p-00002"})
    assert few["total"] == 2  # what a friends leaderboard would use


def test_movement_compares_with_the_start_of_the_day() -> None:
    a = Arena(definition(format="assessment", attempts=5), users=2)
    x, y = a.users
    a.svc.tick()
    c = repo.comps(a.store)[0]

    def run(u: str, price: str) -> None:
        a.svc.start_solo(u, c.id, c.fingerprint, True)
        live = Live(a, c.id, (u,))
        live.order(u, 100)
        live.tick(SPX500="5000.0")
        live.at(5 * HOUR, SPX500=price)
        live.finish()
        a.wait(8000, 1000)

    board = "assessment:test-assessment"
    run(x, "5010.0")
    run(y, "5005.0")
    a.wall.ms += DAY
    a.svc.tick()
    assert a.svc.boards.page(y, board)["me"]["move"] == 0
    run(y, "5050.0")
    page = a.svc.boards.page(y, board)
    assert page["me"]["rank"] == 1 and page["me"]["move"] == 1
    assert page["rows"][1]["move"] == -1
