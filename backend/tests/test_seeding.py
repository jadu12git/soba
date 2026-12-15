import pytest

from soba.market.seeding import (
    derive_instrument_seed,
    derive_market_seed,
    seed_commitment,
    verify_reveal,
)

SECRET = b"s" * 32


def test_seeds_differ_by_market_and_symbol() -> None:
    a = derive_market_seed(SECRET, "a")
    b = derive_market_seed(SECRET, "b")
    assert a != b
    assert derive_instrument_seed(a, "SBX") != derive_instrument_seed(a, "KITE")
    assert derive_market_seed(SECRET, "a") == a


def test_secret_changes_seed() -> None:
    assert derive_market_seed(SECRET, "a") != derive_market_seed(b"t" * 32, "a")


def test_short_secret_rejected() -> None:
    with pytest.raises(ValueError):
        derive_market_seed(b"short", "a")


def test_commit_and_reveal() -> None:
    seed = derive_market_seed(SECRET, "contest-1")
    commitment = seed_commitment(seed)
    assert verify_reveal(commitment, seed.hex())
    assert not verify_reveal(commitment, derive_market_seed(SECRET, "contest-2").hex())
    # The commitment does not reveal the seed.
    assert seed.hex() not in commitment
