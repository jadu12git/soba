"""Instrument specification registry for trading.

Wraps the market's ``InstrumentSpec`` (price grid, trading spec) with what the broker needs:
which order types are allowed, how quantities are named, how P&L is converted into the account
currency, and how positions settle.

Settlement model (all current instruments): cash-settled contracts for difference on the
synthetic price. Opening a position moves no cash; margin is set aside. Closing realizes
``(exit - entry) x quantity x contract_multiplier`` (reversed for shorts) in the quote currency,
converted to the account currency at ``conversion_rate``.

Currency conversion: the only non-USD quote currency is the fictional Zenith Dollar (ZND) of
ARCZEN. Soba defines it as pegged 1:1 to the simulated account dollar, so the conversion rate is
a fixed, documented 1. A floating rate would need a second synthetic price series; until that
exists, a peg is the honest, internally consistent choice.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from soba.broker.money import text
from soba.market.instruments import InstrumentSpec, TradingSpec

ACCOUNT_CURRENCY = "USD"

# Fixed simulated rates: 1 unit of the quote currency = rate units of the account currency.
CONVERSION_RATES: dict[str, Decimal] = {"USD": Decimal("1"), "ZND": Decimal("1")}

ORDER_TYPES: tuple[str, ...] = ("market", "limit", "stop", "stop_limit")

UNIT_KIND = {"contract": "contracts", "unit": "units", "coin": "coins", "share": "shares"}


@dataclass(frozen=True, slots=True)
class BrokerInstrument:
    spec: InstrumentSpec

    @property
    def symbol(self) -> str:
        return self.spec.symbol

    @property
    def trading(self) -> TradingSpec:
        return self.spec.trading

    @property
    def tick_size(self) -> Decimal:
        return self.spec.tick_size

    @property
    def multiplier(self) -> Decimal:
        return self.spec.trading.contract_multiplier

    @property
    def conversion_rate(self) -> Decimal:
        return CONVERSION_RATES[self.spec.trading.quote_currency]

    @property
    def tick_value(self) -> Decimal:
        """Account money gained or lost per tick per 1 unit of quantity."""
        return self.tick_size * self.multiplier * self.conversion_rate

    def price(self, ticks: int) -> Decimal:
        return Decimal(ticks) * self.tick_size

    def fmt(self, ticks: int) -> str:
        return self.spec.price_format.format(ticks)

    def to_ticks(self, price: Decimal | str) -> int:
        return self.spec.price_format.to_ticks(price)

    def public_dict(self) -> dict[str, object]:
        t = self.trading
        return {
            "symbol": self.symbol,
            "name": self.spec.name,
            "asset_class": self.spec.asset_class,
            "tick_size": str(self.tick_size),
            "precision": self.spec.price_format.decimals,
            "tick_value": text(self.tick_value),
            "contract_multiplier": str(t.contract_multiplier),
            "quantity_unit": t.quantity_unit,
            "quantity_step": str(t.quantity_step),
            "min_quantity": str(t.min_quantity),
            "max_quantity": str(t.max_quantity),
            "base_currency": t.base_currency,
            "quote_currency": t.quote_currency,
            "settlement_currency": t.currency,
            "conversion_rate": str(self.conversion_rate),
            "commission_per_unit": str(t.commission_per_unit),
            "commission_rate": str(t.commission_rate),
            "initial_margin_rate": str(t.margin_rate),
            "maintenance_ratio": str(t.maintenance_ratio),
            "max_leverage": text(t.max_leverage),
            "spread": "variable: from the simulated market (wider when volatile or illiquid)",
            "order_types": list(ORDER_TYPES),
            "time_in_force": ["gtc", "gtd", "ioc", "fok"],
            "settlement": "cash-settled on the synthetic price, marked at the executable bid/ask",
            "trading_hours": "24/7 simulated",
            "simulated": True,
        }


class InstrumentRegistry:
    def __init__(self, specs: dict[str, InstrumentSpec]) -> None:
        self._by_symbol = {s: BrokerInstrument(spec) for s, spec in specs.items()}

    def get(self, symbol: str) -> BrokerInstrument | None:
        return self._by_symbol.get(symbol)

    def all(self) -> list[BrokerInstrument]:
        return list(self._by_symbol.values())
