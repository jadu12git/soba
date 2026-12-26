"""Which accounts belong to which competition, for the journal and the analytics.

Like challenge accounts they stay out of "all your accounts" unless asked for with a scope:

* ``competitions``: every competition account;
* ``contest:<competition id>``: one competition (all attempts of an assessment);
* ``entry:<participant id>``: one participation with all its rounds.
"""

from __future__ import annotations

from typing import Any

from soba.broker.store import Store

PERSONAL = "account_id NOT IN (SELECT account_id FROM competition_entries)"


def links(store: Store, user: str) -> dict[str, dict[str, Any]]:
    rows = store.rows(
        "SELECT e.account_id, e.round, e.room_id, p.id, p.competition_id, p.attempt, p.status, "
        "c.mode, c.starts_at, json_extract(c.definition, '$.name') AS name "
        "FROM competition_entries e JOIN competition_participants p ON p.id = e.participant_id "
        "JOIN competitions c ON c.id = p.competition_id WHERE p.user_id = ? "
        "ORDER BY e.started_at, e.round",
        (user,),
    )
    return {
        r["account_id"]: {
            "participant_id": r["id"],
            "competition_id": r["competition_id"],
            "name": r["name"],
            "attempt": r["attempt"],
            "mode": r["mode"],
            "status": r["status"],
            "round": r["round"] + 1,
            "market_id": r["room_id"],
            "starts_at": r["starts_at"],
        }
        for r in rows
    }


def group(store: Store, user: str, scope: str) -> tuple[list[str], str] | None:
    rows = links(store, user)
    if scope == "competitions":
        return list(rows), "All your competitions"
    kind, _, ref = scope.partition(":")
    key = {"entry": "participant_id", "contest": "competition_id"}.get(kind)
    ids = [a for a, x in rows.items() if key and x[key] == ref]
    if not ids:
        return None
    x = rows[ids[0]]
    more = f", attempt {x['attempt']}" if x["mode"] == "solo" and kind == "entry" else ""
    return ids, f"{x['name']}{more}"
