"""In-memory registry of running markets (persistent in Phase 2)."""

from __future__ import annotations

from collections.abc import Iterator

from soba.market.runtime import MarketRuntime


class MarketRegistry:
    def __init__(self) -> None:
        self._markets: dict[str, MarketRuntime] = {}

    def add(self, runtime: MarketRuntime) -> None:
        if runtime.market_id in self._markets:
            raise ValueError(f"market {runtime.market_id} already registered")
        self._markets[runtime.market_id] = runtime

    def remove(self, market_id: str) -> None:
        self._markets.pop(market_id, None)

    def get(self, market_id: str) -> MarketRuntime | None:
        return self._markets.get(market_id)

    def __iter__(self) -> Iterator[MarketRuntime]:
        return iter(self._markets.values())

    def __len__(self) -> int:
        return len(self._markets)
