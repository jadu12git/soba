"""Multi-timeframe aggregation from one tick stream (P1-5, P1-6)."""

from __future__ import annotations

import itertools

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from soba.market.candles import ALL_TIMEFRAMES, Candle, CandleAggregator, Timeframe, fold
from soba.market.engine import Tick
from tests.conftest import process

DAY = 86_400_000


@pytest.fixture(scope="module")
def three_days() -> CandleAggregator:
    agg = CandleAggregator(history_limit=10_000)
    for tick in process(market="candles").advance_to(3 * DAY + 37_000):
        agg.ingest(tick)
    return agg


def _all(agg: CandleAggregator, tf: Timeframe) -> list[Candle]:
    out = agg.closed(tf, limit=10_000)
    forming = agg.forming(tf)
    assert forming is not None
    return [*out, forming]


@pytest.mark.parametrize(
    ("low", "high"),
    [(a, b) for a, b in itertools.combinations(ALL_TIMEFRAMES, 2) if b.ms % a.ms == 0],
)
def test_higher_timeframe_is_fold_of_lower(
    three_days: CandleAggregator, low: Timeframe, high: Timeframe
) -> None:
    lows = _all(three_days, low)
    by_bucket: dict[int, list[Candle]] = {}
    for c in lows:
        by_bucket.setdefault(high.bucket(c.t), []).append(c)
    highs = _all(three_days, high)
    assert [h.t for h in highs] == sorted(by_bucket)
    for h in highs:
        assert fold(by_bucket[h.t], h.t) == h


def test_every_tick_counted_once(three_days: CandleAggregator) -> None:
    n = sum(c.n for c in _all(three_days, Timeframe.M1))
    for tf in ALL_TIMEFRAMES:
        assert sum(c.n for c in _all(three_days, tf)) == n
    assert n == 3 * 86_400 + 37


@pytest.mark.parametrize("tf", ALL_TIMEFRAMES)
def test_alignment(three_days: CandleAggregator, tf: Timeframe) -> None:
    for c in _all(three_days, tf):
        assert c.t % tf.ms == 0
    starts = [c.t for c in _all(three_days, tf)]
    assert all(b - a == tf.ms for a, b in itertools.pairwise(starts))


def test_four_hour_and_daily_boundaries_are_utc() -> None:
    assert Timeframe.H4.bucket(1_797_156_000_000) % (4 * 3_600_000) == 0
    hours = {(c.t // 3_600_000) % 24 for c in _all_h4()}
    assert hours <= {0, 4, 8, 12, 16, 20}
    assert Timeframe.D1.bucket(DAY + 5) == DAY


def _all_h4() -> list[Candle]:
    agg = CandleAggregator([Timeframe.H4])
    for tick in process(market="h4", start_ms=3 * 3_600_000).advance_to(2 * DAY):
        agg.ingest(tick)
    return _all(agg, Timeframe.H4)


def test_ohlc_consistency(three_days: CandleAggregator) -> None:
    for tf in ALL_TIMEFRAMES:
        for c in _all(three_days, tf):
            assert c.l <= min(c.o, c.c) <= max(c.o, c.c) <= c.h
            assert c.v >= c.n >= 1


def test_closed_candles_reported_once_in_order() -> None:
    agg = CandleAggregator()
    closed: dict[Timeframe, list[int]] = {tf: [] for tf in ALL_TIMEFRAMES}
    for tick in process(market="once").advance_to(DAY + 1000):
        for tf, c in agg.ingest(tick):
            closed[tf].append(c.t)
    for tf, starts in closed.items():
        assert starts == sorted(set(starts))
        assert starts == [c.t for c in agg.closed(tf, limit=10_000)]
    assert len(closed[Timeframe.M1]) == 1440
    assert closed[Timeframe.D1] == [0]


def test_history_paging() -> None:
    agg = CandleAggregator([Timeframe.M1], history_limit=100)
    for tick in process(market="paging").advance_to(200 * 60_000 + 1000):
        agg.ingest(tick)
    recent = agg.closed(Timeframe.M1, limit=10)
    assert [c.t for c in recent] == [m * 60_000 for m in range(190, 200)]
    older = agg.closed(Timeframe.M1, limit=10, before=recent[0].t)
    assert [c.t for c in older] == [m * 60_000 for m in range(180, 190)]
    assert len(agg.closed(Timeframe.M1, limit=1000)) == 100  # bounded memory
    assert agg.closed(Timeframe.M1, limit=0) == []


def test_rejects_out_of_order_ticks() -> None:
    agg = CandleAggregator()
    agg.ingest(Tick(1, 2000, 9, 11, 10, 1))
    with pytest.raises(ValueError):
        agg.ingest(Tick(2, 2000, 9, 11, 10, 1))


def test_returned_candles_are_copies() -> None:
    agg = CandleAggregator([Timeframe.M1])
    agg.ingest(Tick(1, 1000, 9, 11, 10, 1))
    c = agg.forming(Timeframe.M1)
    assert c is not None
    c.h = 999
    assert agg.forming(Timeframe.M1) == Candle(0, 10, 10, 10, 10, 1, 1)


@settings(max_examples=40, deadline=None)
@given(
    st.lists(
        st.tuples(st.integers(1, 400_000), st.integers(1, 10_000), st.integers(1, 50)),
        min_size=1,
        max_size=300,
    )
)
def test_fold_invariant_for_irregular_ticks(steps: list[tuple[int, int, int]]) -> None:
    """Holds for any strictly increasing tick times, not just the engine's 1 s grid."""
    agg = CandleAggregator(history_limit=10_000)
    t = 0
    for i, (dt, price, vol) in enumerate(steps, start=1):
        t += dt
        agg.ingest(Tick(i, t, price - 1 if price > 1 else price, price + 1, price, vol))
    m1 = _all(agg, Timeframe.M1)
    for tf in ALL_TIMEFRAMES[1:]:
        groups: dict[int, list[Candle]] = {}
        for c in m1:
            groups.setdefault(tf.bucket(c.t), []).append(c)
        assert [fold(groups[k], k) for k in sorted(groups)] == _all(agg, tf)


def test_candle_buy_volume_is_the_sum_of_its_ticks_buy_volume() -> None:
    """Every candle carries the simulated buy volume of the ticks it was folded from."""
    agg = CandleAggregator(timeframes=[Timeframe.M1, Timeframe.H1], history_limit=10_000)
    ticks = list(process(market="candles-bv").advance_to(2 * 3_600_000 + 5_000))
    for tick in ticks:
        agg.ingest(tick)
    for tf in (Timeframe.M1, Timeframe.H1):
        for c in _all(agg, tf):
            inside = [t for t in ticks if tf.bucket(t.t) == c.t]
            assert c.bv == sum(t.buy_volume for t in inside)
            assert c.v == sum(t.volume for t in inside)
            assert 0 <= c.bv <= c.v
    assert any(c.bv > 0 for c in _all(agg, Timeframe.M1))


def test_fold_adds_buy_volume_and_old_candles_default_to_zero() -> None:
    a = Candle(0, 10, 12, 9, 11, 5, 2, 3)
    b = Candle(60_000, 11, 13, 10, 12, 7, 3, 1)
    assert fold([a, b], 0) == Candle(0, 10, 13, 9, 12, 12, 5, 4)
    assert Candle(0, 1, 1, 1, 1, 1, 1).bv == 0  # built the old way, without buy volume
