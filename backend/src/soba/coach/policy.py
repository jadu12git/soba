"""Fair play: how much the coach may help while you take part in something.

The level comes from your open challenge attempts and competition entries, read from the database
when a run starts and again before every tool call. It doesn't depend on the conversation, the mode
or anything the page says, so a new conversation can't get around it.

``scope`` in ``content/assistance.json``:

* ``all``: the level counts for everything (competitions: practice on another chart could still be
  used to discuss the live one);
* ``own``: the level counts for that attempt's market, account and trades. The rest of SOBA stays
  available, because a challenge runs in a market of its own.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

from soba.broker.store import Store
from soba.challenges import repo as challenge_repo
from soba.challenges.lifecycle import OPEN
from soba.competitions import repo as competition_repo
from soba.competitions.lifecycle import PS

ORDER = ("full", "conceptual", "rules", "after", "none")  # from free to strict


@lru_cache(maxsize=1)
def table() -> dict[str, Any]:
    raw = (Path(__file__).parent / "content" / "assistance.json").read_text()
    out: dict[str, Any] = json.loads(raw)
    return out


@dataclass(frozen=True)
class Limit:
    """One running event and what it permits."""

    kind: str  # challenge | competition
    id: str
    name: str
    level: str
    scope: str
    why: str


@dataclass(frozen=True)
class Assistance:
    level: str = "full"
    limits: tuple[Limit, ...] = ()
    markets: frozenset[str] = field(default_factory=frozenset)  # off limits
    accounts: frozenset[str] = field(default_factory=frozenset)
    refs: frozenset[str] = field(default_factory=frozenset)  # attempts and entries

    @property
    def tools(self) -> frozenset[str]:
        return frozenset(table()["levels"][self.level]["tools"])

    @property
    def silent(self) -> bool:
        return not self.tools

    def to_json(self) -> dict[str, Any]:
        lv = table()["levels"][self.level]
        return {
            "level": self.level,
            "title": lv["title"],
            "text": lv["text"],
            "version": table()["version"],
            "limits": [
                {
                    "kind": x.kind,
                    "id": x.id,
                    "name": x.name,
                    "level": x.level,
                    "level_title": table()["levels"][x.level]["title"],
                    "scope": x.scope,
                    "why": x.why,
                }
                for x in self.limits
            ],
        }


def strictest(levels: list[str]) -> str:
    return max(levels, key=ORDER.index, default="full")


def current(store: Store, user: str) -> Assistance:
    ctx = table()["contexts"]
    limits: list[Limit] = []
    markets: set[str] = set()
    accounts: set[str] = set()
    refs: set[str] = set()

    def add(kind: str, ref: str, name: str, key: str) -> Limit:
        c = ctx[key]
        limits.append(Limit(kind, ref, name, c["level"], c["scope"], c["why"]))
        return limits[-1]

    for a in challenge_repo.attempts(store, user, sorted(OPEN)):
        official = a.official
        x = add("challenge", a.id, a.name, "challenge_official" if official else "challenge_custom")
        if x.level != "full":
            refs.add(a.id)
            for p in challenge_repo.phases(store, a.id):
                markets.add(p.market_id)
                accounts.add(p.account_id)
    for e in competition_repo.parts_of(store, user):
        if e.status not in (PS.READY, PS.ACTIVE):
            continue
        c = competition_repo.comp(store, e.competition_id)
        if c is None:
            continue
        key = "duel" if c.mode == "duel" else "ranked" if c.ranked else "unranked"
        add("competition", e.id, c.d.name, f"competition_{key}")
        refs.add(e.id)
        for r in store.rows(
            "SELECT account_id, room_id FROM competition_entries WHERE participant_id = ?", (e.id,)
        ):
            markets.add(r["room_id"])
            accounts.add(r["account_id"])
    return Assistance(
        strictest([x.level for x in limits if x.scope == "all"]),
        tuple(limits),
        frozenset(markets),
        frozenset(accounts),
        frozenset(refs),
    )
