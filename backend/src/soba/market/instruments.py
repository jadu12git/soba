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


# Asset classes and how they are shown to users.
ASSET_CLASSES: dict[str, str] = {
    "fx": "Forex",
    "commodity": "Commodities",
    "index": "Indices",
    "crypto": "Crypto",
}

# Public names of the market generation profiles. The numbers behind them (ProcessParams) stay on
# the server. They are educational simulation assumptions, not claims about real markets.
PROFILE_LABELS: dict[str, str] = {
    "major_fx": "Major FX-inspired: small % moves, tight spreads, strong pull back to ranges",
    "precious_metal": "Precious metal-inspired: sharper moves and stronger volatility bursts",
    "energy": "Energy-inspired: medium-high volatility with frequent news-like shocks",
    "equity_index": "Equity index-inspired: medium volatility, longer-lasting trends",
    "crypto": "Crypto-inspired: large % moves, fat tails, frequent volatility bursts",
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
    # Shown to users: what the instrument is and how its simulation is configured. Never
    # engine parameters, seeds or regimes.
    description: str = ""
    # Name of the market generation profile (see PROFILES below), e.g. "major_fx".
    profile: str = ""

    def __post_init__(self) -> None:
        if self.asset_class not in ASSET_CLASSES:
            raise ValueError(f"asset class must be one of {', '.join(ASSET_CLASSES)}")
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
            "category": ASSET_CLASSES[self.asset_class],
            "description": self.description,
            "profile": self.profile,
            "profile_label": PROFILE_LABELS.get(self.profile, ""),
            "base_currency": self.trading.base_currency,
            "quote_currency": self.trading.quote_currency,
            "trading": self.trading.public_dict(self.tick_size),
            "tradable": True,
            "trading_hours": "24/7 simulated",
            "simulated": True,
        }


# Soba's original fictional instruments (Phase 1). Their parameters are pinned by golden tests.
SOBA_ORIGINALS: tuple[InstrumentSpec, ...] = (
    InstrumentSpec(
        symbol="SBX",
        name="Soba 500 Index (simulated)",
        asset_class="index",
        description="Soba's own fictional stock index. Traded like an index future: 10 USD per "
        "index point per contract.",
        profile="equity_index",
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
        description="A fictional currency pair: Arcadian Crowns priced in Zenith Dollars (ZND is "
        "pegged 1:1 to the simulated US dollar). Quantities are in units of the base currency.",
        profile="major_fx",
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
        description="A fictional cryptocurrency, traded in fractions of a coin with a percentage "
        "commission.",
        profile="crypto",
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
        description="A fictional crude oil. One contract is 100 barrels.",
        profile="energy",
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


# ---------------------------------------------------------------------------------------------
# Instruments inspired by well-known markets (Market Watch catalog).
#
# Every price is generated by Soba from the instrument's own seed. Nothing comes from a real
# market data feed, and nothing here claims to reproduce how the real asset behaves: each
# profile is a configurable educational assumption ("forex-like pairs usually move less in %
# terms than crypto-like coins"). tests/test_instrument_profiles.py checks that the profiles
# really do behave differently from each other.
#
# Not included (yet): pairs quoted in a currency other than USD (USDJPY, USDCAD, USDCHF) and
# indices quoted in EUR/GBP/JPY. Their profit and loss must be converted to the account's USD at
# a floating rate, which needs the broker to convert with a second synthetic price. A fixed peg
# (as for the fictional ZND) would misstate risk for those well-known pairs.


def major_fx(annual_vol: float, half_spread: int, volume: float) -> ProcessParams:
    """Forex-like: small % moves, tight spreads, ranges that hold (stronger mean reversion),
    fewer shocks."""
    return ProcessParams(
        annual_vol=annual_vol,
        base_half_spread_ticks=half_spread,
        max_half_spread_ticks=half_spread * 12,
        base_volume=volume,
        mean_duration_s=(4 * 3600, 2 * 3600, 2 * 3600, 1200),
        range_half_life_s=900.0,
        shock_rate_per_day=0.4,
        shock_size_hourly_sigma=1.2,
    )


def precious_metal(annual_vol: float, half_spread: int, volume: float) -> ProcessParams:
    """Metal-like: sharper moves, stronger volatility clustering and bigger shocks."""
    return ProcessParams(
        annual_vol=annual_vol,
        base_half_spread_ticks=half_spread,
        max_half_spread_ticks=half_spread * 20,
        base_volume=volume,
        garch_alpha=0.05,
        garch_beta=0.93,
        slow_vol_sd=0.45,
        student_df=5.0,
        shock_rate_per_day=0.8,
    )


def equity_index(annual_vol: float, half_spread: int, volume: float) -> ProcessParams:
    """Index-like: medium volatility, trends that last longer and drift a bit harder."""
    return ProcessParams(
        annual_vol=annual_vol,
        base_half_spread_ticks=half_spread,
        max_half_spread_ticks=half_spread * 15,
        base_volume=volume,
        mean_duration_s=(2.5 * 3600, 3 * 3600, 2 * 3600, 1500),
        trend_drift_sigma=0.011,
        trend_half_life_s=3600.0,
        shock_rate_per_day=0.7,
    )


def crypto(annual_vol: float, half_spread: int, volume: float) -> ProcessParams:
    """Crypto-like: large % moves, fat tails, frequent volatility bursts and shocks."""
    return ProcessParams(
        annual_vol=annual_vol,
        base_half_spread_ticks=half_spread,
        max_half_spread_ticks=half_spread * 20,
        base_volume=volume,
        garch_alpha=0.05,
        garch_beta=0.93,
        slow_vol_sd=0.5,
        student_df=5.0,
        shock_rate_per_day=1.0,
        mean_duration_s=(2 * 3600, 2 * 3600, 2 * 3600, 2400),
    )


INSPIRED: tuple[InstrumentSpec, ...] = (
    InstrumentSpec(
        symbol="EURUSD",
        name="Euro / US Dollar-inspired (simulated)",
        asset_class="fx",
        tick_size=Decimal("0.00001"),
        initial_price=Decimal("1.08500"),
        params=major_fx(0.07, 3, 70.0),
        description="A synthetic pair inspired by the euro against the US dollar. Quantity is in "
        "euros, traded in 1,000s; profit and loss is in US dollars.",
        profile="major_fx",
        trading=TradingSpec(
            quantity_step=Decimal("1000"),
            min_quantity=Decimal("1000"),
            commission_per_unit=Decimal("0.00003"),
            margin_rate=Decimal("0.02"),
            max_quantity=Decimal("10000000"),
            depth_touch=Decimal("100000"),
            base_currency="EUR",
        ),
    ),
    InstrumentSpec(
        symbol="GBPUSD",
        name="British Pound / US Dollar-inspired (simulated)",
        asset_class="fx",
        tick_size=Decimal("0.00001"),
        initial_price=Decimal("1.27000"),
        params=major_fx(0.085, 5, 55.0),
        description="A synthetic pair inspired by the British pound against the US dollar. "
        "Quantity is in pounds, traded in 1,000s; profit and loss is in US dollars.",
        profile="major_fx",
        trading=TradingSpec(
            quantity_step=Decimal("1000"),
            min_quantity=Decimal("1000"),
            commission_per_unit=Decimal("0.00003"),
            margin_rate=Decimal("0.02"),
            max_quantity=Decimal("10000000"),
            depth_touch=Decimal("100000"),
            base_currency="GBP",
        ),
    ),
    InstrumentSpec(
        symbol="XAUUSD",
        name="Gold-inspired (simulated)",
        asset_class="commodity",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("2350.00"),
        params=precious_metal(0.16, 15, 30.0),
        description="A synthetic metal inspired by gold, priced in US dollars per ounce. One "
        "contract is 100 ounces and can be traded in 0.01 steps.",
        profile="precious_metal",
        trading=TradingSpec(
            contract_multiplier=Decimal("100"),
            quantity_step=Decimal("0.01"),
            min_quantity=Decimal("0.01"),
            quantity_unit="contract",
            commission_per_unit=Decimal("5"),
            margin_rate=Decimal("0.05"),
            max_quantity=Decimal("50"),
            depth_touch=Decimal("2"),
            base_currency="oz",
        ),
    ),
    InstrumentSpec(
        symbol="XAGUSD",
        name="Silver-inspired (simulated)",
        asset_class="commodity",
        tick_size=Decimal("0.001"),
        initial_price=Decimal("28.500"),
        params=precious_metal(0.27, 12, 20.0),
        description="A synthetic metal inspired by silver, priced in US dollars per ounce. One "
        "contract is 5,000 ounces and can be traded in 0.01 steps.",
        profile="precious_metal",
        trading=TradingSpec(
            contract_multiplier=Decimal("5000"),
            quantity_step=Decimal("0.01"),
            min_quantity=Decimal("0.01"),
            quantity_unit="contract",
            commission_per_unit=Decimal("5"),
            margin_rate=Decimal("0.1"),
            max_quantity=Decimal("50"),
            depth_touch=Decimal("2"),
            base_currency="oz",
        ),
    ),
    InstrumentSpec(
        symbol="NAS100",
        name="Nasdaq 100-inspired index (simulated)",
        asset_class="index",
        tick_size=Decimal("0.1"),
        initial_price=Decimal("18500.0"),
        params=equity_index(0.22, 5, 25.0),
        description="A synthetic stock index inspired by the Nasdaq 100. A contract for "
        "difference: 1 US dollar per index point per unit, traded in 0.1 steps.",
        profile="equity_index",
        trading=TradingSpec(
            quantity_step=Decimal("0.1"),
            min_quantity=Decimal("0.1"),
            commission_per_unit=Decimal("0"),
            margin_rate=Decimal("0.05"),
            max_quantity=Decimal("500"),
            depth_touch=Decimal("20"),
        ),
    ),
    InstrumentSpec(
        symbol="SPX500",
        name="S&P 500-inspired index (simulated)",
        asset_class="index",
        tick_size=Decimal("0.1"),
        initial_price=Decimal("5300.0"),
        params=equity_index(0.17, 3, 30.0),
        description="A synthetic stock index inspired by the S&P 500. A contract for difference: "
        "1 US dollar per index point per unit, traded in 0.1 steps.",
        profile="equity_index",
        trading=TradingSpec(
            quantity_step=Decimal("0.1"),
            min_quantity=Decimal("0.1"),
            commission_per_unit=Decimal("0"),
            margin_rate=Decimal("0.05"),
            max_quantity=Decimal("500"),
            depth_touch=Decimal("30"),
        ),
    ),
    InstrumentSpec(
        symbol="BTCUSD",
        name="Bitcoin-inspired coin (simulated)",
        asset_class="crypto",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("65000.00"),
        params=crypto(0.62, 800, 6.0),
        description="A synthetic coin inspired by Bitcoin, priced in US dollars. Traded in "
        "fractions of a coin with a 0.1% commission each side.",
        profile="crypto",
        trading=TradingSpec(
            quantity_step=Decimal("0.001"),
            min_quantity=Decimal("0.001"),
            quantity_unit="coin",
            commission_rate=Decimal("0.001"),
            margin_rate=Decimal("0.5"),
            max_quantity=Decimal("50"),
            depth_touch=Decimal("0.1"),
            base_currency="BTC",
        ),
    ),
    InstrumentSpec(
        symbol="ETHUSD",
        name="Ethereum-inspired coin (simulated)",
        asset_class="crypto",
        tick_size=Decimal("0.01"),
        initial_price=Decimal("3400.00"),
        params=crypto(0.75, 80, 10.0),
        description="A synthetic coin inspired by Ether, priced in US dollars. Traded in 0.01 "
        "coin steps with a 0.1% commission each side.",
        profile="crypto",
        trading=TradingSpec(
            quantity_step=Decimal("0.01"),
            min_quantity=Decimal("0.01"),
            quantity_unit="coin",
            commission_rate=Decimal("0.001"),
            margin_rate=Decimal("0.5"),
            max_quantity=Decimal("500"),
            depth_touch=Decimal("2"),
            base_currency="ETH",
        ),
    ),
)

# Every instrument the markets run. The same symbol is the instrument id everywhere: engine,
# charts, watchlists, order tickets, broker, history and drawings.
DEFAULT_INSTRUMENTS: tuple[InstrumentSpec, ...] = SOBA_ORIGINALS + INSPIRED
