"""Fair play: what the community may be used for while somebody takes part in something.

It reuses the coach's assistance policy (one table for all help on SOBA) and reads the running
entries from the database at every request. Nothing here depends on what the page shows.

What it can't do: stop people from talking somewhere else. ``docs/community/METHOD.md`` says so.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field

from soba.broker.store import Store
from soba.coach.policy import Assistance, current
from soba.community.catalog import RESTRICTED_TYPES
from soba.community.errors import forbidden
from soba.competitions import repo
from soba.competitions.lifecycle import PS

RUNNING = ("starting", "active", "paused_by_system")


@dataclass(frozen=True)
class Limits:
    events: tuple[str, ...] = ()  # names of running competitions
    symbols: frozenset[str] = field(default_factory=frozenset)
    markets: frozenset[str] = field(default_factory=frozenset)
    assessment: frozenset[str] = field(default_factory=frozenset)  # lessons of an open assessment
    diagnostic: bool = False

    @property
    def active(self) -> bool:
        return bool(self.events)

    def to_json(self) -> dict[str, object]:
        return {
            "active": self.active,
            "events": list(self.events),
            "symbols": sorted(self.symbols),
            "closed_types": list(RESTRICTED_TYPES) if self.active else [],
            "text": (
                f"While {self.events[0]} is running you can't share charts, ask for help with "
                "markets or join practice rooms. Other discussions stay open."
            )
            if self.active
            else "",
        }


class Integrity:
    def __init__(self, store: Store, modules: dict[str, list[str]], names: dict[str, str]) -> None:
        self.store = store
        self.modules = modules  # academy module -> its lessons
        self.names = names  # symbol -> instrument name

    def assistance(self, user: str) -> Assistance:
        return current(self.store, user)

    def limits(self, user: str) -> Limits:
        a = self.assistance(user)
        events: list[str] = []
        symbols: set[str] = set()
        for e in repo.parts_of(self.store, user):
            if e.status in (PS.READY, PS.ACTIVE):
                c = repo.comp(self.store, e.competition_id)
                if c is not None:
                    events.append(c.d.name)
                    symbols.update(c.d.instruments)
        lessons: set[str] = set()
        diagnostic = False
        for r in self.store.rows(
            "SELECT DISTINCT item FROM academy_attempts WHERE user_id = ? AND item_kind = "
            "'assessment' AND status = 'open'",
            (user,),
        ):
            if r["item"] == "diagnostic":
                diagnostic = True
            else:
                lessons.update(self.modules.get(r["item"].partition(":")[2], ()))
        return Limits(tuple(events), frozenset(symbols), a.markets, frozenset(lessons), diagnostic)

    # ------------------------------------------------------------------------------- questions
    def running_market(self, market_id: str) -> bool:
        """A market of a competition that somebody is still trading in."""
        r = self.store.row(
            "SELECT 1 FROM competition_rooms r JOIN competitions c ON c.id = r.competition_id "
            f"WHERE r.id = ? AND (r.status IN ('preparing', 'active') OR c.status IN {RUNNING})",
            (market_id,),
        )
        return r is not None

    def check_type(self, x: Limits, post_type: str) -> None:
        if x.active and post_type in RESTRICTED_TYPES:
            raise self._closed(x, "This kind of post is")

    def check_market(self, user: str, market_id: str, x: Limits | None = None) -> None:
        x = x or self.limits(user)
        if x.active:
            raise self._closed(x, "Sharing charts and trades is")
        if market_id in x.markets:
            raise forbidden(
                "running_challenge", "This market belongs to a challenge you are still taking"
            )
        if self.running_market(market_id):
            raise forbidden(
                "running_competition", "Other people are still trading in this competition"
            )

    def check_room(self, x: Limits) -> None:
        if x.active:
            raise self._closed(x, "Practice rooms are")

    def check_text(self, x: Limits, texts: Iterable[str], symbol: str | None = None) -> None:
        """During a competition nothing may be written about one of its instruments."""
        if not x.symbols:
            return
        if symbol in x.symbols:
            raise self._closed(x, f"Writing about {symbol} is")
        whole = " ".join(texts)
        for s in x.symbols:
            words = [s] + ([self.names[s]] if s in self.names else [])
            if any(re.search(rf"(?<!\w){re.escape(w)}(?!\w)", whole, re.I) for w in words):
                raise self._closed(x, f"Writing about {s} is")

    def lesson_closed(self, x: Limits, lesson_id: str | None) -> bool:
        return lesson_id is not None and (x.diagnostic or lesson_id in x.assessment)

    def check_lesson(self, x: Limits, lesson_id: str | None) -> None:
        if self.lesson_closed(x, lesson_id):
            raise forbidden(
                "open_assessment",
                "Discussions of these lessons open again when you hand in your assessment",
            )

    @staticmethod
    def _closed(x: Limits, what: str) -> Exception:
        return forbidden(
            "competition_running", f"{what} closed for you until {x.events[0]} has ended"
        )
