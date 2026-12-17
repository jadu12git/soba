"""Instrument profiles behave differently (Market Watch, section 7).

The catalog's instruments are inspired by well-known markets. Each one has a generation profile
(major FX, precious metal, equity index, crypto...). These tests check that the profiles are not
the same process with a different name and starting price: measured over several simulated days,
forex-like pairs move less in % terms than index-like instruments, which move less than crypto-like
coins, and crypto- and metal-like instruments have stronger volatility bursts. They are
educational assumptions, so the bounds are loose on purpose.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

from soba.market.instruments import ASSET_CLASSES, DEFAULT_INSTRUMENTS, PROFILE_LABELS
from tests.conftest import process

pytestmark = pytest.mark.slow

DAY = 86_400_000
SEEDS = ("profiles-a", "profiles-b")


def _measure(symbol: str, market: str) -> tuple[float, float, float]:
    """(annualised 1m volatility, volatility burstiness, mean spread as % of price).

    Burstiness = 95th / 5th percentile of hourly realised volatility: how much calmer and
    wilder hours differ. (Kurtosis was too noisy to compare: one shock dominates it.)"""
    ticks = process(symbol, market=market).advance_to(4 * DAY)
    mids = np.array([t.mid for t in ticks], dtype=float)
    spreads = np.array([t.ask - t.bid for t in ticks], dtype=float)
    r1 = np.diff(np.log(mids[59::60]))
    vol = float(r1.std() * math.sqrt(365 * 1440))
    hourly = r1[: len(r1) // 60 * 60].reshape(-1, 60).std(axis=1)
    burst = float(np.percentile(hourly, 95) / np.percentile(hourly, 5))
    return vol, burst, float((spreads / mids).mean() * 100)


@pytest.fixture(scope="module")
def stats() -> dict[str, list[tuple[float, float, float]]]:
    out: dict[str, list[tuple[float, float, float]]] = {}
    for s in DEFAULT_INSTRUMENTS:
        out[s.symbol] = [_measure(s.symbol, m) for m in SEEDS]
    return out


def _avg(stats: dict[str, list[tuple[float, float, float]]], syms: list[str], i: int) -> float:
    return float(np.mean([v[i] for s in syms for v in stats[s]]))


def _by_profile(profile: str) -> list[str]:
    return [s.symbol for s in DEFAULT_INSTRUMENTS if s.profile == profile]


def test_every_instrument_has_a_known_profile_and_category() -> None:
    for s in DEFAULT_INSTRUMENTS:
        assert s.profile in PROFILE_LABELS, s.symbol
        assert s.asset_class in ASSET_CLASSES
        assert s.description


def test_volatility_ordering(stats: dict[str, list[tuple[float, float, float]]]) -> None:
    fx = _avg(stats, _by_profile("major_fx"), 0)
    index = _avg(stats, _by_profile("equity_index"), 0)
    metal = _avg(stats, _by_profile("precious_metal"), 0)
    coin = _avg(stats, _by_profile("crypto"), 0)
    assert fx < index < coin
    assert fx < metal < coin


def test_crypto_and_metals_have_stronger_volatility_bursts_than_fx(
    stats: dict[str, list[tuple[float, float, float]]],
) -> None:
    fx = _avg(stats, _by_profile("major_fx"), 1)
    assert _avg(stats, _by_profile("crypto"), 1) > fx
    assert _avg(stats, _by_profile("precious_metal"), 1) > fx


def test_fx_spreads_are_tighter_than_crypto_and_metals(
    stats: dict[str, list[tuple[float, float, float]]],
) -> None:
    fx = max(v[2] for s in _by_profile("major_fx") for v in stats[s])
    for profile in ("crypto", "precious_metal"):
        assert _avg(stats, _by_profile(profile), 2) > fx


def test_each_instrument_is_near_its_configured_volatility(
    stats: dict[str, list[tuple[float, float, float]]],
) -> None:
    for s in DEFAULT_INSTRUMENTS:
        realised = float(np.mean([v[0] for v in stats[s.symbol]]))
        assert 0.5 * s.params.annual_vol < realised < 1.8 * s.params.annual_vol, s.symbol
