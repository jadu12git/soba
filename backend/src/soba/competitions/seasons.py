"""Seasons: calendar quarters (UTC) with their own points and a permanent archive.

Points for a placed, finalized result in a ranked competition with ``n`` placed participants:

    weight x (20 + 80 x (n - place) / (n - 1))        and weight x 20 when n = 1

Shared places get the same points. A ranked solo assessment gives ``weight x score`` of the best
attempt instead, because there is no field of simultaneous participants. A season's total is the
sum of the best :data:`COUNTED` competitions, so playing more never beats playing better. Points
never touch the head-to-head rating, and the rating isn't reset when a season ends.
"""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from soba.competitions import repo
from soba.competitions.guard import dumps
from soba.competitions.lifecycle import CLOSED, CS
from soba.competitions.ranking import places
from soba.competitions.repo import Comp, Part
from soba.competitions.scoring import q6

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

COUNTED = 5
WAIT_MS = 8 * 86_400_000  # a season is closed at the latest this long after its end
RULES = {
    "version": "season-1",
    "counted": COUNTED,
    "placed": "weight x (20 + 80 x (n - place) / (n - 1)); weight x 20 when n = 1",
    "assessment": "weight x score of the best attempt",
}


def quarter(ms: int) -> tuple[str, int, int]:
    d = datetime.fromtimestamp(ms / 1000, UTC)
    q = (d.month - 1) // 3
    a = datetime(d.year, 3 * q + 1, 1, tzinfo=UTC)
    b = datetime(d.year + (q == 3), (3 * q + 3) % 12 + 1, 1, tzinfo=UTC)
    return f"{d.year}-q{q + 1}", int(a.timestamp() * 1000), int(b.timestamp() * 1000)


def points(weight: Decimal, place: int, n: int) -> Decimal:
    share = Decimal(0) if n <= 1 else Decimal(n - place) / (n - 1)
    return q6(weight * (20 + 80 * share))


class Seasons:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store

    def current(self) -> dict[str, Any]:
        """The season of this moment; created the first time it is asked for."""
        now = self.svc.wall()
        sid, a, b = quarter(now)
        r = self.store.row("SELECT * FROM competition_seasons WHERE id = ?", (sid,))
        if r is None:
            last = self.store.row("SELECT MAX(number) AS n FROM competition_seasons")
            n = (last["n"] or 0) + 1 if last else 1
            self.store.execute(
                "INSERT OR IGNORE INTO competition_seasons (id, number, name, starts_at, ends_at, "
                "status, rules) VALUES (?,?,?,?,?,?,?)",
                (sid, n, f"Season {n:02d}", a, b, "active", dumps(RULES)),
            )
        return self.get(sid)

    def get(self, sid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM competition_seasons WHERE id = ?", (sid,))
        assert r is not None
        keep = ("id", "number", "name", "starts_at", "ends_at", "status", "archived_at")
        return {k: r[k] for k in keep} | {"rules": json.loads(r["rules"])}

    def all(self) -> list[dict[str, Any]]:
        return [
            self.get(r["id"])
            for r in self.store.rows("SELECT id FROM competition_seasons ORDER BY number DESC")
        ]

    # --------------------------------------------------------------------------------- points
    def award(self, c: Comp, ps: list[Part]) -> None:
        """Called when results become final. The primary key makes a repeat harmless."""
        if not c.ranked or c.season_id is None or c.d.season_weight == 0 or c.mode == "duel":
            return
        w = c.d.season_weight
        now = self.svc.wall()
        if c.mode == "solo":
            for p in ps:
                if not p.eligible or p.score is None:
                    continue
                pts = q6(w * p.score)
                detail = {"score": str(p.score), "weight": str(w), "attempt": p.attempt}
                old = self.store.row(
                    "SELECT points FROM competition_points WHERE season_id = ? AND user_id = ? "
                    "AND competition_id = ?",
                    (c.season_id, p.user_id, c.id),
                )
                if old is None or Decimal(old["points"]) < pts:
                    self._put(c, p.user_id, pts, detail, now)
            return
        placed = [p for p in ps if p.eligible and p.place is not None]
        for p in placed:
            assert p.place is not None
            pts = points(w, p.place, len(placed))
            detail = {"place": p.place, "of": len(placed), "weight": str(w)}
            self._put(c, p.user_id, pts, detail, now)

    def _put(self, c: Comp, user: str, pts: Decimal, detail: dict[str, Any], now: int) -> None:
        self.store.execute(
            "INSERT OR REPLACE INTO competition_points VALUES (?,?,?,?,?,?)",
            (c.season_id, user, c.id, str(pts), dumps(detail), now),
        )

    def recount(self, c: Comp) -> None:
        """After an upheld integrity decision: this competition's points again, from its places."""
        self.store.execute("DELETE FROM competition_points WHERE competition_id = ?", (c.id,))
        self.award(c, [p for p in repo.parts(self.store, c.id) if p.status.value == "finalized"])

    def results(self, sid: str, user: str | None = None) -> dict[str, list[dict[str, Any]]]:
        """Every user's results of a season, best first, the counted ones marked."""
        rows = self.store.rows(
            "SELECT s.*, c.def_id, json_extract(c.definition, '$.name') AS name "
            "FROM competition_points s JOIN competitions c ON c.id = s.competition_id "
            "WHERE s.season_id = ?" + (" AND s.user_id = ?" if user else ""),
            (sid, user) if user else (sid,),
        )
        by: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for r in rows:
            by[r["user_id"]].append(
                {
                    "competition_id": r["competition_id"],
                    "name": r["name"],
                    "points": r["points"],
                    "detail": json.loads(r["detail"]),
                    "at": r["created_at"],
                }
            )
        for mine in by.values():
            mine.sort(key=lambda x: (-Decimal(x["points"]), x["at"], x["competition_id"]))
            for i, x in enumerate(mine):
                x["counted"] = i < COUNTED
        return by

    def standings(self, sid: str) -> list[dict[str, Any]]:
        """Total of the counted results; ties: the best single result, then fewer results."""
        rows = []
        for user, mine in self.results(sid).items():
            counted = [Decimal(x["points"]) for x in mine if x["counted"]]
            rows.append(
                {
                    "user": user,
                    "points": sum(counted, Decimal(0)),
                    "best": counted[0],
                    "counted": len(counted),
                    "results": len(mine),
                }
            )
        ranked = places(rows, lambda r: (-r["points"], -r["best"], r["counted"]))
        return [r | {"rank": n} for n, r in ranked]

    # ----------------------------------------------------------------------------- transition
    def advance(self) -> None:
        """Open the current season; close earlier ones when all their results are final."""
        self.current()
        now = self.svc.wall()
        for r in self.store.rows(
            "SELECT * FROM competition_seasons WHERE status != 'archived' AND ends_at <= ?", (now,)
        ):
            if r["status"] == "active":
                self.store.execute(
                    "UPDATE competition_seasons SET status = 'finalizing' WHERE id = ?", (r["id"],)
                )
                for c in repo.comps(
                    self.store, [CS.REGISTRATION_OPEN], "season_id = ? AND mode = 'solo'",
                    (r["id"],),
                ):  # fmt: skip
                    self.svc.close_solo(c)
            open_ = [
                c
                for c in repo.comps(self.store, None, "season_id = ?", (r["id"],))
                if c.status not in CLOSED
            ]
            if open_ and now < r["ends_at"] + WAIT_MS:
                continue
            self._archive(r["id"], now)

    def _archive(self, sid: str, now: int) -> None:
        table = self.standings(sid)
        ratings = {x["user_id"]: x for x in self.store.rows("SELECT * FROM competition_ratings")}
        archive = [
            {
                "user": r["user"],
                "rank": r["rank"],
                "points": str(r["points"]),
                "best": str(r["best"]),
                "counted": r["counted"],
                "results": r["results"],
                "rating": round(ratings[r["user"]]["rating"]) if r["user"] in ratings else None,
            }
            for r in table
        ]
        with self.store.tx():
            self.store.execute(
                "UPDATE competition_seasons SET status = 'archived', archive = ?, archived_at = ? "
                "WHERE id = ? AND archive IS NULL",
                (dumps(archive), now, sid),
            )
            name = self.get(sid)["name"]
            for r in archive:
                self.svc.people.notify(
                    r["user"],
                    f"season:{sid}",
                    "season",
                    {"title": f"{name} is over",
                     "text": f"You finished {ordinal(r['rank'])} of {len(archive)} with "
                     f"{Decimal(r['points']):.1f} points.", "season": sid},
                )  # fmt: skip
        self.svc.boards.changed()
        for r in archive:
            self.svc.rewarded(r["user"])

    def archive(self, sid: str) -> list[dict[str, Any]] | None:
        r = self.store.row("SELECT archive FROM competition_seasons WHERE id = ?", (sid,))
        return json.loads(r["archive"]) if r is not None and r["archive"] else None


def ordinal(n: int) -> str:
    end = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{end}"
