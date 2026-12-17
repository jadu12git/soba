"""Instrument search: the same rules as the search dialog (static/marketwatch/model.js).

A query matches an instrument when every word of it appears (case-insensitive, anywhere) in the
symbol, the name or the category, or when the query without spaces and slashes is part of the
symbol ("eur/usd" finds EURUSD). Best matches come first: exact symbol, then symbol prefix,
then symbol contains, then name/category matches. Ties keep catalog order.
"""

from __future__ import annotations

from collections.abc import Iterable

from soba.market.instruments import ASSET_CLASSES, InstrumentSpec


def match_rank(spec: InstrumentSpec, query: str) -> int | None:
    """0 (best) to 3, or ``None`` when the instrument doesn't match."""
    q = query.strip().lower()
    if not q:
        return 3
    sym = spec.symbol.lower()
    hay = f"{sym} {spec.name.lower()} {ASSET_CLASSES[spec.asset_class].lower()} {spec.asset_class}"
    compact = q.replace(" ", "").replace("/", "")
    if compact not in sym and not all(word in hay for word in q.split()):
        return None
    if sym == compact:
        return 0
    if sym.startswith(compact):
        return 1
    if compact in sym:
        return 2
    return 3


def search_instruments(
    specs: Iterable[InstrumentSpec], query: str = "", category: str = ""
) -> list[InstrumentSpec]:
    ranked = []
    for i, spec in enumerate(specs):
        if category and spec.asset_class != category:
            continue
        rank = match_rank(spec, query)
        if rank is not None:
            ranked.append((rank, i, spec))
    ranked.sort(key=lambda r: (r[0], r[1]))
    return [r[2] for r in ranked]
