"""The community as one object: it owns the database and connects the parts.

It reads from the journal, the broker, the analytics, the challenges, the competitions and the
Academy, and it writes to exactly two things outside its own file: the public name of a person
(shared with the competitions) and, when somebody copies a strategy, a private playbook entry of
that same person. It has no way to place, change or close an order.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from soba.academy.service import Academy
from soba.analytics.service import Analytics
from soba.broker.service import Broker
from soba.challenges.service import Challenges
from soba.community import catalog as cat
from soba.community.access import Access
from soba.community.db import Db, dumps
from soba.community.errors import not_found
from soba.community.events import Events
from soba.community.feeds import Feeds
from soba.community.groups import Groups
from soba.community.guard import Guard
from soba.community.integrity import Integrity
from soba.community.library import Library
from soba.community.media import Media
from soba.community.messages import Messages
from soba.community.moderation import Moderation
from soba.community.notify import Notes
from soba.community.people import OFFICIAL, People
from soba.community.posts import Posts
from soba.community.reputation import Reputation
from soba.community.rooms import Rooms
from soba.community.shares import Shares
from soba.community.talk import Talk
from soba.competitions.people import name_key
from soba.competitions.service import Competitions
from soba.journal.service import Journal
from soba.market.clock import wall_ms
from soba.market.instruments import DEFAULT_INSTRUMENTS
from soba.market.registry import MarketRegistry
from soba.streaming.hub import Hub

log = logging.getLogger(__name__)
CONTENT = Path(__file__).parent / "content" / "official.json"
Topic = tuple[str, str, str]
EVERYBODY: Topic = ("community", "all", "")


def user_topic(user: str) -> Topic:
    return ("community", "user", user)


def watch_topic(ref: str) -> Topic:
    return ("community", "watch", ref)


@dataclass(frozen=True, slots=True)
class CommunityUpdate:
    """Ids only. The page fetches what changed, and that request checks access again."""

    data: dict[str, Any]


class Community:
    def __init__(
        self, path: str, broker: Broker, registry: MarketRegistry, journal: Journal,
        analytics: Analytics, academy: Academy, challenges: Challenges,
        competitions: Competitions, hub: Hub, moderators: frozenset[str] = frozenset(),
        wall: Callable[[], int] = wall_ms, rate_factor: int = 1,
    ) -> None:  # fmt: skip
        self.db = Db(path)
        self.broker, self.registry, self.hub, self.wall = broker, registry, hub, wall
        self.store = broker.store
        self.journal, self.analytics, self.academy = journal, analytics, academy
        self.challenges, self.competitions = challenges, competitions
        self.identity = competitions.people
        self.moderators = moderators
        self.rate_factor = rate_factor  # tests and the browser demo write faster than people do
        self.loop: asyncio.AbstractEventLoop | None = None
        self.epoch = 0  # goes up whenever somebody may have lost access to something
        self.public_markets = frozenset(rt.market_id for rt in registry)
        self.instruments = {s.symbol: s.name for s in DEFAULT_INSTRUMENTS}
        self.tick_sizes = {s.symbol: str(s.tick_size) for s in DEFAULT_INSTRUMENTS}
        self.lessons = {
            i: {"id": i, "title": x.title, "summary": x.description, "minutes": x.minutes}
            for i, x in academy.cat.lessons.items()
            if academy.cat.published(i)
        }
        self.integrity = Integrity(
            self.store,
            {m.id: list(m.lessons) for m in academy.cat.modules.values()},
            self.instruments,
        )
        self.guard = Guard(self)
        self.access = Access(self)
        self.people = People(self)
        self.media = Media(self)
        self.shares = Shares(self)
        self.posts = Posts(self)
        self.talk = Talk(self)
        self.feeds = Feeds(self)
        self.library = Library(self)
        self.groups = Groups(self)
        self.events = Events(self)
        self.rooms = Rooms(self)
        self.messages = Messages(self)
        self.notes = Notes(self)
        self.rep = Reputation(self)
        self.mod = Moderation(self)
        self.official = json.loads(CONTENT.read_text())
        self._official()

    # ----------------------------------------------------------------------------- small helpers
    def lesson(self, lesson_id: str | None) -> dict[str, Any] | None:
        return self.lessons.get(lesson_id or "")

    def market_label(self, market_id: str) -> str:
        if market_id in self.public_markets:
            rt = self.registry.get(market_id)
            if rt is not None:
                return rt.config.name
        return "A private simulated market"

    def check_market(self, user: str, market_id: str, symbol: str) -> None:
        """A shared market or one the caller has an account in. Others don't exist for them."""
        rt = self.registry.get(market_id)
        mine = market_id in self.public_markets or any(
            st.account.market_id == market_id and st.account.user_id == user
            for st in list(self.broker.accounts.values())
        )
        if rt is None or not mine or symbol not in rt.specs:
            raise not_found("market")

    def prompts(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self.official["prompts"]
        return out

    def _official(self) -> None:
        """SOBA's own welcome posts and study groups, marked as official. No invented people."""
        now, db = self.wall(), self.db
        done = db.one("SELECT value FROM meta WHERE key = 'official'")
        if done is not None and int(done) >= self.official["version"]:
            return
        with db.tx():
            db.run(
                "INSERT OR IGNORE INTO profiles (user_id, display_name, bio, data, official, "
                "guidelines, joined_at) VALUES (?, 'SOBA', ?, '{}', 1, ?, ?)",
                OFFICIAL, "The official account of SOBA. It posts guides and never sends private "
                "messages.", cat.GUIDELINES_VERSION, now,
            )  # fmt: skip
            for g in self.official["groups"]:
                db.run(
                    "INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,'public',NULL,1,'active',?) ON "
                    "CONFLICT (id) DO UPDATE SET name = excluded.name, name_key = "
                    "excluded.name_key, description = excluded.description, rules = "
                    "excluded.rules, objective = excluded.objective, topics = excluded.topics, "
                    "lessons = excluded.lessons",
                    g["id"], g["name"], name_key(g["name"].replace(" ", "")), g["description"],
                    g["rules"], g["objective"], dumps(g["topics"]),
                    dumps([x for x in g["lessons"] if x in self.lessons]), now,
                )  # fmt: skip
                db.run("INSERT OR IGNORE INTO group_members VALUES (?,?,'owner','active',NULL,?)",
                       g["id"], OFFICIAL, now)  # fmt: skip
            for i, p in enumerate(self.official["posts"]):
                db.run(
                    "INSERT INTO posts (id, author_id, type, title, body, audience, status, "
                    "beginner, created_at) VALUES (?,?,?,?,?,'public','published',?,?) ON CONFLICT "
                    "(id) DO UPDATE SET title = excluded.title, body = excluded.body",
                    p["id"], OFFICIAL, p["type"], p["title"], p["body"], int(p["beginner"]),
                    now - i,
                )  # fmt: skip
                self.posts._tags(p["id"], p["tags"])
                self.posts._index(p["id"])
            db.run("INSERT OR REPLACE INTO meta VALUES ('official', ?)",
                   str(self.official["version"]))  # fmt: skip

    # --------------------------------------------------------------------------- live updates
    def _publish(self, topic: Topic, data: dict[str, Any]) -> None:
        """Requests run in worker threads, the hub belongs to the event loop. Never waits."""
        item = CommunityUpdate(data)
        loop = self.loop
        if loop is None:
            self.hub.publish_final(topic, item)
        elif not loop.is_closed():
            loop.call_soon_threadsafe(self.hub.publish_final, topic, item)

    def to_user(self, user: str, data: dict[str, Any]) -> None:
        self._publish(user_topic(user), data)

    def changed(self, pid: str, more: dict[str, Any] | None = None) -> None:
        self._publish(watch_topic(f"post:{pid}"), {"type": "post", "post": pid, **(more or {})})
        if more is None:
            gid = self.db.one("SELECT group_id FROM posts WHERE id = ?", pid)
            if gid is not None:
                self._publish(watch_topic(f"group:{gid}"), {"type": "group", "group": gid})

    def revoke_user(self, user: str) -> None:
        """This person's rights changed: every open page of theirs asks for access again."""
        self.epoch += 1
        self.to_user(user, {"type": "access"})

    def revoke_post(self, pid: str) -> None:
        self.epoch += 1
        self._publish(watch_topic(f"post:{pid}"), {"type": "access", "post": pid})

    def revoke_group(self, gid: str) -> None:
        self.epoch += 1
        self._publish(EVERYBODY, {"type": "access", "group": gid})

    def revoke_author(self, user: str) -> None:
        self.epoch += 1
        self._publish(EVERYBODY, {"type": "access"})

    def watchable(self, user: str, ref: str) -> bool:
        """May this person listen to ``post:<id>`` or ``group:<id>``?"""
        kind, _, i = ref.partition(":")
        if kind == "post":
            return self.access.sees(self.access.viewer(user), i)
        if kind == "group":
            try:
                self.access.group_content(user, i)
            except Exception:
                return False
            return True
        return False

    # ------------------------------------------------------------------------------ housekeeping
    def tick(self) -> None:
        self.events.remind()

    def clean(self) -> None:
        now = self.wall()
        self.shares.clean()
        self.media.clean()
        self.mod.clean()
        self.db.run("DELETE FROM actions WHERE created_at < ?", now - 2 * cat.DAY)
        self.db.run("DELETE FROM idempotency WHERE created_at < ?", now - 7 * cat.DAY)
        self.db.run("DELETE FROM notifications WHERE updated_at < ?", now - 90 * cat.DAY)

    async def run_forever(self) -> None:
        n = 0
        while True:
            try:
                await asyncio.to_thread(self.tick)
                if n % 60 == 0:
                    await asyncio.to_thread(self.clean)
            except Exception:  # its problems stay its own
                log.exception("community housekeeping failed")
            n += 1
            await asyncio.sleep(60)
