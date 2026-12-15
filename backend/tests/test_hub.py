from __future__ import annotations

from soba.market.candles import Candle, Timeframe
from soba.market.engine import Tick
from soba.market.runtime import CandleUpdate, QuoteUpdate
from soba.streaming.hub import Hub, Mailbox


def _cu(t: int, final: bool) -> CandleUpdate:
    return CandleUpdate("m", "SBX", Timeframe.M1, Candle(t, 1, 1, 1, 1, 1, 1), final)


def test_latest_is_coalesced() -> None:
    wakes: list[int] = []
    mb = Mailbox(lambda: wakes.append(1))
    for i in range(5):
        mb.put_latest(QuoteUpdate("m", "SBX", Tick(i, i * 1000, 1, 3, 2, 1)))
    items = mb.drain()
    assert len(items) == 1
    assert items[0].tick.seq == 4
    assert len(wakes) == 5
    assert not mb.pending()


def test_finals_are_kept_in_order_and_clear_stale_forming() -> None:
    mb = Mailbox(lambda: None)
    mb.put_latest(_cu(0, False))
    mb.put_final(_cu(0, True))
    assert mb.latest is None  # forming candle for t=0 is superseded by its final
    mb.put_final(_cu(60_000, True))
    mb.put_latest(_cu(120_000, False))
    items = mb.drain()
    assert [(i.candle.t, i.final) for i in items] == [(0, True), (60_000, True), (120_000, False)]


def test_overflow_is_flagged() -> None:
    mb = Mailbox(lambda: None, max_finals=2)
    for t in range(3):
        mb.put_final(_cu(t * 60_000, True))
    assert mb.overflowed
    assert len(mb.finals) == 2


def test_hub_routes_by_topic() -> None:
    hub = Hub()
    a, b = Mailbox(lambda: None), Mailbox(lambda: None)
    hub.subscribe(("x",), a)
    hub.subscribe(("y",), b)
    hub.publish_final(("x",), _cu(0, True))
    assert a.pending() and not b.pending()
    hub.unsubscribe(("x",), a)
    assert hub.subscriber_count(("x",)) == 0
    assert hub.subscriber_count() == 1
    hub.publish_latest(("x",), _cu(0, False))  # no subscribers: no error
