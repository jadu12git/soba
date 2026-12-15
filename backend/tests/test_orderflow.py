"""Simulated order flow: the engine's buy/sell split and the volume-at-price book."""

from __future__ import annotations

import hashlib
from itertools import pairwise

import pytest

from soba.market.candles import CandleAggregator, Timeframe
from soba.market.engine import Tick
from soba.market.orderflow import OrderFlowBook, auto_row, bin_levels
from tests.conftest import process

# Pins the simulated buy volume of the first 100,000 ticks (prices are pinned in test_engine.py).
GOLDEN_FLOW = {
    "SBX": "e48f0146ecd314902e654991b9ac8d159ede704b8c94f96832c1dd5bbc9b051a",
    "KITE": "f4ac4bd70e207fb59b8d5100a9949d5174b501d5303aaf62367811e4dd71875d",
}


def flow_hash(ticks: list[Tick]) -> str:
    return hashlib.sha256(",".join(str(t.buy_volume) for t in ticks).encode()).hexdigest()


@pytest.mark.parametrize("symbol", sorted(GOLDEN_FLOW))
def test_golden_order_flow(symbol: str) -> None:
    ticks = process(symbol, market="golden").advance_to(100_000_000)
    assert flow_hash(ticks) == GOLDEN_FLOW[symbol]


def test_buy_volume_is_part_of_volume_and_follows_price() -> None:
    ticks = process("SBX").advance_to(20_000_000)
    assert all(0 <= t.buy_volume <= t.volume for t in ticks)
    assert all(t.sell_volume == t.volume - t.buy_volume for t in ticks)
    total = sum(t.volume for t in ticks)
    share = sum(t.buy_volume for t in ticks) / total
    assert 0.45 < share < 0.55  # no built-in buying or selling bias
    up = [t for a, t in pairwise(ticks) if t.mid > a.mid]
    down = [t for a, t in pairwise(ticks) if t.mid < a.mid]
    up_share = sum(t.buy_volume for t in up) / sum(t.volume for t in up)
    down_share = sum(t.buy_volume for t in down) / sum(t.volume for t in down)
    # Price rises come mostly with buying, falls mostly with selling.
    assert up_share > 0.6 and down_share < 0.4


def _book_and_candles(n_ms: int) -> tuple[OrderFlowBook, CandleAggregator, list[Tick]]:
    ticks = process("KITE").advance_to(n_ms)
    book, agg = OrderFlowBook(10_000), CandleAggregator()
    for t in ticks:
        book.ingest(t)
        agg.ingest(t)
    return book, agg, ticks


@pytest.mark.parametrize("tf", [Timeframe.M1, Timeframe.M15, Timeframe.H1])
def test_footprints_add_up_to_their_candles(tf: Timeframe) -> None:
    book, agg, _ = _book_and_candles(6 * 3_600_000)
    candles = agg.closed(tf, 1000)
    forming = agg.forming(tf)
    assert forming is not None
    for c in [*candles, forming]:
        fp = book.footprint(c.t, tf.ms, 1)
        assert fp is not None and fp.complete
        assert fp.buy + fp.sell == c.v  # same volume as the candle
        assert sum(r[3] for r in fp.rows) == c.n  # one second per tick
        prices = [r[0] for r in fp.rows]
        assert prices == sorted(prices)
        assert min(prices) == c.l and max(prices) == c.h  # rows span exactly the candle


def test_row_binning_keeps_totals() -> None:
    book, agg, _ = _book_and_candles(3_600_000)
    c = agg.closed(Timeframe.M15, 1)[0]
    fine = book.footprint(c.t, Timeframe.M15.ms, 1)
    coarse = book.footprint(c.t, Timeframe.M15.ms, 5)
    assert fine is not None and coarse is not None
    assert (fine.buy, fine.sell) == (coarse.buy, coarse.sell)
    assert all(r[0] % 5 == 0 for r in coarse.rows)
    assert len(coarse.rows) <= len(fine.rows)


def test_bin_levels_rejects_zero_rows() -> None:
    with pytest.raises(ValueError):
        bin_levels({1: [1, 1, 1]}, 0)


def test_chunking_does_not_change_order_flow() -> None:
    a = process("SBX").advance_to(5_000_000)
    p = process("SBX")
    b: list[Tick] = []
    for end in range(250_000, 5_000_001, 250_000):
        b += p.advance_to(end)
    assert [t.buy_volume for t in a] == [t.buy_volume for t in b]


def test_book_rejects_out_of_order_ticks() -> None:
    book = OrderFlowBook()
    book.ingest(Tick(1, 2000, 9, 11, 10, 5, 2))
    with pytest.raises(ValueError):
        book.ingest(Tick(2, 2000, 9, 11, 10, 5, 2))


def test_old_minutes_are_forgotten_and_marked_incomplete() -> None:
    book = OrderFlowBook(history_minutes=3)
    for i in range(1, 301):  # five minutes of one-second ticks
        book.ingest(Tick(i, i * 1000, 9, 11, 10, 4, 1))
    assert book.footprint(0, 60_000, 1) is None  # minute 0 was dropped
    fp = book.footprint(0, 300_000, 1)  # a 5m candle that started before the history
    assert fp is not None and not fp.complete
    late = book.footprint(180_000, 60_000, 1)
    assert late is not None and late.complete
    assert late.rows == ((10, 60, 180, 60),)


def test_nothing_after_the_last_tick() -> None:
    book = OrderFlowBook()
    book.ingest(Tick(1, 1000, 9, 11, 10, 4, 1))
    assert book.footprint(60_000, 60_000, 1) is None


def test_closed_ranges_are_cached_but_forming_ones_are_live() -> None:
    book = OrderFlowBook()
    for i in range(1, 121):
        book.ingest(Tick(i, i * 1000, 9, 11, 10, 2, 1))
    first = book.levels(0, 60_000)
    assert book.levels(0, 60_000) is first  # closed minute: cached
    live = book.levels(120_000, 180_000)[10][2]  # the minute still forming
    book.ingest(Tick(121, 121_000, 9, 11, 10, 2, 1))
    assert book.levels(120_000, 180_000)[10][2] == live + 1


def test_auto_row() -> None:
    assert auto_row([], 12) == 1
    assert auto_row([0, 0], 12) == 1
    assert auto_row([120, 120, 5000], 12) == 10  # median, so one spike doesn't decide
    assert auto_row([3], 12) == 1
