"""The two state machines: a competition's and a participant's.

Every change goes through :func:`check` (or :func:`check_participant`), so a repeated or late
event can't move anything backwards. How a participation ended is a separate, permanent field
(``outcome``): a finalized participant still shows whether they completed, were eliminated by a
loss limit, withdrew or were disqualified. Losing is none of those: it is a completed result.
"""

from __future__ import annotations

from enum import StrEnum


class CS(StrEnum):
    DRAFT = "draft"
    PUBLISHED = "published"
    REGISTRATION_OPEN = "registration_open"
    REGISTRATION_CLOSED = "registration_closed"
    SCHEDULED = "scheduled"
    STARTING = "starting"
    ACTIVE = "active"
    PAUSED = "paused_by_system"
    ENDED = "ended"
    UNDER_REVIEW = "under_review"
    FINALIZED = "finalized"
    CANCELED = "canceled"
    ARCHIVED = "archived"


class PS(StrEnum):
    REGISTERED = "registered"
    CHECKED_IN = "checked_in"
    READY = "ready"
    ACTIVE = "active"
    COMPLETED = "completed"
    WITHDRAWN = "withdrawn"
    ELIMINATED = "eliminated"
    DISQUALIFIED = "disqualified"
    UNDER_REVIEW = "under_review"
    FINALIZED = "finalized"


def _f[T: StrEnum](*x: T) -> frozenset[T]:
    return frozenset(x)


COMPETITION: dict[CS, frozenset[CS]] = {
    CS.DRAFT: _f(CS.PUBLISHED, CS.CANCELED),
    CS.PUBLISHED: _f(CS.REGISTRATION_OPEN, CS.CANCELED),
    # A solo assessment stays open: everyone starts when they like, until the season ends.
    CS.REGISTRATION_OPEN: _f(CS.REGISTRATION_CLOSED, CS.CANCELED, CS.ENDED),
    CS.REGISTRATION_CLOSED: _f(CS.SCHEDULED, CS.CANCELED),
    CS.SCHEDULED: _f(CS.STARTING, CS.CANCELED),
    CS.STARTING: _f(CS.ACTIVE, CS.CANCELED),
    CS.ACTIVE: _f(CS.PAUSED, CS.ENDED, CS.CANCELED),
    CS.PAUSED: _f(CS.ACTIVE, CS.CANCELED, CS.ENDED),
    CS.ENDED: _f(CS.UNDER_REVIEW, CS.FINALIZED, CS.CANCELED),
    CS.UNDER_REVIEW: _f(CS.FINALIZED, CS.CANCELED),
    CS.FINALIZED: _f(CS.ARCHIVED),
    CS.CANCELED: _f(CS.ARCHIVED),
    CS.ARCHIVED: _f(),
}
PARTICIPANT: dict[PS, frozenset[PS]] = {
    PS.REGISTERED: _f(PS.CHECKED_IN, PS.WITHDRAWN, PS.DISQUALIFIED, PS.FINALIZED),
    PS.CHECKED_IN: _f(PS.READY, PS.WITHDRAWN, PS.DISQUALIFIED, PS.FINALIZED),
    PS.READY: _f(PS.ACTIVE, PS.WITHDRAWN, PS.DISQUALIFIED, PS.FINALIZED),
    PS.ACTIVE: _f(PS.COMPLETED, PS.WITHDRAWN, PS.ELIMINATED, PS.DISQUALIFIED, PS.FINALIZED),
    PS.COMPLETED: _f(PS.UNDER_REVIEW, PS.FINALIZED, PS.DISQUALIFIED),
    PS.WITHDRAWN: _f(PS.UNDER_REVIEW, PS.FINALIZED, PS.DISQUALIFIED),
    PS.ELIMINATED: _f(PS.UNDER_REVIEW, PS.FINALIZED, PS.DISQUALIFIED),
    PS.UNDER_REVIEW: _f(PS.FINALIZED, PS.DISQUALIFIED),
    PS.DISQUALIFIED: _f(PS.FINALIZED),
    PS.FINALIZED: _f(PS.DISQUALIFIED),  # only an upheld integrity decision, audited
}
CLOSED = _f(CS.FINALIZED, CS.CANCELED, CS.ARCHIVED)
UPCOMING = _f(CS.PUBLISHED, CS.REGISTRATION_OPEN, CS.REGISTRATION_CLOSED, CS.SCHEDULED)
RUNNING = _f(CS.STARTING, CS.ACTIVE, CS.PAUSED)
WAITING = _f(PS.REGISTERED, PS.CHECKED_IN, PS.READY)


class InvalidTransition(Exception):
    pass


def check(old: CS, new: CS) -> None:
    if new not in COMPETITION[old]:
        raise InvalidTransition(f"a competition that is {old.value} can't become {new.value}")


def check_participant(old: PS, new: PS) -> None:
    if new not in PARTICIPANT[old]:
        raise InvalidTransition(f"a participant who is {old.value} can't become {new.value}")
