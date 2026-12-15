"""Exact price formatting from integer ticks.

Prices are carried as integer multiples of an instrument's tick size so that no
binary floating-point error can enter fills, P&L or candle values. Formatting to
decimal strings is done with integer arithmetic only.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal


@dataclass(frozen=True, slots=True)
class PriceFormat:
    """Converts integer ticks to decimal strings for one tick size.

    ``tick_size`` = ``tick_units`` * 10**-``decimals``; e.g. 0.25 -> (25, 2).
    """

    tick_size: Decimal
    tick_units: int
    decimals: int

    @classmethod
    def for_tick_size(cls, tick_size: Decimal | str) -> PriceFormat:
        ts = Decimal(tick_size)
        if ts <= 0:
            raise ValueError("tick_size must be positive")
        _, digits, exponent = ts.normalize().as_tuple()
        assert isinstance(exponent, int)
        units = int("".join(map(str, digits)))
        if exponent >= 0:
            return cls(ts, units * 10**exponent, 0)
        return cls(ts, units, -exponent)

    def format(self, ticks: int) -> str:
        raw = abs(ticks) * self.tick_units
        sign = "-" if ticks < 0 else ""
        if self.decimals == 0:
            return f"{sign}{raw}"
        s = str(raw).rjust(self.decimals + 1, "0")
        return f"{sign}{s[: -self.decimals]}.{s[-self.decimals :]}"

    def to_decimal(self, ticks: int) -> Decimal:
        return Decimal(ticks) * self.tick_size

    def to_ticks(self, price: Decimal | str) -> int:
        """Convert a decimal price to ticks; raises if it is off the tick grid."""
        q, r = divmod(Decimal(price), self.tick_size)
        if r != 0:
            raise ValueError(f"price {price} is not a multiple of tick size {self.tick_size}")
        return int(q)
