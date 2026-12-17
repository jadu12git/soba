"""Statistical properties of the synthetic market (P1-7, P1-8, P1-12).

Thresholds are deliberately loose bounds around real-market stylised facts so
that parameter changes which flatten or break the market fail loudly.
"""

from __future__ import annotations

import math
import time

import numpy as np
import pytest

from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.params import RANGE, TREND_DOWN, TREND_UP, TURBULENT
from tests.conftest import process

pytestmark = pytest.mark.slow

DAY = 86_400_000


def _acf(x: np.ndarray, lag: int) -> float:
    x = x - x.mean()
    return float((x[:-lag] * x[lag:]).mean() / x.var())


@pytest.fixture(scope="module", params=[s.symbol for s in DEFAULT_INSTRUMENTS])
def week(request: pytest.FixtureRequest) -> tuple[str, np.ndarray, dict[str, object]]:
    p = process(request.param, market="realism")
    mids = np.array([k.mid for k in p.advance_to(7 * DAY)], dtype=float)
    return request.param, mids, p.diagnostics


def test_fat_tails(week: tuple[str, np.ndarray, dict[str, object]]) -> None:
    _, mids, _ = week
    r = np.diff(np.log(mids[59::60]))
    excess_kurtosis = ((r - r.mean()) ** 4).mean() / r.var() ** 2 - 3
    assert excess_kurtosis > 1.0


def test_volatility_clustering(week: tuple[str, np.ndarray, dict[str, object]]) -> None:
    _, mids, _ = week
    r = np.abs(np.diff(np.log(mids[59::60])))
    acfs = [_acf(r, lag) for lag in range(1, 31)]
    assert min(acfs) > 0.0
    assert float(np.mean(acfs)) > 0.05


def test_returns_nearly_uncorrelated(week: tuple[str, np.ndarray, dict[str, object]]) -> None:
    _, mids, _ = week
    r = np.diff(np.log(mids[59::60]))
    assert abs(_acf(r, 1)) < 0.1


def test_realised_volatility_near_target(week: tuple[str, np.ndarray, dict[str, object]]) -> None:
    symbol, mids, _ = week
    from tests.conftest import spec

    r = np.diff(np.log(mids[59::60]))
    realised = float(r.std() * math.sqrt(365 * 1440))
    target = spec(symbol).params.annual_vol
    assert 0.6 * target < realised < 1.8 * target


def test_all_regimes_visited(week: tuple[str, np.ndarray, dict[str, object]]) -> None:
    _, _, diag = week
    visits = diag["visits"]
    assert isinstance(visits, list)
    for regime in (RANGE, TREND_UP, TREND_DOWN, TURBULENT):
        assert visits[regime] > 0


def test_false_breakouts_happen_across_seeds() -> None:
    total = 0
    for m in range(4):
        p = process(market=f"fb-{m}")
        p.advance_to(7 * DAY)
        diag = p.diagnostics
        assert isinstance(diag["false_breakouts"], int)
        total += diag["false_breakouts"]
    assert total > 0


def test_shock_rate_and_aftermath() -> None:
    rate = 24.0  # per simulated day, raised so the test is statistically tight
    p = process("SBX", market="shocks", shock_rate_per_day=rate)
    days = 5
    ticks = p.advance_to(days * DAY)
    shocks = p.diagnostics["shocks"]
    assert isinstance(shocks, int)
    expected = rate * days
    assert abs(shocks - expected) < 4 * math.sqrt(expected)

    # Spreads are wider in the minutes after large moves than on average.
    mids = np.array([k.mid for k in ticks], dtype=float)
    spreads = np.array([k.ask - k.bid for k in ticks], dtype=float)
    moves = np.abs(np.diff(np.log(mids), 30))
    big = np.argsort(moves)[-50:]
    after = np.concatenate([spreads[i + 30 : i + 330] for i in big if i + 330 < len(spreads)])
    assert after.mean() > 1.2 * spreads.mean()


def test_generation_throughput() -> None:
    p = process("SBX", market="bench")
    start = time.perf_counter()
    n = len(p.advance_to(200_000_000))
    rate = n / (time.perf_counter() - start)
    assert rate > 20_000, f"{rate:,.0f} ticks/s"
