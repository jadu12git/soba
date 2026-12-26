"""Which accounts belong to which challenge, for the journal and the analytics.

Both leave challenge accounts out of "all your accounts" unless a scope asks for them. Besides an
account id (one phase), a scope can be:

* ``challenges``: every challenge account;
* ``challenge:<challenge id>``: every attempt of one challenge;
* ``attempt:<attempt id>``: every phase of one attempt.
"""

from __future__ import annotations

from typing import Any

from soba.broker.store import Store

# SQL condition on a table with an ``account_id`` column.
PERSONAL = "account_id NOT IN (SELECT account_id FROM challenge_phases)"


def is_group(scope: str | None) -> bool:
    return bool(scope) and (scope == "challenges" or ":" in str(scope))


def links(store: Store, user: str) -> dict[str, dict[str, Any]]:
    """Account id -> the attempt and phase it belongs to."""
    rows = store.rows(
        "SELECT p.account_id, p.market_id, p.idx, a.id, a.challenge_id, a.name, a.number, "
        "a.category, a.status FROM challenge_phases p "
        "JOIN challenge_attempts a ON a.id = p.attempt_id WHERE a.user_id = ? "
        "ORDER BY a.created_at, p.idx",
        (user,),
    )
    return {
        r["account_id"]: {
            "attempt_id": r["id"],
            "challenge_id": r["challenge_id"],
            "name": r["name"],
            "number": r["number"],
            "category": r["category"],
            "status": r["status"],
            "phase": r["idx"] + 1,
            "market_id": r["market_id"],
        }
        for r in rows
    }


def group(store: Store, user: str, scope: str) -> tuple[list[str], str] | None:
    """The accounts of a group scope and its label, or None when there is no such group."""
    rows = links(store, user)
    if scope == "challenges":
        return list(rows), "All your challenge attempts"
    kind, _, ref = scope.partition(":")
    key = {"attempt": "attempt_id", "challenge": "challenge_id"}.get(kind)
    ids = [aid for aid, x in rows.items() if key and x[key] == ref]
    if not ids:
        return None
    first = rows[ids[0]]
    if kind == "challenge":
        return ids, f"{first['name']}: all attempts"
    return ids, f"{first['name']}, attempt {first['number']}: all phases"
