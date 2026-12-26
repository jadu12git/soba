"""Reading and writing the ``competition*`` tables. No rules here."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from typing import Any

from soba.broker.store import Store
from soba.challenges.state import Evidence
from soba.competitions import lifecycle
from soba.competitions.guard import EntryState, dumps
from soba.competitions.lifecycle import CS, PS
from soba.competitions.schema import CompetitionDef, from_json


@lru_cache(maxsize=512)
def _parse(fingerprint: str, raw: str) -> CompetitionDef:
    return from_json(json.loads(raw))


@dataclass(slots=True)
class Comp:
    id: str
    slot: str
    d: CompetitionDef
    fingerprint: str
    mode: str
    ranked: bool
    owner_id: str | None
    season_id: str | None
    status: CS
    opens_at: int
    checkin_at: int
    closes_at: int
    starts_at: int
    ends_at: int
    ended_at: int | None
    finalized_at: int | None
    round: int
    data: dict[str, Any]
    created_at: int


@dataclass(slots=True)
class Part:
    id: str
    competition_id: str
    user_id: str
    attempt: int
    status: PS
    outcome: str | None
    reason: dict[str, Any]
    registered_at: int
    checked_in_at: int | None
    started_at: int | None
    ended_at: int | None
    finalized_at: int | None
    score: Decimal | None
    eligible: bool | None
    place: int | None
    result: dict[str, Any] | None
    report: dict[str, Any] | None


@dataclass(slots=True)
class Room:
    id: str
    competition_id: str
    participant_id: str | None
    round: int
    instance: str
    status: str
    start_sim: int
    end_sim: int
    sim: int
    started_at: int | None
    ended_at: int | None


@dataclass(slots=True)
class Entry:
    id: str
    participant_id: str
    round: int
    room_id: str
    account_id: str
    status: str
    state: EntryState
    evidence: Evidence
    result: dict[str, Any] | None
    started_at: int
    ended_at: int | None


def _comp(r: sqlite3.Row) -> Comp:
    return Comp(
        r["id"], r["slot"], _parse(r["fingerprint"], r["definition"]), r["fingerprint"], r["mode"],
        bool(r["ranked"]), r["owner_id"], r["season_id"], CS(r["status"]), r["opens_at"],
        r["checkin_at"], r["closes_at"], r["starts_at"], r["ends_at"], r["ended_at"],
        r["finalized_at"], r["round"], json.loads(r["data"]), r["created_at"],
    )  # fmt: skip


def _part(r: sqlite3.Row) -> Part:
    return Part(
        r["id"], r["competition_id"], r["user_id"], r["attempt"], PS(r["status"]), r["outcome"],
        json.loads(r["reason"]), r["registered_at"], r["checked_in_at"], r["started_at"],
        r["ended_at"], r["finalized_at"], None if r["score"] is None else Decimal(r["score"]),
        None if r["eligible"] is None else bool(r["eligible"]), r["place"],
        json.loads(r["result"]) if r["result"] else None,
        json.loads(r["report"]) if r["report"] else None,
    )  # fmt: skip


def _room(r: sqlite3.Row) -> Room:
    return Room(*(r[k] for k in Room.__slots__))


def _entry(r: sqlite3.Row) -> Entry:
    state = EntryState.from_json(json.loads(r["state"]))
    assert isinstance(state, EntryState)
    return Entry(
        r["id"], r["participant_id"], r["round"], r["room_id"], r["account_id"], r["status"], state,
        Evidence.from_json(json.loads(r["evidence"])),
        json.loads(r["result"]) if r["result"] else None, r["started_at"], r["ended_at"],
    )  # fmt: skip


def _in(values: Iterable[Any]) -> tuple[str, tuple[Any, ...]]:
    v = tuple(str(x) for x in values)
    return f"({','.join('?' * len(v))})", v


# ------------------------------------------------------------------------------- competitions
def insert(store: Store, c: Comp, code_hash: str | None = None) -> bool:
    """False when this slot was published before (publishing is repeatable)."""
    cur = store.execute(
        "INSERT OR IGNORE INTO competitions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            c.id, c.slot, c.d.id, c.d.version, c.fingerprint, dumps(c.d.model_dump(mode="json")),
            c.mode, int(c.ranked), c.owner_id, code_hash, c.season_id, c.status.value, c.opens_at,
            c.checkin_at, c.closes_at, c.starts_at, c.ends_at, c.ended_at, c.finalized_at, c.round,
            dumps(c.data), c.created_at,
        ),
    )  # fmt: skip
    return cur.rowcount > 0


def comp(store: Store, cid: str) -> Comp | None:
    r = store.row("SELECT * FROM competitions WHERE id = ?", (cid,))
    return None if r is None else _comp(r)


def comp_by_slot(store: Store, slot: str) -> Comp | None:
    r = store.row("SELECT * FROM competitions WHERE slot = ?", (slot,))
    return None if r is None else _comp(r)


def comp_by_code(store: Store, code_hash: str) -> Comp | None:
    r = store.row("SELECT * FROM competitions WHERE code_hash = ?", (code_hash,))
    return None if r is None else _comp(r)


def comps(
    store: Store, statuses: Iterable[CS] | None = None, where: str = "", args: tuple[Any, ...] = ()
) -> list[Comp]:
    sql, params = "SELECT * FROM competitions WHERE 1=1", args
    if where:
        sql += f" AND {where}"
    if statuses is not None:
        marks, vals = _in(x.value for x in statuses)
        sql += f" AND status IN {marks}"
        params = (*args, *vals)
    return [_comp(r) for r in store.rows(sql + " ORDER BY starts_at, id", params)]


def set_status(store: Store, c: Comp, new: CS, **columns: Any) -> None:
    lifecycle.check(c.status, new)
    c.status = new
    update(store, c, status=new.value, **columns)


def update(store: Store, c: Comp, **columns: Any) -> None:
    """Change columns of a competition; the definition and its fingerprint aren't among them."""
    allowed = {"status", "starts_at", "ends_at", "ended_at", "finalized_at", "round", "data"}
    assert columns.keys() <= allowed, columns.keys() - allowed
    for k, v in columns.items():
        if k != "status":
            setattr(c, k, v)
    vals = [dumps(v) if k == "data" else v for k, v in columns.items()]
    sets = ", ".join(f"{k} = ?" for k in columns)
    store.execute(f"UPDATE competitions SET {sets} WHERE id = ?", (*vals, c.id))


# ------------------------------------------------------------------------------ participants
def insert_part(store: Store, p: Part) -> None:
    store.execute(
        "INSERT INTO competition_participants (id, competition_id, user_id, attempt, status, "
        "registered_at, checked_in_at) VALUES (?,?,?,?,?,?,?)",
        (p.id, p.competition_id, p.user_id, p.attempt, p.status.value, p.registered_at,
         p.checked_in_at),
    )  # fmt: skip


def part(store: Store, pid: str) -> Part | None:
    r = store.row("SELECT * FROM competition_participants WHERE id = ?", (pid,))
    return None if r is None else _part(r)


def parts(store: Store, cid: str, unfinished: bool = False) -> list[Part]:
    only = "AND status NOT IN ('finalized', 'disqualified') " if unfinished else ""
    return [
        _part(r)
        for r in store.rows(
            f"SELECT * FROM competition_participants WHERE competition_id = ? {only}"
            "ORDER BY registered_at, id",
            (cid,),
        )
    ]


def parts_of(store: Store, user: str) -> list[Part]:
    return [
        _part(r)
        for r in store.rows(
            "SELECT * FROM competition_participants WHERE user_id = ? "
            "ORDER BY registered_at DESC, id DESC",
            (user,),
        )
    ]


def finalized_parts(store: Store, where: str = "", args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
    """Placed results of finalized participants with their competition (for leaderboards)."""
    return store.rows(
        "SELECT p.*, c.def_id, c.version, c.fingerprint, c.season_id, c.mode, c.definition "
        "FROM competition_participants p JOIN competitions c ON c.id = p.competition_id "
        "WHERE p.status = 'finalized' AND p.eligible = 1 AND c.ranked = 1 "
        + (f"AND {where} " if where else "")
        + "ORDER BY p.finalized_at, p.id",
        args,
    )


def move(store: Store, p: Part, new: PS, **columns: Any) -> None:
    lifecycle.check_participant(p.status, new)
    p.status = new
    update_part(store, p, status=new.value, **columns)


def update_part(store: Store, p: Part, **columns: Any) -> None:
    for k, v in columns.items():
        if k != "status":
            setattr(p, k, v)

    def raw(k: str, v: Any) -> Any:
        if k in ("reason", "result", "report"):
            return dumps(v)
        if isinstance(v, Decimal):
            return str(v)
        return int(v) if isinstance(v, bool) else v

    sets = ", ".join(f"{k} = ?" for k in columns)
    store.execute(
        f"UPDATE competition_participants SET {sets} WHERE id = ?",
        (*(raw(k, v) for k, v in columns.items()), p.id),
    )


# ------------------------------------------------------------------------- rooms and entries
def insert_room(store: Store, r: Room) -> None:
    store.execute(
        f"INSERT INTO competition_rooms ({', '.join(Room.__slots__)}) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        tuple(getattr(r, k) for k in Room.__slots__),
    )


def rooms(store: Store, cid: str | None = None, status: str | None = None) -> list[Room]:
    sql, args = "SELECT * FROM competition_rooms WHERE 1=1", []
    if cid is not None:
        sql += " AND competition_id = ?"
        args.append(cid)
    if status is not None:
        sql += " AND status = ?"
        args.append(status)
    return [_room(r) for r in store.rows(sql + " ORDER BY round, id", tuple(args))]


def room(store: Store, rid: str) -> Room | None:
    r = store.row("SELECT * FROM competition_rooms WHERE id = ?", (rid,))
    return None if r is None else _room(r)


def set_room(store: Store, rid: str, **columns: Any) -> None:
    sets = ", ".join(f"{k} = ?" for k in columns)
    store.execute(f"UPDATE competition_rooms SET {sets} WHERE id = ?", (*columns.values(), rid))


def insert_entry(store: Store, e: Entry) -> None:
    store.execute(
        "INSERT INTO competition_entries (id, participant_id, round, room_id, account_id, status, "
        "state, evidence, started_at) VALUES (?,?,?,?,?,?,?,?,?)",
        (e.id, e.participant_id, e.round, e.room_id, e.account_id, e.status,
         dumps(e.state.to_json()), dumps(e.evidence.to_json()), e.started_at),
    )  # fmt: skip


def entries(
    store: Store, *, participant: str | None = None, room_id: str | None = None
) -> list[Entry]:
    col, val = ("participant_id", participant) if participant else ("room_id", room_id)
    return [
        _entry(r)
        for r in store.rows(
            f"SELECT * FROM competition_entries WHERE {col} = ? ORDER BY round, started_at, id",
            (val,),
        )
    ]


def end_entry(store: Store, eid: str, status: str, result: dict[str, Any], now: int) -> None:
    store.execute(
        "UPDATE competition_entries SET status = ?, result = ?, ended_at = ? WHERE id = ?",
        (status, dumps(result), now, eid),
    )


def breaches(store: Store, participant_id: str) -> list[dict[str, Any]]:
    rows = store.rows(
        "SELECT b.*, e.round FROM competition_breaches b JOIN competition_entries e "
        "ON e.id = b.entry_id WHERE e.participant_id = ? ORDER BY e.round, b.seq, b.id",
        (participant_id,),
    )
    keep = ("id", "rule_id", "rule_type", "kind", "consequence", "sim_t", "created_at")
    return [
        {k: r[k] for k in keep} | {"round": r["round"] + 1, "audit": json.loads(r["audit"])}
        for r in rows
    ]


def equity(store: Store, entry_id: str, limit: int = 1500) -> list[dict[str, Any]]:
    """The equity curve, thinned to about ``limit`` points; the first and last are kept."""
    rows = store.rows(
        "SELECT t, equity, low, high, balance FROM competition_equity WHERE entry_id = ? "
        "ORDER BY t",
        (entry_id,),
    )
    step = max(1, -(-len(rows) // limit))
    picked = [r for i, r in enumerate(rows) if i % step == 0 or i == len(rows) - 1]
    return [dict(r) for r in picked]


# ------------------------------------------------------------------------------------- events
def add_event(store: Store, cid: str, type_: str, data: dict[str, Any], now: int) -> int:
    r = store.row(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM competition_events WHERE competition_id = ?",
        (cid,),
    )
    assert r is not None
    seq = int(r["n"])
    store.execute(
        "INSERT INTO competition_events VALUES (?,?,?,?,?)", (cid, seq, type_, dumps(data), now)
    )
    return seq


def events(store: Store, cid: str, after: int = 0, limit: int = 200) -> list[dict[str, Any]]:
    return [
        {"seq": r["seq"], "type": r["type"], "data": json.loads(r["data"]), "at": r["created_at"]}
        for r in store.rows(
            "SELECT * FROM competition_events WHERE competition_id = ? AND seq > ? "
            "ORDER BY seq LIMIT ?",
            (cid, after, limit),
        )
    ]
