"""Seed derivation and fairness commitments.

A market's seed is derived from a server master secret with HMAC-SHA256, so
seeds cannot be guessed from market ids. Each instrument gets its own stream
derived from the market seed. For competitions the SHA-256 of the market seed
is published up front and the seed itself revealed afterwards, which lets
anyone verify that prices were fixed before trading began.
"""

from __future__ import annotations

import hashlib
import hmac

import numpy as np


def derive_market_seed(master_secret: bytes, market_id: str) -> bytes:
    if len(master_secret) < 32:
        raise ValueError("master secret must be at least 32 bytes")
    return hmac.new(master_secret, b"soba/market/" + market_id.encode(), hashlib.sha256).digest()


def derive_instrument_seed(market_seed: bytes, symbol: str) -> bytes:
    return hmac.new(market_seed, b"soba/instrument/" + symbol.encode(), hashlib.sha256).digest()


def seed_commitment(market_seed: bytes) -> str:
    """Public commitment to a market seed (hex SHA-256)."""
    return hashlib.sha256(market_seed).hexdigest()


def verify_reveal(commitment: str, revealed_seed_hex: str) -> bool:
    return hmac.compare_digest(
        commitment, hashlib.sha256(bytes.fromhex(revealed_seed_hex)).hexdigest()
    )


def make_generator(seed: bytes) -> np.random.Generator:
    """PCG64 generator from 256 bits of seed material."""
    return np.random.Generator(np.random.PCG64(np.random.SeedSequence(int.from_bytes(seed, "big"))))
