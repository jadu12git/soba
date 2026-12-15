"""Instrument specifications. All instruments are fictional and simulated."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from soba.core.prices import PriceFormat
from soba.market.params import ProcessParams


@dataclass(frozen=True, slots=True)
class InstrumentSpec:
    symbol: str
    name: str
    asset_class: str  # fx | index | crypto | commodity
    tick_size: Decimal
    initial_price: Decimal
    params: ProcessParams

    def __post_init__(self) -> None:
        if not self.symbol.isalnum() or not self.symbol.isupper() or len(self.symbol) > 12:
            raise ValueError("symbol must be 1-12 upper-case alphanumeric characters")
        PriceFormat.for_tick_size(self.tick_size).to_ticks(self.initial_price)

    @property
    def price_format(self) -> PriceFormat:
        return PriceFormat.for_tick_size(self.tick_size)

    @property
    def initial_price_ticks(self) -> int:
        return self.price_format.to_ticks(self.initial_price)

    def public_dict(self) -> dict[str, object]:
        """Fields safe to show to clients (no engine parameters)."""
        fmt = self.price_format
        return {
            "symbol": self.symbol,
            "name": self.name,
            "asset_class": self.asset_class,
            "tick_size": str(self.tick_size),
            "precision": fmt.decimals,
            "simulated": True,
        }


DEFAULT_INSTRUMENTS: tuple[InstrumentSpec, ...] = (
    InstrumentSpec(
        symbol="SBX",
        name="Soba 500 Index (simulated)",
        asset_class="index",
        tick_size=Decimal("0.1"),
        initial_price=Decimal("4800.0"),
        params=ProcessParams(annual_vol=0.18, base_half_spread_ticks=2, base_volume=25.0),
    ),
    InstrumentSpec(
        symbol="ARCZEN",
        name="Arcadian Crown / Zenith Dollar (simulated)",
        asset_class="fx",
        tick_size=Decimal("0.00001"),
        initial_price=Decimal("1.25000"),
        params=ProcessParams(annual_vol=0.08, base_half_spread_ticks=4, base_volume=60.0),
    ),
    InstrumentSpec(
        symbol="KITE",
        name="Kite Coin (simulated)",
        asset_class="crypto",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("32000.00"),
        params=ProcessParams(
            annual_vol=0.60,
            base_half_spread_ticks=300,
            max_half_spread_ticks=6000,
            base_volume=8.0,
            shock_rate_per_day=1.0,
        ),
    ),
    InstrumentSpec(
        symbol="OREX",
        name="Orex Crude (simulated)",
        asset_class="commodity",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("78.50"),
        params=ProcessParams(annual_vol=0.30, base_half_spread_ticks=2, base_volume=15.0),
    ),
)
