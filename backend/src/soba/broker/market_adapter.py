"""Adapts a running MarketRuntime to the broker's MarketView protocol."""

from __future__ import annotations

from soba.market.depth import Depth
from soba.market.instruments import InstrumentSpec
from soba.market.runtime import MarketRuntime


class RuntimeMarket:
    def __init__(self, runtime: MarketRuntime) -> None:
        self.runtime = runtime

    @property
    def market_id(self) -> str:
        return self.runtime.market_id

    @property
    def instance(self) -> str:
        return self.runtime.instance

    @property
    def specs(self) -> dict[str, InstrumentSpec]:
        return self.runtime.specs

    @property
    def kind(self) -> str:
        return self.runtime.config.kind

    def sim_now(self) -> int:
        return self.runtime.sim_now_ms

    def paused(self) -> bool:
        return self.runtime.clock.paused

    def depth(self, symbol: str, seq: int, bid: int, ask: int) -> Depth:
        return self.runtime.depth(symbol, seq, bid, ask)
