"""Attempts from start to report: life cycle, phases, persistence, restarts, isolation, custom
templates. Prices are hand-made except where a test says it uses a real market."""

from __future__ import annotations

import sqlite3
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from soba.broker.errors import BrokerError
from soba.broker.models import AccountType, RiskSettings
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.challenges import catalog, custom, lifecycle
from soba.challenges import schema as s
from soba.challenges.lifecycle import OUTCOMES, TRANSITIONS, InvalidLifecycle, Status
from soba.challenges.markets import build
from soba.challenges.service import MAX_OPEN, Challenges, ConfigRejected
from soba.streaming.hub import Hub
from tests.brokerkit import OTHER, USER, Wall
from tests.challengekit import DAY, MIN, QUOTES, Env, FakeRuntime, Kit, amount, definition, rule
from tests.conftest import SECRET

TARGET = {"id": "tgt", "type": "profit_target", "target": amount(1000)}
LOSS = rule("static_drawdown", limit=amount(1000))


def refused(code: str, fn: Any, *a: Any, **kw: Any) -> BrokerError:
    with pytest.raises(BrokerError) as e:
        fn(*a, **kw)
    assert e.value.code == code, e.value
    return e.value


def phases(n: int, **kw: Any) -> s.Definition:
    ps = [
        {
            "id": f"p{i + 1}",
            "name": f"Part {i + 1}",
            "max_days": 5,
            "rules": [LOSS],
            "objectives": [TARGET],
        }
        for i in range(n)
    ]
    return definition(**kw, phases=ps)


def win(k: Kit) -> None:
    k.buy(100)
    k.close("5010.0")


# ---------------------------------------------------------------------------- state machine
def test_every_transition_is_checked() -> None:
    for old in Status:
        for new in Status:
            if new in TRANSITIONS[old]:
                lifecycle.check(old, new)
            else:
                with pytest.raises(InvalidLifecycle):
                    lifecycle.check(old, new)
    for end in OUTCOMES:  # an ended attempt can only be filed away
        assert TRANSITIONS[end] == {Status.ARCHIVED}


def test_start_creates_attempt_account_and_market_together() -> None:
    k = Kit(definition([LOSS], balance="50000"), begin=False)
    v = k.view()
    assert v["status"] == "ready" and v["number"] == 1 and v["version"] == 1
    acc = k.broker.accounts[k.acc].account
    assert acc.type is AccountType.CHALLENGE and acc.initial_balance == 50000
    assert acc.market_id == k.rt.market_id
    # nothing can be traded before Begin, and nothing after the attempt ended
    assert "hasn't begun" in k.order(quantity=1)["order"]["reject_message"]
    k.svc.begin(USER, k.aid)
    k.svc.begin(USER, k.aid)  # a double click
    assert k.status == "active" and len(k.events("challenge.started")) == 1


def test_start_is_idempotent_and_atomic() -> None:
    k = Kit(definition([LOSS]))
    key = k.store.row("SELECT client_key FROM challenge_attempts")["client_key"]  # type: ignore[index]
    again = k.svc.start(USER, k.d.id, 1, True, key)
    assert again["id"] == k.aid
    k.svc.official["other"] = definition([LOSS], id="other")
    refused("idempotency_mismatch", k.svc.start, USER, "other", 1, True, key)

    # a failure in the middle leaves nothing behind: no attempt, account or market
    rt = FakeRuntime(k.d, 0, k.start, QUOTES)
    before = len(k.broker.accounts)
    k.store.execute(
        "CREATE TEMP TRIGGER boom BEFORE INSERT ON challenge_phases BEGIN "
        "SELECT RAISE(ABORT, 'disk full'); END"
    )
    with pytest.raises(sqlite3.Error):
        k.svc.start(USER, "other", 1, True, "key-other", runtime=rt)  # type: ignore[arg-type]
    k.store.execute("DROP TRIGGER boom")
    n = k.store.row("SELECT COUNT(*) AS n FROM challenge_attempts")
    assert n is not None and n["n"] == 1
    assert len(k.broker.accounts) == before and rt.market_id not in k.broker.markets
    assert rt.market_id not in {m.market_id for m in k.env.registry}
    v = k.svc.start(USER, "other", 1, True, "key-other", runtime=rt)  # type: ignore[arg-type]
    assert v["status"] == "ready"


def test_start_conditions() -> None:
    env = Env()
    d = definition([LOSS])
    env.svc.official = {d.id: d} | {f"c{i}": definition([LOSS], id=f"c{i}") for i in range(5)}
    go = env.svc.start
    refused("version_changed", go, USER, d.id, 2, True, "k1")
    refused("confirmation_required", go, USER, d.id, 1, False, "k1")
    refused("not_found", go, USER, "nope", 1, True, "k1")
    for i in range(MAX_OPEN):
        rt: Any = FakeRuntime(d, 0, 0, QUOTES)
        go(USER, f"c{i}", 1, True, f"k{i}", runtime=rt)
    refused("already_open", go, USER, "c0", 1, True, "x")
    refused("too_many_open", go, USER, d.id, 1, True, "x")


# ----------------------------------------------------------------------------- suspend
def test_suspend_stops_time_and_trading_until_resume() -> None:
    k = Kit(definition([LOSS]))
    k.buy(10)
    k.svc.suspend(USER, k.aid)
    k.svc.suspend(USER, k.aid)
    assert k.status == "suspended" and k.rt.clock.paused
    assert "paused" in k.order(quantity=1)["order"]["reject_message"]
    k.svc.resume(USER, k.aid)
    assert k.status == "active" and not k.rt.clock.paused
    assert k.order(quantity=1)["order"]["status"] == "pending"


def test_suspend_policies() -> None:
    k = Kit(definition([LOSS], clock={"speeds": [60], "default_speed": 60, "suspend": "flat_only"}))
    k.buy(10)
    refused("suspend_needs_flat", k.svc.suspend, USER, k.aid)
    k.close("5000.0")
    assert k.svc.suspend(USER, k.aid)["status"] == "suspended"
    never = {"speeds": [60], "default_speed": 60, "suspend": "never", "offline": "continue"}
    k = Kit(definition([LOSS], clock=never))
    refused("suspend_not_allowed", k.svc.suspend, USER, k.aid)
    refused("speed_not_allowed", k.svc.set_speed, USER, k.aid, 300)


def test_idle_attempt_pauses_itself_only_when_flat() -> None:
    k = Kit(definition([LOSS]))
    k.buy(10)
    k.env.wall.ms += 10 * MIN
    k.tick(SPX500="5000.0")
    assert k.status == "active"  # a position stays open: the market and the rules go on
    k.close("5000.0")
    for _ in range(3):
        k.env.wall.ms += 2 * MIN
        k.tick(SPX500="5000.0")
    assert k.status == "suspended"


def test_offline_position_can_breach_and_report_is_waiting() -> None:
    clock = {"speeds": [60], "default_speed": 60, "offline": "continue"}
    k = Kit(definition([LOSS], clock=clock))
    k.buy(100)
    k.env.wall.ms += 60 * MIN  # nobody connected
    k.tick(SPX500="4985.0")
    assert k.status == "failed" and k.report()["outcome"]["status"] == "failed"


# ----------------------------------------------------------------------------- withdraw
def test_withdraw_closes_and_is_final() -> None:
    k = Kit(definition([LOSS]))
    k.buy(100)
    k.order(quantity=1, type="limit", limit_price="4000.0")
    refused("confirmation_required", k.svc.withdraw, USER, k.aid, False)
    v = k.svc.withdraw(USER, k.aid, True)
    assert v["status"] == "withdrawn" and v["reason_code"] == "withdrawn"
    assert k.svc.withdraw(USER, k.aid, True)["status"] == "withdrawn"
    assert not k.breaches()
    snap = k.broker.snapshot(USER, k.acc)
    assert not snap["positions"] and not snap["orders"]
    refused("not_running", k.svc.resume, USER, k.aid)
    k.svc.archive(USER, k.aid)
    assert k.status == "archived" and k.view()["outcome"] == "withdrawn"
    assert k.svc.history(USER)["total"] == 0 and k.svc.history(USER, archived=True)["total"] == 1


def test_ended_account_refuses_everything_and_survives_as_history() -> None:
    k = Kit(definition([], [TARGET]))
    win(k)
    assert k.status == "passed"
    assert k.order(quantity=1)["order"]["status"] == "rejected"
    with pytest.raises(BrokerError):
        k.broker.reset_account(USER, k.acc, Decimal(100_000), None)
    trades = k.svc.trades(USER, k.aid, 1)
    assert len(trades) == 1 and trades[0]["net_pnl"] == "1000.00"


# ------------------------------------------------------------------------- multiple phases
def test_two_phases_use_new_accounts_and_keep_the_first() -> None:
    k = Kit(phases(2))
    win(k)
    v = k.view()
    assert v["status"] == "awaiting_next_phase" and v["phases_passed"] == 1 and not v["outcome"]
    first = k.broker.snapshot(USER, k.acc)
    k.svc.next_phase(USER, k.aid, runtime=k.runtime(1))  # type: ignore[arg-type]
    v = k.svc.next_phase(USER, k.aid)  # a double click opens no third account
    assert v["status"] == "ready" and v["phase"] == 2 and len(v["phase_list"]) == 2
    acc2 = v["phase_list"][1]["account_id"]
    assert acc2 != k.acc and k.broker.accounts[acc2].balance == 100_000
    assert k.broker.snapshot(USER, k.acc) == first
    k.rt = k.svc.running[k.aid].rt  # type: ignore[assignment]
    k.acc = acc2
    k.svc.begin(USER, k.aid)
    win(k)
    v = k.view()
    assert v["status"] == "passed" and v["phases_passed"] == 2 and v["net"] == "2000.00"


def test_failing_a_phase_ends_a_normal_evaluation() -> None:
    k = Kit(phases(2))
    k.buy(100)
    k.tick(SPX500="4990.0")
    assert k.status == "failed"
    refused("invalid_transition", k.svc.next_phase, USER, k.aid)


def test_stress_test_continues_after_one_failed_scenario() -> None:
    d = phases(3, phases_required=2)
    raw = s.to_json(d)
    for p in raw["phases"]:
        p["rules"][0]["consequence"] = "fail_phase"
    k = Kit(s.from_json(raw))
    k.buy(100)
    k.tick(SPX500="4990.0")
    v = k.view()
    assert v["status"] == "awaiting_next_phase" and v["phase_list"][0]["status"] == "failed"
    k.svc.next_phase(USER, k.aid, runtime=k.runtime(1))  # type: ignore[arg-type]
    k.svc.begin(USER, k.aid)
    k.rt = k.svc.running[k.aid].rt  # type: ignore[assignment]
    k.acc = k.view()["phase_list"][1]["account_id"]
    k.buy(100)
    k.tick(SPX500="4990.0")
    assert k.status == "failed"  # two of three can't be reached any more


# --------------------------------------------------------------------------- review, drills
def test_reviews_and_reflection_are_required_paperwork() -> None:
    objs = [
        {"id": "sess", "type": "sessions_completed", "min": 1},
        {"id": "reviews", "type": "session_reviews", "min": 1},
        {
            "id": "reflect",
            "type": "final_reflection",
            "prompts": ["What did you learn from this?"],
            "min_chars": 20,
        },
    ]
    k = Kit(definition([], objs))
    refused("session_not_finished", k.svc.review_session, USER, k.aid, 1, "x" * 30)
    refused("trading_not_finished", k.svc.reflect, USER, k.aid, ["x" * 30])
    k.at(DAY, SPX500="5000.0")
    assert k.status == "active" and k.live()["restricted"] == "review" and k.rt.clock.paused
    assert k.order(quantity=1)["order"]["status"] == "rejected"
    refused("too_short", k.svc.review_session, USER, k.aid, 1, "short")
    k.svc.review_session(USER, k.aid, 1, "I waited because there was no setup.")
    assert k.status == "active"
    v = k.svc.reflect(USER, k.aid, ["I learned to wait for the plan."])
    assert v["status"] == "passed"


def test_drills_are_graded_by_the_server_and_answers_are_final() -> None:
    objs = [{"id": "dr", "type": "sizing_drills", "count": 5, "min_correct": 1}]
    k = Kit(definition([], objs))
    t = k.svc.drill(USER, k.aid)
    assert t["n"] == 1 and "quantity" not in str(t["task"].get("answer", ""))
    r1 = k.svc.answer_drill(USER, k.aid, 1, Decimal("123456"))
    assert r1["result"]["correct"] is False
    r2 = k.svc.answer_drill(USER, k.aid, 1, Decimal(r1["result"]["expected"]))
    assert r2["result"] == r1["result"]  # the first answer counts
    refused("wrong_drill", k.svc.answer_drill, USER, k.aid, 4, Decimal(1))
    run = k.svc.running[k.aid]
    key = k.svc._drill(run, 1).key["quantity"]
    v = k.svc.answer_drill(USER, k.aid, 2, Decimal(key))
    assert v["result"]["correct"] and v["attempt"]["status"] == "passed"


# ------------------------------------------------------------------------ reports
def test_report_is_written_once_and_failure_facts_are_checkable() -> None:
    k = Kit(definition([rule("daily_loss", limit=amount(1000))]))
    seen: list[str] = []
    k.svc.on_ended.append(lambda a, r: seen.append(r["outcome"]["status"]))
    k.buy(100)
    k.tick(SPX500="4989.0")
    rep = k.report()
    assert rep["outcome"]["status"] == "failed" and seen == ["failed"]
    assert rep == k.report() | {}  # reading it again changes nothing
    text = str(rep["failure"]).lower()
    for word in ("greed", "fear", "revenge", "emotion", "undisciplined"):
        assert word not in text
    recs = rep["recommendations"]
    assert recs and all(r["why"] for r in recs)


def test_the_score_follows_the_process_not_the_profit() -> None:
    """Scenario 19: a careful loser can score higher than a careless winner."""
    scoring = {"criteria": [{"id": "risk_management", "weight": 100}], "min_weight": 10}
    floor = rule("static_drawdown", limit=amount(5000))

    careless = Kit(definition([floor], [TARGET], scoring=scoring))
    win(careless)
    careful = Kit(definition([floor], [TARGET], scoring=scoring), env=careless.env)
    for _ in range(10):
        if careful.status != "active":
            break
        careful.buy(100, stop_loss=Decimal("4990.0"))
        careful.tick(SPX500="4989.0")  # the stop fills
        careful.tick(SPX500="5000.0")

    won, lost = careless.report(), careful.report()
    assert won["outcome"]["status"] == "passed" and lost["outcome"]["status"] == "failed"
    assert won["assessment"]["score"] == 0  # no stop, so its planned risk was unknown
    assert lost["assessment"]["score"] == 100


def test_attempt_numbers_versions_and_comparison() -> None:
    k = Kit(definition([], [TARGET]))
    win(k)
    k2 = Kit(k.d, env=k.env)
    win(k2)
    assert k2.view()["number"] == 2
    c = k.svc.compare(USER, [k.aid, k2.aid])
    assert c["comparable"] and not c["differences"]
    k3 = Kit(definition([LOSS], [TARGET], version=2), env=k.env)
    win(k3)
    c = k.svc.compare(USER, [k.aid, k3.aid])
    assert not c["comparable"]
    assert {"Version", "Static maximum drawdown"} <= {x["setting"] for x in c["differences"]}
    # history keeps the old rules although the challenge changed
    assert k.view()["version"] == 1 and not k.view()["detail"]["phase_list"][0]["rules"]
    st = k.svc.statistics(USER)
    assert st["passed"] == 3 and st["pass_rate"] == 100


# -------------------------------------------------------------- isolation and security
def test_other_users_and_accounts_are_untouched() -> None:
    k = Kit(definition([LOSS]))
    m = Kit(k.d, env=k.env, user=OTHER)
    for fn, args in (
        (k.svc.view, ()),
        (k.svc.begin, ()),
        (k.svc.suspend, ()),
        (k.svc.withdraw, (True,)),
        (k.svc.report, ()),
        (k.svc.breaches, ()),
        (k.svc.equity, (1,)),
        (k.svc.timeline, (1,)),
        (k.svc.trades, (1,)),
        (k.svc.save_review, ({"worked": "x"},)),
    ):
        refused("not_found", fn, OTHER, k.aid, *args)
    with pytest.raises(BrokerError):
        k.broker.snapshot(OTHER, k.acc)
    k.buy(100)
    k.tick(SPX500="4980.0")
    assert k.status == "failed" and m.status == "active"
    assert m.broker.accounts[m.acc].balance == 100_000
    assert k.svc.active(OTHER)[0]["id"] == m.aid


def test_client_cannot_change_a_challenge_account() -> None:
    k = Kit(definition([LOSS]))
    for call in (
        lambda: k.broker.reset_account(USER, k.acc, Decimal(1_000_000), None),
        lambda: k.broker.update_risk_settings(USER, k.acc, RiskSettings()),
    ):
        with pytest.raises(Exception) as e:
            call()
        assert "challenge" in str(e.value).lower()
    with pytest.raises(BrokerError):  # no private account on a challenge's market
        k.broker.create_account(USER, k.rt.market_id, "mine", Decimal(1000), 10)


def test_no_future_information_in_any_answer() -> None:
    d = catalog.load()["strategy-stress-test"]
    k = Kit(d)
    text = str(k.view()) + str(k.svc.detail(USER, d.id)) + str(k.svc.catalog(USER))
    for word in ("seed", "secret", "regime", "genesis"):
        assert f"'{word}'" not in text, word
    for i in range(len(d.phases)):
        env = d.phase_market(i).environment
        assert s.ENVIRONMENTS[env] not in str(k.svc.detail(USER, d.id)["phase_list"][i])


# ------------------------------------------------------------------- failure recovery
def test_a_failed_batch_is_retried_and_blocks_new_risk(monkeypatch: Any) -> None:
    k = Kit(definition([LOSS]))
    k.buy(100)
    real = k.store.execute

    def broken(sql: str, *a: Any) -> Any:
        if "challenge_breaches" in sql:
            raise sqlite3.OperationalError("disk full")
        return real(sql, *a)

    monkeypatch.setattr(k.store, "execute", broken)
    with pytest.raises(sqlite3.OperationalError):
        k.tick(SPX500="4980.0")
    assert k.status == "active" and k.position() is not None
    assert k.broker.accounts[k.acc].balance == 100_000
    assert "interrupted" in k.order(quantity=1)["order"]["reject_message"]
    assert k.rt.clock.paused  # no price passes that the rules haven't seen
    monkeypatch.undo()
    k.svc.step(k.svc.running[k.aid])
    assert k.status == "failed" and len(k.breaches()) == 1
    assert len(k.broker.trades(USER, k.acc, None, 10, 0)) == 1


def real_server(path: Path, d: s.Definition) -> tuple[Challenges, Broker, Wall]:
    store = Store(str(path))
    wall = Wall()
    if store.user_for_token("h-alice") is None:
        store.add_user(USER, "h-alice", wall.ms)
    from soba.market.registry import MarketRegistry

    broker = Broker(store, [], None, wall)
    svc = Challenges(broker, MarketRegistry(), Hub(), SECRET, wall, {d.id: d})
    return svc, broker, wall


def test_restart_continues_exactly_where_it_stopped(tmp_path: Path) -> None:
    """A real market. One server runs through; the other is killed twice in the middle. Prices,
    equity history, high-water marks and the ledger must be identical."""
    from soba.broker.requests import OrderRequest

    d = definition(
        [
            rule("trailing_drawdown", limit=amount(20_000)),
            rule("daily_loss", limit=amount(15_000), reference="session_higher"),
        ],
        [{"id": "sess", "type": "sessions_completed", "min": 2}],
        instruments=["SPX500"],
        session_start_hour=0,
    )
    H = 60 * MIN

    def play(db: str, stops: tuple[int, ...]) -> dict[str, Any]:
        path = tmp_path / db
        svc, broker, _ = real_server(path, d)
        rt = build(d, 0, "chl-same", SECRET, Hub(), lambda: 0, 60)
        start = rt.sim_now_ms
        aid = svc.start(USER, d.id, 1, True, "key", runtime=rt)["id"]
        svc.begin(USER, aid)
        acc = svc.view(USER, aid)["phase_list"][0]["account_id"]
        for h in range(50):
            run = svc.running.get(aid)
            if run is None:
                break
            svc.step(run, start + h * H)
            if aid in svc.running and h == 3:
                broker.submit(
                    USER, acc, OrderRequest("SPX500", "buy", "market", quantity=Decimal(30))
                )
            if aid in svc.running and h == 40:
                broker.close_all(USER, acc, True)
            if h in stops:  # the process dies: nothing is closed or saved on the way out
                broker.store._db.close()
                svc, broker, _ = real_server(path, d)
                assert aid in svc.recovering
                refused("recovering", svc.suspend, USER, aid)
                svc.recover_all()
                assert svc.running[aid].rt.sim_now_ms == start + h * H
                assert not svc.running[aid].rt.clock.paused
        v = svc.view(USER, aid)
        led = broker.ledger(USER, acc, None, 1000, 0)
        return {
            "status": v["status"],
            "eq": svc.equity(USER, aid, 1, 100_000)["points"],
            "sessions": v["phase_list"][0]["sessions"],
            "ledger": [(e["type"], e["amount"], e["balance_after"]) for e in led],
        }

    whole = play("a.db", ())
    parts = play("b.db", (10, 30))
    assert whole["status"] == "passed"
    assert parts["sessions"] == whole["sessions"]
    assert parts["ledger"] == whole["ledger"]
    assert parts["eq"] == whole["eq"]  # every point, extreme and threshold step


def test_changed_secret_voids_instead_of_inventing_prices(tmp_path: Path) -> None:
    d = definition([LOSS], instruments=["SPX500"])
    svc, broker, _ = real_server(tmp_path / "x.db", d)
    rt = build(d, 0, "chl-x", SECRET, Hub(), lambda: 0, 60)
    aid = svc.start(USER, d.id, 1, True, "key", runtime=rt)["id"]
    svc.begin(USER, aid)
    broker.store._db.close()
    svc, broker, _ = real_server(tmp_path / "x.db", d)
    svc.secret = bytes(32)
    svc.recover_all()
    v = svc.view(USER, aid)
    assert v["status"] == "withdrawn" and v["reason_code"] == "market_lost"


# --------------------------------------------------------------------- custom templates
def config(**kw: Any) -> dict[str, Any]:
    return custom.DEFAULT | kw


def errors(**kw: Any) -> list[dict[str, str]]:
    return custom.parse(config(**kw))[2]


def test_custom_template_versions_and_attempts() -> None:
    k = Kit(definition([LOSS]))
    svc = k.svc
    t = svc.create_template(USER, config())
    assert t["version"] == 1 and not t["card"]["official"]
    rt: Any = FakeRuntime(svc.definition(USER, t["id"]), 0, k.start, QUOTES)
    a = svc.start(USER, t["id"], 1, True, "key-c", runtime=rt)
    assert a["official"] is False
    limit = {"daily_loss": {"limit": {"unit": "pct", "value": "3"}}}
    t2 = svc.update_template(USER, t["id"], config(risk=limit))
    assert t2["version"] == 2
    assert svc.update_template(USER, t["id"], config(risk=limit))["version"] == 2  # unchanged
    rules = svc.view(USER, a["id"])["detail"]["phase_list"][0]["rules"]
    assert len(rules) == 4  # the running attempt keeps version 1
    refused("version_changed", svc.start, USER, t["id"], 1, True, "key-d")
    assert svc.duplicate_template(USER, t["id"])["name"].endswith("(copy)")
    assert svc.rename_template(USER, t["id"], "Renamed one")["name"] == "Renamed one"
    svc.archive_template(USER, t["id"], True)
    assert len(svc.templates(USER)) == 1 and len(svc.templates(USER, True)) == 1
    refused("not_found", svc.template, OTHER, t["id"])


def test_custom_validation_names_the_field() -> None:
    assert errors() == []
    acc = {"balance": "25000", "leverage": 20, "costs": "standard"}
    for bad in ("100", "99999999", "-5", "abc"):
        assert errors(account=acc | {"balance": bad})[0]["path"].startswith("account"), bad
    assert errors(market={"instruments": ["TSLA"], "environment": "mixed"})
    e = errors(risk={"overnight_gap_insurance": True})
    assert e[0]["code"] == "unsupported"
    assert errors(risk={"daily_loss": {"limit": {"unit": "amount", "value": "50000"}}})
    assert errors(objectives={"trading_days": 9}, max_days=3)  # impossible
    with pytest.raises(ConfigRejected) as x:
        Kit(definition([LOSS])).svc.create_template(USER, config(name="x"))
    assert x.value.errors[0]["path"] == "name"


def test_every_official_challenge_is_valid_and_copyable() -> None:
    for d in catalog.load().values():
        assert s.from_json(s.to_json(d)) == d
        cfg, _ = custom.from_definition(d)
        _, compiled, errs = custom.parse(cfg)
        assert compiled is not None, (d.id, errs)


def test_drawdown_preview_uses_the_real_rules() -> None:
    raw = config(
        account={"balance": "100000", "leverage": 20},
        risk={"trailing_drawdown": {"limit": amount(3000)}},
    )
    _, d, errs = custom.parse(raw)
    assert d is not None, errs
    rows = custom.simulate(d, [Decimal(x) for x in (100000, 104000, 102000, 101000)])
    assert [r["floors"]["trailing_drawdown"] for r in rows] == [
        "97000.00",
        "101000.00",
        "101000.00",
        "101000.00",
    ]
    assert [bool(r["breached"]) for r in rows] == [False, False, False, True]


def test_recent_activity_is_newest_first_and_only_about_the_challenge() -> None:
    k = Kit(definition([rule("static_drawdown", limit=amount(5000))]))
    k.buy(10)
    recent = k.view()["recent"]
    assert [e["type"] for e in recent][-1] == "challenge.ready"
    assert all(e["type"].startswith("challenge.") for e in recent)
    seqs = [e["seq"] for e in recent]
    assert seqs == sorted(seqs, reverse=True) and len(seqs) <= 12
