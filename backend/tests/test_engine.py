"""Determinism, chunking independence, snapshot/restore and tick invariants (P1-1..P1-4)."""

from __future__ import annotations

import dataclasses

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from soba.market.engine import BLOCK, PriceProcess
from soba.market.params import ProcessParams
from tests.conftest import process, seed_for, spec, tick_hash

# Golden hashes of the first 100,000 ticks. A change here means the engine's
# output changed: bump soba.ENGINE_VERSION and update deliberately.
GOLDEN = {
    "SBX": "1419df3e60391c1a871af873db256ce134af36106dda4a5507a6db5137936651",
    "KITE": "f6583996e0b91386a867707c4d4baa7d22d1b9106ae1cf711b89164b010e9889",
}


@pytest.mark.parametrize("symbol", sorted(GOLDEN))
def test_golden_output(symbol: str) -> None:
    ticks = process(symbol, market="golden").advance_to(100_000_000)
    assert len(ticks) == 100_000
    assert tick_hash(ticks) == GOLDEN[symbol]


def test_same_seed_same_ticks_different_seed_different_ticks() -> None:
    a = process(market="m1").advance_to(20_000_000)
    b = process(market="m1").advance_to(20_000_000)
    c = process(market="m2").advance_to(20_000_000)
    assert a == b
    assert tick_hash(a) != tick_hash(c)


@settings(max_examples=25, deadline=None)
@given(st.lists(st.integers(min_value=0, max_value=3 * BLOCK), min_size=1, max_size=12))
def test_chunking_does_not_change_output(chunks: list[int]) -> None:
    total = sum(chunks)
    reference = process().advance_to(total * 1000)
    p = process()
    got = []
    t = 0
    for n in chunks:
        t += n * 1000
        got.extend(p.advance_to(t))
    assert got == reference


def test_max_steps_caps_and_resumes() -> None:
    reference = process().advance_to(10_000_000)
    p = process()
    got = []
    while len(got) < len(reference):
        got.extend(p.advance_to(10_000_000, max_steps=777))
    assert got == reference


@pytest.mark.parametrize("split", [1, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK + 17])
def test_snapshot_restore_continues_identically(split: int) -> None:
    reference = process().advance_to(5 * BLOCK * 1000)
    p = process()
    head = p.advance_to(split * 1000)
    state = p.snapshot()
    restored = PriceProcess(spec(), seed_for(), 0, state=state)
    tail = restored.advance_to(5 * BLOCK * 1000)
    assert head + tail == reference
    # The original is unaffected by the snapshot.
    assert head + p.advance_to(5 * BLOCK * 1000) == reference


@pytest.mark.parametrize("symbol", ["SBX", "ARCZEN", "KITE", "OREX"])
def test_tick_invariants(symbol: str) -> None:
    p = process(symbol)
    ticks = p.advance_to(2 * 86_400_000)
    step = spec(symbol).params.step_ms
    prev_t = 0
    for i, k in enumerate(ticks, start=1):
        assert k.seq == i
        assert k.t == prev_t + step
        prev_t = k.t
        assert 0 < k.bid < k.mid < k.ask
        assert k.ask - k.mid == k.mid - k.bid  # symmetric spread around mid
        assert k.volume >= 1


def test_invariants_hold_under_extreme_shocks() -> None:
    p = process(
        "OREX",
        shock_rate_per_day=500.0,
        shock_size_hourly_sigma=20.0,
        annual_vol=3.0,
    )
    ticks = p.advance_to(86_400_000)
    assert p.diagnostics["shocks"] > 100
    for k in ticks:
        assert 0 < k.bid < k.ask
        assert k.ask - k.bid <= 2 * spec("OREX").params.max_half_spread_ticks


def test_no_ticks_before_their_time() -> None:
    p = process(start_ms=60_000)
    assert p.advance_to(60_000) == []
    assert [k.t for k in p.advance_to(62_500)] == [61_000, 62_000]
    assert p.next_t == 63_000


def test_start_must_align_to_step() -> None:
    with pytest.raises(ValueError):
        process(start_ms=1500)


@pytest.mark.parametrize(
    "bad",
    [
        {"annual_vol": 0},
        {"step_ms": 7000},
        {"garch_alpha": 0.5, "garch_beta": 0.6},
        {"student_df": 2.0},
        {"base_half_spread_ticks": 0},
        {"transitions": ((0.5, 0.5, 0, 0), (1, 0, 0, 0), (1, 0, 0, 0), (1, 0, 0, 0))},
    ],
)
def test_invalid_params_rejected(bad: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        dataclasses.replace(ProcessParams(annual_vol=0.2), **bad)


def test_diagnostics_are_not_prices() -> None:
    d = process().diagnostics
    assert set(d) == {"regime", "visits", "shocks", "false_breakouts"}
