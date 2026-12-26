"""Challenge attempts: starting, running, pausing, finishing, recovering and reviewing them.

The service owns the life cycle; the rules are enforced by the guard inside the broker
(``guard.py``). All money stays in the broker's own tables.

Running a phase
---------------
A phase that is active has a :class:`Running` entry: its private market runtime, its guard and
(when the server's event loop is running) a small task that advances the market and hands every
new tick to the broker. The task belongs to the server, not to a browser: closing the page, a
lost connection or a collapsed sidebar changes nothing, unless the challenge's own policy says it
pauses by itself when nothing is open.

If a batch of ticks can't be processed, nothing of it is saved, the same ticks are offered again,
and meanwhile the account accepts no new risk.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from soba.academy import drills
from soba.broker import money
from soba.broker.errors import BrokerError, conflict, invalid, not_found
from soba.broker.models import AccountType, ExitReason
from soba.broker.quotes import Quote
from soba.broker.service import LEVERAGE_CHOICES, AccountState, Broker, account_topic
from soba.challenges import catalog, custom, objectives, repo, report, rules
from soba.challenges import schema as s
from soba.challenges.guard import PhaseGuard
from soba.challenges.lifecycle import OPEN, RUNNING, InvalidLifecycle, Status
from soba.challenges.markets import (
    ArchivedMarket,
    RuntimeMarket,
    build,
    instrument_specs,
    start_time,
)
from soba.challenges.repo import AttemptRow, PhaseRow
from soba.challenges.state import Evidence, PhaseState
from soba.market.candles import Candle, Timeframe
from soba.market.clock import wall_ms
from soba.market.engine import Tick
from soba.market.registry import MarketRegistry
from soba.market.runtime import MarketRuntime, Publisher

log = logging.getLogger(__name__)

MAX_OPEN = 3  # attempts a user may have open at once (each runs its own market)
MAX_TEMPLATES = 50
MAX_KEPT = 12  # finished markets kept in memory so an open chart doesn't go blank
IDLE_MS = 180_000  # real time without a connection before a flat attempt pauses itself
STEP_S = 0.05
CHART_TFS = (Timeframe.M1, Timeframe.M5, Timeframe.M15, Timeframe.H1)
NOT_BEGUN = "This phase hasn't begun. Press Begin when you are ready."
SUSPENDED = "The challenge is paused. Resume it to trade."
INTERRUPTED = "Rule monitoring is interrupted, so new risk isn't accepted right now."
RECOVERING = "The challenge's market is being restored after a restart. Try again shortly."
DEFAULT_PREFS = {
    "approaching": True,
    "thresholds": True,
    "objectives": True,
    "sessions": True,
    "toasts": True,
}


@dataclass(slots=True)
class Running:
    attempt_id: str
    user_id: str
    account_id: str
    phase_id: str
    rt: MarketRuntime
    guard: PhaseGuard
    buffer: dict[str, list[Tick]] = field(default_factory=dict)
    task: asyncio.Task[None] | None = None
    last_seen: int = 0  # real time a client was last connected (or acted)
    checked: int = 0
    ended: bool = False


class Challenges:
    def __init__(
        self,
        broker: Broker,
        registry: MarketRegistry,
        hub: Publisher,
        secret: bytes,
        wall: Callable[[], int] = wall_ms,
        official: dict[str, s.Definition] | None = None,
    ) -> None:
        self.broker = broker
        self.store = broker.store
        self.registry = registry
        self.hub = hub
        self.secret = secret
        self.wall = wall
        self.official = catalog.load() if official is None else official
        self.running: dict[str, Running] = {}  # by attempt id
        self.kept: list[str] = []  # market ids of finished phases still in the registry
        self.recovering: set[str] = set()
        self.tick_listeners: list[Callable[[str, str, list[Tick]], None]] = []
        self.on_ended: list[Callable[[AttemptRow, dict[str, Any]], None]] = []
        self.stats = {"started": 0, "recovered": 0, "ended": 0, "retries": 0}
        self._autorun = False
        self._attach_archived()

    # =================================================================== catalog
    def definition(self, user: str, ref: str) -> s.Definition:
        d = self.official.get(ref)
        if d is not None and d.status == "published":
            return d
        return self._template(user, ref)[1]

    def catalog(self, user: str) -> dict[str, Any]:
        history: dict[str, list[AttemptRow]] = {}
        for a in repo.attempts(self.store, user):
            history.setdefault(a.challenge_id, []).append(a)
        rows = []
        for d in self.official.values():
            if d.status != "published":
                continue
            mine = history.get(d.id, [])
            rows.append(catalog.card(d) | {"history": self._history_summary(mine)})
        return {
            "challenges": rows,
            "categories": s.CATEGORIES,
            "environments": s.ENVIRONMENTS,
            "difficulties": list(s.DIFFICULTIES),
        }

    @staticmethod
    def _history_summary(rows: list[AttemptRow]) -> dict[str, Any]:
        done = [a.outcome for a in rows if a.outcome]
        state = "not_started"
        if any(a.status in OPEN for a in rows):
            state = "in_progress"
        elif "passed" in done:
            state = "passed"
        elif rows:
            state = "attempted"
        return {"attempts": len(rows), "passed": done.count("passed"), "state": state}

    def detail(self, user: str, ref: str) -> dict[str, Any]:
        d = self.definition(user, ref)
        mine = [a for a in repo.attempts(self.store, user) if a.challenge_id == d.id]
        return catalog.detail(d) | {
            "history": self._history_summary(mine),
            "attempts": [self.row(a) for a in mine[:20]],
        }

    # ================================================================== starting
    def prepare(self, d: s.Definition, index: int) -> MarketRuntime:
        """Build a phase's market. Slow (seconds) and touches no shared state."""
        return build(
            d,
            index,
            f"chl-{secrets.token_hex(12)}",
            self.secret,
            self.hub,
            self.wall,
            d.clock.default_speed,
        )

    def check_start(
        self, user: str, ref: str, version: int, accept: bool, accept_plan: bool, key: str
    ) -> tuple[AttemptRow | None, s.Definition]:
        """Everything that can be refused before the slow part. Returns an earlier attempt when
        this start request was already carried out."""
        prior = repo.attempt_by_key(self.store, user, key)
        if prior is not None:
            if prior.challenge_id != ref:
                raise conflict("idempotency_mismatch", "This request key was already used")
            return prior, prior.definition
        d = self.definition(user, ref)
        if d.version != version:
            raise conflict(
                "version_changed",
                f"This challenge is now version {d.version}. Read its rules again before starting",
            )
        if not accept:
            raise invalid("confirmation_required", "Confirm that you have read the rules")
        if d.plan is not None and not accept_plan:
            raise invalid("plan_required", "Confirm that you have read the trading plan")
        mine = [a for a in repo.attempts(self.store, user) if a.status in OPEN]
        if any(a.challenge_id == d.id for a in mine):
            raise conflict("already_open", "You already have an open attempt of this challenge")
        if len(mine) >= MAX_OPEN:
            raise conflict(
                "too_many_open",
                f"You can have {MAX_OPEN} open challenges at a time. Finish or withdraw one first",
            )
        return None, d

    def start(
        self,
        user: str,
        ref: str,
        version: int,
        accept: bool,
        key: str,
        accept_plan: bool = True,
        runtime: MarketRuntime | None = None,
    ) -> dict[str, Any]:
        """Create the attempt, its account and its market as one unit: either all of them exist
        afterwards or none does."""
        prior, d = self.check_start(user, ref, version, accept, accept_plan, key)
        if prior is not None:
            return self.view(user, prior.id)
        rt = runtime or self.prepare(d, 0)
        aid = f"att_{secrets.token_hex(8)}"

        def create() -> AttemptRow:
            repo.insert_attempt(self.store, aid, user, key, d, self.wall())
            a = repo.attempt(self.store, aid)
            assert a is not None
            return a

        self._open_phase(create, 0, rt)
        self.stats["started"] += 1
        return self.view(user, aid)

    def _open_phase(self, attempt: Callable[[], AttemptRow], index: int, rt: MarketRuntime) -> None:
        b = self.broker
        mid = rt.market_id
        st: AccountState | None = None
        with b.lock:
            self.registry.add(rt)
            b.attach_market(RuntimeMarket(rt))
            self._seed_quotes(rt)
            try:
                with self.store.tx():
                    a = attempt()
                    d = a.definition
                    acc = d.phase_account(index)
                    name = d.name + (f": phase {index + 1}" if len(d.phases) > 1 else "")
                    sim = rt.sim_now_ms
                    st = b.create_managed_account(
                        a.user_id,
                        mid,
                        name,
                        acc.balance,
                        acc.leverage,
                        AccountType.CHALLENGE,
                        sim,
                    )
                    row = PhaseRow(
                        id=f"cph_{secrets.token_hex(8)}",
                        attempt_id=a.id,
                        idx=index,
                        account_id=st.account.id,
                        market_id=mid,
                        instance=rt.instance,
                        genesis=rt.config.genesis_ms,
                        speed=d.clock.default_speed,
                        paused=True,
                        status="active",
                        state=PhaseState.begin(st.account.initial_balance, sim, start_time(d)),
                        evidence=Evidence(),
                        result={},
                        started_at=self.wall(),
                        ended_at=None,
                    )
                    repo.insert_phase(self.store, row)
                    repo.set_phase(self.store, a, index)
                    repo.set_status(self.store, a, Status.READY, self.wall())
                    run = self._attach(a, row, rt)
                    run.guard._emit(
                        st,
                        "ready",
                        {
                            "attempt": a.id,
                            "name": d.name,
                            "version": d.version,
                            "balance": money.money_text(acc.balance),
                        },
                        sim,
                    )
                    run.guard._sample(st, sim, force=True)
                    run.guard.persist(st)
            except BaseException:
                if st is not None:
                    b.forget_account(st.account.id)
                b.detach_market(mid)
                self.registry.remove(mid)
                for k in [k for k, v in self.running.items() if v.rt is rt]:
                    del self.running[k]
                raise
            b.flush_events()

    def _seed_quotes(self, rt: MarketRuntime) -> None:
        """The market's current prices, so a paused phase can be valued and previewed."""
        for sym in rt.specs:
            t = rt.last_tick(sym)
            if t is not None:
                self.broker.quotes.update(Quote.from_tick(rt.market_id, sym, t, self.wall()))

    def _attach(self, a: AttemptRow, p: PhaseRow, rt: MarketRuntime) -> Running:
        def candles(symbol: str, tf: Timeframe, limit: int, before: int) -> list[Candle]:
            return rt.closed_candles(symbol, tf, limit, before)

        guard = PhaseGuard(
            self.broker,
            a.definition,
            p.idx,
            a.id,
            p.id,
            p.state,
            p.evidence,
            candles,
            self._on_finish,
        )
        run = Running(a.id, a.user_id, p.account_id, p.id, rt, guard, last_seen=self.wall())

        def collect(_mid: str, symbol: str, ticks: list[Tick]) -> None:
            run.buffer.setdefault(symbol, []).extend(ticks)

        rt.add_tick_listener(collect)
        guard.blocked = {Status.READY: NOT_BEGUN, Status.SUSPENDED: SUSPENDED}.get(a.status, "")
        self.broker.guards[rt.market_id] = guard
        self.running[a.id] = run
        if self._autorun:
            self._spawn(run)
        return run

    # ================================================================== the loop
    async def run_forever(self) -> None:
        """Server start: rebuild interrupted markets in the background, then keep house."""
        self._autorun = True
        for run in list(self.running.values()):
            self._spawn(run)
        for aid in list(self.recovering):
            try:
                a, p, rt = await asyncio.to_thread(self._rebuild, aid)
                self._resume_recovered(a, p, rt)
            except Exception:
                log.exception("challenge %s could not be restored", aid)
        while True:
            await asyncio.sleep(30)
            try:
                self.housekeeping()
            except Exception:
                log.exception("challenge housekeeping failed")

    def _spawn(self, run: Running) -> None:
        if run.task is None or run.task.done():
            run.task = asyncio.create_task(self._drive(run), name=f"challenge:{run.attempt_id}")

    async def _drive(self, run: Running) -> None:
        while not run.ended:
            try:
                self.step(run)
            except Exception:  # keep trying: the same ticks are offered again
                log.exception("challenge %s: processing failed", run.attempt_id)
            await asyncio.sleep(STEP_S)

    async def shutdown(self) -> None:
        self._autorun = False
        tasks = [r.task for r in self.running.values() if r.task is not None]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def step(self, run: Running, target: int | None = None) -> None:
        """Advance one phase to the clock's time (or ``target``) and process every new tick."""
        if run.ended:
            return
        rt, guard = run.rt, run.guard
        if not run.buffer:
            rt.advance(target)
        if run.buffer:
            batch = run.buffer
            try:
                self.broker.on_tick_batch(rt.market_id, batch)
            except Exception:
                self.stats["retries"] += 1
                guard.blocked = INTERRUPTED
                rt.pause()  # no price may pass that the rules haven't seen
                raise
            run.buffer = {}
            if guard.blocked == INTERRUPTED:
                guard.blocked = ""
                rt.resume()
            for sym, ticks in batch.items():
                for fn in self.tick_listeners:
                    fn(rt.market_id, sym, ticks)
        if guard.finished():
            self._ended(run)
            return
        if guard.state.restricted == "review" and not rt.clock.paused:
            rt.pause()
            repo.set_clock(self.store, run.phase_id, int(rt.clock.speed), True)
        now = self.wall()
        if now - run.checked >= 5_000:
            run.checked = now
            self._presence(run, now)

    def _presence(self, run: Running, now: int) -> None:
        count = getattr(self.hub, "subscriber_count", None)
        if count is None or count(account_topic(run.account_id)) > 0:
            run.last_seen = now
            return
        a = self._row(run.attempt_id)
        if a.status is not Status.ACTIVE or a.definition.clock.offline != "pause_when_flat":
            return
        st = self.broker.accounts[run.account_id]
        if now - run.last_seen >= IDLE_MS and not st.positions and not st.orders:
            self._suspend(a, run, "nobody was connected and nothing was open")

    def housekeeping(self) -> None:
        """Real-time limits, for challenges that have one."""
        now = self.wall()
        for a in repo.attempts(self.store, None, sorted(OPEN)):
            days = a.definition.clock.max_real_days
            begun = a.started_at or a.created_at
            if (
                days is not None
                and now >= begun + days * 86_400_000
                and a.id not in self.recovering
            ):
                why = {
                    "code": "real_time_limit",
                    "message": f"The attempt was open for {days} real days, its limit. This is "
                    "not a rule breach.",
                }
                self._stop(a, "expired", why)

    # =================================================================== finishing
    def _on_finish(
        self, g: PhaseGuard, st: AccountState, outcome: str, why: dict[str, Any]
    ) -> None:
        """Called by the guard inside the transaction that ended the phase, so the account, the
        breach record, the phase and the attempt can never disagree."""
        a = self._row(g.attempt_id)
        d = a.definition
        now = self.wall()
        result = report.phase_result(d, g.index, g.state, g.evidence, outcome, why)
        repo.end_phase(self.store, g.phase_id, outcome, result, now)
        done = [p.status for p in repo.phases(self.store, a.id)]
        passed = done.count("passed")
        remaining = len(d.phases) - len(done)
        tolerant = d.phases_required is not None and d.phases_required < len(d.phases)
        soft = outcome == "passed" or (
            tolerant
            and (
                (outcome == "failed" and why.get("consequence") == "fail_phase")
                or (outcome == "expired" and why.get("code") == "time_limit")
            )
        )
        if soft and passed + remaining >= d.needed_phases:
            if remaining == 0:
                self._end(a, Status.PASSED, why | self._passed_text(d, passed))
                return
            repo.set_status(self.store, a, Status.PHASE_COMPLETED, now)
            repo.set_status(self.store, a, Status.AWAITING_NEXT, now)
            return
        if outcome == "passed":  # enough phases can't be reached any more
            outcome = "failed"
            why = {
                "code": "phases_missing",
                "message": f"{passed} phases were completed; {d.needed_phases} are needed.",
            }
        self._end(a, Status(outcome), why)

    @staticmethod
    def _passed_text(d: s.Definition, passed: int) -> dict[str, str]:
        if len(d.phases) == 1:
            return {}
        return {"message": f"{passed} of {len(d.phases)} phases were completed within the rules."}

    def _end(self, a: AttemptRow, status: Status, why: dict[str, Any]) -> None:
        repo.end_attempt(self.store, a, status, why, self.wall())

    def _ended(self, run: Running) -> None:
        """After the transaction: stop the market, keep its candles, write the report once."""
        run.ended = True
        rt = run.rt
        rt.pause()
        self.running.pop(run.attempt_id, None)
        self._archive_charts(run)
        a = self._row(run.attempt_id)
        with self.broker.lock:
            self.broker.detach_market(rt.market_id)
            self.broker.attach_market(
                ArchivedMarket(
                    rt.market_id, rt.instance, rt.config.instruments, run.guard.state.sim
                )
            )
        self.kept.append(rt.market_id)
        while len(self.kept) > MAX_KEPT:
            self.registry.remove(self.kept.pop(0))
        self.stats["ended"] += 1
        if a.outcome is not None:
            self._finalize(a)

    def _archive_charts(self, run: Running) -> None:
        """Candles up to the end of the phase, never later, for the read-only review."""
        end = run.guard.state.sim
        with self.store.tx():
            for sym in run.rt.specs:
                for tf in CHART_TFS:
                    rows = [
                        [c.t, c.o, c.h, c.l, c.c, c.v]
                        for c in run.rt.closed_candles(sym, tf, 10_000, end)
                        if c.t + tf.ms <= end
                    ]
                    repo.save_chart(self.store, run.phase_id, sym, tf.code, rows)

    def _finalize(self, a: AttemptRow) -> dict[str, Any]:
        """The report and what follows from it. Safe to repeat: the report is written once and
        every reward has a unique key."""
        if a.report is None:
            ps = repo.phases(self.store, a.id)
            br = repo.breaches(self.store, a.id)
            rep = report.build(self.broker, a, ps, br, self.wall())
            with self.store.tx():
                repo.save_report(self.store, a.id, rep)
            a = self._row(a.id)
        assert a.report is not None
        for fn in self.on_ended:
            try:
                fn(a, a.report)
            except Exception:
                log.exception("after-challenge hook failed for %s", a.id)
        return a.report

    # =================================================================== recovery
    def _attach_archived(self) -> None:
        """At start-up every phase's account needs a market to be readable. Finished phases get
        an archived one for good; an interrupted one until its real market is rebuilt."""
        for r in repo.all_phase_markets(self.store):
            d = repo._definition(r["definition"], r["fingerprint"])
            i = r["idx"]
            sim = int(json.loads(r["state"])["sim"])
            specs = instrument_specs(d.phase_market(i), d.phase_account(i))
            self.broker.attach_market(ArchivedMarket(r["market_id"], r["instance"], specs, sim))
        for a in repo.attempts(self.store, None, sorted(RUNNING)):
            self.recovering.add(a.id)
        # ended but the server stopped before the report was written
        for a in repo.attempts(self.store, None, None):
            if a.outcome is not None and a.report is None:
                self._finalize(a)

    def _rebuild(self, aid: str) -> tuple[AttemptRow, PhaseRow, MarketRuntime]:
        a = self._row(aid)
        p = repo.phases(self.store, aid)[a.phase]
        rt = build(
            a.definition,
            p.idx,
            p.market_id,
            self.secret,
            self.hub,
            self.wall,
            p.speed,
            until=p.state.sim,
        )
        return a, p, rt

    def _resume_recovered(self, a: AttemptRow, p: PhaseRow, rt: MarketRuntime) -> None:
        """Continue at the exact simulated moment that was saved. Simulated time didn't pass
        while the server was down, for anyone, so nothing was missed."""
        with self.broker.lock:
            if rt.instance != p.instance:
                # Only possible when the server's secret changed: this price series is gone.
                self.recovering.discard(a.id)
                log.error("challenge %s: its market can't be rebuilt", a.id)
                self._void(a, p)
                return
            self.registry.add(rt)
            self.broker.attach_market(RuntimeMarket(rt))
            self.broker.quotes.reset(rt.market_id)
            self._seed_quotes(rt)
            run = self._attach(a, p, rt)
            self.recovering.discard(a.id)
            self.stats["recovered"] += 1
            if run.guard.finished():  # stopped between the last commit and the clean-up
                self._ended(run)
                return
            if a.status is Status.ACTIVE and not p.paused:
                rt.resume()

    def recover_all(self) -> None:
        """Synchronous recovery (tests, scripts)."""
        for aid in sorted(self.recovering):
            self._resume_recovered(*self._rebuild(aid))

    def _void(self, a: AttemptRow, p: PhaseRow) -> None:
        why = {
            "code": "market_lost",
            "message": "The server could not rebuild this attempt's market, so it was ended. This "
            "is not a rule breach and doesn't count against you.",
        }
        st = self.broker.accounts[p.account_id]
        for pos in st.positions.values():
            # the last price the account was valued at
            m = self.store.mark(p.instance, pos.symbol)
            if m is not None:
                seq, t, bid, ask = m
                q = Quote(p.market_id, pos.symbol, seq, t, bid, ask, (bid + ask) // 2, 0)
                self.broker.quotes.update(q)
        guard = PhaseGuard(
            self.broker,
            a.definition,
            p.idx,
            a.id,
            p.id,
            p.state,
            p.evidence,
            lambda *_: [],
            self._on_finish,
        )
        self.broker.guards[p.market_id] = guard
        with self.broker._atomic(st):
            guard.stop(st, "withdrawn", why)
        self.broker.guards.pop(p.market_id, None)
        self.broker.flush_events()
        self._finalize(self._row(a.id))

    # ================================================================= life cycle
    def _row(self, aid: str) -> AttemptRow:
        a = repo.attempt(self.store, aid)
        if a is None:
            raise not_found("attempt")
        return a

    def _mine(self, user: str, aid: str) -> AttemptRow:
        a = repo.attempt(self.store, aid)
        if a is None or a.user_id != user:  # someone else's looks exactly like a missing one
            raise not_found("attempt")
        return a

    def _live(self, a: AttemptRow) -> Running:
        run = self.running.get(a.id)
        if run is None:
            if a.id in self.recovering:
                raise conflict("recovering", RECOVERING)
            raise conflict("not_running", f"This attempt is {a.status.value.replace('_', ' ')}")
        run.last_seen = self.wall()
        return run

    def _move(self, a: AttemptRow, new: Status) -> None:
        try:
            repo.set_status(self.store, a, new, self.wall())
        except InvalidLifecycle as e:
            raise conflict("invalid_transition", str(e)[0].upper() + str(e)[1:]) from None

    def begin(self, user: str, aid: str) -> dict[str, Any]:
        """Start the clock of a phase that is ready. Repeating it changes nothing."""
        a = self._mine(user, aid)
        if a.status is Status.ACTIVE:
            return self.view(user, aid)
        if a.status is not Status.READY:
            raise conflict(
                "invalid_transition",
                f"An attempt that is {a.status.value.replace('_', ' ')} can't begin",
            )
        run = self._live(a)
        with self.broker.lock:
            st = self.broker.accounts[run.account_id]
            with self.broker._atomic(st):
                self._move(a, Status.ACTIVE)
                repo.set_clock(self.store, run.phase_id, int(run.rt.clock.speed), False)
                run.guard._emit(st, "started", {"session": 1}, run.rt.sim_now_ms)
                self.broker._publish_summary(st)
            run.guard.blocked = ""
            run.rt.resume()
            self.broker.flush_events()
        return self.view(user, aid)

    def suspend(self, user: str, aid: str) -> dict[str, Any]:
        a = self._mine(user, aid)
        if a.status is Status.SUSPENDED:
            return self.view(user, aid)
        run = self._live(a)
        policy = a.definition.clock.suspend
        st = self.broker.accounts[run.account_id]
        if policy == "never":
            raise conflict("suspend_not_allowed", "This challenge can't be paused")
        if policy == "flat_only" and (st.positions or st.orders):
            raise conflict(
                "suspend_needs_flat",
                "This challenge can only be paused with no open positions or working orders",
            )
        self._suspend(a, run, "you paused it")
        return self.view(user, aid)

    def _suspend(self, a: AttemptRow, run: Running, why: str) -> None:
        with self.broker.lock:
            self.step(run)  # everything up to this moment counts
            if run.ended:
                return
            run.rt.pause()
            st = self.broker.accounts[run.account_id]
            with self.broker._atomic(st):
                self._move(a, Status.SUSPENDED)
                repo.set_clock(self.store, run.phase_id, int(run.rt.clock.speed), True)
                run.guard._emit(st, "suspended", {"reason": why}, run.rt.sim_now_ms)
            run.guard.blocked = SUSPENDED
            self.broker._publish_summary(st)
            self.broker.flush_events()

    def resume(self, user: str, aid: str) -> dict[str, Any]:
        a = self._mine(user, aid)
        if a.status is Status.ACTIVE:
            return self.view(user, aid)
        run = self._live(a)
        with self.broker.lock:
            st = self.broker.accounts[run.account_id]
            with self.broker._atomic(st):
                self._move(a, Status.ACTIVE)
                repo.set_clock(self.store, run.phase_id, int(run.rt.clock.speed), False)
                run.guard._emit(st, "resumed", {}, run.rt.sim_now_ms)
            run.guard.blocked = ""
            if run.guard.state.restricted != "review":
                run.rt.resume()
            self.broker._publish_summary(st)
            self.broker.flush_events()
        return self.view(user, aid)

    def set_speed(self, user: str, aid: str, speed: int) -> dict[str, Any]:
        a = self._mine(user, aid)
        run = self._live(a)
        if speed not in a.definition.clock.speeds:
            allowed = ", ".join(f"{x}x" for x in a.definition.clock.speeds)
            raise invalid("speed_not_allowed", f"This challenge allows these speeds: {allowed}")
        with self.broker.lock:
            self.step(run)
            if not run.ended:
                run.rt.set_speed(speed)
                repo.set_clock(self.store, run.phase_id, speed, run.rt.clock.paused)
        return self.view(user, aid)

    def withdraw(self, user: str, aid: str, confirm: bool) -> dict[str, Any]:
        a = self._mine(user, aid)
        if a.outcome == "withdrawn":
            return self.view(user, aid)
        if a.outcome is not None:
            raise conflict("already_ended", f"This attempt already ended: {a.outcome}")
        if not confirm:
            raise invalid(
                "confirmation_required",
                "Withdrawing ends the attempt for good: orders are cancelled and open positions "
                "are closed at the current price",
            )
        self._stop(
            a,
            "withdrawn",
            {"code": "withdrawn", "message": "You withdrew. This is not a rule breach."},
        )
        return self.view(user, aid)

    def _stop(self, a: AttemptRow, outcome: str, why: dict[str, Any]) -> None:
        if a.status is Status.AWAITING_NEXT:
            with self.store.tx():
                self._end(a, Status(outcome), why)
            self._finalize(self._row(a.id))
            return
        run = self._live(a)
        with self.broker.lock:
            if not run.ended:
                self.step(run)
            if run.ended:
                return  # the last prices ended it first: that result stands
            st = self.broker.accounts[run.account_id]
            with self.broker._atomic(st):
                run.guard.stop(st, outcome, why)
            self.broker._publish_summary(self.broker.accounts[run.account_id])
            self.broker.flush_events()
            self._ended(run)

    def check_next(self, user: str, aid: str) -> tuple[AttemptRow, int]:
        a = self._mine(user, aid)
        if a.status in (Status.READY, Status.ACTIVE, Status.SUSPENDED):
            return a, -1  # already prepared by an earlier request
        if a.status is not Status.AWAITING_NEXT:
            raise conflict(
                "invalid_transition",
                f"An attempt that is {a.status.value.replace('_', ' ')} has no next phase to start",
            )
        return a, len(repo.phases(self.store, aid))

    def next_phase(
        self, user: str, aid: str, runtime: MarketRuntime | None = None
    ) -> dict[str, Any]:
        """Open the next phase: a new account and a new market. The finished phase's account,
        trades and ledger stay exactly as they are."""
        a, index = self.check_next(user, aid)
        if index >= 0:
            self._open_phase(lambda: a, index, runtime or self.prepare(a.definition, index))
        return self.view(user, aid)

    def archive(self, user: str, aid: str) -> dict[str, Any]:
        a = self._mine(user, aid)
        if a.status is not Status.ARCHIVED:
            self._move(a, Status.ARCHIVED)
        return self.view(user, aid)

    # ============================================================ reviews and drills
    def _paper(self, user: str, aid: str) -> tuple[AttemptRow, Running, AccountState]:
        a = self._mine(user, aid)
        run = self._live(a)
        if a.status is Status.READY:
            raise conflict("not_begun", NOT_BEGUN)
        return a, run, self.broker.accounts[run.account_id]

    def _commit_paper(self, run: Running, st: AccountState) -> None:
        run.guard._evidence_dirty = True
        run.guard.touched = True
        run.guard.recheck(st)

    def _after_paper(self, run: Running) -> None:
        self.broker._publish_summary(self.broker.accounts[run.account_id])
        self.broker.flush_events()
        if run.guard.finished():
            self._ended(run)

    def review_session(self, user: str, aid: str, session: int, text: str) -> dict[str, Any]:
        """Document a finished simulated session (numbered from 1), traded or not."""
        _a, run, st = self._paper(user, aid)
        with self.broker.lock:
            x = run.guard.state
            n = session - 1
            ended = len(x.sessions)
            if n < 0 or n > ended or (n == ended and x.restricted != "review"):
                raise invalid("session_not_finished", "Only a finished session can be reviewed")
            if len(text.strip()) < 20:
                raise invalid("too_short", "Write at least a sentence (20 characters)")
            with self.broker._atomic(st):
                first = str(n) not in run.guard.evidence.reviews
                run.guard.evidence.reviews[str(n)] = {
                    "text": text.strip()[:2000],
                    "at": self.wall(),
                    "sim": x.sim,
                }
                if first:
                    run.guard._emit(st, "session_reviewed", {"session": session}, x.sim)
                self._commit_paper(run, st)
            self._after_paper(run)
        return self.view(user, aid)

    def reflect(self, user: str, aid: str, answers: list[str]) -> dict[str, Any]:
        _a, run, st = self._paper(user, aid)
        with self.broker.lock:
            if run.guard.state.restricted != "review":
                raise conflict("trading_not_finished", "Finish the trading objectives first")
            with self.broker._atomic(st):
                run.guard.evidence.reflection = [t.strip()[:2000] for t in answers[:5]]
                self._commit_paper(run, st)
            self._after_paper(run)
        return self.view(user, aid)

    def _drill_objective(self, run: Running) -> s.SizingDrills:
        o = next((o for o in run.guard.phase.objectives if isinstance(o, s.SizingDrills)), None)
        if o is None:
            raise conflict("no_drills", "This phase has no position size calculations")
        return o

    def _drill(self, run: Running, n: int) -> Any:
        ident = f"challenge-{run.phase_id}"
        params = {"symbols": run.guard.instruments, "costs": True, "allow_no_trade": True}
        return drills.gen_position_size(self.secret, ident, n, params)

    def drill(self, user: str, aid: str) -> dict[str, Any]:
        """The next position size calculation, without its answer."""
        _, run, _ = self._paper(user, aid)
        o = self._drill_objective(run)
        rows = run.guard.evidence.drills
        n = len(rows)
        return {
            "n": n + 1,
            "count": o.count,
            "min_correct": o.min_correct,
            "answered": rows,
            "task": self._drill(run, n).info if n < o.count else None,
        }

    def answer_drill(self, user: str, aid: str, n: int, quantity: Decimal) -> dict[str, Any]:
        _, run, st = self._paper(user, aid)
        o = self._drill_objective(run)
        with self.broker.lock:
            rows = run.guard.evidence.drills
            if 1 <= n <= len(rows):
                return {"result": rows[n - 1], "attempt": self.view(user, aid)}  # a repeat
            if n != len(rows) + 1 or n > o.count:
                raise invalid("wrong_drill", "That calculation isn't open")
            sc = self._drill(run, n - 1)
            k = sc.key
            good = quantity == Decimal(k["quantity"])
            row = {
                "n": n,
                "symbol": k["symbol"],
                "answer": money.text(quantity),
                "expected": k["quantity"],
                "correct": good,
                "budget": k["budget"],
                "risk_per_unit": k["risk_per_unit"],
                "no_trade": k["no_trade"],
            }
            with self.broker._atomic(st):
                run.guard.evidence.drills.append(row)
                run.guard._emit(st, "calculation", {"n": n, "correct": good}, run.guard.state.sim)
                self._commit_paper(run, st)
            self._after_paper(run)
        return {"result": row, "attempt": self.view(user, aid)}

    def attempt_review(self, user: str, aid: str) -> dict[str, Any]:
        self._mine(user, aid)
        r = self.store.row("SELECT * FROM challenge_reviews WHERE attempt_id = ?", (aid,))
        empty = {"worked": "", "change": "", "lessons": ""}
        return {"review": empty if r is None else json.loads(r["data"]), "saved": r is not None}

    def save_review(self, user: str, aid: str, data: dict[str, str]) -> dict[str, Any]:
        """The learner's own words about a finished attempt. Changes no result."""
        a = self._mine(user, aid)
        if a.outcome is None:
            raise conflict("not_ended", "You can review the attempt once it has ended")
        now = self.wall()
        clean = {k: v.strip()[:2000] for k, v in data.items()}
        self.store.execute(
            "INSERT INTO challenge_reviews VALUES (?,?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE "
            "SET data = excluded.data, updated_at = excluded.updated_at",
            (aid, user, repo.dumps(clean), now, now),
        )
        if sum(len(v) for v in clean.values()) >= 40 and a.report is not None:
            for fn in self.on_ended:
                fn(a, a.report)
        return self.attempt_review(user, aid)

    # ===================================================================== reading
    def row(self, a: AttemptRow) -> dict[str, Any]:
        """One line of a list: from the attempt and its phase results only."""
        ps = repo.phases(self.store, a.id)
        last = ps[-1] if ps else None
        res = last.result if last else {}
        met = sum(1 for p in ps for o in p.result.get("objectives", []) if o["met"])
        total = sum(len(p.objectives) for p in a.definition.phases)
        score = a.report["assessment"]["score"] if a.report else None
        nets = [Decimal(p.result["net"]) for p in ps if p.result]
        dds = [Decimal(p.result["max_drawdown"]) for p in ps if p.result]
        return {
            "id": a.id,
            "challenge_id": a.challenge_id,
            "name": a.name,
            "number": a.number,
            "version": a.version,
            "official": a.official,
            "category": a.category,
            "difficulty": a.difficulty,
            "status": a.status.value,
            "outcome": a.outcome,
            "reason": a.reason.get("message"),
            "reason_code": a.reason.get("code"),
            "rule_id": a.reason.get("rule_id"),
            "rule_type": a.reason.get("rule_type"),
            "created_at": a.created_at,
            "started_at": a.started_at,
            "ended_at": a.ended_at,
            "phase": a.phase + 1,
            "phases": len(a.definition.phases),
            "phases_passed": sum(1 for p in ps if p.status == "passed"),
            "initial": money.money_text(a.definition.phase_account(0).balance),
            "final_balance": res.get("balance"),
            "final_equity": res.get("equity"),
            "net": money.money_text(sum(nets, money.ZERO)) if nets else None,
            "max_drawdown": money.money_text(max(dds)) if dds else None,
            "objectives_met": met,
            "objectives_total": total,
            "score": score,
            "instruments": a.definition.market.instruments,
            "account_ids": [p.account_id for p in ps],
        }

    def view(self, user: str, aid: str) -> dict[str, Any]:
        a = self._mine(user, aid)
        run = self.running.get(aid)
        phases = []
        for p in repo.phases(self.store, aid):
            live = run is not None and run.phase_id == p.id
            clock = run.rt.clock if live and run is not None else None
            phases.append(
                {
                    "n": p.idx + 1,
                    "name": a.definition.phases[p.idx].name,
                    "status": p.status,
                    "account_id": p.account_id,
                    "market_id": p.market_id,
                    "speed": int(clock.speed) if clock else p.speed,
                    "paused": clock.paused if clock else True,
                    "live": live,
                    "started_at": p.started_at,
                    "ended_at": p.ended_at,
                    "sim_start": p.state.start_sim,
                    "result": p.result or None,
                    "reviews": p.evidence.reviews,
                    "reflection": p.evidence.reflection,
                    "sessions": p.state.sessions,
                    "tasks": p.evidence.tasks,
                }
            )
        out = self.row(a) | {
            "recovering": aid in self.recovering,
            "phase_list": phases,
            "detail": catalog.detail(a.definition),
            "live": None,
        }
        if run is not None:
            with self.broker.lock:
                out["live"] = run.guard.view(self.broker.accounts[run.account_id])
        return out

    def active(self, user: str) -> list[dict[str, Any]]:
        return [self.view(user, a.id) for a in repo.attempts(self.store, user, sorted(OPEN))]

    def history(
        self,
        user: str,
        *,
        category: str = "",
        difficulty: str = "",
        outcome: str = "",
        challenge: str = "",
        symbol: str = "",
        since: int | None = None,
        until: int | None = None,
        archived: bool = False,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        rows = []
        for a in repo.attempts(self.store, user):
            if a.outcome is None or (a.status is Status.ARCHIVED) != archived:
                continue
            if (
                (category and a.category != category)
                or (difficulty and a.difficulty != difficulty)
                or (outcome and a.outcome != outcome)
                or (challenge and a.challenge_id != challenge)
                or (symbol and symbol not in a.definition.market.instruments)
                or (since is not None and a.created_at < since)
                or (until is not None and a.created_at > until)
            ):
                continue
            rows.append(a)
        page = rows[offset : offset + limit]
        return {"attempts": [self.row(a) for a in page], "total": len(rows)}

    def report(self, user: str, aid: str) -> dict[str, Any]:
        a = self._mine(user, aid)
        if a.outcome is None:
            raise conflict("not_ended", "The report is written when the attempt ends")
        rep = a.report or self._finalize(a)
        return rep | {"review": self.attempt_review(user, aid), "attempt": self.row(a)}

    def breaches(self, user: str, aid: str) -> list[dict[str, Any]]:
        self._mine(user, aid)
        return repo.breaches(self.store, aid)

    def _phase_row(self, user: str, aid: str, n: int) -> tuple[AttemptRow, PhaseRow]:
        a = self._mine(user, aid)
        ps = repo.phases(self.store, aid)
        if not 1 <= n <= len(ps):
            raise not_found("phase")
        return a, ps[n - 1]

    def equity(self, user: str, aid: str, n: int, points: int = 1500) -> dict[str, Any]:
        """Equity, balance, peak and every threshold over time. Long histories are thinned by
        dropping rows between threshold changes; lows and highs of dropped rows are merged, so
        an extreme is never lost, and a step is never turned into a slope."""
        a, p = self._phase_row(user, aid, n)
        rows = repo.equity(self.store, p.id)
        if len(rows) > points:
            keep = -(-len(rows) // points)
            out: list[dict[str, Any]] = []
            held = 0
            for i, r in enumerate(rows):
                last = out[-1] if out else None
                if (
                    last is None
                    or held + 1 >= keep
                    or r["floors"] != last["floors"]
                    or r["session"] != last["session"]
                    or i == len(rows) - 1
                ):
                    out.append(dict(r))
                    held = 0
                else:
                    held += 1
                    last["low"] = min(last["low"], r["low"], key=Decimal)
                    last["high"] = max(last["high"], r["high"], key=Decimal)
            rows = out
        base = a.definition.phase_account(p.idx).balance
        target = next(
            (o for o in a.definition.phases[p.idx].objectives if isinstance(o, s.ProfitTarget)),
            None,
        )
        return {
            "phase": n,
            "initial": money.money_text(base),
            "target": money.money_text(base + target.target.money(base)) if target else None,
            "rules": [
                {"id": r.id, "type": r.type, "title": rules.title(r), "measure": r.measure}
                for r in a.definition.phases[p.idx].rules
                if isinstance(r, s.FLOOR_RULES)
            ],
            "sessions": [
                {"n": x["n"] + 1, "start": x["start"], "end": x["end"]} for x in p.state.sessions
            ],
            "breaches": [
                {
                    "t": b["sim_t"],
                    "rule_id": b["rule_id"],
                    "title": b["audit"]["title"],
                    "equity": b["audit"]["equity"],
                    "threshold": b["audit"].get("threshold"),
                }
                for b in repo.breaches(self.store, aid)
                if b["phase"] == n and b["kind"] == "breach"
            ],
            "points": rows,
        }

    def timeline(
        self, user: str, aid: str, n: int, kind: str = "", after: int = 0, limit: int = 500
    ) -> dict[str, Any]:
        """The account's own event log, in its authoritative order."""
        _, p = self._phase_row(user, aid, n)
        kinds: dict[str, Callable[[str], bool]] = {
            "challenge": lambda t: t.startswith("challenge."),
            "orders": lambda t: t in ("order", "order.modified", "execution"),
            "positions": lambda t: t.startswith("position.") or t == "trade.closed",
            "rules": lambda t: (
                t
                in (
                    "challenge.breach",
                    "challenge.warning",
                    "challenge.order_refused",
                    "challenge.order_flagged",
                    "challenge.restricted",
                    "challenge.threshold_raised",
                )
            ),
        }
        wanted = kinds.get(kind)
        out: list[dict[str, Any]] = []
        cursor = after
        more = True
        while more and len(out) < limit:
            page = self.store.events(p.account_id, cursor, 1000)
            more = len(page) == 1000
            for e in page:
                cursor = e["seq"]
                if wanted is None or wanted(e["type"]):
                    if e["type"] == "ledger":
                        continue
                    out.append(e)
                    if len(out) >= limit:
                        more = True
                        break
        return {"events": out, "next": cursor if more else None}

    def candles(self, user: str, aid: str, n: int, symbol: str, tf: str) -> dict[str, Any]:
        """Read-only candles of a finished phase, ending where the phase ended."""
        _a, p = self._phase_row(user, aid, n)
        if p.ended_at is None:
            raise conflict("not_ended", "This phase is still running; use the live chart")
        spec = s.INSTRUMENTS.get(symbol)
        rows = repo.chart(self.store, p.id, symbol, tf)
        if spec is None or rows is None:
            raise not_found("chart")
        fmt = spec.price_format
        return {
            "symbol": symbol,
            "tf": tf,
            "decimals": fmt.decimals,
            "candles": [
                {
                    "time": r[0] // 1000,
                    "open": fmt.format(r[1]),
                    "high": fmt.format(r[2]),
                    "low": fmt.format(r[3]),
                    "close": fmt.format(r[4]),
                    "volume": r[5],
                }
                for r in rows
            ],
        }

    def trades(self, user: str, aid: str, n: int) -> list[dict[str, Any]]:
        _, p = self._phase_row(user, aid, n)
        return self.broker.trades(user, p.account_id, None, 1000, 0)

    def statistics(self, user: str) -> dict[str, Any]:
        rows = repo.attempts(self.store, user)
        ended = [a for a in rows if a.outcome]
        by = {k: sum(1 for a in ended if a.outcome == k) for k in ("passed", "failed", "expired")}
        by["withdrawn"] = sum(1 for a in ended if a.outcome == "withdrawn")
        finished = by["passed"] + by["failed"] + by["expired"]
        broken: dict[str, int] = {}
        for a in ended:
            if a.reason.get("rule_type"):
                k = a.reason["rule_type"]
                broken[k] = broken.get(k, 0) + 1
        skills: dict[str, int] = {}
        for a in ended:
            for c in (a.report or {}).get("demonstrated", []):
                skills[c["title"]] = skills.get(c["title"], 0) + 1
        progress = []
        groups: dict[tuple[str, str], list[AttemptRow]] = {}
        for a in ended:
            groups.setdefault((a.challenge_id, a.fingerprint), []).append(a)
        for (cid, _), items in groups.items():
            scored = [
                a
                for a in reversed(items)
                if a.report and a.report["assessment"]["score"] is not None
            ]
            if len(scored) >= 2:
                progress.append(
                    {
                        "challenge_id": cid,
                        "name": items[0].name,
                        "scores": [
                            {"number": a.number, "score": (a.report or {})["assessment"]["score"]}
                            for a in scored
                        ],
                    }
                )

        def pct(n: int, d: int) -> int | None:
            return None if d == 0 else round(n * 100 / d)

        return {
            "total": len(rows),
            "open": len(rows) - len(ended),
            "ended": len(ended),
            **by,
            "completion_rate": pct(finished, len(ended)),
            "completion_rate_text": f"{finished} of {len(ended)} ended attempts reached a result "
            "(passed, failed or expired) instead of being withdrawn",
            "pass_rate": pct(by["passed"], finished),
            "pass_rate_text": f"{by['passed']} of {finished} attempts that reached a result",
            "frequent_breaches": [
                {"type": k, "title": rules.RULES[k].default_title, "count": n}
                for k, n in sorted(broken.items(), key=lambda kv: -kv[1])
            ],
            "categories_passed": sorted({a.category for a in ended if a.outcome == "passed"}),
            "skills": [
                {"title": k, "count": n} for k, n in sorted(skills.items(), key=lambda kv: -kv[1])
            ],
            "progress": progress,
            "note": "These describe your attempts in synthetic markets. A few attempts are far too "
            "few to say anything about trading ability in real markets.",
        }

    def compare(self, user: str, ids: list[str]) -> dict[str, Any]:
        items = [self._mine(user, i) for i in dict.fromkeys(ids)]
        if not 2 <= len(items) <= 4:
            raise invalid("need_two", "Choose two to four attempts")
        if len({a.challenge_id for a in items}) != 1:
            raise invalid("not_comparable", "Only attempts of the same challenge can be compared")
        if any(a.outcome is None for a in items):
            raise invalid("not_ended", "Only finished attempts can be compared")
        same = len({a.fingerprint for a in items}) == 1
        diffs = []
        if not same:
            keys = {k for a in items for k in self._config(a)}
            for k in sorted(keys):
                vals = [self._config(a).get(k, "not set") for a in items]
                if len(set(vals)) > 1:
                    diffs.append({"setting": k, "values": vals})
        rows = []
        for a in items:
            rep = a.report or self._finalize(a)
            br = repo.breaches(self.store, a.id)
            review = self.attempt_review(user, a.id)
            rows.append(
                self.row(a)
                | {
                    "breaches": sum(1 for b in br if b["kind"] == "breach"),
                    "refused_orders": sum(1 for b in br if b["kind"] == "order"),
                    "criteria": rep["assessment"]["criteria"],
                    "review": review["review"] if review["saved"] else None,
                }
            )
        return {
            "comparable": same,
            "note": "Same rules and account. Each attempt had its own market, so differences in "
            "profit also reflect different prices."
            if same
            else "The rules or account changed between these attempts, so they aren't directly "
            "comparable. The differences are listed.",
            "differences": diffs,
            "attempts": rows,
        }

    @staticmethod
    def _config(a: AttemptRow) -> dict[str, str]:
        d = a.definition
        out = {"Version": str(a.version)}
        for i, p in enumerate(d.phases):
            tag = f"Phase {i + 1}: " if len(d.phases) > 1 else ""
            acc = d.phase_account(i)
            out[tag + "Starting balance"] = rules.usd(acc.balance)
            out[tag + "Leverage"] = f"{acc.leverage}x"
            out[tag + "Instruments"] = ", ".join(d.phase_market(i).instruments)
            out[tag + "Maximum sessions"] = str(p.max_days)
            for r in p.rules:
                out[tag + rules.title(r)] = rules.explain(r, acc.balance, d.session_start_hour).what
            for o in p.objectives:
                out[tag + objectives.title(o)] = objectives.describe(o, acc.balance)
        return out

    # ==================================================================== templates
    def _template(self, user: str, tid: str) -> tuple[Any, s.Definition]:
        r = self.store.row(
            "SELECT t.*, v.config, v.definition FROM challenge_templates t JOIN "
            "challenge_template_versions v ON v.template_id = t.id AND v.version = t.version "
            "WHERE t.id = ? AND t.user_id = ?",
            (tid, user),
        )
        if r is None:
            raise not_found("challenge")
        raw = r["definition"]
        return r, repo._definition(raw, "tpl:" + hashlib.sha256(raw.encode()).hexdigest())

    def _template_json(self, r: Any, d: s.Definition) -> dict[str, Any]:
        n = self.store.row(
            "SELECT COUNT(*) AS n FROM challenge_attempts WHERE challenge_id = ?", (r["id"],)
        )
        return {
            "id": r["id"],
            "name": r["name"],
            "version": r["version"],
            "archived": bool(r["archived"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            "attempts": int(n["n"]) if n else 0,
            "config": json.loads(r["config"]),
            "card": catalog.card(d),
        }

    def templates(self, user: str, archived: bool = False) -> list[dict[str, Any]]:
        ids = self.store.rows(
            "SELECT id FROM challenge_templates WHERE user_id = ? AND archived = ? "
            "ORDER BY updated_at DESC",
            (user, int(archived)),
        )
        return [self._template_json(*self._template(user, r["id"])) for r in ids]

    def template(self, user: str, tid: str) -> dict[str, Any]:
        return self._template_json(*self._template(user, tid))

    def validate(self, raw: dict[str, Any], path: list[Decimal] | None = None) -> dict[str, Any]:
        _cfg, d, errors = custom.parse(raw)
        out: dict[str, Any] = {"valid": d is not None, "errors": errors, "warnings": []}
        if d is not None:
            out["detail"] = catalog.detail(d)
            out["warnings"] = custom.warnings(d)
            if path:
                out["simulation"] = custom.simulate(d, path)
        return out

    def _parse(
        self, raw: dict[str, Any], tid: str, version: int
    ) -> tuple[custom.BuilderConfig, s.Definition]:
        cfg, d, errors = custom.parse(raw, tid, version)
        if cfg is None or d is None:
            raise ConfigRejected(errors)
        return cfg, d

    def create_template(self, user: str, raw: dict[str, Any]) -> dict[str, Any]:
        n = self.store.row(
            "SELECT COUNT(*) AS n FROM challenge_templates WHERE user_id = ?", (user,)
        )
        if n and n["n"] >= MAX_TEMPLATES:
            raise conflict("too_many_templates", f"You can keep up to {MAX_TEMPLATES} templates")
        tid = f"custom-{secrets.token_hex(8)}"
        cfg, d = self._parse(raw, tid, 1)
        now = self.wall()
        with self.store.tx():
            self.store.execute(
                "INSERT INTO challenge_templates VALUES (?,?,?,1,0,?,?)",
                (tid, user, cfg.name, now, now),
            )
            self._save_version(tid, cfg, d, now)
        return self.template(user, tid)

    def _save_version(self, tid: str, cfg: custom.BuilderConfig, d: s.Definition, now: int) -> None:
        self.store.execute(
            "INSERT INTO challenge_template_versions VALUES (?,?,?,?,?)",
            (
                tid,
                d.version,
                repo.dumps(cfg.model_dump(mode="json")),
                repo.dumps(s.to_json(d)),
                now,
            ),
        )

    def update_template(self, user: str, tid: str, raw: dict[str, Any]) -> dict[str, Any]:
        """Save as a new version. Attempts keep the version they started with."""
        r, old = self._template(user, tid)
        cfg, d = self._parse(raw, tid, r["version"] + 1)
        if s.to_json(d) | {"version": 0} == s.to_json(old) | {"version": 0}:
            return self.template(user, tid)
        now = self.wall()
        with self.store.tx():
            self._save_version(tid, cfg, d, now)
            self.store.execute(
                "UPDATE challenge_templates SET name = ?, version = ?, updated_at = ? WHERE id = ?",
                (cfg.name, d.version, now, tid),
            )
        return self.template(user, tid)

    def rename_template(self, user: str, tid: str, name: str) -> dict[str, Any]:
        r, _ = self._template(user, tid)
        return self.update_template(user, tid, json.loads(r["config"]) | {"name": name})

    def duplicate_template(self, user: str, tid: str) -> dict[str, Any]:
        r, _ = self._template(user, tid)
        cfg = json.loads(r["config"])
        return self.create_template(user, cfg | {"name": f"{cfg['name'][:52]} (copy)"})

    def archive_template(self, user: str, tid: str, archived: bool) -> dict[str, Any]:
        self._template(user, tid)
        self.store.execute(
            "UPDATE challenge_templates SET archived = ?, updated_at = ? WHERE id = ?",
            (int(archived), self.wall(), tid),
        )
        return self.template(user, tid)

    def builder(self, user: str, base: str = "") -> dict[str, Any]:
        """Where the builder starts: sensible defaults, or a private copy of a challenge."""
        cfg: dict[str, Any] = custom.DEFAULT
        dropped: list[str] = []
        if base:
            cfg, dropped = custom.from_definition(self.definition(user, base))
        return {
            "config": cfg,
            "not_copied": dropped,
            "options": {
                "balances": list(s.STANDARD_BALANCES),
                "balance_min": str(s.MIN_BALANCE),
                "balance_max": str(s.MAX_BALANCE),
                "leverage": list(LEVERAGE_CHOICES),
                "environments": s.ENVIRONMENTS,
                "max_instruments": s.MAX_INSTRUMENTS,
                "max_days": s.MAX_DAYS,
                "instruments": [
                    {
                        "symbol": x.symbol,
                        "name": x.name,
                        "asset_class": x.asset_class,
                        "unit": x.trading.quantity_unit,
                        "min_quantity": money.text(x.trading.min_quantity),
                    }
                    for x in s.INSTRUMENTS.values()
                ],
            },
        }

    # ================================================================== preferences
    def prefs(self, user: str) -> dict[str, Any]:
        r = self.store.row("SELECT data FROM challenge_prefs WHERE user_id = ?", (user,))
        return DEFAULT_PREFS | (json.loads(r["data"]) if r else {})

    def set_prefs(self, user: str, data: dict[str, bool]) -> dict[str, Any]:
        """Which optional messages to show. Rules are enforced whatever is chosen here."""
        self.store.execute(
            "INSERT OR REPLACE INTO challenge_prefs VALUES (?, ?)",
            (user, repo.dumps({k: v for k, v in data.items() if k in DEFAULT_PREFS})),
        )
        return self.prefs(user)

    def links(self, user: str) -> dict[str, dict[str, Any]]:
        """Account id -> which attempt and phase it belongs to (journal and analytics)."""
        rows = self.store.rows(
            "SELECT p.account_id, p.market_id, p.idx, a.id, a.challenge_id, a.name, a.number, "
            "a.category FROM challenge_phases p JOIN challenge_attempts a ON a.id = p.attempt_id "
            "WHERE a.user_id = ?",
            (user,),
        )
        return {
            r["account_id"]: {
                "attempt_id": r["id"],
                "challenge_id": r["challenge_id"],
                "name": r["name"],
                "number": r["number"],
                "category": r["category"],
                "phase": r["idx"] + 1,
                "market_id": r["market_id"],
            }
            for r in rows
        }


class ConfigRejected(BrokerError):
    def __init__(self, errors: list[dict[str, str]]) -> None:
        text = "; ".join(e["message"] for e in errors[:3])
        super().__init__(422, "invalid_configuration", text)
        self.errors = errors


__all__ = ["Challenges", "ConfigRejected", "ExitReason", "Running"]
