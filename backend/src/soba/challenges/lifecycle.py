"""The attempt life cycle as an explicit state machine.

``outcome`` (passed, failed, expired, withdrawn) is written once, when the attempt ends, and is
never changed. Archiving only files a finished attempt away; it keeps its outcome.
"""

from __future__ import annotations

from enum import StrEnum


class Status(StrEnum):
    CREATED = "created"  # record exists; account and market are being built
    READY = "ready"  # built; the market hasn't started moving
    ACTIVE = "active"
    SUSPENDED = "suspended"
    PHASE_COMPLETED = "phase_completed"
    AWAITING_NEXT = "awaiting_next_phase"
    PASSED = "passed"
    FAILED = "failed"
    EXPIRED = "expired"
    WITHDRAWN = "withdrawn"
    ARCHIVED = "archived"


S = Status
OUTCOMES = frozenset({S.PASSED, S.FAILED, S.EXPIRED, S.WITHDRAWN})
TERMINAL = OUTCOMES | {S.ARCHIVED}
RUNNING = frozenset({S.READY, S.ACTIVE, S.SUSPENDED})
OPEN = frozenset({S.CREATED, S.READY, S.ACTIVE, S.SUSPENDED, S.PHASE_COMPLETED, S.AWAITING_NEXT})
TRANSITIONS: dict[Status, frozenset[Status]] = {
    S.CREATED: frozenset({S.READY, S.WITHDRAWN}),
    S.READY: frozenset({S.ACTIVE, S.WITHDRAWN}),
    S.ACTIVE: frozenset(
        {S.SUSPENDED, S.PHASE_COMPLETED, S.PASSED, S.FAILED, S.EXPIRED, S.WITHDRAWN}
    ),
    S.SUSPENDED: frozenset({S.ACTIVE, S.PHASE_COMPLETED, S.PASSED, S.EXPIRED, S.WITHDRAWN}),
    S.PHASE_COMPLETED: frozenset({S.AWAITING_NEXT, S.PASSED, S.FAILED}),
    S.AWAITING_NEXT: frozenset({S.READY, S.EXPIRED, S.WITHDRAWN}),
    S.PASSED: frozenset({S.ARCHIVED}),
    S.FAILED: frozenset({S.ARCHIVED}),
    S.EXPIRED: frozenset({S.ARCHIVED}),
    S.WITHDRAWN: frozenset({S.ARCHIVED}),
    S.ARCHIVED: frozenset(),
}


class InvalidLifecycle(Exception):
    def __init__(self, old: Status, new: Status) -> None:
        super().__init__(f"a challenge that is {old.value} can't become {new.value}")
        self.old, self.new = old, new


def check(old: Status, new: Status) -> None:
    if new not in TRANSITIONS[old]:
        raise InvalidLifecycle(old, new)
