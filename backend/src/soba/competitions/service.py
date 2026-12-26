"""Competitions: publishing, registration, running, settling and finalizing.

One loop (:meth:`Competitions.tick`) moves everything forward from what is stored and the server's
time. It may run at any moment, twice, or after a crash in the middle: every step first checks the
saved state, and whatever belongs together is saved in one transaction.

Prices reach the accounts through :meth:`Broker.on_shared_batch`, so all participants of a room
always stand at the same simulated moment. Results are calculated in ``scoring`` from each
participant's own saved records, compared in ``ranking``, and only when they are final do they
change ratings, points or achievements.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
from collections.abc import Callable
from concurrent.futures import Executor, Future
from dataclasses import dataclass, field
from typing import Any

from soba.broker import money
from soba.broker.errors import conflict, invalid, not_found
from soba.broker.market_adapter import RuntimeMarket
from soba.broker.models import AccountType
from soba.broker.quotes import Quote
from soba.broker.service import AccountState, Broker, account_topic
from soba.challenges import schema as cs
from soba.challenges.guard import PhaseGuard
from soba.challenges.state import Evidence
from soba.competitions import catalog, markets, ranking, repo, scoring
from soba.competitions.boards import Boards
from soba.competitions.duels import Duels
from soba.competitions.guard import CompetitionGuard, EntryState, inputs
from soba.competitions.integrity import Integrity
from soba.competitions.lifecycle import CLOSED, CS, PS, RUNNING, UPCOMING, WAITING
from soba.competitions.people import People
from soba.competitions.private import Private
from soba.competitions.repo import Comp, Entry, Part, Room
from soba.competitions.schema import INTERMISSION_MS, CompetitionDef
from soba.competitions.seasons import Seasons, ordinal
from soba.competitions.views import Views
from soba.market.candles import Candle, Timeframe
from soba.market.clock import wall_ms
from soba.market.engine import Tick
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketRuntime, Publisher

log = logging.getLogger(__name__)

STEP_S = 0.1
TICK_MS = 1_000
CLOSE_MS = 60_000  # registration and check-in end this long before the start
PUBLISH_MS = 2_000  # live standings, at most this often
DUEL_PUBLISH_MS = 15_000
MOVE_MS = 60_000  # rank movement compares with the places of about a minute ago
REVIEW_MS = 30_000  # results stay provisional at least this long
HOLD_MS = 7 * 86_400_000  # an undecided review ends here
MAX_OUTAGE_MS = {"live": 30 * 60_000, "duel": 10 * 60_000}
BEAT_MS = 5_000
STALL_MS = 30_000  # a longer gap between two turns is an outage of the server, not of a user
LATE_MS = 5 * 60_000  # a live competition that couldn't start this long after its time is canceled
ARCHIVE_MS = 60 * 86_400_000
PURGE_MS = 7 * 86_400_000
MAX_SOLO = 24  # solo markets running at once on this server
INTERRUPTED = "The server is catching up. Time stands still for everyone until it has."
Builder = Callable[[CompetitionDef, int, str, bool, int | None], MarketRuntime]


@dataclass(slots=True)
class LiveRoom:
    row: Room
    comp_id: str
    mode: str
    rt: MarketRuntime
    guards: dict[str, CompetitionGuard] = field(default_factory=dict)  # by participant id
    buffer: dict[str, list[Tick]] = field(default_factory=dict)
    interrupted: bool = False
    ended: bool = False
    published: int = 0
    beat: int = 0
    turned: int = 0  # wall time of the last turn
    table: list[dict[str, Any]] = field(default_factory=list)  # the last standings
    seen: list[tuple[int, dict[str, int]]] = field(default_factory=list)  # places over time


@dataclass(frozen=True, slots=True)
class CompetitionUpdate:
    """What the ``competitions`` stream channel carries."""

    kind: str
    data: dict[str, Any]


def competition_topic(cid: str) -> tuple[str, str]:
    return ("competition", cid)


def user_topic(user: str) -> tuple[str, str]:
    return ("competitions-user", user)


class Competitions:
    def __init__(
        self,
        broker: Broker,
        registry: MarketRegistry,
        hub: Publisher,
        secret: bytes,
        wall: Callable[[], int] = wall_ms,
        *,
        admins: frozenset[str] = frozenset(),
        official: dict[str, CompetitionDef] | None = None,
        executor: Executor | None = None,
        builder: Builder | None = None,
    ) -> None:
        self.broker = broker
        self.store = broker.store
        self.registry = registry
        self.hub = hub
        self.secret = secret
        self.wall = wall
        self.admins = admins
        self.official = catalog.load() if official is None else official
        self.executor = executor  # None = markets are built at once, in the caller (tests)
        self.builder = builder or self._build
        self.rooms: dict[str, LiveRoom] = {}
        self.jobs: dict[str, Future[MarketRuntime]] = {}  # by "<competition>:<round>:<participant>"
        self.kept: list[str] = []
        self.tick_listeners: list[Callable[[str, str, list[Tick]], None]] = []
        self.on_rewarded: list[Callable[[str], None]] = []
        self.stats = {"steps": 0, "retries": 0, "opened": 0, "ended": 0, "recovered": 0}
        self._ticked = 0
        # Filled in by the application: the challenge catalogue and two questions to the Academy.
        self.challenges: dict[str, cs.Definition] = {}
        self.earned: Callable[[str], list[dict[str, Any]]] = lambda user: []
        self.learned: Callable[[str], set[str]] = lambda user: set()
        self.people = People(self)
        self.seasons = Seasons(self)
        self.boards = Boards(self)
        self.integrity = Integrity(self)
        self.duels = Duels(self)
        self.private = Private(self)
        self.views = Views(self)
        self._attach_archived()

    # ================================================================== publishing to clients
    def push(self, c: Comp, kind: str, data: dict[str, Any], latest: bool = False) -> None:
        item = CompetitionUpdate(kind, data | {"competition_id": c.id})
        if latest:
            self.hub.publish_latest(competition_topic(c.id), item)
        else:
            self.hub.publish_final(competition_topic(c.id), item)

    def push_user(self, user: str, kind: str, data: dict[str, Any]) -> None:
        self.hub.publish_final(user_topic(user), CompetitionUpdate(kind, data))

    def event(self, c: Comp, type_: str, data: dict[str, Any] | None = None) -> None:
        now = self.wall()
        seq = repo.add_event(self.store, c.id, type_, data or {}, now)
        self.push(
            c,
            "event",
            {"seq": seq, "type": type_, "status": c.status.value, "at": now} | (data or {}),
        )

    def rewarded(self, user: str) -> None:
        """Achievements and XP are the Academy's; it reads the finalized records itself."""
        for fn in self.on_rewarded:
            try:
                fn(user)
            except Exception:
                log.exception("rewards after a competition failed")

    def _note(self, c: Comp, p: Part, key: str, kind: str, title: str, text: str) -> None:
        data = {"title": title, "text": text, "competition": c.id}
        self.people.notify(p.user_id, f"{key}:{c.id}:{p.id}", kind, data)

    # ============================================================================== publishing
    def _insert(
        self,
        d: CompetitionDef,
        slot: str,
        opens: int,
        checkin: int,
        closes: int,
        starts: int,
        ends: int,
        *,
        status: CS = CS.PUBLISHED,
        owner: str | None = None,
        code_hash: str | None = None,
        data: dict[str, Any] | None = None,
    ) -> Comp:
        """Publish one competition from a definition. The same slot is only ever used once."""
        season = self.seasons.current()["id"] if d.ranked else None
        c = Comp(
            f"cmp_{secrets.token_hex(8)}", slot, d, d.fingerprint(), d.mode, d.ranked, owner,
            season, status, opens, checkin, closes, starts, ends, None, None, 0, data or {},
            self.wall(),
        )  # fmt: skip
        with self.store.tx():
            if repo.insert(self.store, c, code_hash):
                self.event(c, "published", {"name": d.name, "starts_at": starts})
        saved = repo.comp_by_slot(self.store, slot)
        assert saved is not None
        return saved

    def publish_due(self) -> None:
        now = self.wall()
        season = self.seasons.current()
        for d in self.official.values():
            if d.status != "published" or d.format == "duel":
                continue
            if d.mode == "solo":
                slot = f"{d.id}:v{d.version}:{season['id']}"
                if repo.comp_by_slot(self.store, slot) is None:
                    self._insert(
                        d, slot, now, now, season["ends_at"], now, season["ends_at"],
                        status=CS.REGISTRATION_OPEN,
                    )  # fmt: skip
                continue
            s = d.schedule
            assert s is not None
            every, offset = s.every * 60_000, s.offset * 60_000
            t = ((now + CLOSE_MS + 30_000 - offset) // every + 1) * every + offset
            for k in range(s.ahead):
                start = t + k * every
                opens = start - s.opens * 60_000
                slot = f"{d.id}:{start}"
                if (k == 0 or opens <= now) and repo.comp_by_slot(self.store, slot) is None:
                    self._insert(
                        d, slot, max(opens, min(now, start - CLOSE_MS)) if opens < now else opens,
                        start - s.checkin * 60_000, start - CLOSE_MS, start, start + d.duration_ms,
                    )  # fmt: skip

    # ============================================================================ the main loop
    async def run_forever(self) -> None:
        self.recover()
        while True:
            try:
                self.pump()
            except Exception:
                log.exception("competitions: the loop failed; it goes on")
            await asyncio.sleep(STEP_S)

    def pump(self) -> None:
        """One turn of the loop: prices for every running room, once a second everything else."""
        for room in list(self.rooms.values()):
            try:
                self.step(room)
            except Exception:  # the same prices are offered again next time
                log.exception("competition room %s: processing failed", room.row.id)
        now = self.wall()
        if now - self._ticked >= TICK_MS:
            self._ticked = now
            self.tick()

    def tick(self) -> None:
        """Everything that depends on real time. Errors in one competition don't stop the rest."""
        self._restore()
        self.publish_due()
        for c in repo.comps(self.store, set(CS) - CLOSED):
            try:
                self.advance(c)
            except Exception:
                log.exception("competition %s could not be advanced", c.id)
        self.duels.match()
        self.integrity.expire()
        self.seasons.advance()
        self.boards.snapshot()
        self._housekeeping()

    def _housekeeping(self) -> None:
        now = self.wall()
        if now - getattr(self, "_cleaned", 0) < 3_600_000:
            return
        self._cleaned = now
        with self.store.tx():
            for c in repo.comps(
                self.store, [CS.FINALIZED], "finalized_at < ?", (now - ARCHIVE_MS,)
            ):
                repo.set_status(self.store, c, CS.ARCHIVED)
            # Canceled ones nobody registered for leave no trace.
            gone = (
                "status = 'canceled' AND created_at < ? AND NOT EXISTS (SELECT 1 FROM "
                "competition_participants p WHERE p.competition_id = competitions.id)"
            )
            for c in repo.comps(self.store, None, gone, (now - PURGE_MS,)):
                self.store.execute(
                    "DELETE FROM competition_events WHERE competition_id = ?", (c.id,)
                )
                self.store.execute("DELETE FROM competitions WHERE id = ?", (c.id,))

    # =============================================================================== life cycle
    def advance(self, c: Comp) -> None:
        now = self.wall()
        if c.mode == "solo":
            self._advance_solo(c, now)
            return
        if c.status is CS.PUBLISHED and now >= c.opens_at:
            with self.store.tx():
                repo.set_status(self.store, c, CS.REGISTRATION_OPEN)
                self.event(c, "registration_opened")
        if c.status is CS.REGISTRATION_OPEN:
            if now >= c.checkin_at and not c.data.get("checkin"):
                with self.store.tx():
                    repo.update(self.store, c, data=c.data | {"checkin": True})
                    self.event(c, "checkin_opened", {"closes_at": c.closes_at})
                    for p in repo.parts(self.store, c.id):
                        if p.status is PS.REGISTERED:
                            self._note(c, p, "checkin", "schedule", f"{c.d.name}: check in now",
                                       "Check-in is open. Without it your place is released a "
                                       "minute before the start.")  # fmt: skip
            if now >= c.closes_at:
                self._close_registration(c)
                if self._get(c.id).status is CS.CANCELED:
                    return
        if c.status is CS.REGISTRATION_CLOSED:
            with self.store.tx():
                repo.set_status(self.store, c, CS.SCHEDULED)
                self.event(c, "scheduled", {"starts_at": c.starts_at})
        if c.status is CS.SCHEDULED:
            self._prepare(c, 0)
            if now >= c.starts_at + LATE_MS:
                self.cancel(c, "not_started", "The server could not start it on time.")
            elif now >= c.starts_at:
                rt = self._built(c, 0)
                if rt is not None:
                    self._open_round(c, 0, rt)
            return
        if c.status is CS.ACTIVE:
            self._advance_rounds(c, now)
        if c.status is CS.ENDED:
            self._settle(c)
            if now >= (c.ended_at or now) + REVIEW_MS:
                self._conclude(c)
        elif c.status is CS.UNDER_REVIEW and not self.integrity.holding(c.id):
            self.finalize(c)

    def _close_registration(self, c: Comp) -> None:
        """No-shows lose their place here, before any account or market exists for them."""
        with self.store.tx():
            ready = []
            for p in repo.parts(self.store, c.id):
                if p.status is PS.REGISTERED:
                    why = {"code": "no_show", "message": "You didn't check in before the start."}
                    self._leave(p, why)
                elif p.status is PS.CHECKED_IN:
                    repo.move(self.store, p, PS.READY)
                    ready.append(p)
            repo.set_status(self.store, c, CS.REGISTRATION_CLOSED)
            self.event(c, "registration_closed", {"participants": len(ready)})
        if len(ready) < c.d.capacity.min:
            n = len(ready)
            self.cancel(
                c,
                "not_enough",
                f"{n} participant{' was' if n == 1 else 's were'} checked in and at least "
                f"{c.d.capacity.min} are needed.",
            )

    def _leave(self, p: Part, why: dict[str, Any]) -> None:
        """Out before the start: nothing was created for this participant."""
        now = self.wall()
        repo.move(self.store, p, PS.WITHDRAWN, outcome="withdrawn", reason=why, ended_at=now)

    def cancel(self, c: Comp, code: str, message: str) -> None:
        """End a competition without results. Accounts that are open are closed like at the end,
        and nothing counts: no places, rating, points or achievements."""
        why = {"code": code, "message": message}
        with self.broker.lock:
            for room in [r for r in self.rooms.values() if r.comp_id == c.id]:
                for g in room.guards.values():
                    if not g.finished():
                        self._stop(g, "void", why)
                self._end_room(room)
            with self.store.tx():
                c = self._get(c.id)
                if c.status in CLOSED:
                    return
                self._void_entries(c, why)
                for p in repo.parts(self.store, c.id):
                    if p.status is PS.FINALIZED or p.outcome == "withdrawn":
                        continue
                    repo.move(
                        self.store, p, PS.FINALIZED, outcome="void", reason=why, eligible=False,
                        ended_at=p.ended_at or self.wall(), finalized_at=self.wall(),
                    )  # fmt: skip
                    self._note(c, p, "canceled", "results", f"{c.d.name} was canceled",
                               f"{message} Nothing counts and nothing was lost.")  # fmt: skip
                repo.set_status(
                    self.store, c, CS.CANCELED, ended_at=self.wall(), data=c.data | {"why": why}
                )
                self.event(c, "canceled", why)
            for key in [k for k in self.jobs if k.startswith(f"{c.id}:")]:
                self.jobs.pop(key).cancel()

    def _void_entries(self, c: Comp, why: dict[str, Any]) -> None:
        """Accounts whose market isn't running (after an outage): closed at their last prices."""
        for row in repo.rooms(self.store, c.id, "active"):
            self._settle_offline(c, row, "void", why)

    # ----------------------------------------------------------------------- market and rounds
    def _build(
        self, d: CompetitionDef, index: int, mid: str, solo: bool, until: int | None
    ) -> MarketRuntime:
        if solo and until is None:
            return markets.build_solo(d, index, mid, self.secret, self.hub, self.wall)
        return markets.build(d, index, mid, self.secret, self.hub, self.wall, until)

    def _submit(self, key: str, *args: Any) -> None:
        if self.executor is not None:
            self.jobs[key] = self.executor.submit(self.builder, *args)
            return
        done: Future[MarketRuntime] = Future()
        try:
            done.set_result(self.builder(*args))
        except Exception as e:
            done.set_exception(e)
        self.jobs[key] = done

    def _prepare(self, c: Comp, index: int, pid: str = "") -> None:
        """Have the round's market built in the background. A market that was prepared but not
        used (a restart in between) is simply replaced by another random one."""
        key = f"{c.id}:{index}:{pid}"
        if key not in self.jobs:
            self._submit(key, c.d, index, markets.new_id(), bool(pid), None)

    def _built(self, c: Comp, index: int, pid: str = "") -> MarketRuntime | None:
        key = f"{c.id}:{index}:{pid}"
        job = self.jobs.get(key)
        if job is None or not job.done():
            return None
        try:
            rt = job.result()
        except Exception:
            log.exception("the market of competition %s could not be built", c.id)
            del self.jobs[key]  # built again on the next turn
            return None
        del self.jobs[key]
        return rt

    def _open_round(self, c: Comp, index: int, rt: MarketRuntime, solo: Part | None = None) -> None:
        """Accounts for everyone and the start of the clock: all of it or none of it."""
        b, now, mid = self.broker, self.wall(), rt.market_id
        opened: list[AccountState] = []
        engine = c.d.engine()
        with b.lock:
            self.registry.add(rt)
            b.attach_market(RuntimeMarket(rt))
            self._seed_quotes(rt)
            row = Room(
                mid, c.id, solo.id if solo else None, index, rt.instance, "active", rt.sim_now_ms,
                markets.end_time(c.d, index), rt.sim_now_ms, now, None,
            )  # fmt: skip
            room = LiveRoom(row, c.id, c.mode, rt)
            try:
                with self.store.tx():
                    if c.status is CS.SCHEDULED:
                        repo.set_status(self.store, c, CS.STARTING)
                        self.event(c, "starting")
                    repo.insert_room(self.store, row)
                    who = [solo] if solo else repo.parts(self.store, c.id)
                    for p in who:
                        if p.status is PS.READY:
                            repo.move(self.store, p, PS.ACTIVE, started_at=now)
                        elif p.status is not PS.ACTIVE:
                            continue
                        opened.append(self._open_entry(c, engine, room, p))
                    if c.status is CS.STARTING:
                        repo.set_status(self.store, c, CS.ACTIVE)
                    if solo is None:
                        ends = now + sum(c.d.round_ms(i) for i in range(index, len(c.d.rounds)))
                        ends += INTERMISSION_MS * (len(c.d.rounds) - index - 1)
                        repo.update(self.store, c, round=index, ends_at=ends,
                                    data=c.data | {"next_at": None, "beat": now})  # fmt: skip
                    self.event(c, "round_started", {"round": index + 1, "market": mid}
                               if solo is None else {"participant": solo.id})  # fmt: skip
                    for p in who:
                        if solo is None and p.status is PS.ACTIVE:
                            name = c.d.rounds[index].name
                            self._note(c, p, f"started{index}",
                                       "matches" if c.mode == "duel" else "schedule",
                                       f"{c.d.name} has started",
                                       f"{name} is running now.")  # fmt: skip
            except BaseException:
                for st in opened:
                    b.forget_account(st.account.id)
                b.detach_market(mid)
                self.registry.remove(mid)
                raise
            self._run(room)
            rt.resume()
            for st in opened:
                b._publish_summary(st)
            b.flush_events()
            self.stats["opened"] += 1

    def _open_entry(self, c: Comp, engine: cs.Definition, room: LiveRoom, p: Part) -> AccountState:
        d, i, sim = c.d, room.row.round, room.rt.sim_now_ms
        name = d.name if len(d.rounds) == 1 else f"{d.name}: {d.rounds[i].name}"
        st = self.broker.create_managed_account(
            p.user_id, room.rt.market_id, name, d.account.balance, d.account.leverage,
            AccountType.COMPETITIVE, sim,
        )  # fmt: skip
        e = Entry(
            f"cen_{secrets.token_hex(8)}", p.id, i, room.row.id, st.account.id, "active",
            EntryState.start(st.account.initial_balance, sim), Evidence(), None, self.wall(), None,
        )  # fmt: skip
        repo.insert_entry(self.store, e)
        g = self._guard(c, engine, room, e)
        g._emit(
            st,
            "started",
            {"name": d.name, "round": i + 1, "ends_sim": room.row.end_sim, "ranked": d.ranked},
            sim,
        )
        g._sample(st, sim, force=True)
        g.persist(st)
        return st

    def _guard(self, c: Comp, engine: cs.Definition, room: LiveRoom, e: Entry) -> CompetitionGuard:
        rt = room.rt

        def candles(symbol: str, tf: Timeframe, limit: int, before: int) -> list[Candle]:
            return rt.closed_candles(symbol, tf, limit, before)

        g = CompetitionGuard(
            self.broker, c.d, engine, e.round, c.id, e.participant_id, e.id, e.state, e.evidence,
            candles, self._on_finish,
        )  # fmt: skip
        self.broker.account_guards[e.account_id] = g
        room.guards[e.participant_id] = g
        return g

    def _run(self, room: LiveRoom) -> None:
        def collect(_mid: str, symbol: str, ticks: list[Tick]) -> None:
            room.buffer.setdefault(symbol, []).extend(ticks)

        room.rt.add_tick_listener(collect)
        self.rooms[room.row.id] = room

    def _seed_quotes(self, rt: MarketRuntime) -> None:
        for sym in rt.specs:
            t = rt.last_tick(sym)
            if t is not None:
                self.broker.quotes.update(Quote.from_tick(rt.market_id, sym, t, self.wall()))

    def step(self, room: LiveRoom, target: int | None = None) -> None:
        """Advance one room to its clock and process every new price for all its participants."""
        if room.ended:
            return
        rt, end = room.rt, room.row.end_sim
        turned, room.turned = room.turned, self.wall()
        if turned and room.turned - turned > STALL_MS and not self._stalled(room, turned):
            return
        if not room.buffer:
            rt.advance(min(rt.clock.now_ms() if target is None else target, end))
        if room.buffer:
            batch = room.buffer
            topic_count = getattr(self.hub, "subscriber_count", None)

            def listening(aid: str) -> bool:
                return topic_count is None or topic_count(account_topic(aid)) > 0

            def commit(t: int) -> None:
                repo.set_room(self.store, room.row.id, sim=t)
                room.row.sim = t

            try:
                self.broker.on_shared_batch(rt.market_id, batch, commit, listening)
            except Exception:
                self.stats["retries"] += 1
                self._interrupt(room, True)
                raise
            room.buffer = {}
            self.stats["steps"] += 1
            if room.interrupted:
                self._interrupt(room, False)
            for sym, ticks in batch.items():
                for fn in self.tick_listeners:
                    fn(rt.market_id, sym, ticks)
        now = self.wall()
        if all(g.finished() for g in room.guards.values()):
            self._end_room(room)
            return
        if room.mode == "duel" and any(g.finished() for g in room.guards.values()):
            self._end_duel(room)
            return
        if now - room.beat >= BEAT_MS:
            room.beat = now
            c = self._get(room.comp_id)
            repo.update(self.store, c, data=c.data | {"beat": now})
        every = DUEL_PUBLISH_MS if room.mode == "duel" else PUBLISH_MS
        if room.mode != "solo" and now - room.published >= every:
            room.published = now
            self.publish_standings(room)

    def _stalled(self, room: LiveRoom, since: int) -> bool:
        """The whole server stood still (a sleeping computer, a long pause). Nobody could trade,
        so the round goes on from the last moment everybody saw, later for all alike; a live one
        that was away for longer than its limit is canceled. False = it is over."""
        away = self.wall() - since
        c = self._get(room.comp_id)
        if room.mode != "solo" and away > MAX_OUTAGE_MS[room.mode]:
            self.cancel(c, "outage", "The server was interrupted for longer than the rules allow.")
            return False
        room.rt.clock.freeze(room.row.sim)
        room.rt.resume()
        if room.mode != "solo":
            with self.store.tx():
                repo.update(self.store, c, ends_at=c.ends_at + away)
                self.event(c, "extended", {"by_ms": away, "ends_at": c.ends_at})
        return True

    def _interrupt(self, room: LiveRoom, on: bool) -> None:
        """No price may pass that somebody's account hasn't seen: time stops for all of them."""
        if room.interrupted == on:
            return
        room.interrupted = on
        for g in room.guards.values():
            g.blocked = INTERRUPTED if on else ""
        c = self._get(room.comp_id)
        if on:
            room.rt.pause()
        if room.mode != "solo":
            with self.store.tx():
                new = CS.PAUSED if on else CS.ACTIVE
                if c.status is not new:
                    repo.set_status(self.store, c, new)
                    self.event(c, "paused" if on else "resumed")
        if not on:
            room.rt.resume()

    # ----------------------------------------------------------------------------- ending
    def _on_finish(
        self, g: PhaseGuard, st: AccountState, outcome: str, why: dict[str, Any]
    ) -> None:
        """Called by the guard inside the transaction that ended the participation."""
        assert isinstance(g, CompetitionGuard)
        now = self.wall()
        result = scoring.score(g.comp.scoring, g.inputs())
        result |= {
            "eliminated": outcome == "eliminated",
            "missing": scoring.participation(g.comp, g.inputs()),
            "why": why,
            "sim": g.state.sim,
        }
        repo.end_entry(self.store, g.phase_id, outcome, result, now)
        p = repo.part(self.store, g.participant_id)
        assert p is not None
        last = g.index == len(g.comp.rounds) - 1
        if outcome == "eliminated" and len(g.comp.rounds) == 1:
            repo.move(self.store, p, PS.ELIMINATED, outcome=outcome, reason=why, ended_at=now)
            c = self._get(p.competition_id)
            self._note(c, p, "eliminated", "results", f"{c.d.name}: loss limit reached",
                       why["message"])  # fmt: skip
        elif outcome == "withdrawn":
            repo.move(self.store, p, PS.WITHDRAWN, outcome=outcome, reason=why, ended_at=now)
        elif last and outcome in ("completed", "eliminated"):
            repo.move(self.store, p, PS.COMPLETED, outcome="completed", reason=why, ended_at=now)
        if outcome != "void":
            repo.add_event(
                self.store, p.competition_id, f"participant_{outcome}", {"participant": p.id}, now
            )

    def _stop(self, g: CompetitionGuard, outcome: str, why: dict[str, Any]) -> None:
        """End one participation from outside the price pipeline, at the current prices."""
        aid = next(a for a, x in self.broker.account_guards.items() if x is g)
        st = self.broker.accounts[aid]
        with self.broker._atomic(st):
            g.stop(st, outcome, why)
        self.broker._publish_summary(self.broker.accounts[aid])
        self.broker.flush_events()

    def _end_duel(self, room: LiveRoom) -> None:
        """One of the two is out, so the match is decided and ends for both."""
        with self.broker.lock:
            for g in room.guards.values():
                if not g.finished():
                    self._stop(
                        g,
                        "completed",
                        {
                            "code": "opponent_out",
                            "message": "Your opponent left the match or reached the loss limit, so "
                            "it ended here. Your positions were closed at the current price.",
                        },
                    )
            self._end_room(room)

    def _end_room(self, room: LiveRoom) -> None:
        """After the last participation ended: stop the market and file it away."""
        if room.ended:
            return
        room.ended = True
        rt, b = room.rt, self.broker
        rt.pause()
        self.rooms.pop(room.row.id, None)
        c = self._get(room.comp_id)
        with b.lock:
            repo.set_room(self.store, room.row.id, status="ended", ended_at=self.wall())
            for aid in [a for a, g in b.account_guards.items() if g in room.guards.values()]:
                del b.account_guards[aid]
            b.detach_market(rt.market_id)
            b.attach_market(
                markets.archived(c.d, room.row.round, rt.market_id, rt.instance, room.row.sim)  # type: ignore[arg-type]
            )
        self.kept.append(rt.market_id)
        while len(self.kept) > 12:  # charts of the latest ones stay open for looking back
            self.registry.remove(self.kept.pop(0))
        self.stats["ended"] += 1
        if room.mode == "solo":
            assert room.row.participant_id is not None
            p = repo.part(self.store, room.row.participant_id)
            if p is not None:
                self._settle_part(c, p)

    def _advance_rounds(self, c: Comp, now: int) -> None:
        if any(r.comp_id == c.id for r in self.rooms.values()):
            return
        done = [r for r in repo.rooms(self.store, c.id) if r.status == "ended"]
        if not done:
            return
        nxt = len(done)
        alive = [p for p in repo.parts(self.store, c.id) if p.status is PS.ACTIVE]
        if nxt >= len(c.d.rounds) or not alive:
            with self.store.tx():
                repo.set_status(self.store, c, CS.ENDED, ended_at=now)
                self.event(c, "ended")
            return
        if not c.data.get("next_at"):
            at = now + INTERMISSION_MS
            with self.store.tx():
                repo.update(self.store, c, data=c.data | {"next_at": at, "beat": now})
                self.event(c, "round_ended", {"round": nxt, "next_at": at})
        self._prepare(c, nxt)
        if now >= c.data["next_at"]:
            rt = self._built(c, nxt)
            if rt is not None:
                self._open_round(c, nxt, rt)

    # ----------------------------------------------------------------------------- results
    def _settle_part(self, c: Comp, p: Part) -> None:
        """Calculate one participant's provisional result from the saved rounds. Repeatable."""
        if p.result is not None:
            return
        es = repo.entries(self.store, participant=p.id)
        rounds: list[dict[str, Any] | None] = [None] * len(c.d.rounds)
        for e in es:
            r = scoring.score(c.d.scoring, inputs(e.state, e.evidence))
            r |= {
                "eliminated": e.status == "eliminated",
                "missing": (e.result or {}).get("missing", []),
                "why": (e.result or {}).get("why", {}),
            }
            rounds[e.round] = r
        result = scoring.combine(c.d, rounds)
        valid = [r for r in rounds if r and not r["eliminated"] and not r["missing"]]
        why = None
        if p.outcome == "eliminated":
            why = "A loss limit ended the participation."
        elif p.outcome != "completed":
            why = "The participation didn't last until the end."
        elif not valid:
            missing: list[str] = next((r["missing"] for r in rounds if r and r["missing"]), [])
            why = (
                "Not enough trading: " + ", ".join(missing) + "." if missing else "No round counts."
            )
        elif result["score"] is None:
            why = "There is no score."
        result["not_placed"] = why
        repo.update_part(
            self.store,
            p,
            result=result,
            score=money.dec(result["score"]) if result["score"] is not None else None,
            eligible=why is None,
        )

    def _settle(self, c: Comp) -> None:
        """Provisional results, places and integrity checks, once."""
        if c.data.get("settled"):
            return
        with self.store.tx():
            ps = [p for p in repo.parts(self.store, c.id) if p.started_at is not None]
            for p in ps:
                self._settle_part(c, p)
            self._place(c, ps)
            repo.update(self.store, c, data=c.data | {"settled": True})
            self.event(c, "provisional_results")
        self.integrity.check(c, ps)

    def _place(self, c: Comp, ps: list[Part]) -> None:
        good = [p for p in ps if p.eligible]
        for p in ps:
            if not p.eligible:
                repo.update_part(self.store, p, place=None)
        for n, p in ranking.places(good, lambda p: ranking.key(p.result or {})):
            repo.update_part(self.store, p, place=n)

    def _conclude(self, c: Comp) -> None:
        if self.integrity.holding(c.id):
            with self.store.tx():
                repo.set_status(self.store, c, CS.UNDER_REVIEW)
                for p in repo.parts(self.store, c.id):
                    if self.integrity.holding(c.id, p.id) and p.status in (
                        PS.COMPLETED, PS.WITHDRAWN, PS.ELIMINATED,
                    ):  # fmt: skip
                        repo.move(self.store, p, PS.UNDER_REVIEW)
                self.event(c, "under_review")
            return
        self.finalize(c)

    def finalize(self, c: Comp) -> None:
        """Results become final: places, then rating and points in the same transaction, so no
        crash can separate them. Repeating it changes nothing."""
        with self.broker.lock, self.store.tx():
            c = self._get(c.id)
            if c.status not in (CS.ENDED, CS.UNDER_REVIEW):
                return
            now = self.wall()
            ps = [p for p in repo.parts(self.store, c.id) if p.started_at is not None]
            self._place(c, ps)
            for p in ps:
                if p.status is not PS.FINALIZED:
                    repo.move(self.store, p, PS.FINALIZED, finalized_at=now)
            repo.set_status(self.store, c, CS.FINALIZED, finalized_at=now)
            self.seasons.award(c, ps)
            if c.mode == "duel":
                self.duels.rate(c, ps)
            n = sum(1 for p in ps if p.eligible)
            for p in ps:
                text = (
                    f"You finished {ordinal(p.place)} of {n} with a score of {p.score:.1f}."
                    if p.place and p.score is not None
                    else str((p.result or {}).get("not_placed") or "You were not placed.")
                )
                if c.mode != "duel":
                    self._note(c, p, "final", "results", f"{c.d.name}: final result", text)
            self.event(c, "finalized")
        self.boards.changed()
        for p in ps:
            self.rewarded(p.user_id)

    # ==================================================================================== solo
    def _advance_solo(self, c: Comp, now: int) -> None:
        """An assessment: everybody runs it alone, whenever they like until the season ends."""
        for p in repo.parts(self.store, c.id, unfinished=True):
            if p.status is PS.READY:
                self._prepare(c, 0, p.id)
                rt = self._built(c, 0, p.id)
                if rt is not None:
                    self._open_round(c, 0, rt, p)
            elif p.status in (PS.COMPLETED, PS.WITHDRAWN, PS.ELIMINATED) and p.started_at:
                self._settle_part(c, p)
                if not p.report and not self.integrity.checked(p):
                    self.integrity.check(c, [p])
                if now < (p.ended_at or now) + min(REVIEW_MS, 5_000):
                    continue
                if self.integrity.holding(c.id, p.id):
                    repo.move(self.store, p, PS.UNDER_REVIEW)
                else:
                    self._finalize_solo(c, p)
            elif p.status is PS.UNDER_REVIEW and not self.integrity.holding(c.id, p.id):
                self._finalize_solo(c, p)
        if c.data.get("closing") or now >= c.closes_at:
            self.close_solo(c)

    def _finalize_solo(self, c: Comp, p: Part) -> None:
        with self.store.tx():
            repo.move(self.store, p, PS.FINALIZED, finalized_at=self.wall())
            self.seasons.award(c, [p])
            text = (
                f"Score {p.score:.1f}. Your best attempt of the season counts."
                if p.eligible and p.score is not None
                else str((p.result or {}).get("not_placed") or "This attempt doesn't count.")
            )
            self._note(c, p, "final", "results", f"{c.d.name}: final result", text)
            repo.add_event(
                self.store, c.id, "participant_finalized", {"participant": p.id}, self.wall()
            )
        self.push_user(p.user_id, "refresh", {"competition_id": c.id})
        self.boards.changed()
        self.rewarded(p.user_id)

    def close_solo(self, c: Comp) -> None:
        """The season is over: no new attempts; running ones still finish."""
        if c.status is not CS.REGISTRATION_OPEN:
            return
        if not c.data.get("closing"):
            repo.update(self.store, c, data=c.data | {"closing": True})
        if not repo.parts(self.store, c.id, unfinished=True):
            now = self.wall()
            with self.store.tx():
                repo.set_status(self.store, c, CS.ENDED, ended_at=now)
                repo.set_status(self.store, c, CS.FINALIZED, finalized_at=now)
                self.event(c, "finalized")
            self.boards.changed()

    # ============================================================================= registration
    def _get(self, cid: str) -> Comp:
        c = repo.comp(self.store, cid)
        if c is None:
            raise not_found("competition")
        return c

    def visible(self, user: str, cid: str) -> Comp:
        """A private competition exists only for its owner and its participants."""
        c = self._get(cid)
        if c.owner_id not in (None, user) and not any(
            p.user_id == user for p in repo.parts(self.store, cid)
        ):
            raise not_found("competition")
        if c.mode == "duel" and not any(p.user_id == user for p in repo.parts(self.store, cid)):
            raise not_found("competition")
        return c

    def busy(self, user: str, start: int, end: int, skip: str = "") -> Comp | None:
        """A live competition of this user that would overlap, or a run in progress."""
        for p in repo.parts_of(self.store, user):
            if p.competition_id == skip or p.status not in WAITING | {PS.ACTIVE}:
                continue
            c = self._get(p.competition_id)
            if c.mode == "solo":
                return c
            if c.status in UPCOMING | RUNNING and c.starts_at < end and start < c.ends_at:
                return c
        return None

    def eligibility(self, user: str, d: CompetitionDef) -> list[dict[str, Any]]:
        """Every requirement with what the user has, so a refusal is never a riddle."""
        e, out = d.eligibility, []
        if e.min_finished:
            have = self.store.row(
                "SELECT COUNT(*) AS n FROM competition_participants WHERE user_id = ? AND "
                "status = 'finalized' AND outcome = 'completed'",
                (user,),
            )
            n = int(have["n"]) if have else 0
            out.append({"text": f"{e.min_finished} finished competitions", "have": n,
                        "need": e.min_finished, "ok": n >= e.min_finished})  # fmt: skip
        if e.min_season_results:
            sid = self.seasons.current()["id"]
            n = len(self.seasons.results(sid, user).get(user, []))
            out.append({"text": f"{e.min_season_results} counted results this season", "have": n,
                        "need": e.min_season_results, "ok": n >= e.min_season_results})  # fmt: skip
        if e.min_rating is not None:
            r = self.duels.rating_row(user)
            n = round(r["rating"]) if r else 0
            out.append({"text": f"Head-to-head rating of {e.min_rating} or more", "have": n,
                        "need": e.min_rating, "ok": n >= e.min_rating})  # fmt: skip
        return out

    def _confirm(self, c: Comp, fingerprint: str, accept: bool) -> None:
        if fingerprint != c.fingerprint:
            raise conflict("rules_changed", "These aren't the rules of this competition. Read them "
                           "again before you confirm")  # fmt: skip
        if not accept:
            raise invalid("confirmation_required", "Confirm that you have read the rules")

    def register(
        self, user: str, cid: str, fingerprint: str, accept: bool, invited: bool = False
    ) -> dict[str, Any]:
        """Take a place in a live competition. The checks and the insert are one transaction under
        one lock, so two people can't take the last place and nobody can be in twice."""
        with self.broker.lock, self.store.tx():
            c = self._get(cid)
            now = self.wall()
            ps = repo.parts(self.store, cid)
            mine = next((p for p in ps if p.user_id == user), None)
            if mine is not None and mine.status in WAITING:
                return self.views.detail(user, c)  # a repeated request changes nothing
            if c.mode == "solo":
                raise invalid("start_instead", "An assessment is started, not registered for")
            guest = c.owner_id not in (None, user) and mine is None
            if c.mode == "duel" or (guest and not invited):
                raise not_found("competition")
            if mine is not None and mine.reason.get("code") == "removed":
                raise conflict("removed", "The owner removed you from this competition")
            if c.status is not CS.REGISTRATION_OPEN or now >= c.closes_at:
                raise conflict("registration_closed", "Registration isn't open")
            self._confirm(c, fingerprint, accept)
            missing = [x for x in self.eligibility(user, c.d) if not x["ok"]]
            if missing:
                raise conflict("not_eligible", "You still need: " + "; ".join(
                    f"{x['text']} (you have {x['have']})" for x in missing))  # fmt: skip
            taken = [p for p in ps if p.status in WAITING]
            if len(taken) >= c.d.capacity.max:
                raise conflict("full", "All places are taken")
            other = self.busy(user, c.starts_at, c.ends_at, cid)
            if other is not None:
                raise conflict("overlap", f"You are in {other.d.name} at that time")
            checked = now if now >= c.checkin_at else None  # registering this late is checking in
            if mine is not None:  # back again after withdrawing before the start
                self.store.execute(
                    "UPDATE competition_participants SET status = ?, outcome = NULL, reason = "
                    "'{}', ended_at = NULL, registered_at = ?, checked_in_at = ? WHERE id = ?",
                    ("checked_in" if checked else "registered", now, checked, mine.id),
                )
            else:
                repo.insert_part(self.store, self._new_part(c, user, 1, now, checked))
            self.event(c, "registered", {"count": len(taken) + 1})
            return self.views.detail(user, c)

    @staticmethod
    def _new_part(
        c: Comp, user: str, attempt: int, now: int, checked: int | None, status: PS | None = None
    ) -> Part:
        st = status or (PS.CHECKED_IN if checked else PS.REGISTERED)
        return Part(
            f"cpt_{secrets.token_hex(8)}", c.id, user, attempt, st, None, {}, now, checked, None,
            None, None, None, None, None, None, None,
        )  # fmt: skip

    def check_in(self, user: str, cid: str) -> dict[str, Any]:
        with self.broker.lock, self.store.tx():
            c = self._get(cid)
            p = self._mine(c, user)
            now = self.wall()
            if p.status is PS.REGISTERED:
                if now < c.checkin_at:
                    raise conflict("too_early", "Check-in isn't open yet")
                if c.status is not CS.REGISTRATION_OPEN or now >= c.closes_at:
                    raise conflict("checkin_closed", "Check-in is over")
                repo.move(self.store, p, PS.CHECKED_IN, checked_in_at=now)
                self.event(c, "checked_in")
            elif p.status not in WAITING:
                raise conflict("not_registered", "You aren't registered for this competition")
            return self.views.detail(user, c)

    def _mine(self, c: Comp, user: str) -> Part:
        mine = [p for p in repo.parts(self.store, c.id) if p.user_id == user]
        if not mine:
            raise not_found("registration")
        return mine[-1]

    def withdraw(self, user: str, cid: str, confirm: bool) -> dict[str, Any]:
        with self.broker.lock:
            c = self._get(cid)
            p = self._mine(c, user)
            why = {"code": "withdrawn", "message": "You withdrew."}
            if p.status in WAITING and p.started_at is None:
                if c.mode == "duel" and p.status is PS.READY:
                    raise conflict("starting", "The match is about to start")
                with self.store.tx():
                    self._leave(p, why)
                    self.event(c, "unregistered")
                return self.views.detail(user, c)
            if p.status is not PS.ACTIVE:
                raise conflict("not_active", "There is nothing to withdraw from")
            if not confirm:
                raise invalid("confirmation_required", "Withdrawing closes your positions and ends "
                              "your participation for good")  # fmt: skip
            room = next(
                (r for r in self.rooms.values() if r.comp_id == c.id and p.id in r.guards), None
            )
            if room is None:  # between two rounds, or while the server recovers
                if any(r.status == "active" for r in repo.rooms(self.store, c.id)):
                    raise conflict("recovering", "The market is being restored; try again shortly")
                with self.store.tx():
                    repo.move(self.store, p, PS.WITHDRAWN, outcome="withdrawn", reason=why,
                              ended_at=self.wall())  # fmt: skip
                return self.views.detail(user, c)
            self.step(room)  # everything up to this moment counts
            g = room.guards[p.id]
            if not g.finished():
                self._stop(g, "withdrawn", why)
            if room.mode == "duel" and not room.ended:
                self._end_duel(room)
            elif all(x.finished() for x in room.guards.values()):
                self._end_room(room)
            return self.views.detail(user, self._get(cid))

    def start_solo(self, user: str, cid: str, fingerprint: str, accept: bool) -> dict[str, Any]:
        with self.broker.lock, self.store.tx():
            c = self._get(cid)
            if c.mode != "solo":
                raise invalid("register_instead", "Register for this competition instead")
            ps = [p for p in repo.parts(self.store, cid) if p.user_id == user]
            if any(p.status in (PS.READY, PS.ACTIVE) for p in ps):
                return self.views.detail(user, c)
            now = self.wall()
            closing = now + c.d.duration_ms >= c.closes_at
            if c.status is not CS.REGISTRATION_OPEN or c.data.get("closing") or closing:
                raise conflict("season_over", "No new attempts can be started this season")
            self._confirm(c, fingerprint, accept)
            used = [p for p in ps if p.outcome != "void"]
            if len(used) >= c.d.attempts:
                raise conflict("no_attempts", f"You have used all {c.d.attempts} attempts of this "
                               "season")  # fmt: skip
            other = self.busy(user, now, now + c.d.duration_ms + 120_000)
            if other is not None:
                raise conflict("overlap", f"You are in {other.d.name} at that time")
            solo = [r for r in self.rooms.values() if r.mode == "solo"]
            if len(solo) >= MAX_SOLO:
                raise conflict("server_busy", "Many assessments are running. Try again in a few "
                               "minutes")  # fmt: skip
            p = self._new_part(c, user, len(ps) + 1, now, now, PS.READY)
            repo.insert_part(self.store, p)
        self._prepare(c, 0, p.id)
        if self.executor is None:
            self.advance(c)
        return self.views.detail(user, c)

    # ================================================================================ standings
    def standings(self, c: Comp) -> list[dict[str, Any]]:
        """Everybody who takes part, placed ones first. While it runs, places are provisional and
        come from the current equity; afterwards from the stored results."""
        ps = repo.parts(self.store, c.id)
        live: dict[str, tuple[LiveRoom, CompetitionGuard]] = {}
        for room in self.rooms.values():
            if room.comp_id == c.id:
                live |= {pid: (room, g) for pid, g in room.guards.items()}
        names = self.people.publics([p.user_id for p in ps])
        rows = []
        for p in ps:
            if p.started_at is None and c.status not in UPCOMING:
                continue
            if p.status is PS.WITHDRAWN and p.started_at is None:
                continue
            row: dict[str, Any] = {
                "participant_id": p.id, "user": p.user_id, **names[p.user_id],
                "status": p.status.value, "outcome": p.outcome, "place": None, "score": None,
                "return_pct": None, "drawdown_pct": None, "compliance": None, "components": [],
                "eligible": None, "note": None,
            }  # fmt: skip
            r = p.result
            if r is None and p.started_at is not None:
                r = self._running_result(c, p, live.get(p.id))
            if r is not None:
                row |= {
                    "score": r["score"],
                    "return_pct": r["return_pct"],
                    "drawdown_pct": r["drawdown_pct"],
                    "compliance": r["compliance"],
                    "components": [
                        {k: x[k] for k in ("id", "title", "weight", "score")}
                        for x in r["components"]
                    ],
                    "eligible": p.eligible if p.eligible is not None else r["ok"],
                    "note": r.get("not_placed"),
                }
            if p.outcome == "disqualified":
                row |= {"eligible": False, "note": "Disqualified after a review.", "score": None}
            rows.append(row)
        placed = ranking.places([r for r in rows if r["eligible"]], ranking.key)
        for n, row in placed:
            row["place"] = n
        rest = sorted(
            (r for r in rows if not r["eligible"]),
            key=lambda r: (r["status"] in ("eliminated", "withdrawn"), ranking.key(r), r["name"]),
        )
        return [r for _, r in placed] + rest

    def _running_result(
        self, c: Comp, p: Part, live: tuple[LiveRoom, CompetitionGuard] | None
    ) -> dict[str, Any]:
        rounds: list[dict[str, Any] | None] = [None] * len(c.d.rounds)
        if len(rounds) > 1 or live is None:
            for e in repo.entries(self.store, participant=p.id):
                if e.result is not None:
                    rounds[e.round] = e.result
        if live is not None:
            g = live[1]
            i = g.inputs()
            rounds[g.index] = scoring.score(c.d.scoring, i) | {
                "eliminated": g.state.outcome == "eliminated",
                "missing": scoring.participation(c.d, i),
            }
        out = scoring.combine(c.d, rounds)
        valid = [r for r in rounds if r and not r["eliminated"] and not r["missing"]]
        out["ok"] = bool(valid) and out["score"] is not None and p.outcome in (None, "completed")
        if not out["ok"] and p.outcome is None:
            now = next((r for r in reversed(rounds) if r), None)
            if now and now["missing"]:
                out["not_placed"] = "Not placed yet: " + ", ".join(now["missing"])
        return out

    def publish_standings(self, room: LiveRoom) -> None:
        c = self._get(room.comp_id)
        rows = self.standings(c)
        now = self.wall()
        cur = {r["participant_id"]: r["place"] for r in rows if r["place"]}
        old = next((x for t, x in reversed(room.seen) if now - t >= MOVE_MS), {})
        room.seen = [*(x for x in room.seen if now - x[0] <= 2 * MOVE_MS), (now, cur)]
        n = len(cur)
        for r in rows:
            was, is_ = old.get(r["participant_id"]), r["place"]
            r["move"] = was - is_ if was and is_ else None
            g = room.guards.get(r["participant_id"])
            if g is not None:
                g.standing = {"place": is_, "of": n, "move": r["move"], "at": now}
        room.table = rows
        body = {
            "provisional": True,
            "at": now,
            "total": len(rows),
            "placed": n,
            "rows": [self.views.standing_row(r) for r in rows[:50]],
        }
        self.push(c, "standings", body, latest=True)

    def table(self, c: Comp) -> tuple[list[dict[str, Any]], int]:
        """Standings with the time they are from. In a match, the opponent's numbers are as old as
        the last publication, for both players alike."""
        room = next((r for r in self.rooms.values() if r.comp_id == c.id), None)
        if room is not None and room.mode != "solo":
            if not room.table:
                self.publish_standings(room)
                room.published = self.wall()
            return room.table, room.published
        return self.standings(c), self.wall()

    # ================================================================================= recovery
    def _attach_archived(self) -> None:
        """At start-up every account needs a market to be readable. Interrupted rooms get their
        real one back in :meth:`recover`."""
        for r in repo.rooms(self.store):
            c = self._get(r.competition_id)
            m = markets.archived(c.d, r.round, r.id, r.instance, r.sim)
            self.broker.attach_market(m)  # type: ignore[arg-type]

    def recover(self) -> None:
        """After a restart: continue every interrupted room at its saved moment, or cancel a live
        one that was away for longer than its published limit."""
        now = self.wall()
        for c in repo.comps(self.store, [CS.ACTIVE, CS.PAUSED, CS.STARTING, CS.REGISTRATION_OPEN]):
            broken = repo.rooms(self.store, c.id, "active")
            if c.mode != "solo" and c.status is not CS.REGISTRATION_OPEN:
                away = now - int(c.data.get("beat") or c.starts_at)
                if away > MAX_OUTAGE_MS[c.mode]:
                    self.cancel(c, "outage", "The server was interrupted for longer than the rules "
                                "allow.")  # fmt: skip
                    continue
                shift = {"ends_at": c.ends_at + away}
                if c.data.get("next_at"):
                    shift["data"] = c.data | {"next_at": c.data["next_at"] + away}  # type: ignore[assignment]
                repo.update(self.store, c, **shift)
            for row in broken:
                if row.id in self.rooms:
                    continue
                if c.mode != "solo" and c.status is CS.ACTIVE:
                    with self.store.tx():
                        repo.set_status(self.store, c, CS.PAUSED)
                        self.event(c, "paused", {"reason": "outage"})
                key = f"{c.id}:{row.round}:restore:{row.id}"
                self._submit(key, c.d, row.round, row.id, False, row.sim)
        self._restore()

    def _restore(self) -> None:
        for key in [k for k in self.jobs if ":restore:" in k]:
            job = self.jobs[key]
            if not job.done():
                continue
            del self.jobs[key]
            row = repo.room(self.store, key.rsplit(":", 1)[1])
            assert row is not None
            c = self._get(row.competition_id)
            try:
                rt = job.result()
                if rt.instance != row.instance:
                    raise ValueError("the price series can't be rebuilt (the secret changed)")
            except Exception:
                log.exception("competition %s could not be restored", c.id)
                self._lost(c, row)
                continue
            self._resume(c, row, rt)

    def _lost(self, c: Comp, row: Room) -> None:
        message = "The server could not rebuild the market."
        if c.mode != "solo":
            self.cancel(c, "market_lost", message)
            return
        assert row.participant_id is not None
        p = repo.part(self.store, row.participant_id)
        assert p is not None
        why = {"code": "market_lost", "message": message + " The attempt isn't counted."}
        with self.store.tx():
            self._settle_offline(c, row, "void", why)
            p = repo.part(self.store, p.id)
            assert p is not None
            repo.move(self.store, p, PS.FINALIZED, outcome="void", reason=why, eligible=False,
                      ended_at=self.wall(), finalized_at=self.wall())  # fmt: skip

    def _settle_offline(self, c: Comp, row: Room, outcome: str, why: dict[str, Any]) -> None:
        """Close the accounts of a room whose market is gone, at the last saved prices."""
        engine = c.d.engine()
        for e in repo.entries(self.store, room_id=row.id):
            if e.status != "active":
                continue
            st = self.broker.accounts[e.account_id]
            for pos in st.positions.values():
                m = self.store.mark(row.instance, pos.symbol)
                if m is not None:
                    seq, t, bid, ask = m
                    q = Quote(row.id, pos.symbol, seq, t, bid, ask, (bid + ask) // 2, 0)
                    self.broker.quotes.update(q)
            g = CompetitionGuard(
                self.broker, c.d, engine, e.round, c.id, e.participant_id, e.id, e.state,
                e.evidence, lambda *_: [], self._on_finish,
            )  # fmt: skip
            self.broker.account_guards[e.account_id] = g
            try:
                with self.broker._atomic(st):
                    g.stop(st, outcome, why)
            finally:
                self.broker.account_guards.pop(e.account_id, None)
        self.broker.flush_events()
        repo.set_room(self.store, row.id, status="canceled", ended_at=self.wall())

    def _resume(self, c: Comp, row: Room, rt: MarketRuntime) -> None:
        b = self.broker
        with b.lock:
            self.registry.add(rt)
            b.attach_market(RuntimeMarket(rt))
            b.quotes.reset(rt.market_id)
            self._seed_quotes(rt)
            room = LiveRoom(row, c.id, c.mode, rt, beat=self.wall())
            engine = c.d.engine()
            for e in repo.entries(self.store, room_id=row.id):
                self._guard(c, engine, room, e)
            self._run(room)
            self.stats["recovered"] += 1
            if all(g.finished() for g in room.guards.values()):
                self._end_room(room)
                return
            if c.mode != "solo" and c.status is CS.PAUSED:
                with self.store.tx():
                    repo.set_status(self.store, c, CS.ACTIVE)
                    self.event(c, "resumed")
            rt.resume()

    async def shutdown(self) -> None:
        now = self.wall()
        for room in self.rooms.values():
            room.rt.pause()
            c = repo.comp(self.store, room.comp_id)
            if c is not None:
                repo.update(self.store, c, data=c.data | {"beat": now})
        if self.executor is not None:
            self.executor.shutdown(wait=False, cancel_futures=True)

    # ================================================================================= journal
    def links(self, user: str) -> dict[str, dict[str, Any]]:
        from soba.competitions import links

        return links.links(self.store, user)


def code_hash(code: str) -> str:
    return hashlib.sha256(b"soba/competition/" + code.encode()).hexdigest()


__all__ = ["CompetitionUpdate", "Competitions", "code_hash", "competition_topic", "user_topic"]
