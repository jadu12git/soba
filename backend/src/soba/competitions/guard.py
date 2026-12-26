"""One participant's rules: the challenges' rule engine with a competition's ending and records.

Everything about limits, orders, breaches and liquidation is :class:`PhaseGuard`, unchanged. What
differs is when it ends (the published end, never earlier because an objective was met), where it is
saved, and what is measured for the score: windows of fixed simulated length and the largest fall
from a peak in percent of that peak.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from soba.broker import money
from soba.broker.models import ExitReason
from soba.broker.service import AccountState, Broker
from soba.broker.store import Store
from soba.challenges import schema as cs
from soba.challenges.guard import PhaseGuard
from soba.challenges.rules import mt
from soba.challenges.state import Evidence, PhaseState
from soba.competitions import scoring
from soba.competitions.schema import CompetitionDef
from soba.competitions.scoring import Inputs


def dumps(x: Any) -> str:
    return json.dumps(x, separators=(",", ":"))


@dataclass(slots=True)
class EntryState(PhaseState):
    drawdown_pct: Decimal = Decimal(0)  # largest fall from an equity peak, % of that peak
    window_start: int = 0
    window_equity: Decimal = Decimal(0)
    window_active: bool = False
    windows: list[list[Any]] = field(default_factory=list)  # [end, equity change, active]
    breaks: dict[str, int] = field(default_factory=dict)  # consequence -> times
    refused: int = 0

    @classmethod
    def start(cls, initial: Decimal, sim: int) -> EntryState:
        st = cls.begin(initial, sim, sim)
        assert isinstance(st, cls)
        st.window_start, st.window_equity = sim, initial
        return st


class EntryRecords:
    """``competition_entries``, ``competition_breaches`` and ``competition_equity``."""

    @staticmethod
    def save(store: Store, key: str, state: PhaseState, ev: Evidence | None) -> None:
        if ev is None:
            store.execute(
                "UPDATE competition_entries SET state = ? WHERE id = ?",
                (dumps(state.to_json()), key),
            )
        else:
            store.execute(
                "UPDATE competition_entries SET state = ?, evidence = ? WHERE id = ?",
                (dumps(state.to_json()), dumps(ev.to_json()), key),
            )

    @staticmethod
    def load(store: Store, key: str) -> tuple[PhaseState, Evidence] | None:
        r = store.row("SELECT state, evidence FROM competition_entries WHERE id = ?", (key,))
        if r is None:
            return None
        return EntryState.from_json(json.loads(r["state"])), Evidence.from_json(
            json.loads(r["evidence"])
        )

    @staticmethod
    def add_breach(
        store: Store,
        key: str,
        rule_id: str,
        rule_type: str,
        kind: str,
        consequence: str,
        event_seq: int,
        sim_t: int,
        now: int,
        audit: dict[str, Any],
    ) -> int:
        cur = store.execute(
            "INSERT INTO competition_breaches (entry_id, rule_id, rule_type, kind, consequence, "
            "seq, sim_t, created_at, audit) VALUES (?,?,?,?,?,?,?,?,?)",
            (key, rule_id, rule_type, kind, consequence, event_seq, sim_t, now, dumps(audit)),
        )
        return int(cur.lastrowid or 0)

    @staticmethod
    def add_to_audit(store: Store, breach_id: int, data: dict[str, Any]) -> None:
        r = store.row("SELECT audit FROM competition_breaches WHERE id = ?", (breach_id,))
        if r is not None:
            store.execute(
                "UPDATE competition_breaches SET audit = ? WHERE id = ?",
                (dumps(data | json.loads(r["audit"])), breach_id),
            )

    @staticmethod
    def add_equity(
        store: Store,
        key: str,
        t: int,
        state: PhaseState,
        lo: Decimal,
        hi: Decimal,
        floors: dict[str, str],
    ) -> None:
        store.execute(
            "INSERT OR REPLACE INTO competition_equity VALUES (?,?,?,?,?,?)",
            (key, t, mt(state.equity), mt(lo), mt(hi), mt(state.balance)),
        )


class CompetitionGuard(PhaseGuard):
    block = "competition"
    records = EntryRecords()
    state: EntryState

    def __init__(
        self,
        broker: Broker,
        definition: CompetitionDef,
        engine: cs.Definition,
        index: int,
        competition_id: str,
        participant_id: str,
        entry_id: str,
        state: EntryState,
        evidence: Evidence,
        candles: Any,
        on_finish: Any,
    ) -> None:
        super().__init__(
            broker, engine, index, participant_id, entry_id, state, evidence, candles, on_finish
        )
        self.comp = definition
        self.competition_id = competition_id
        self.participant_id = participant_id
        self.window_ms = definition.scoring.period_minutes * 60_000
        self.standing: dict[str, Any] = {}  # place among the participants, set by the service

    # ------------------------------------------------------------------------------ measuring
    def _update(self, m: dict[str, Any]) -> None:
        super()._update(m)
        x = self.state
        fall = x.peak_equity - x.equity
        if fall > 0 and fall * 100 > x.drawdown_pct * x.peak_equity:
            x.drawdown_pct = fall * 100 / x.peak_equity

    def _emit(self, st: AccountState, kind: str, data: dict[str, Any], sim: int) -> None:
        x = self.state
        if kind in ("breach", "order_flagged"):
            c = data["consequence"]
            x.breaks[c] = x.breaks.get(c, 0) + 1
        elif kind == "order_refused":
            x.refused += 1
        super()._emit(st, kind, data, sim)

    def on_event(
        self,
        st: AccountState,
        type_: str,
        data: dict[str, Any],
        sim_t: int,
        order_id: str | None,
        position_id: str | None,
    ) -> None:
        super().on_event(st, type_, data, sim_t, order_id, position_id)
        if type_ == "execution":
            self.state.window_active = True

    def before_time(self, st: AccountState, t: int) -> None:
        x = self.state
        while not self.finished() and t >= x.window_start + self.window_ms:
            end = x.window_start + self.window_ms
            self._update(self._measure(st))
            self._close_window(st, end)
            if end >= x.session_start + 86_400_000:
                super().before_time(st, end)
        super().before_time(st, t)

    def _close_window(self, st: AccountState, end: int) -> None:
        x = self.state
        x.windows.append([end, mt(x.equity - x.window_equity), x.window_active])
        x.window_start, x.window_equity = end, x.equity
        x.window_active = bool(st.positions)
        self.touched = True

    def _sample(self, st: AccountState, t: int, force: bool = False) -> None:
        before = self.state.sampled
        super()._sample(st, t, force)
        if self.state.sampled != before:
            self.touched = True

    def _floor_moved(self) -> bool:
        return False  # the equity curve is drawn without thresholds, so minutes are enough

    def inputs(self) -> Inputs:
        return inputs(self.state, self.evidence)

    # --------------------------------------------------------------------------------- ending
    def _objectives(self, st: AccountState, t: int) -> None:
        """Nothing ends a competition early: only its end, a loss limit or a withdrawal."""
        self._dirty = False

    def _time_up(self, st: AccountState, at: int) -> None:
        self._finish(
            st,
            "completed",
            at,
            {
                "code": "time_up",
                "message": "The trading time is over. Working orders were canceled and open "
                "positions closed at the last price before the end, with normal costs.",
            },
            ExitReason.CHALLENGE_END,
        )

    def _finish(
        self,
        st: AccountState,
        outcome: str,
        t: int,
        why: dict[str, Any],
        exit_reason: ExitReason,
        breach_ids: list[int] | None = None,
    ) -> None:
        super()._finish(
            st,
            "eliminated" if outcome == "failed" else outcome,
            t,
            why,
            exit_reason,
            breach_ids,
        )
        x = self.state
        if x.windows and x.window_start == t:
            # The end of the last window is also the end of the competition: the settlement's
            # own costs belong to that window, not to a new one of zero length.
            last = x.windows[-1]
            last[1] = mt(Decimal(last[1]) + x.equity - x.window_equity)
            x.window_equity, x.window_active = x.equity, False
        else:
            self._close_window(st, t)

    # ----------------------------------------------------------------------------------- view
    def view(self, st: AccountState) -> dict[str, Any]:
        live = super().view(st)
        for k in ("attempt_id", "objectives", "phases", "phase", "phase_name", "flat"):
            live.pop(k)
        result = scoring.score(self.comp.scoring, self.inputs())
        return live | {
            "competition_id": self.competition_id,
            "participant_id": self.participant_id,
            "round": self.index + 1,
            "rounds": len(self.comp.rounds),
            "round_name": self.comp.rounds[self.index].name,
            "ranked": self.comp.ranked,
            "score": result["score"],
            "components": [
                {k: c[k] for k in ("id", "title", "score", "weight")} for c in result["components"]
            ],
            "return_pct": result["inputs"]["return_pct"],
            "drawdown_pct": result["inputs"]["drawdown_pct"],
            "missing": scoring.participation(self.comp, self.inputs()),
            "standing": self.standing,
        }


def inputs(x: EntryState, ev: Evidence) -> Inputs:
    """What the score is calculated from: only saved numbers. The running window counts as soon
    as a position was held in it."""
    periods = [Decimal(w[1]) for w in x.windows if w[2]]
    if x.window_active and not x.outcome:
        periods.append(money.pnl(x.equity - x.window_equity))
    return Inputs(
        initial=x.initial,
        equity=x.equity,
        drawdown_pct=scoring.q6(x.drawdown_pct),  # as stored, so anybody can repeat the score
        periods=periods,
        windows=len(x.windows),
        trades=len(ev.closed),
        breaks=dict(x.breaks),
        refused=x.refused,
    )
