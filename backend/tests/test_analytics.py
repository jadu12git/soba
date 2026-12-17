"""Performance analytics over real brokerage and journal records (hand-written prices).

SBX: tick 0.1, contract multiplier 10, commission 2.00 per contract per side. A buy fills at the
ask (bid + 0.2 here) and a sell at the bid, so every number below can be worked out by hand.
"""

from __future__ import annotations

from decimal import Decimal as D
from typing import Any

import pytest

from soba.analytics.service import Analytics
from soba.broker.models import RiskSettings
from soba.journal.service import Journal
from soba.journal.text import JournalError
from tests.brokerkit import OTHER, USER, Sim


def setup() -> tuple[Sim, Journal, Analytics, str]:
    s = Sim()
    j = Journal(s.store, s.broker, None, s.wall)
    a = Analytics(s.store, s.broker, j, None, s.wall)
    s.broker.add_listener(j.on_broker_events)
    s.broker.add_listener(a.recorder.on_broker_events)
    return s, j, a, s.account()


def quote(s: Sim, bid: str, symbol: str = "SBX") -> None:
    s.tick(symbol, f"{D(bid):.1f}", f"{D(bid) + D('0.2'):.1f}")


def round_trip(
    s: Sim, aid: str, entry: str, exit_: str, qty: int = 1, side: str = "buy", **kw: Any
) -> None:
    quote(s, entry)
    s.order(aid, symbol="SBX", side=side, type="market", quantity=qty, **kw)
    quote(s, entry)  # fills: buy at entry + 0.2, sell at entry
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"])
    quote(s, exit_)  # closes: a long sells at the bid, a short buys at the ask


def entries(j: Journal, aid: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = j.list_entries(USER, {"account_id": aid, "limit": 200})["entries"]
    return out


# ------------------------------------------------------------- scenario 2: reconciliation
def test_metrics_reconcile_with_the_broker_ledger() -> None:
    s, j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")  # (4810 - 4800.2) x 10 - 4 = +94.00
    round_trip(s, aid, "4800", "4795")  # (4795 - 4800.2) x 10 - 4 = -56.00
    round_trip(s, aid, "4800", "4801", qty=2)  # (4801 - 4800.2) x 20 - 8 = +8.00
    round_trip(s, aid, "4800", "4790", side="sell")  # (4800 - 4790.2) x 10 - 4 = +94.00
    p = a.performance(USER, {"account_id": aid})
    st = p["stats"]
    assert st["trades"] == 4
    assert st["net"] == "140.00"
    assert (st["wins"], st["losses"], st["breakeven"]) == (3, 1, 0)
    assert (st["gross_profit"], st["gross_loss"]) == ("196.00", "56.00")
    assert st["win_rate"] == "75.0" and st["profit_factor"] == "3.50"
    assert st["expectancy"] == "35.00" == st["expectancy_check"]
    assert st["commission"] == "20.00" and st["gross_trading"] == "160.00"
    # the ledger agrees: balance - initial = sum of net trade results
    acct = s.summary(aid)
    assert D(acct["balance"]) - D(acct["initial_balance"]) == D(st["net"])
    assert s.broker.reconcile(USER, aid)["balanced"]
    # costs are explicit ledger charges only; the hypothetical is labelled as such
    costs = p["costs"]
    assert costs["explicit"]["total"] == "20.00"
    assert costs["hypothetical_without_explicit_costs"]["net"] == "160.00"
    assert "NOT your actual" in costs["hypothetical_without_explicit_costs"]["label"]
    # the journal shows the same money for every trade
    assert sum(D(e["facts"]["net_pnl"]) for e in entries(j, aid)) == D(st["net"])


# --------------------------------------------------------- scenario 3: partial closures
def test_partial_closes_and_adds_are_one_trade_and_never_double_counted() -> None:
    s, _j, a, aid = setup()
    quote(s, "4800")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=2)
    quote(s, "4800")  # long 2 at 4800.2
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    quote(s, "4801")  # add 1 at 4801.2 -> avg 4800.5333...
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"], D(1))
    quote(s, "4805")  # partial close 1 at 4805
    s.broker.close_position(USER, aid, pos["id"], D(2))
    quote(s, "4806")  # final close 2 at 4806
    broker_net = sum(D(t["net_pnl"]) for t in s.trades(aid))
    assert len(s.trades(aid)) == 2  # the broker books two closed slices...
    o = a.overview(USER, {"account_id": aid})
    assert o["stats"]["trades"] == 1  # ...analytics counts ONE completed trade
    assert D(o["stats"]["net"]) == broker_net
    d = a.trades(USER, {"account_id": aid})
    (t,) = d["trades"]
    assert D(t["net"]) == broker_net
    row = a.loader.load(USER).trades[0]
    assert row.slices == 2 and row.fills == 4 and row.max_quantity == D(3)
    assert row.commission == D("12.00")  # 3 entry contracts + 3 exit contracts x 2.00


# ------------------------------------------------------------- equity observations (§50)
def test_equity_observations_are_recorded_and_duplicates_ignored() -> None:
    s, _j, a, aid = setup()
    n0 = len(s.store.rows("SELECT * FROM analytics_equity"))
    assert n0 >= 1  # account opening recorded its initial capital
    quote(s, "4800")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    quote(s, "4800")
    rows = s.store.rows("SELECT * FROM analytics_equity ORDER BY wall_t")
    last = rows[-1]
    assert last["open_positions"] == 1 and D(last["exposure"]) > 0
    # equity = balance + unrealized at that moment
    assert D(last["equity"]) == D(last["balance"]) + D(last["unrealized"])
    # a duplicated delivery of old events adds nothing
    before = len(rows)
    a.recorder.on_broker_events(aid, [{"seq": 1, "type": "ledger"}])
    assert len(s.store.rows("SELECT * FROM analytics_equity")) == before
    # live samples while a position is open are throttled to one per SAMPLE_WALL_MS
    a.recorder.on_ticks(s.market.market_id, "SBX", [])
    s.wall.ms += 20_000
    a.recorder.on_ticks(s.market.market_id, "SBX", [])
    a.recorder.on_ticks(s.market.market_id, "SBX", [])
    samples = s.store.rows("SELECT * FROM analytics_equity WHERE source='sample'")
    assert len(samples) == 1


def test_compaction_keeps_peaks_and_troughs() -> None:
    s, _j, a, aid = setup()
    per = s.store.rows("SELECT period_id FROM analytics_equity")[0]["period_id"]
    for i, eqv in enumerate(["100", "90", "130", "110", "95"]):
        s.store.execute(
            "INSERT INTO analytics_equity VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (aid, per, 1000 + i, 0, eqv, eqv, "0", "0", "0", "0", "0", 1, 0, 99, "sample"),
        )
    removed = a.recorder.compact(now=10**15)
    kept = sorted(
        D(r["equity"])
        for r in s.store.rows("SELECT equity FROM analytics_equity WHERE source='sample'")
    )
    assert removed == 3 and kept == [D(90), D(130)]


# ----------------------------------------------------- scenario 4: drawdown on history
def test_equity_drawdown_from_recorded_history() -> None:
    s, _j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")  # +94 -> 10094 peak
    round_trip(s, aid, "4800", "4790")  # -106 -> 9988
    round_trip(s, aid, "4800", "4805")  # +44 -> 10032 (not recovered)
    e = a.equity(USER, {"account_id": aid})
    assert e["available"] and e["equity"]["available"]
    bal = e["drawdown"]["balance"]
    # balance: peak 10094; the next entry commission (-2) and loss (-104) -> 9988; the third
    # entry commission (-2) -> 9986 is the trough: 108 below the peak
    assert bal["max"] == "108.00"
    assert bal["max_pct"] == str((D(108) / D(10094) * 100).quantize(D("0.01")))
    assert bal["current"] == "62.00"
    (period,) = [p for p in bal["periods"] if not p["recovered"]]
    assert period["peak"] == "10094.00" and period["low"] == "9986.00"
    eqd = e["drawdown"]["equity"]
    assert D(eqd["max"]) >= D(bal["max"])  # equity sees intra-trade lows too
    kinds = {m["kind"] for m in e["markers"]}
    assert "period_start" in kinds and "peak" in kinds
    # cumulative realized P&L is a separate series from equity
    assert e["realized"][-1]["net"] == "32.00"


# ---------------------------------------- scenario 5: high win rate, negative expectancy
def test_high_win_rate_with_negative_expectancy_is_explained() -> None:
    s, _j, a, aid = setup()
    for _ in range(9):
        round_trip(s, aid, "4800", "4802")  # +14 each
    for _ in range(3):
        round_trip(s, aid, "4800", "4780")  # -206 each
    p = a.performance(USER, {"account_id": aid})["stats"]
    assert p["win_rate"] == "75.0"
    assert D(p["expectancy"]) < 0
    ins = a.insights(USER, {"account_id": aid})
    ids = [i["id"] for i in ins["items"]]
    assert "high_win_rate_negative_expectancy" in ids
    x = next(i for i in ins["items"] if i["id"] == "high_win_rate_negative_expectancy")
    assert x["sample"] == 12 and "Win rate alone" in x["text"]
    assert "small_sample" in ids  # 12 trades is still a small sample
    defs = a.definitions()
    assert "win_rate_not_enough" in defs["learn"]
    for i in ins["items"]:  # every insight is traceable and bounded
        assert {"id", "category", "metrics", "period", "sample", "refs", "limitations"} <= set(i)
        assert "caused" not in i["text"] and "cost you" not in i["text"]


# ----------------------------------------- scenario 6: profitable but poor risk adherence
def test_profit_with_rule_violations_stays_separate_from_process() -> None:
    s, _j, a, aid = setup()
    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=D("0.5")))
    for _ in range(5):
        round_trip(s, aid, "4800", "4810", stop_loss="4790.0")  # ~2% risk, over a 0.5% limit
    b = a.behavior(USER, {"account_id": aid})
    cells = {c["key"]: c for c in b["matrix"]["cells"]}
    assert cells["violation_profit"]["trades"] == 5
    assert D(cells["violation_profit"]["net"]) > 0
    proc = {d["key"]: d for d in b["process"]["objective"]}
    assert proc["risk_within_limit"]["met"] == 0 and proc["risk_within_limit"]["not_met"] == 5
    assert proc["stop_at_entry"]["rate"] == D("100.0")
    perf = a.performance(USER, {"account_id": aid})["stats"]
    assert perf["win_rate"] == "100.0"  # the money is reported as it is
    ins = [i["id"] for i in a.insights(USER, {"account_id": aid})["items"]]
    assert "profit_with_violations" in ins
    r = a.risk(USER, {"account_id": aid})
    assert r["violations"]["trades_with_rule_warnings"] == 5
    assert r["violations"]["codes"] == {"limit_risk_per_trade": 5}


# ---------------------------------------------------- scenario 7: learning comparison
def test_learning_progress_between_two_comparable_blocks() -> None:
    s, j, a, aid = setup()
    s.broker.update_risk_settings(USER, aid, RiskSettings(max_risk_pct=D("1")))
    tags = {t["builtin"]: t["id"] for t in j.tags(USER)}
    for _ in range(10):  # earlier: big risk (2%), early entries recorded on 6
        round_trip(s, aid, "4800", "4805", stop_loss="4780.0")
    for _ in range(10):  # later: risk within the 1% limit, early entries on 2
        round_trip(s, aid, "4800", "4805", stop_loss="4795.0")
    es = sorted(entries(j, aid), key=lambda e: e["facts"]["closed_sim"])
    for i, e in enumerate(es):
        tagged = (i < 10 and i < 6) or (i >= 10 and i < 12)
        j.save_review(
            USER,
            e["id"],
            {"tag_ids": [tags["early_entry"]] if tagged else [], "plan_adherence": "followed"},
            True,
        )
    lr = a.learning(USER, {"account_id": aid, "mode": "trades20", "n": "10"})
    rows = {r["key"]: r for r in lr["comparison"]["rows"]}
    assert rows["risk_adherence"]["previous"] == "0.0"
    assert rows["risk_adherence"]["current"] == "100.0"
    assert rows["risk_adherence"]["abs_change"] == "100.0"
    assert rows["risk_adherence"]["change_unit"] == "pp"
    assert rows["risk_adherence"]["rel_change_pct"] is None  # from a zero baseline
    assert rows["mistake_rate"]["previous"] == "60.0" and rows["mistake_rate"]["current"] == "20.0"
    assert rows["review_rate"]["n_previous"] == 10
    assert lr["comparison"]["comparable"]
    # an objective linked to the tag is measured with counts, not a made-up percentage
    s.wall.ms += 1000
    j.create_objective(
        USER, {"description": "Wait for confirmation", "tag_id": tags["early_entry"]}
    )
    round_trip(s, aid, "4800", "4805", stop_loss="4795.0")
    new = sorted(entries(j, aid), key=lambda e: e["facts"]["closed_sim"])[-1]
    j.save_review(USER, new["id"], {"tag_ids": []}, True)
    objs = a.learning(USER, {"account_id": aid})["objectives"]
    (o,) = objs
    assert o["measurable"] and o["baseline"] == {"count": 8, "of": 20, "rate": D("40.0")}
    assert o["current_period"]["count"] == 0 and o["current_period"]["of"] == 1


# --------------------------------------------------------- scenario 8: insufficient data
def test_new_account_then_one_trade() -> None:
    s, _j, a, aid = setup()
    summ = a.summary(USER, {"account_id": aid})
    st = summ["stats"]
    assert st["trades"] == 0 and st["win_rate"] is None and st["profit_factor"] is None
    assert st["expectancy"] is None and st["avg_r"] is None and st["net"] == "0.00"
    assert summ["insights"][0]["id"] == "no_trades"
    round_trip(s, aid, "4800", "4810")
    summ = a.summary(USER, {"account_id": aid})
    st = summ["stats"]
    assert st["trades"] == 1 and st["win_rate"] == "100.0"
    assert st["profit_factor"] is None and "No losing trades" in st["profit_factor_note"]
    assert st["sample"]["level"] == "insufficient"
    assert st["win_rate_ci"]["low"] < 25  # one trade says very little
    ids = [i["id"] for i in a.insights(USER, {"account_id": aid})["items"]]
    assert ids == ["small_sample"]  # no performance conclusions from one trade
    sim = a.simulate(USER, {"filters": {"account_id": aid}})
    assert sim["available"] is False and "30" in sim["reason"]
    perf = a.performance(USER, {"account_id": aid})
    assert perf["risk_adjusted"]["sharpe"] is None


# ------------------------------------------------------------ scenario 9: account reset
def test_reset_keeps_history_under_the_original_period() -> None:
    s, _j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")  # +94
    old_period = s.summary(aid)["period_id"]
    s.broker.reset_account(USER, aid, True)
    assert a.overview(USER, {"account_id": aid})["stats"]["trades"] == 0  # new period
    old = a.overview(USER, {"account_id": aid, "period": old_period})
    assert old["stats"]["trades"] == 1 and old["stats"]["net"] == "94.00"
    assert "archived" in old["meta"]["scope"]
    round_trip(s, aid, "4800", "4790")  # -106 in period 2
    both = a.overview(USER, {"account_id": aid, "period": "all"})
    assert both["stats"]["trades"] == 2 and both["stats"]["net"] == "-12.00"
    ret = both["account_return"]
    # time-weighted: (10094/10000) x (9894/10000) - 1 = -0.12... %, fresh capital isn't profit
    expected = ((D(10094) / D(10000)) * (D(9894) / D(10000)) - 1) * 100
    assert ret["value"] == str(expected.quantize(D("0.01")))
    e = a.equity(USER, {"account_id": aid, "period": "all"})
    assert any(m["kind"] == "reset" for m in e["markers"])


# ------------------------------------------------------- scenario 10: setups & drill-down
def test_strategy_comparison_and_drill_down() -> None:
    s, j, a, aid = setup()
    brk = j.save_template(USER, "setup", {"name": "Breakout"})
    pb = j.save_template(USER, "setup", {"name": "Pullback"})
    for exit_ in ("4810", "4795", "4810"):
        round_trip(s, aid, "4800", exit_, stop_loss="4790.0")
    round_trip(s, aid, "4800", "4790", stop_loss="4790.0")
    es = sorted(entries(j, aid), key=lambda e: e["facts"]["closed_sim"])
    for e in es[:3]:
        j.save_review(USER, e["id"], {"setup_id": brk["id"], "plan_adherence": "followed"}, True)
    j.save_review(USER, es[3]["id"], {"setup_id": pb["id"]}, True)
    st = a.strategy(USER, {"account_id": aid})
    rows = {r["label"]: r for r in st["setups"]}
    b = rows["Breakout (version 1)"]
    assert b["trades"] == 3 and b["net"] == "132.00"  # 94 - 56 + 94
    assert b["adherence"] == {**b["adherence"], "followed": 3, "unknown": 0}
    assert b["sample"]["level"] == "insufficient"
    p = rows["Pullback (version 1)"]
    assert p["trades"] == 1 and p["adherence"]["unknown"] == 1
    assert st["tester"]["available"] is False
    # drill-down: the records behind the Breakout row
    d = a.trades(USER, {"account_id": aid, "group": f"setup:{b['key']}"})
    assert d["total"] == 3 and {t["entry_id"] for t in d["trades"]} == {e["id"] for e in es[:3]}
    # R buckets: three trades, risk 102 each ((4800.2 - 4790) x 10)
    r = a.risk(USER, {"account_id": aid})["r"]
    assert r["trades_with_r"] == 4 and r["coverage"] == D("100.0")
    counts = {x["label"]: x["count"] for x in r["buckets"]}
    assert counts["0R to 1R"] == 2 and counts["-1R to 0R"] == 1 and counts["-2R to -1R"] == 1
    neg = a.trades(USER, {"account_id": aid, "r_bucket": "2"})
    assert neg["total"] == 1
    # filters apply consistently: the subset is labelled as such
    only = a.performance(USER, {"account_id": aid, "setup_id": brk["id"]})
    assert only["meta"]["subset"] and only["stats"]["trades"] == 3


# ---------------------------------------------- scenario 11: simulated vs practice time
def test_simulated_and_practice_durations_stay_separate() -> None:
    s, _j, a, aid = setup()
    quote(s, "4800")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=1)
    quote(s, "4800")
    s.market.now += 600_000  # 10 simulated minutes pass...
    s.wall.ms += 10_000  # ...in 10 real seconds (60x)
    pos = s.position(aid, "SBX")
    assert pos is not None
    s.broker.close_position(USER, aid, pos["id"])
    quote(s, "4805")
    st = a.performance(USER, {"account_id": aid})["stats"]
    assert st["avg_holding_ms"] == 601_000  # simulated: 10 min + the 1 s closing tick
    assert st["avg_practice_holding_ms"] == 11_000  # real
    g = a.market(USER, {"account_id": aid})["time"]["duration"]
    assert [x["key"] for x in g] == ["5-15 min"]
    sim_view = a.overview(USER, {"account_id": aid, "basis": "sim"})
    assert sim_view["meta"]["basis"] == "sim" and "Simulated" in sim_view["meta"]["basis_label"]


# ------------------------------------------------------------------- scenario 12: privacy
def test_other_users_cannot_read_analytics() -> None:
    s, _j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")
    with pytest.raises(JournalError) as err:
        a.overview(OTHER, {"account_id": aid})
    assert err.value.status == 404
    theirs = a.overview(OTHER, {})
    assert theirs["stats"]["trades"] == 0  # all-accounts scope only ever holds your own
    with pytest.raises(JournalError):
        a.trades(OTHER, {"account_id": aid})


def test_analytics_never_changes_brokerage_records() -> None:
    s, _j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")
    before = [dict(r) for r in s.store.rows("SELECT * FROM ledger ORDER BY seq")]
    for view in (
        "summary",
        "overview",
        "performance",
        "equity",
        "risk",
        "strategy",
        "market",
        "behavior",
        "learning",
        "insights",
        "trades",
        "calendar",
    ):
        getattr(a, view)(USER, {"account_id": aid})
    assert [dict(r) for r in s.store.rows("SELECT * FROM ledger ORDER BY seq")] == before
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_filters_are_validated_and_dates_apply() -> None:
    s, _j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")
    for bad in (
        {"preset": "decade"},
        {"basis": "moon"},
        {"direction": "up"},
        {"preset": "custom"},
        {"from": "yesterday", "preset": "custom"},
        {"condition": "nope"},
    ):
        with pytest.raises(JournalError) as e:
            a.overview(USER, {"account_id": aid, **bad})
        assert e.value.status == 422
    day = a.loader.load(USER).trades[0].practice_day
    hit = a.overview(USER, {"account_id": aid, "preset": "custom", "from": day, "to": day})
    miss = a.overview(
        USER, {"account_id": aid, "preset": "custom", "from": "2000-01-01", "to": "2000-01-02"}
    )
    assert hit["stats"]["trades"] == 1 and miss["stats"]["trades"] == 0


def test_cache_rebuilds_only_when_records_change() -> None:
    s, j, a, aid = setup()
    round_trip(s, aid, "4800", "4810")
    a.overview(USER, {"account_id": aid})
    n = a.loader.loads
    a.performance(USER, {"account_id": aid})
    a.risk(USER, {"account_id": aid})
    assert a.loader.loads == n  # nothing changed: cached
    (e,) = entries(j, aid)
    j.save_review(USER, e["id"], {"lesson": "x"}, True)
    assert a.overview(USER, {"account_id": aid})["stats"]["reviewed"] == 1
    assert a.loader.loads == n + 1


def test_mistake_rows_overlap_and_are_not_summed() -> None:
    s, j, a, aid = setup()
    tags = {t["builtin"]: t["id"] for t in j.tags(USER)}
    round_trip(s, aid, "4800", "4790")  # -106
    round_trip(s, aid, "4800", "4795")  # -56
    es = entries(j, aid)
    j.save_review(USER, es[0]["id"], {"tag_ids": [tags["chased"], tags["fomo"]]}, True)
    j.save_review(USER, es[1]["id"], {"tag_ids": [tags["chased"]]}, True)
    b = a.behavior(USER, {"account_id": aid})
    rows = {r["label"]: r for r in b["mistakes"]}
    assert rows["Chased price"]["combined_net"] == "-162.00"
    assert rows["Chased price"]["text"].startswith("Trades tagged with chased price: -162.00")
    assert rows["FOMO"]["count"] == 1
    assert b["any_mistake"]["combined_net"] == "-162.00"  # each trade once, not -268
    assert b["any_mistake"]["count"] == 2


def test_prefs_validate_and_persist() -> None:
    _s, _j, a, _aid = setup()
    p = a.update_prefs(
        USER,
        {
            "layout": "advanced",
            "saved_filters": [{"name": "Longs", "filters": {"direction": "long"}}],
        },
    )
    assert p["layout"] == "advanced" and a.prefs(USER)["saved_filters"][0]["name"] == "Longs"
    for bad in (
        {"layout": "x"},
        {"unknown": 1},
        {"saved_filters": [{"name": "x", "filters": {"basis": "?"}}]},
    ):
        with pytest.raises(JournalError):
            a.update_prefs(USER, bad)
    assert a.prefs(OTHER)["layout"] == "beginner"
