from __future__ import annotations

import dataclasses
import hashlib

import pytest

from soba.market.engine import PriceProcess, Tick
from soba.market.instruments import DEFAULT_INSTRUMENTS, InstrumentSpec
from soba.market.seeding import derive_instrument_seed, derive_market_seed

SECRET = b"\x01" * 32


def spec(symbol: str = "SBX", **param_overrides: object) -> InstrumentSpec:
    base = next(s for s in DEFAULT_INSTRUMENTS if s.symbol == symbol)
    if not param_overrides:
        return base
    return dataclasses.replace(base, params=dataclasses.replace(base.params, **param_overrides))


def seed_for(symbol: str = "SBX", market: str = "test", secret: bytes = SECRET) -> bytes:
    return derive_instrument_seed(derive_market_seed(secret, market), symbol)


def process(
    symbol: str = "SBX", market: str = "test", start_ms: int = 0, **overrides: object
) -> PriceProcess:
    return PriceProcess(spec(symbol, **overrides), seed_for(symbol, market), start_ms)


def tick_hash(ticks: list[Tick]) -> str:
    h = hashlib.sha256()
    for t in ticks:
        h.update(f"{t.seq},{t.t},{t.bid},{t.ask},{t.mid},{t.volume};".encode())
    return h.hexdigest()


class FakeWall:
    """Controllable wall clock in milliseconds."""

    def __init__(self, ms: int) -> None:
        self.ms = ms

    def __call__(self) -> int:
        return self.ms

    def advance(self, ms: int) -> None:
        self.ms += ms


@pytest.fixture
def fake_wall() -> FakeWall:
    # 2026-12-13 10:00:00 UTC
    return FakeWall(1_797_156_000_000)
