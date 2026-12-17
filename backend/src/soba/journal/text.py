"""Validation of what users type into the journal.

Journal text is stored as plain text with a small Markdown subset (headings, bold, italic,
bullets, checklists). It is never stored or served as HTML: the page escapes every character
before it adds formatting, so text such as ``<script>`` is shown, never run. Here we only remove
control characters and enforce lengths.
"""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any

_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
LONG = 8000  # long free text (detailed reasoning, notes)
SHORT = 300


class JournalError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def invalid(message: str, code: str = "invalid") -> JournalError:
    return JournalError(422, code, message)


def not_found(what: str) -> JournalError:
    return JournalError(404, "not_found", f"{what} not found")


def text(raw: Any, what: str, limit: int = LONG, required: bool = False) -> str:
    if raw is None:
        raw = ""
    if not isinstance(raw, str):
        raise invalid(f"{what} must be text")
    out = _CONTROL.sub("", raw).replace("\r\n", "\n").strip()
    if required and not out:
        raise invalid(f"{what} can't be empty")
    if len(out) > limit:
        raise invalid(f"{what} is longer than {limit} characters")
    return out


def line(raw: Any, what: str, limit: int = SHORT, required: bool = False) -> str:
    return " ".join(text(raw, what, limit, required).split())


def choice(raw: Any, what: str, allowed: tuple[str, ...] | frozenset[str]) -> str | None:
    if raw in (None, ""):
        return None
    if raw not in allowed:
        raise invalid(f"{what} must be one of: {', '.join(sorted(allowed))}")
    return str(raw)


def rating(raw: Any, what: str, lo: int = 1, hi: int = 5) -> int | None:
    if raw in (None, ""):
        return None
    if isinstance(raw, bool) or not isinstance(raw, int) or not lo <= raw <= hi:
        raise invalid(f"{what} must be a whole number from {lo} to {hi}")
    return raw


def number(raw: Any, what: str) -> str | None:
    """A positive decimal typed by the user (a planned price, size or risk)."""
    if raw in (None, ""):
        return None
    s = str(raw).strip().replace(",", "")
    try:
        d = Decimal(s)
    except InvalidOperation:
        raise invalid(f"{what} must be a number") from None
    if not d.is_finite() or d < 0 or len(s) > 24:
        raise invalid(f"{what} must be a positive number")
    return str(d)


def lines(raw: Any, what: str, max_items: int = 30, limit: int = SHORT) -> list[str]:
    if raw in (None, ""):
        return []
    if not isinstance(raw, list) or len(raw) > max_items:
        raise invalid(f"{what} must be a list of at most {max_items} items")
    return [x for x in (line(v, what, limit) for v in raw) if x]


def ids(raw: Any, what: str, max_items: int = 50) -> list[str]:
    if raw in (None, ""):
        return []
    if not isinstance(raw, list) or len(raw) > max_items:
        raise invalid(f"{what} must be a list of at most {max_items} ids")
    out = []
    for v in raw:
        if not isinstance(v, str) or not re.fullmatch(r"[a-z]{2,4}_[0-9a-f]{16}", v):
            raise invalid(f"{what}: {v!r} is not an id")
        out.append(v)
    return list(dict.fromkeys(out))


def shape(raw: Any, fields: dict[str, Any], what: str) -> dict[str, Any]:
    """Validate a dict: ``fields`` maps each allowed key to a validator ``fn(value, label)``.
    Unknown keys are an error (so a typo can't silently drop an answer)."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise invalid(f"{what} must be an object")
    unknown = set(raw) - set(fields)
    if unknown:
        raise invalid(f"{what}: unknown field(s) {', '.join(sorted(unknown))}")
    out = {}
    for k, fn in fields.items():
        if k in raw:
            v = fn(raw[k], k.replace("_", " "))
            if v not in (None, "", [], {}):
                out[k] = v
    return out


def search_text(*parts: Any) -> str:
    """Lower-case text used for journal search."""
    bits: list[str] = []

    def walk(x: Any) -> None:
        if isinstance(x, str):
            bits.append(x)
        elif isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    for p in parts:
        walk(p)
    return " ".join(bits).lower()[:20000]
