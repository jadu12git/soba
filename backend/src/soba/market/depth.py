"""Simulated order book depth (market depth) for each quote.

The price process makes one best bid and one best ask per tick. This module adds the levels
behind them: ``levels`` prices on each side, each with a size (how much could trade there).
It is what lets an order bigger than the best level fill across several prices (size impact)
or only partly.

Rules (also in docs/broker/PLAN.md):

* Level 0 is the best bid / best ask of the tick, so a small order fills exactly where it did
  before depth existed. Further levels step away from it by ``gap`` ticks, where
  gap = max(1, spread // 4): a wider market also has more widely spaced levels.
* Size at level i = touch x liquidity x (1 + 0.4 i) x u, rounded down to the quantity step (at
  least one step). ``touch`` is the instrument's typical size at the best price; ``liquidity``
  = clamp(normal spread / current spread, 0.15, 1.5), so when the spread widens (news, thin
  markets) the book also gets thinner; ``u`` is a deterministic factor in [0.5, 1.5).
* ``u`` comes from a keyed hash (BLAKE2b) of the tick's sequence number, the side and the level.
  The key is derived from the instrument's secret seed, so the book can't be predicted, uses
  no random numbers of the price process (prices are bit-for-bit unchanged) and is the same
  every time the same tick is looked at.

The book exists only for ticks that already happened; nothing here looks ahead.
"""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass
from decimal import ROUND_DOWN, Decimal

from soba.market.instruments import InstrumentSpec

LEVEL_GROWTH = Decimal("0.4")
MIN_LIQUIDITY = Decimal("0.15")
MAX_LIQUIDITY = Decimal("1.5")


def derive_depth_key(instrument_seed: bytes) -> bytes:
    return hmac.new(instrument_seed, b"soba/depth", hashlib.sha256).digest()


@dataclass(frozen=True, slots=True)
class Level:
    price: int  # ticks
    size: Decimal  # quantity units


@dataclass(frozen=True, slots=True)
class Depth:
    seq: int
    bids: tuple[Level, ...]  # best (highest) first
    asks: tuple[Level, ...]  # best (lowest) first

    def side(self, buy: bool) -> tuple[Level, ...]:
        """The levels a buy (asks) or a sell (bids) trades against."""
        return self.asks if buy else self.bids


def _unit(key: bytes, seq: int, side: str, level: int) -> Decimal:
    h = hashlib.blake2b(f"{seq}:{side}:{level}".encode(), key=key, digest_size=8).digest()
    return Decimal(int.from_bytes(h, "big")) / Decimal(2**64)


def build_depth(spec: InstrumentSpec, key: bytes, seq: int, bid: int, ask: int) -> Depth:
    t = spec.trading
    step = t.quantity_step
    spread = max(1, ask - bid)
    normal = max(1, 2 * spec.params.base_half_spread_ticks)
    liquidity = min(MAX_LIQUIDITY, max(MIN_LIQUIDITY, Decimal(normal) / Decimal(spread)))
    gap = max(1, spread // 4)

    def size(side: str, i: int) -> Decimal:
        u = Decimal("0.5") + _unit(key, seq, side, i)
        raw = t.depth_touch * liquidity * (1 + LEVEL_GROWTH * i) * u
        n = (raw / step).to_integral_value(rounding=ROUND_DOWN)
        return max(step, n * step)

    levels = t.depth_levels
    bids = tuple(Level(bid - i * gap, size("b", i)) for i in range(levels) if bid - i * gap > 0)
    asks = tuple(Level(ask + i * gap, size("a", i)) for i in range(levels))
    return Depth(seq, bids, asks)


def depth_json(d: Depth, spec: InstrumentSpec) -> dict[str, object]:
    fmt = spec.price_format

    def side(levels: tuple[Level, ...]) -> list[dict[str, str]]:
        return [{"price": fmt.format(lv.price), "size": _text(lv.size)} for lv in levels]

    return {"seq": d.seq, "bids": side(d.bids), "asks": side(d.asks)}


def _text(x: Decimal) -> str:
    s = format(x, "f")
    return s.rstrip("0").rstrip(".") if "." in s else s
