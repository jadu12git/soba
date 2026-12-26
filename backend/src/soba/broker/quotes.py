"""Market quote service: the latest authoritative bid/ask per instrument.

Quotes come straight from the synthetic market engine's ticks. The engine already produces a
bid and an ask around the mid, on the tick grid, with a spread that widens with volatility,
thin liquidity and shocks (see market/engine.py). The broker never invents its own prices:

* buy orders fill at the ask, sell orders at the bid;
* longs are valued (and closed) at the bid, shorts at the ask;
* charts draw the mid price (labelled as such in the UI).

A quote is "stale" when the market has produced no tick for ``STALE_WALL_MS`` of real time
while it is running (the engine stalled). A paused market's last quote is not stale: it is
the current price of a frozen market, and orders wait for the first tick after resume.
"""

from __future__ import annotations

from dataclasses import dataclass

from soba.market.engine import Tick

STALE_WALL_MS = 10_000


@dataclass(frozen=True, slots=True)
class Quote:
    market_id: str
    symbol: str
    seq: int
    t: int  # simulated ms
    bid: int  # ticks
    ask: int
    mid: int
    received_wall: int

    @property
    def spread(self) -> int:
        return self.ask - self.bid

    @classmethod
    def from_tick(cls, market_id: str, symbol: str, tick: Tick, wall: int) -> Quote:
        if tick.ask < tick.bid:
            raise ValueError("ask below bid")
        return cls(market_id, symbol, tick.seq, tick.t, tick.bid, tick.ask, tick.mid, wall)


class QuoteService:
    def __init__(self) -> None:
        self._latest: dict[tuple[str, str], Quote] = {}

    def update(self, quote: Quote) -> bool:
        """Store ``quote`` if it is newer than the one we have. Returns False for a duplicate or
        out-of-order tick (same or lower sequence number), which must not be processed again."""
        key = (quote.market_id, quote.symbol)
        cur = self._latest.get(key)
        if cur is not None and quote.seq <= cur.seq:
            return False
        self._latest[key] = quote
        return True

    def get(self, market_id: str, symbol: str) -> Quote | None:
        return self._latest.get((market_id, symbol))

    def reset(self, market_id: str) -> None:
        for key in [k for k in self._latest if k[0] == market_id]:
            del self._latest[key]

    def restore(self, market_id: str, quotes: dict[str, Quote | None]) -> None:
        """Put back earlier quotes after a batch of ticks could not be processed."""
        for symbol, q in quotes.items():
            if q is None:
                self._latest.pop((market_id, symbol), None)
            else:
                self._latest[(market_id, symbol)] = q

    @staticmethod
    def is_stale(quote: Quote, wall_now: int, market_paused: bool) -> bool:
        return not market_paused and wall_now - quote.received_wall > STALE_WALL_MS
