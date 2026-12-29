"""Settings that other parts of SOBA keep: how to read and write them there.

Each part checks its own values again. No value is copied into the settings tables.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from soba.academy.service import Academy
from soba.analytics.service import Analytics
from soba.broker.errors import BrokerError
from soba.challenges.service import Challenges
from soba.coach.service import Coach
from soba.community.service import Community
from soba.competitions.service import Competitions
from soba.journal.service import Journal
from soba.settings.service import Owner, Unavailable
from soba.watchlists.service import WatchlistError, Watchlists


class Flat:
    """An owner with a flat dictionary of preferences."""

    def __init__(
        self,
        read: Callable[[str], dict[str, Any]],
        write: Callable[[str, dict[str, Any]], Any],
    ) -> None:
        self.read = read
        self.write = write


class Watch(Flat):
    def __init__(self, svc: Watchlists) -> None:
        def write(user: str, changes: dict[str, Any]) -> None:
            try:
                svc.update_prefs(user, changes)
            except WatchlistError as e:
                raise BrokerError(e.status, e.code, e.message) from None

        super().__init__(svc.prefs, write)


def challenge_prefs(svc: Challenges) -> Flat:
    return Flat(svc.prefs, lambda user, c: svc.set_prefs(user, svc.prefs(user) | c))


def academy_prefs(svc: Academy) -> Flat:
    return Flat(lambda user: dict(svc.profile(user)["prefs"]), svc.update_prefs)


class CompetitionPrefs:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc

    def read(self, user: str) -> dict[str, Any]:
        me = self.svc.people.mine(user)
        return {
            "visibility": me["visibility"],
            "prefs.toasts": me["prefs"]["toasts"],
            "prefs.assist": me["prefs"]["assist"],
        }

    def write(self, user: str, changes: dict[str, Any]) -> None:
        body: dict[str, Any] = {}
        if "visibility" in changes:
            body["visibility"] = changes["visibility"]
        prefs = {k[6:]: v for k, v in changes.items() if k.startswith("prefs.")}
        if prefs:
            body["prefs"] = prefs
        self.svc.people.update(user, body)


class CommunityPrefs:
    def __init__(self, svc: Community | None) -> None:
        self.svc = svc

    def _joined(self, user: str) -> Community:
        if self.svc is None:
            raise Unavailable("The Community isn't available right now.")
        if self.svc.people.row(user) is None:
            raise Unavailable("Join the Community first.")
        return self.svc

    def read(self, user: str) -> dict[str, Any]:
        svc = self._joined(user)
        r = svc.people.row(user)
        assert r is not None
        return (
            {"restricted": bool(r["restricted"])}
            | {f"privacy.{k}": v for k, v in svc.people.privacy(r).items()}
            | {f"notify.{k}": v for k, v in svc.notes.prefs(user).items()}
        )

    def write(self, user: str, changes: dict[str, Any]) -> None:
        svc = self._joined(user)
        body: dict[str, Any] = {}
        if "restricted" in changes:
            body["restricted"] = changes["restricted"]
        privacy = {k[8:]: v for k, v in changes.items() if k.startswith("privacy.")}
        if privacy:
            body["privacy"] = privacy
        if body:
            svc.people.update(user, body)
        notify = {k[7:]: v for k, v in changes.items() if k.startswith("notify.")}
        if notify:
            svc.notes.set_prefs(user, notify)


def owners(
    watch: Watchlists, journal: Journal, analytics: Analytics, academy: Academy,
    challenges: Challenges, competitions: Competitions, coach: Coach, community: Community | None,
) -> dict[str, Owner]:  # fmt: skip
    return {
        "watch": Watch(watch),
        "journal": Flat(journal.prefs, journal.update_prefs),
        "analytics": Flat(analytics.prefs, analytics.update_prefs),
        "academy": academy_prefs(academy),
        "challenges": challenge_prefs(challenges),
        "competition": CompetitionPrefs(competitions),
        "coach": Flat(coach.privacy.prefs, coach.privacy.update_prefs),
        "consent": Flat(coach.privacy.consents, coach.privacy.set_consents),
        "community": CommunityPrefs(community),
    }
