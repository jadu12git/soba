"""Typed inputs to the broker service (the API layer builds these from validated JSON)."""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any


@dataclass(slots=True)
class TrailingRequest:
    mode: str  # price | ticks | percent
    value: Decimal


@dataclass(slots=True)
class SizingRequest:
    """Risk-based sizing: ``mode`` risk_amount (money) or risk_percent (of equity)."""

    mode: str
    value: Decimal


@dataclass(slots=True)
class OrderRequest:
    symbol: str
    side: str
    type: str
    quantity: Decimal | None = None
    limit_price: str | None = None
    stop_price: str | None = None
    tif: str = "gtc"
    expire_at: int | None = None
    stop_loss: str | None = None
    take_profit: str | None = None
    trailing: TrailingRequest | None = None
    sizing: SizingRequest | None = None
    source: str = "api"
    client_order_id: str | None = None
    plan: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class ModifyRequest:
    quantity: Decimal | None = None
    limit_price: str | None = None
    stop_price: str | None = None
    expire_at: int | None = None
    # For stop loss / take profit: absent = unchanged; present with None = remove.
    fields: frozenset[str] = frozenset()
    stop_loss: str | None = None
    take_profit: str | None = None


@dataclass(slots=True)
class ProtectionRequest:
    """Change a position's protection. Only keys in ``fields`` change; None removes."""

    fields: frozenset[str]
    stop_loss: str | None = None  # a price, or "breakeven"
    take_profit: str | None = None
    trailing: TrailingRequest | None = None
