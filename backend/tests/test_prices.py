from decimal import Decimal

import pytest
from hypothesis import given
from hypothesis import strategies as st

from soba.core.prices import PriceFormat


@pytest.mark.parametrize(
    ("tick_size", "ticks", "expected"),
    [
        ("0.1", 48000, "4800.0"),
        ("0.00001", 125000, "1.25000"),
        ("0.01", 7, "0.07"),
        ("0.01", -7, "-0.07"),
        ("0.25", 3, "0.75"),
        ("1", 42, "42"),
        ("5", 3, "15"),
        ("0.01", 0, "0.00"),
    ],
)
def test_format(tick_size: str, ticks: int, expected: str) -> None:
    assert PriceFormat.for_tick_size(tick_size).format(ticks) == expected


@given(
    st.sampled_from(["0.1", "0.01", "0.00001", "0.25", "1", "0.5", "10"]),
    st.integers(min_value=-(10**12), max_value=10**12),
)
def test_format_matches_decimal(tick_size: str, ticks: int) -> None:
    fmt = PriceFormat.for_tick_size(tick_size)
    assert Decimal(fmt.format(ticks)) == Decimal(ticks) * Decimal(tick_size)
    assert fmt.to_ticks(fmt.format(ticks)) == ticks


def test_off_grid_price_rejected() -> None:
    with pytest.raises(ValueError):
        PriceFormat.for_tick_size("0.25").to_ticks("1.1")


def test_non_positive_tick_rejected() -> None:
    with pytest.raises(ValueError):
        PriceFormat.for_tick_size("0")
