"""Market Watch backend: summaries, reference periods, conditions, search and the watch stream."""

from __future__ import annotations

import itertools
import math
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from soba.main import create_app
from soba.market import summary as sm
from soba.market.candles import Candle, Timeframe
from soba.market.clock import SimClock
from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.runtime import MarketConfig, MarketRuntime
from soba.market.search import search_instruments
from soba.streaming.hub import Hub
from tests.conftest import SECRET, FakeWall
from tests.test_api import make_settings
from tests.test_stream import FORBIDDEN_KEYS, Harness, assert_no_leak, recv

HOUR = 3_600_000
DAY = 86_400_000
SPECS = {s.symbol: s for s in DEFAULT_INSTRUMENTS}


def c(t: int, o: int, h: int, lo: int, cl: int, v: int = 1) -> Candle:
    return Candle(t, o, h, lo, cl, v, 1)


# ------------------------------------------------------------------------------ pure math
def test_change_is_absolute_and_percent() -> None:
    assert sm.change(110.0, 100.0) == (10.0, 10.0)
    a, p = sm.change(95.0, 100.0)
    assert a == -5.0 and p == pytest.approx(-5.0)
    assert sm.change(100.0, None) == (None, None)  # no reference: unavailable, never 0
    assert sm.change(100.0, 0.0) == (None, None)


def test_reference_close_is_the_last_candle_ended_before_the_start() -> None:
    m = 60_000
    candles = [c(0, 1, 1, 1, 10), c(m, 1, 1, 1, 11), c(2 * m, 1, 1, 1, 12)]
    assert sm.reference_close(candles, 2 * m) == (11, 2 * m)
    assert sm.reference_close(candles, 2 * m + 30_000) == (11, 2 * m)
    assert sm.reference_close(candles, 3 * m) == (12, 3 * m)
    assert sm.reference_close(candles, m - 1) is None  # history doesn't reach back


def test_period_start_uses_simulated_utc_day() -> None:
    now = 5 * DAY + 7 * HOUR + 123
    assert sm.period_start("24h", now) == now - DAY
    assert sm.period_start("1h", now) == now - HOUR
    assert sm.period_start("day", now) == 5 * DAY


def test_realised_volatility_matches_the_formula() -> None:
    closes = [100.0 * math.exp(0.001 * ((-1) ** i)) for i in range(121)]
    rets = [math.log(b / a) for a, b in itertools.pairwise(closes)]
    mean = sum(rets) / len(rets)
    sd = math.sqrt(sum((r - mean) ** 2 for r in rets) / (len(rets) - 1))
    assert sm.realised_vol(closes) == pytest.approx(sd * math.sqrt(365 * 1440))
    assert sm.realised_vol(closes[:60]) is None  # too few returns
    assert sm.realised_vol([5.0] * 100) == 0.0


def test_efficiency_ratio_and_atr() -> None:
    assert sm.efficiency_ratio([1, 2, 3, 4]) == 1.0
    assert sm.efficiency_ratio([1, 3, 1, 3, 1]) == 0.0
    assert sm.efficiency_ratio([1, 3, 2]) == pytest.approx(1 / 3)
    assert sm.efficiency_ratio([2, 2, 2]) == 0.0
    flat = [c(i, 10, 12, 8, 10) for i in range(15)]
    assert sm.wilder_atr(flat) == 4.0  # every true range is 12 - 8
    assert sm.wilder_atr(flat[:14]) is None


# --------------------------------------------------------------------- runtime summaries
def runtime(fake_wall: FakeWall, hours: float, speed: float = 1.0) -> MarketRuntime:
    genesis = fake_wall.ms - int(hours * HOUR)
    genesis -= genesis % 60_000
    specs = (SPECS["SBX"], SPECS["EURUSD"])
    rt = MarketRuntime(
        MarketConfig("mw", "mw", "personal", genesis, specs),
        SECRET,
        SimClock(fake_wall.ms, speed, fake_wall),
        Hub(),
    )
    rt.preroll()
    return rt


def test_summary_reference_is_the_candle_close_24h_ago(fake_wall: FakeWall) -> None:
    rt = runtime(fake_wall, 30)
    s = sm.summarize(rt, "SBX")
    assert s is not None
    tick = rt.last_tick("SBX")
    assert tick is not None and s.last == tick.mid and s.t == tick.t
    m1 = rt.closed_candles("SBX", Timeframe.M1, 5000)
    ref_candle = [x for x in m1 if x.t + 60_000 <= tick.t - DAY][-1]
    assert s.ref == ref_candle.c and s.ref_t == ref_candle.t + 60_000
    window = [x for x in m1 if x.t >= ref_candle.t + 60_000]
    forming = rt.forming_candle("SBX", Timeframe.M1)
    assert forming is not None
    window.append(forming)
    assert s.high == max(x.h for x in window) and s.low == min(x.l for x in window)
    assert s.open == window[0].o and s.volume == sum(x.v for x in window)
    j = s.to_json(SPECS["SBX"].price_format)
    assert j["change"] == SPECS["SBX"].price_format.format(s.last - ref_candle.c)
    assert j["change_pct"] == pytest.approx((s.last - s.ref) / s.ref * 100, abs=1e-4)
    assert j["volatility"] is not None and 0 < j["volatility"] < 2
    assert j["spark"][-1] == j["mid"] and len(j["spark"]) <= 49
    assert not (FORBIDDEN_KEYS & set(j))


def test_missing_history_gives_unavailable_values_not_zero(fake_wall: FakeWall) -> None:
    rt = runtime(fake_wall, 3)  # only 3 hours of history
    j = sm.summarize(rt, "EURUSD", "24h")
    assert j is not None
    out = j.to_json(SPECS["EURUSD"].price_format)
    assert out["ref_price"] is None and out["change"] is None and out["change_pct"] is None
    assert out["high"] is None and out["low"] is None
    one_hour = sm.summarize(rt, "EURUSD", "1h")
    assert one_hour is not None and one_hour.ref is not None
    assert out["mid"].count(".") == 1 and len(out["mid"].split(".")[1]) == 5  # EURUSD precision


def test_period_means_the_same_at_any_simulation_speed(fake_wall: FakeWall) -> None:
    """Same market, same simulated time: the summary is identical at 1x and at 60x."""
    slow = runtime(fake_wall, 26, speed=1.0)
    fast = runtime(fake_wall, 26, speed=60.0)
    a, b = sm.summarize(slow, "SBX", "day"), sm.summarize(fast, "SBX", "day")
    assert a == b
    fake_wall.advance(60_000)  # one wall minute: 1 simulated minute at 1x, an hour at 60x
    slow.advance()
    fast.advance()
    a2, b2 = sm.summarize(slow, "SBX", "1h"), sm.summarize(fast, "SBX", "1h")
    assert a2 is not None and b2 is not None
    assert b2.t - a2.t == 59 * 60_000  # the fast market is further ahead in simulated time
    # The 1h reference is always one simulated hour before each market's own now.
    assert a2.ref_t is not None and b2.ref_t is not None
    assert a2.t - a2.ref_t < HOUR + 60_000 and b2.t - b2.ref_t < HOUR + 60_000


def test_conditions_use_only_the_past_and_have_insufficient_states(fake_wall: FakeWall) -> None:
    young = runtime(fake_wall, 2)
    cond = sm.conditions(young, "SBX", SPECS["SBX"])
    assert cond["volatility"]["label"] == "insufficient_data"  # type: ignore[index]
    assert cond["spread"]["label"] in {"insufficient_data", "typical", "wider", "tighter"}  # type: ignore[index]
    old = runtime(fake_wall, 40)
    cond = sm.conditions(old, "SBX", SPECS["SBX"])
    vol = cond["volatility"]
    assert isinstance(vol, dict)
    assert vol["label"] in {"lower", "moderate", "elevated"}
    ratio = vol["now"] / vol["usual"]
    expected = "lower" if ratio < 0.8 else "elevated" if ratio >= 1.25 else "moderate"
    assert vol["label"] == expected
    d = cond["direction"]
    assert isinstance(d, dict) and d["label"] in {"upward", "downward", "range", "mixed"}
    assert cond["measured_not_predicted"] is True
    assert not (FORBIDDEN_KEYS & set(cond))
    # Nothing in it is later than the market's current simulated time.
    assert cond["t"] <= old.sim_now_ms


def test_conditions_do_not_change_what_comes_next(fake_wall: FakeWall) -> None:
    """Asking for summaries and conditions reads only; the next prices are the same."""
    a, b = runtime(fake_wall, 30), runtime(fake_wall, 30)
    for _ in range(3):
        sm.summarize(a, "SBX")
        sm.conditions(a, "SBX", SPECS["SBX"])
    fake_wall.advance(120_000)
    a.advance()
    b.advance()
    assert a.last_tick("SBX") == b.last_tick("SBX")


# ------------------------------------------------------------------------------ search
def test_search_is_partial_case_insensitive_and_ranked() -> None:
    syms = lambda q, cat="": [s.symbol for s in search_instruments(DEFAULT_INSTRUMENTS, q, cat)]  # noqa: E731
    assert syms("xau")[0] == "XAUUSD"
    assert syms("eurusd") == ["EURUSD"]
    assert syms("EUR/USD") == ["EURUSD"]
    assert set(syms("gold")) == {"XAUUSD"}
    assert set(syms("crypto")) == {"KITE", "BTCUSD", "ETHUSD"}
    assert syms("usd")[:3] == ["EURUSD", "GBPUSD", "XAUUSD"]  # symbol matches first
    assert set(syms("", "fx")) == {"ARCZEN", "EURUSD", "GBPUSD"}
    assert syms("nothing like this") == []


# --------------------------------------------------------------------------- REST + WS
@pytest.fixture
def harness(fake_wall: FakeWall) -> Iterator[Harness]:
    app = create_app(
        make_settings(
            instruments=("SBX", "EURUSD", "XAUUSD"), preroll_hours=26.0, demo_markets=False,
            genesis_ms=fake_wall.ms - 26 * HOUR,
        ),
        wall=fake_wall,
    )  # fmt: skip
    with TestClient(app) as client:
        yield Harness(client, fake_wall)


def test_rest_summaries_conditions_and_search(harness: Harness) -> None:
    c = harness.client
    body = c.get("/v1/markets/global/summaries?symbols=EURUSD,XAUUSD").json()
    assert body["reference"] == "mid" and body["period"] == "24h" and body["status"] == "running"
    rows = {r["symbol"]: r for r in body["summaries"]}
    assert set(rows) == {"EURUSD", "XAUUSD"}
    q = c.get("/v1/markets/global/instruments/XAUUSD/quote").json()["quote"]
    assert rows["XAUUSD"]["bid"] == q["bid"] and rows["XAUUSD"]["ask"] == q["ask"]
    assert len(rows["XAUUSD"]["mid"].split(".")[1]) == 2
    assert c.get("/v1/markets/global/summaries?period=week").status_code == 422
    assert c.get("/v1/markets/global/summaries?symbols=NOPE").status_code == 404
    assert len(c.get("/v1/markets/global/summaries").json()["summaries"]) == 3
    cond = c.get("/v1/markets/global/instruments/SBX/conditions").json()
    assert cond["simulated"] is True and "direction" in cond
    found = c.get("/v1/markets/global/instruments?q=gold").json()["instruments"]
    assert [i["symbol"] for i in found] == ["XAUUSD"]
    fx = c.get("/v1/markets/global/instruments?category=fx").json()["instruments"]
    assert [i["symbol"] for i in fx] == ["EURUSD"]


def subscribe_watch(ws: Any, sid: str = "w1", symbols: list[str] | None = None) -> dict[str, Any]:
    ws.send_json(
        {
            "op": "subscribe",
            "channel": "watch",
            "id": sid,
            "market": "global",
            "symbols": symbols or ["SBX", "EURUSD", "XAUUSD"],
        }
    )
    assert recv(ws) == {"type": "subscribed", "id": sid, "simulated": True}
    snap = recv(ws)
    assert snap["type"] == "snapshot" and snap["channel"] == "watch" and snap["seq"] == 0
    return snap


def test_watch_stream_snapshot_then_batched_quotes(harness: Harness) -> None:
    hub = harness.client.app.state.hub  # type: ignore[attr-defined]
    with harness.client.websocket_connect("/v1/stream") as ws:
        snap = subscribe_watch(ws)
        assert [s["symbol"] for s in snap["summaries"]] == ["SBX", "EURUSD", "XAUUSD"]
        assert snap["reference"] == "mid" and snap["status"] == "running"
        assert_no_leak(snap, harness.sim_now())
        # ONE subscription listens to all three quote topics.
        assert hub.subscriber_count() == 3
        harness.advance(90_000)  # crosses a minute boundary
        m = recv(ws)
        assert m["type"] == "watch" and m["seq"] == 1
        assert {q["symbol"] for q in m["quotes"]} == {"SBX", "EURUSD", "XAUUSD"}
        # A new simulated minute started: fresh summaries come along.
        assert {s["symbol"] for s in m["summaries"]} == {"SBX", "EURUSD", "XAUUSD"}
        for q in m["quotes"]:
            rt = harness.registry.get("global")
            assert rt is not None
            tick = rt.last_tick(q["symbol"])
            assert tick is not None and q["seq"] == tick.seq  # sequence for duplicate checks
        assert_no_leak(m, harness.sim_now())
        harness.advance(1_000)  # same minute: quotes only
        m2 = recv(ws)
        assert m2["seq"] == 2 and m2["summaries"] == []
        ws.send_json({"op": "unsubscribe", "id": "w1"})
        assert recv(ws) == {"type": "unsubscribed", "id": "w1"}
        assert hub.subscriber_count() == 0


def test_watch_rejects_unknown_symbols_and_bad_lists(harness: Harness) -> None:
    with harness.client.websocket_connect("/v1/stream") as ws:
        base = {"op": "subscribe", "channel": "watch", "id": "w", "market": "global"}
        ws.send_json({**base, "symbols": ["SBX", "NOPE"]})
        assert recv(ws)["code"] == "unknown_symbol"
        ws.send_json({**base, "symbols": []})
        assert recv(ws)["code"] == "bad_request"
        ws.send_json({**base, "symbols": ["SBX"] * 201})
        assert recv(ws)["code"] == "bad_request"
        ws.send_json({**base, "symbols": ["SBX"], "period": "week"})
        assert recv(ws)["code"] == "bad_request"
        # Duplicates collapse to one.
        snap = subscribe_watch(ws, "w2", ["SBX", "SBX"])
        assert len(snap["summaries"]) == 1
