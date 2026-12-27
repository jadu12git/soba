"""Wording that must not appear: signals, promises, forecasts and hindsight.

Cards with such wording are refused, so the model has to write them again. In a normal answer it is
marked, and the page shows a warning above it. The patterns are deliberately plain; they are a net
under the instructions, not the reason why the coach can't trade (that is because no tool can).
"""

from __future__ import annotations

import re

SIGNALS: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (name, re.compile(rx, re.IGNORECASE))
    for name, rx in (
        ("an instruction to trade",
         r"\b(?:buy|sell|go long|go short|enter)\s+(?:it\s+)?(?:now|immediately|right away|here)\b"
         r"|\byou should\s+(?:buy|sell|go long|go short|short|enter|open a|close your)\b"
         r"|\b(?:strong|clear)\s+(?:buy|sell)\b"),
        ("a promise",
         r"\bguaranteed?\s+(?:to\s+)?(?:profits?|wins?|returns?|work)\b|\brisk[- ]free\b"
         r"|\bcan(?:'|no)?t\s+lose\b|\bsure\s+(?:thing|win)\b|\bnever\s+loses\b"),
        ("a price forecast",
         r"\b(?:price|market|it|[A-Z]{3,6})\s+(?:will|is going to|is about to)\s+(?:likely\s+)?"
         r"(?:rise|fall|go up|go down|drop|rally|crash|bounce|reach|hit|break)\b"
         r"|\bprice target\b"),
        ("pressure to win losses back",
         r"\b(?:win|make|earn|trade)\s+(?:it|them|your\s+(?:losses|money))\s+back\b"),
    )
)  # fmt: skip
HINDSIGHT = re.compile(
    r"\bobvious(?:ly)?\b|\bshould have (?:known|seen)\b|\b(?:was|were) bound to\b|"
    r"\bpredictabl[ey]\b|\bclearly going to\b|\bas (?:the )?price later showed\b",
    re.IGNORECASE,
)
# "nobody knows if price will rise" and "I can't tell you to buy now" are exactly right.
NEGATED = re.compile(
    r"\b(?:if|whether|when|once|unless|nobody|no one|not|never|cannot|without|avoid|instead of|"
    r"isn't|aren't|doesn't|don't|can't|won't|no|says?|claims?|promis\w+)\b[^.!?]{0,60}$",
    re.IGNORECASE,
)


def _find(name: str, rx: re.Pattern[str], text: str) -> list[str]:
    return [
        f'{name} ("{m.group(0)}")'
        for m in rx.finditer(text)
        if not NEGATED.search(text[max(0, m.start() - 80) : m.start()])
    ]


def signals(text: str) -> list[str]:
    return [x for name, rx in SIGNALS for x in _find(name, rx, text)]


def hindsight(text: str) -> list[str]:
    return _find("hindsight", HINDSIGHT, text)
