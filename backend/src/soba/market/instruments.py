"""Instrument specifications. All instruments are fictional and simulated."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from soba.core.prices import PriceFormat
from soba.market.params import ProcessParams


@dataclass(frozen=True, slots=True)
class TradingSpec:
    """How an instrument is traded: what one unit is worth and what trading it costs.

    All of it is simulated. The browser uses it to plan positions (risk, size, costs); the
    future order engine will use the same numbers, so a plan and a fill agree.

    contract_multiplier  money gained or lost per 1.0 move in price, per 1 unit of quantity
    quantity_step        quantities are whole multiples of this (e.g. 1 contract, 0.001 coin)
    min_quantity         smallest order size
    quantity_unit        what one unit is called ("contract", "unit", "coin")
    commission_per_unit  money charged per unit of quantity, each side (open and close)
    commission_rate      fraction of the traded value charged, each side
    margin_rate          fraction of the position's value set aside as margin (initial margin at
                         the instrument's maximum leverage, 1 / margin_rate)
    currency             settlement currency: profit, loss, margin and fees are in this currency
    max_quantity         largest single order
    maintenance_ratio    maintenance margin as a fraction of initial margin
    base_currency        what one unit is (a currency, coin, barrel...; "" for index points)
    quote_currency       currency prices are quoted in; converted to ``currency`` at a fixed
                         simulated rate when they differ (see soba.broker.instruments)
    depth_touch          typical size available at the best bid / ask in the simulated order
                         book (soba.market.depth); orders bigger than that walk the book
    depth_levels         price levels per side in the simulated order book
    """

    contract_multiplier: Decimal = Decimal("1")
    quantity_step: Decimal = Decimal("1")
    min_quantity: Decimal = Decimal("1")
    quantity_unit: str = "unit"
    commission_per_unit: Decimal = Decimal("0")
    commission_rate: Decimal = Decimal("0")
    margin_rate: Decimal = Decimal("1")
    currency: str = "USD"
    max_quantity: Decimal = Decimal("1000")
    maintenance_ratio: Decimal = Decimal("0.5")
    base_currency: str = ""
    quote_currency: str = "USD"
    depth_touch: Decimal = Decimal("10")
    depth_levels: int = 10

    def __post_init__(self) -> None:
        if self.contract_multiplier <= 0 or self.quantity_step <= 0 or self.min_quantity <= 0:
            raise ValueError("multiplier, quantity step and minimum quantity must be positive")
        if self.min_quantity % self.quantity_step != 0:
            raise ValueError("minimum quantity must be a multiple of the quantity step")
        if self.commission_per_unit < 0 or self.commission_rate < 0:
            raise ValueError("commission can't be negative")
        if not 0 < self.margin_rate <= 1:
            raise ValueError("margin rate must be in (0, 1]")
        if self.max_quantity < self.min_quantity or self.max_quantity % self.quantity_step != 0:
            raise ValueError("maximum quantity must be a multiple of the step, >= the minimum")
        if not 0 < self.maintenance_ratio <= 1:
            raise ValueError("maintenance ratio must be in (0, 1]")
        if self.depth_touch < self.quantity_step or not 1 <= self.depth_levels <= 50:
            raise ValueError("depth needs at least one quantity step and 1 to 50 levels")

    @property
    def max_leverage(self) -> Decimal:
        return 1 / self.margin_rate

    def public_dict(self, tick_size: Decimal) -> dict[str, object]:
        return {
            "contract_multiplier": str(self.contract_multiplier),
            "tick_value": str(tick_size * self.contract_multiplier),
            "quantity_step": str(self.quantity_step),
            "min_quantity": str(self.min_quantity),
            "quantity_unit": self.quantity_unit,
            "commission_per_unit": str(self.commission_per_unit),
            "commission_rate": str(self.commission_rate),
            "margin_rate": str(self.margin_rate),
            "currency": self.currency,
            "max_quantity": str(self.max_quantity),
            "max_leverage": format(self.max_leverage.normalize(), "f"),
            "maintenance_ratio": str(self.maintenance_ratio),
            "base_currency": self.base_currency,
            "quote_currency": self.quote_currency,
            "depth_touch": format(self.depth_touch.normalize(), "f"),
            "depth_levels": self.depth_levels,
        }


@dataclass(frozen=True, slots=True)
class InstrumentSpec:
    symbol: str
    name: str
    asset_class: str  # fx | index | crypto | commodity
    tick_size: Decimal
    initial_price: Decimal
    params: ProcessParams
    trading: TradingSpec = TradingSpec()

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
            "trading": self.trading.public_dict(self.tick_size),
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
        # Like an index future: 10 per index point, so one 0.1 tick is worth 1.
        trading=TradingSpec(
            contract_multiplier=Decimal("10"),
            quantity_unit="contract",
            commission_per_unit=Decimal("2"),
            margin_rate=Decimal("0.05"),
            max_quantity=Decimal("100"),
            depth_touch=Decimal("2"),
        ),
    ),
    InstrumentSpec(
        symbol="ARCZEN",
        name="Arcadian Crown / Zenith Dollar (simulated)",
        asset_class="fx",
        tick_size=Decimal("0.00001"),
        initial_price=Decimal("1.25000"),
        params=ProcessParams(annual_vol=0.08, base_half_spread_ticks=4, base_volume=60.0),
        # Like a currency pair: quantity in units of the base currency, traded in 1,000s.
        trading=TradingSpec(
            quantity_step=Decimal("1000"),
            min_quantity=Decimal("1000"),
            commission_per_unit=Decimal("0.00003"),
            margin_rate=Decimal("0.02"),
            max_quantity=Decimal("10000000"),
            depth_touch=Decimal("100000"),
            base_currency="ARC",
            quote_currency="ZND",
        ),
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
        # Like a crypto coin: fractions of a coin, a percentage commission, 2x leverage.
        trading=TradingSpec(
            quantity_step=Decimal("0.001"),
            min_quantity=Decimal("0.001"),
            quantity_unit="coin",
            commission_rate=Decimal("0.001"),
            margin_rate=Decimal("0.5"),
            max_quantity=Decimal("100"),
            depth_touch=Decimal("0.15"),
            base_currency="KITE",
        ),
    ),
    InstrumentSpec(
        symbol="OREX",
        name="Orex Crude (simulated)",
        asset_class="commodity",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("78.50"),
        params=ProcessParams(annual_vol=0.30, base_half_spread_ticks=2, base_volume=15.0),
        # Like a crude oil future: 100 barrels per contract.
        trading=TradingSpec(
            contract_multiplier=Decimal("100"),
            quantity_unit="contract",
            commission_per_unit=Decimal("2.5"),
            margin_rate=Decimal("0.1"),
            max_quantity=Decimal("100"),
            depth_touch=Decimal("4"),
            base_currency="bbl",
        ),
    ),
)
