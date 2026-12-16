"""Money and quantity rounding rules.

Authoritative money is ``Decimal``, never ``float``. The rules (also in docs/broker/PLAN.md):

* prices are integer ticks (exact), converted to Decimal only to multiply;
* quantities must be exact multiples of the instrument's quantity step; a quantity that is not
  is rejected, never silently rounded;
* every amount that reaches the ledger (realized P&L, commission, adjustments) is rounded to
  0.01 of the account currency:
    - realized and unrealized P&L: half-even ("banker's rounding"), so rounding has no bias;
    - commissions and fees: half-up, so a fee of 0.005 is charged as 0.01;
    - margin requirements: up, so the account always holds at least the exact requirement;
* average entry prices keep 12 decimal places (they are a ratio, not money).
"""

from __future__ import annotations

from decimal import ROUND_DOWN, ROUND_HALF_EVEN, ROUND_HALF_UP, ROUND_UP, Decimal

CENT = Decimal("0.01")
ZERO = Decimal("0")
AVG_PLACES = Decimal("0.000000000001")


def pnl(x: Decimal) -> Decimal:
    """Round a profit or loss to the cent, half-even."""
    return x.quantize(CENT, rounding=ROUND_HALF_EVEN) + ZERO  # + ZERO turns -0.00 into 0.00


def fee(x: Decimal) -> Decimal:
    """Round a commission or fee to the cent, half-up."""
    return x.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def margin(x: Decimal) -> Decimal:
    """Round a margin requirement up to the next cent."""
    return x.quantize(CENT, rounding=ROUND_UP) + ZERO


def avg_price(x: Decimal) -> Decimal:
    return x.quantize(AVG_PLACES, rounding=ROUND_HALF_EVEN)


def floor_to_step(x: Decimal, step: Decimal) -> Decimal:
    """Largest multiple of ``step`` that is <= ``x`` (used by risk-based sizing)."""
    if x <= 0:
        return ZERO
    return (x / step).to_integral_value(rounding=ROUND_DOWN) * step


def is_multiple(x: Decimal, step: Decimal) -> bool:
    return x % step == 0


def dec(value: object) -> Decimal:
    """Parse a stored or user-supplied number (str/int/Decimal) into Decimal. Floats are refused."""
    if isinstance(value, float):
        raise TypeError("money and quantities must not be floats")
    d = Decimal(str(value))
    if not d.is_finite():
        raise ValueError("number must be finite")
    return d


def text(x: Decimal) -> str:
    """Plain decimal string without exponent ("1E+3" -> "1000")."""
    s = format(x, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s or "0"


def money_text(x: Decimal) -> str:
    """Money with exactly two decimals."""
    return format(x.quantize(CENT, rounding=ROUND_HALF_EVEN) + ZERO, "f")
