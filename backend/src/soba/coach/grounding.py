"""Checks a finished answer against what SOBA really delivered.

* **References** ``[[kind:id]]``: only records a tool returned in this conversation stay. Anything
  else is removed and counted, so a link never leads to a record that doesn't exist.
* **Numbers**: every number of the answer is looked up in the tool results, your own words and the
  earlier checked answers. Rounding is allowed, and a share may be written as a percentage. Numbers
  that aren't found are listed under the answer as "not from SOBA". That isn't always an error (an
  invented example is fine), but you can see which numbers SOBA stands behind.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

REF = re.compile(r"\[\[\s*([a-z_]+)\s*:\s*([^\]\s]{1,90})\s*\]\]")
NUMBER = re.compile(
    r"(?<![\w.,:/-])[-+]?\$?(\d{1,3}(?:[,\u202f]\d{3})+|\d+)(\.\d+)?(?![\w:/-]|\.\d)"
)
CORPUS = re.compile(r"(?<![\w.])-?(\d+(?:\.\d+)?)")
LIST = re.compile(r"(?m)^\s*(?:#+\s*)?\d+[.)]\s")
ISO = re.compile(r"\b\d{4}-\d\d-\d\d\b")
SMALL = Decimal(12)  # "three trades", "2 of 5": counting words, not figures


def references(
    text: str, known: dict[str, dict[str, str]]
) -> tuple[str, list[dict[str, str]], int]:
    """The text with only real references, those references in order, and how many were removed."""
    used: dict[str, dict[str, str]] = {}
    removed = 0

    def check(m: re.Match[str]) -> str:
        nonlocal removed
        key = f"{m.group(1)}:{m.group(2)}"
        if key in known:
            used.setdefault(key, known[key])
            return f"[[{key}]]"
        removed += 1
        return ""

    out = REF.sub(check, text)
    if removed:
        out = re.sub(r" +([.,;:)])", r"\1", re.sub(r"[ \t]{2,}", " ", out))
    return out, list(used.values()), removed


class Numbers:
    """The numbers SOBA (or you) gave, prepared for looking up."""

    def __init__(self) -> None:
        self.raw: set[Decimal] = set()
        self._at: dict[int, set[Decimal]] = {}

    def add(self, *texts: str) -> None:
        self._at.clear()
        for t in texts:
            self.raw.update(Decimal(m.group(1)) for m in CORPUS.finditer(t.replace(",", "")))

    def _rounded(self, places: int) -> set[Decimal]:
        if places not in self._at:
            q = Decimal(1).scaleb(-places)
            both: Iterable[Decimal] = (y for x in self.raw for y in (x, x * 100))
            self._at[places] = {
                y.quantize(q, ROUND_HALF_UP) for y in both if places or y >= 100 or y == int(y)
            }
        return self._at[places]

    def unknown(self, text: str) -> list[str]:
        clean = REF.sub(" ", ISO.sub(" ", LIST.sub(" ", text)))
        out: dict[str, None] = {}
        for m in NUMBER.finditer(clean):
            whole, frac = m.group(1), m.group(2) or ""
            v = Decimal(re.sub(r"[,\u202f]", "", whole) + frac)
            if (not frac and v <= SMALL) or v in (100, 1000):
                continue
            if v not in self._rounded(max(0, len(frac) - 1)):
                out.setdefault(whole + frac, None)
        return list(out)[:12]


def check(text: str, known: dict[str, dict[str, str]], numbers: Numbers) -> dict[str, Any]:
    clean, refs, removed = references(text, known)
    return {"text": clean, "refs": refs, "removed": removed, "unknown": numbers.unknown(clean)}
