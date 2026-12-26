"""Order, ties and movement. Pure and deterministic.

Order of comparison: higher score, smaller maximum drawdown, higher compliance, higher net return.
If all four are equal the participants share the place and the next place is skipped (1, 2, 2, 4).
All comparisons use the stored 6-decimal values, never what a screen shows.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any

TIE_BREAKS = [
    ("score", "Higher score"),
    ("drawdown_pct", "Smaller maximum drawdown"),
    ("compliance", "Higher rule compliance score"),
    ("return_pct", "Higher net return"),
]


def key(r: dict[str, Any]) -> tuple[Decimal, ...]:
    """Smaller is better."""

    def d(name: str, default: str = "0") -> Decimal:
        v = r.get(name)
        return Decimal(default if v is None else str(v))

    return (-d("score"), d("drawdown_pct"), -d("compliance"), -d("return_pct"))


def places(rows: list[Any], by: Callable[[Any], Any]) -> list[tuple[int, Any]]:
    """Standard competition ranking of ``rows`` by a sortable key (smaller first)."""
    out: list[tuple[int, Any]] = []
    last: Any = None
    place = 0
    for i, r in enumerate(sorted(rows, key=by)):
        k = by(r)
        if i == 0 or k != last:
            place, last = i + 1, k
        out.append((place, r))
    return out


def decided_by(a: dict[str, Any], b: dict[str, Any]) -> str | None:
    """The first comparison in which two results differ (None = a shared place)."""
    for (name, _), x, y in zip(TIE_BREAKS, key(a), key(b), strict=True):
        if x != y:
            return name
    return None
