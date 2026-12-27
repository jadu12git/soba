"""Which part of a conversation the model gets to see.

Recent messages are sent as they are, up to a size. Older ones become an outline that SOBA writes
by a fixed rule: your questions, the records that were used, what you accepted. The model doesn't
summarise its own conversation, so nothing can be made up on the way, and the outline is never used
as a source for a number: figures are read again with the tools.

While an event limits the coach, only messages written under an equally strict limit are sent.
"""

from __future__ import annotations

from typing import Any

from soba.coach.policy import ORDER
from soba.coach.provider import CoachText, Item, UserText

OUTLINE = 40  # lines


def usable(messages: list[dict[str, Any]], level: str) -> list[dict[str, Any]]:
    ok = [m for m in messages if m["text"] and m["status"] in ("done", "stopped")]
    if level == "full":
        return ok
    return [m for m in ok if ORDER.index(m["level"]) >= ORDER.index(level)]


def _short(s: str, n: int = 160) -> str:
    one = " ".join(s.split())
    return one if len(one) <= n else one[: n - 1] + "…"


def build(messages: list[dict[str, Any]], level: str, budget: int) -> tuple[list[Item], list[str]]:
    """The recent messages (oldest first) and the outline of the earlier ones."""
    msgs = usable(messages, level)
    left, start = budget, len(msgs)
    while start and left - len(msgs[start - 1]["text"]) >= 0:
        start -= 1
        left -= len(msgs[start]["text"])
    while start < len(msgs) and msgs[start]["role"] != "user":
        start += 1  # a conversation starts with a question
    outline = []
    for m in msgs[:start]:
        if m["role"] == "user":
            outline.append(f"User asked: {_short(m['text'])}")
        else:
            refs = [r["label"] for r in m["data"].get("refs", [])][:6]
            cards = [f"{c['kind']} card: {c['status']}" for c in m.get("cards", [])]
            if refs or cards:
                outline.append("Coach used: " + "; ".join([*refs, *cards]))
    items: list[Item] = []
    for m in msgs[start:]:
        if m["role"] == "user":
            if items and isinstance(items[-1], UserText):  # an answer in between failed
                items[-1] = UserText(items[-1].text + "\n\n" + m["text"])
            else:
                items.append(UserText(m["text"]))
        elif items and isinstance(items[-1], UserText):
            items.append(CoachText(m["text"]))
    if items and isinstance(items[-1], UserText):
        items.pop()  # unanswered: the new question follows directly
    return items, outline[-OUTLINE:]
