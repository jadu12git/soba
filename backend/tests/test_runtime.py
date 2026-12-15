from __future__ import annotations

from soba.market.candles import ALL_TIMEFRAMES, Timeframe
from soba.market.clock import SimClock
from soba.market.runtime import (
    CandleUpdate,
    MarketConfig,
    MarketRuntime,
    QuoteUpdate,
    candle_topic,
    quote_topic,
)
from soba.streaming.hub import Hub, Mailbox
from tests.conftest import SECRET, FakeWall, spec


def _runtime(
    wall: FakeWall, speed: float = 1.0, hub: Hub | None = None, **kw: int
) -> MarketRuntime:
    genesis = wall.ms - 3 * 3_600_000
    cfg = MarketConfig("rt", "Runtime test", "personal", genesis, (spec("SBX"), spec("KITE")))
    return MarketRuntime(cfg, SECRET, SimClock(wall.ms, speed, wall), hub or Hub(), **kw)


def test_preroll_generates_history_up_to_now(fake_wall: FakeWall) -> None:
    rt = _runtime(fake_wall)
    n = rt.preroll()
    assert n == 2 * 3 * 3600
    assert rt.sim_now_ms == fake_wall.ms
    tick = rt.last_tick("SBX")
    assert tick is not None and tick.t == fake_wall.ms
    assert len(rt.closed_candles("SBX", Timeframe.H1, 10)) == 3


def test_never_generates_beyond_clock(fake_wall: FakeWall) -> None:
    rt = _runtime(fake_wall, speed=60)
    rt.preroll()
    fake_wall.advance(1_500)  # 90 simulated seconds
    rt.advance()
    assert rt.sim_now_ms == rt.clock.now_ms()
    for symbol in ("SBX", "KITE"):
        tick = rt.last_tick(symbol)
        assert tick is not None and tick.t <= rt.clock.now_ms()


def test_publishes_finals_and_latest(fake_wall: FakeWall) -> None:
    hub = Hub()
    rt = _runtime(fake_wall, hub=hub)
    rt.preroll()
    m1 = Mailbox(lambda: None)
    q = Mailbox(lambda: None)
    hub.subscribe(candle_topic("rt", "SBX", Timeframe.M1), m1)
    hub.subscribe(quote_topic("rt", "SBX"), q)
    fake_wall.advance(150_000)
    rt.advance()
    items = m1.drain()
    finals = [i for i in items if isinstance(i, CandleUpdate) and i.final]
    assert [i.candle.t for i in finals] == [fake_wall.ms - 150_000, fake_wall.ms - 90_000]
    assert isinstance(items[-1], CandleUpdate) and not items[-1].final
    quotes = q.drain()
    assert len(quotes) == 1 and isinstance(quotes[0], QuoteUpdate)
    assert quotes[0].tick.t == fake_wall.ms


def test_step_cap_spreads_work_over_calls(fake_wall: FakeWall) -> None:
    rt = _runtime(fake_wall, max_steps_per_advance=1000)
    rt.preroll()
    assert rt.sim_now_ms == fake_wall.ms
    fake_wall.advance(2_500_000)
    assert rt.advance() == 2000
    assert rt.sim_now_ms < fake_wall.ms
    while rt.advance():
        pass
    assert rt.sim_now_ms == fake_wall.ms


def test_runtime_is_deterministic_regardless_of_advance_pattern(fake_wall: FakeWall) -> None:
    a = _runtime(fake_wall)
    a.preroll()
    w2 = FakeWall(fake_wall.ms - 3 * 3_600_000)
    b = MarketRuntime(a.config, SECRET, SimClock(w2.ms, 1.0, w2), Hub())
    for _ in range(36):
        w2.advance(300_000)
        b.advance()
    for tf in ALL_TIMEFRAMES:
        assert a.closed_candles("KITE", tf, 1000) == b.closed_candles("KITE", tf, 1000)
        assert a.forming_candle("KITE", tf) == b.forming_candle("KITE", tf)


def test_public_info_hides_secrets(fake_wall: FakeWall) -> None:
    rt = _runtime(fake_wall)
    info = rt.public_info()
    assert set(info) == {
        "id",
        "name",
        "kind",
        "status",
        "speed",
        "sim_now",
        "seed_commitment",
        "simulated",
    }
    assert len(str(info["seed_commitment"])) == 64


def test_pause_stops_market(fake_wall: FakeWall) -> None:
    rt = _runtime(fake_wall)
    rt.preroll()
    rt.pause()
    fake_wall.advance(60_000)
    assert rt.advance() == 0
    rt.resume()
    fake_wall.advance(5_000)
    assert rt.advance() == 10
