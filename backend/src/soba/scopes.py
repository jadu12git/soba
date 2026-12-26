"""Accounts that belong to a challenge or a competition, seen from the journal and the analytics.

Both leave these accounts out of "all your accounts" unless a scope asks for them; the scopes are
described in ``challenges/links.py`` and ``competitions/links.py``.
"""

from __future__ import annotations

from soba.broker.store import Store
from soba.challenges import links as challenges
from soba.competitions import links as competitions

# SQL condition on a table with an ``account_id`` column: practice accounts only.
PERSONAL = f"{challenges.PERSONAL} AND {competitions.PERSONAL}"
SPECIAL = ("challenge", "competitive")  # account types


def is_group(scope: str | None) -> bool:
    return bool(scope) and (scope in ("challenges", "competitions") or ":" in str(scope))


def group(store: Store, user: str, scope: str) -> tuple[list[str], str] | None:
    """The accounts of a group scope and its label, or None when there is no such group."""
    if scope == "competitions" or scope.partition(":")[0] in ("entry", "contest"):
        return competitions.group(store, user, scope)
    return challenges.group(store, user, scope)
