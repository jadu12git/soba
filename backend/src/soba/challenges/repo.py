"""SQL for the challenge tables. Every function joins the caller's transaction."""

from __future__ import annotations

import json
import zlib
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from soba.broker.money import money_text
from soba.broker.store import Store
from soba.challenges import schema as s
from soba.challenges.lifecycle import Status, check
from soba.challenges.state import Evidence, PhaseState


def dumps(x: Any) -> str:
    return json.dumps(x, separators=(",", ":"), default=str)


@dataclass(slots=True)
class PhaseRow:
    id: str
    attempt_id: str
    idx: int
    account_id: str
    market_id: str
    instance: str
    genesis: int
    speed: int
    paused: bool
    status: str
    state: PhaseState
    evidence: Evidence
    result: dict[str, Any]
    started_at: int
    ended_at: int | None


@dataclass(slots=True)
class AttemptRow:
    id: str
    user_id: str
    challenge_id: str
    version: int
    official: bool
    name: str
    category: str
    difficulty: str
    number: int
    definition: s.Definition
    fingerprint: str
    status: Status
    outcome: str | None
    reason: dict[str, Any]
    phase: int
    created_at: int
    started_at: int | None
    ended_at: int | None
    report: dict[str, Any] | None


_defs: dict[str, s.Definition] = {}


def _definition(raw: str, fingerprint: str) -> s.Definition:
    """Snapshots never change, so parsed ones are cached by fingerprint."""
    d = _defs.get(fingerprint)
    if d is None:
        d = s.from_json(json.loads(raw))
        if len(_defs) > 500:
            _defs.clear()
        _defs[fingerprint] = d
    return d


def _attempt(r: Any) -> AttemptRow:
    return AttemptRow(
        id=r["id"],
        user_id=r["user_id"],
        challenge_id=r["challenge_id"],
        version=r["version"],
        official=bool(r["official"]),
        name=r["name"],
        category=r["category"],
        difficulty=r["difficulty"],
        number=r["number"],
        definition=_definition(r["definition"], r["fingerprint"]),
        fingerprint=r["fingerprint"],
        status=Status(r["status"]),
        outcome=r["outcome"],
        reason=json.loads(r["reason"]),
        phase=r["phase"],
        created_at=r["created_at"],
        started_at=r["started_at"],
        ended_at=r["ended_at"],
        report=json.loads(r["report"]) if r["report"] else None,
    )


def insert_attempt(store: Store, aid: str, user: str, key: str, d: s.Definition, now: int) -> int:
    """Returns the attempt number (1st, 2nd, ... of this challenge for this user)."""
    row = store.row(
        "SELECT COALESCE(MAX(number), 0) AS n FROM challenge_attempts WHERE user_id = ? AND "
        "challenge_id = ?",
        (user, d.id),
    )
    number = int(row["n"]) + 1 if row else 1
    store.execute(
        "INSERT INTO challenge_attempts (id, user_id, client_key, challenge_id, version, official, "
        "name, category, difficulty, number, definition, fingerprint, status, created_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            aid,
            user,
            key,
            d.id,
            d.version,
            int(d.official),
            d.name,
            d.category,
            d.difficulty,
            number,
            dumps(s.to_json(d)),
            d.fingerprint(),
            Status.CREATED.value,
            now,
        ),
    )
    return number


def attempt(store: Store, aid: str) -> AttemptRow | None:
    r = store.row("SELECT * FROM challenge_attempts WHERE id = ?", (aid,))
    return None if r is None else _attempt(r)


def attempt_by_key(store: Store, user: str, key: str) -> AttemptRow | None:
    r = store.row(
        "SELECT * FROM challenge_attempts WHERE user_id = ? AND client_key = ?", (user, key)
    )
    return None if r is None else _attempt(r)


def attempts(
    store: Store, user: str | None = None, statuses: list[Status] | None = None
) -> list[AttemptRow]:
    where, args = ["1 = 1"], []
    if user is not None:
        where.append("user_id = ?")
        args.append(user)
    if statuses is not None:
        where.append(f"status IN ({','.join('?' * len(statuses))})")
        args += [x.value for x in statuses]
    rows = store.rows(
        f"SELECT * FROM challenge_attempts WHERE {' AND '.join(where)} "
        "ORDER BY created_at DESC, rowid DESC",
        tuple(args),
    )
    return [_attempt(r) for r in rows]


def set_status(store: Store, a: AttemptRow, new: Status, now: int) -> None:
    """The only place a status changes: checked against the state machine, and conditional on
    the status we read, so a duplicate or late event can't move an attempt twice."""
    check(a.status, new)
    cur = store.execute(
        "UPDATE challenge_attempts SET status = ? WHERE id = ? AND status = ?",
        (new.value, a.id, a.status.value),
    )
    if cur.rowcount != 1:
        raise RuntimeError(f"attempt {a.id} changed meanwhile")
    a.status = new
    if new is Status.ACTIVE and a.started_at is None:
        store.execute("UPDATE challenge_attempts SET started_at = ? WHERE id = ?", (now, a.id))
        a.started_at = now


def end_attempt(store: Store, a: AttemptRow, new: Status, reason: dict[str, Any], now: int) -> None:
    set_status(store, a, new, now)
    store.execute(
        "UPDATE challenge_attempts SET outcome = ?, reason = ?, ended_at = ? WHERE id = ? AND "
        "outcome IS NULL",
        (new.value, dumps(reason), now, a.id),
    )
    a.outcome, a.reason, a.ended_at = new.value, reason, now


def set_phase(store: Store, a: AttemptRow, idx: int) -> None:
    store.execute("UPDATE challenge_attempts SET phase = ? WHERE id = ?", (idx, a.id))
    a.phase = idx


def save_report(store: Store, aid: str, report: dict[str, Any]) -> None:
    store.execute(
        "UPDATE challenge_attempts SET report = ? WHERE id = ? AND report IS NULL",
        (dumps(report), aid),
    )


# ------------------------------------------------------------------------------------- phases
def _phase(r: Any) -> PhaseRow:
    return PhaseRow(
        id=r["id"],
        attempt_id=r["attempt_id"],
        idx=r["idx"],
        account_id=r["account_id"],
        market_id=r["market_id"],
        instance=r["instance"],
        genesis=r["genesis"],
        speed=r["speed"],
        paused=bool(r["paused"]),
        status=r["status"],
        state=PhaseState.from_json(json.loads(r["state"])),
        evidence=Evidence.from_json(json.loads(r["evidence"])),
        result=json.loads(r["result"]),
        started_at=r["started_at"],
        ended_at=r["ended_at"],
    )


def insert_phase(store: Store, p: PhaseRow) -> None:
    store.execute(
        "INSERT INTO challenge_phases (id, attempt_id, idx, account_id, market_id, instance, "
        "genesis, speed, paused, status, state, evidence, started_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            p.id,
            p.attempt_id,
            p.idx,
            p.account_id,
            p.market_id,
            p.instance,
            p.genesis,
            p.speed,
            int(p.paused),
            p.status,
            dumps(p.state.to_json()),
            dumps(p.evidence.to_json()),
            p.started_at,
        ),
    )


def phase(store: Store, pid: str) -> PhaseRow | None:
    r = store.row("SELECT * FROM challenge_phases WHERE id = ?", (pid,))
    return None if r is None else _phase(r)


def phases(store: Store, attempt_id: str) -> list[PhaseRow]:
    rows = store.rows(
        "SELECT * FROM challenge_phases WHERE attempt_id = ? ORDER BY idx", (attempt_id,)
    )
    return [_phase(r) for r in rows]


def all_phase_markets(store: Store) -> list[Any]:
    return store.rows(
        "SELECT p.id, p.market_id, p.instance, p.idx, p.status, p.state, a.definition, "
        "a.fingerprint FROM challenge_phases p JOIN challenge_attempts a ON a.id = p.attempt_id"
    )


def save_phase(store: Store, pid: str, state: PhaseState, evidence: Evidence | None) -> None:
    if evidence is None:
        store.execute(
            "UPDATE challenge_phases SET state = ? WHERE id = ?", (dumps(state.to_json()), pid)
        )
    else:
        store.execute(
            "UPDATE challenge_phases SET state = ?, evidence = ? WHERE id = ?",
            (dumps(state.to_json()), dumps(evidence.to_json()), pid),
        )


def set_clock(store: Store, pid: str, speed: int, paused: bool) -> None:
    store.execute(
        "UPDATE challenge_phases SET speed = ?, paused = ? WHERE id = ?", (speed, int(paused), pid)
    )


def end_phase(store: Store, pid: str, status: str, result: dict[str, Any], now: int) -> None:
    store.execute(
        "UPDATE challenge_phases SET status = ?, result = ?, ended_at = ?, paused = 1 WHERE id = ?"
        " AND ended_at IS NULL",
        (status, dumps(result), now, pid),
    )


# -------------------------------------------------------------------------- breaches, equity
def add_breach(
    store: Store,
    pid: str,
    rule_id: str,
    rule_type: str,
    kind: str,
    consequence: str,
    seq: int,
    sim_t: int,
    now: int,
    audit: dict[str, Any],
) -> int:
    cur = store.execute(
        "INSERT INTO challenge_breaches (phase_id, rule_id, rule_type, kind, consequence, seq, "
        "sim_t, created_at, audit) VALUES (?,?,?,?,?,?,?,?,?)",
        (pid, rule_id, rule_type, kind, consequence, seq, sim_t, now, dumps(audit)),
    )
    return int(cur.lastrowid or 0)


def add_to_audit(store: Store, breach_id: int, extra: dict[str, Any]) -> None:
    """Attach what followed (the liquidation). What was recorded at the breach is kept as is."""
    r = store.row("SELECT audit FROM challenge_breaches WHERE id = ?", (breach_id,))
    if r is not None:
        audit = extra | json.loads(r["audit"])
        store.execute(
            "UPDATE challenge_breaches SET audit = ? WHERE id = ?", (dumps(audit), breach_id)
        )


def breaches(store: Store, attempt_id: str) -> list[dict[str, Any]]:
    rows = store.rows(
        "SELECT b.*, p.idx FROM challenge_breaches b JOIN challenge_phases p ON p.id = b.phase_id "
        "WHERE p.attempt_id = ? ORDER BY p.idx, b.seq, b.id",
        (attempt_id,),
    )
    return [
        {
            "id": r["id"],
            "phase": r["idx"] + 1,
            "rule_id": r["rule_id"],
            "rule_type": r["rule_type"],
            "kind": r["kind"],
            "consequence": r["consequence"],
            "seq": r["seq"],
            "sim_t": r["sim_t"],
            "created_at": r["created_at"],
            "audit": json.loads(r["audit"]),
        }
        for r in rows
    ]


def add_equity(
    store: Store,
    pid: str,
    t: int,
    x: PhaseState,
    low: Decimal,
    high: Decimal,
    floors: dict[str, str],
) -> None:
    store.execute(
        "INSERT OR REPLACE INTO challenge_equity VALUES (?,?,?,?,?,?,?,?,?)",
        (
            pid,
            t,
            money_text(x.equity),
            money_text(low),
            money_text(high),
            money_text(x.balance),
            money_text(x.peak_equity),
            x.session,
            dumps(floors),
        ),
    )


def equity(store: Store, pid: str, after: int = -1, limit: int = 20_000) -> list[dict[str, Any]]:
    rows = store.rows(
        "SELECT * FROM challenge_equity WHERE phase_id = ? AND t > ? ORDER BY t LIMIT ?",
        (pid, after, limit),
    )
    return [
        {
            "t": r["t"],
            "equity": r["equity"],
            "low": r["low"],
            "high": r["high"],
            "balance": r["balance"],
            "peak": r["peak"],
            "session": r["session"] + 1,
            "floors": json.loads(r["floors"]),
        }
        for r in rows
    ]


# --------------------------------------------------------------------------- archived charts
def save_chart(store: Store, pid: str, symbol: str, tf: str, candles: list[list[int]]) -> None:
    store.execute(
        "INSERT OR REPLACE INTO challenge_charts VALUES (?,?,?,?)",
        (pid, symbol, tf, zlib.compress(dumps(candles).encode(), 6)),
    )


def chart(store: Store, pid: str, symbol: str, tf: str) -> list[list[int]] | None:
    r = store.row(
        "SELECT data FROM challenge_charts WHERE phase_id = ? AND symbol = ? AND tf = ?",
        (pid, symbol, tf),
    )
    if r is None:
        return None
    out: list[list[int]] = json.loads(zlib.decompress(r["data"]))
    return out
