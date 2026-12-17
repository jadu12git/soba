"""In-process publish/subscribe hub with per-subscriber coalescing mailboxes.

Publishers never block: ``publish_latest`` overwrites a single slot per
mailbox (coalescing), and ``publish_final`` appends to a bounded queue of
must-deliver items (closed candles). A mailbox whose must-deliver queue
overflows is marked as overflowed so the consumer can drop the connection.

Phase 2 replaces the in-process fan-out across processes with Redis pub/sub
behind the same interface.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Hashable
from typing import Any

Topic = Hashable


class Mailbox:
    __slots__ = ("_notify", "finals", "latest", "max_finals", "overflowed")

    def __init__(self, notify: Callable[[], None], max_finals: int = 1000) -> None:
        self._notify = notify
        self.finals: deque[Any] = deque()
        self.latest: Any | None = None
        self.max_finals = max_finals
        self.overflowed = False

    def put_final(self, item: Any) -> None:
        if len(self.finals) >= self.max_finals:
            self.overflowed = True
        else:
            self.finals.append(item)
        # A forming update older than or equal to this final one is now stale.
        latest = self.latest
        if latest is not None and _time_of(latest) <= _time_of(item):
            self.latest = None
        self._notify()

    def put_latest(self, item: Any) -> None:
        self.latest = item
        self._notify()

    def drain(self) -> list[Any]:
        out = list(self.finals)
        self.finals.clear()
        if self.latest is not None:
            out.append(self.latest)
            self.latest = None
        return out

    def pending(self) -> bool:
        return bool(self.finals) or self.latest is not None


class KeyedMailbox(Mailbox):
    """A mailbox for one subscription that listens to many topics (Market Watch).

    Keeps the latest item per key (``item.symbol``) instead of a single slot, so a busy
    instrument can't overwrite a quieter one's update. Finals are not used.
    """

    __slots__ = ("by_key",)

    def __init__(self, notify: Callable[[], None], max_finals: int = 1000) -> None:
        super().__init__(notify, max_finals)
        self.by_key: dict[Hashable, Any] = {}

    def put_latest(self, item: Any) -> None:
        self.by_key[getattr(item, "symbol", None)] = item
        self._notify()

    def drain(self) -> list[Any]:
        out = list(self.by_key.values())
        self.by_key.clear()
        return out

    def pending(self) -> bool:
        return bool(self.by_key)


def _time_of(item: Any) -> int:
    candle = getattr(item, "candle", None)
    if candle is not None:
        return int(candle.t)
    tick = getattr(item, "tick", None)
    return int(tick.t) if tick is not None else 0


class Hub:
    def __init__(self) -> None:
        self._subs: dict[Topic, set[Mailbox]] = {}

    def subscribe(self, topic: Topic, mailbox: Mailbox) -> None:
        self._subs.setdefault(topic, set()).add(mailbox)

    def unsubscribe(self, topic: Topic, mailbox: Mailbox) -> None:
        subs = self._subs.get(topic)
        if subs is not None:
            subs.discard(mailbox)
            if not subs:
                del self._subs[topic]

    def subscriber_count(self, topic: Topic | None = None) -> int:
        if topic is not None:
            return len(self._subs.get(topic, ()))
        return sum(len(s) for s in self._subs.values())

    def publish_latest(self, topic: Topic, item: Any) -> None:
        for mb in self._subs.get(topic, ()):
            mb.put_latest(item)

    def publish_final(self, topic: Topic, item: Any) -> None:
        for mb in self._subs.get(topic, ()):
            mb.put_final(item)
