"""What the pages show. Reading only: nothing here changes a record.

Rows about other people carry their public name and results, never a user id, account or trade.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from soba.broker.errors import invalid, not_found
from soba.competitions import awards, catalog, ranking, rating, repo, report
from soba.competitions import schema as s
from soba.competitions.lifecycle import CLOSED, CS, PS, RUNNING, UPCOMING, WAITING
from soba.competitions.repo import Comp, Part

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

DAY_MS = 86_400_000
RECENT = 40  # finished competitions kept in the catalogue view
BEGINNER_LESSONS = ("position-sizing", "stop-loss-take-profit", "drawdown")
LEVELS = {
    "practice": "Practice: no rating, no points, nothing to lose",
    "private": "Unranked: between people you know",
    "assessment": "Ranked assessment: alone, whenever you like, several attempts",
    "tournament": "Ranked competition: a fixed start and one attempt",
    "championship": "Advanced: several rounds and entry requirements",
    "duel": "Head-to-head: against one person, changes your rating",
}


class Views:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store

    @staticmethod
    def standing_row(r: dict[str, Any]) -> dict[str, Any]:
        """A standings row for everybody: without the internal user id."""
        return {k: v for k, v in r.items() if k != "user"}

    # ------------------------------------------------------------------------------- catalogue
    def _brief(
        self, c: Comp, mine: Part | None, count: int, live: bool | None = None
    ) -> dict[str, Any]:
        return catalog.card(c.d) | {
            "id": c.id,
            "status": c.status.value,
            "level": LEVELS[c.d.format],
            "opens_at": c.opens_at,
            "checkin_at": c.checkin_at,
            "closes_at": c.closes_at,
            "starts_at": c.starts_at,
            "ends_at": c.ends_at,
            "count": count,
            "season_id": c.season_id,
            "private": c.owner_id is not None,
            "mine": None
            if mine is None
            else {
                "participant_id": mine.id,
                "status": mine.status.value,
                "outcome": mine.outcome,
                "place": mine.place,
                "attempt": mine.attempt,
            },
        }

    def _counts(self, ids: list[str]) -> dict[str, int]:
        """People in a competition: who has a place now, or who started."""
        out: dict[str, int] = {}
        for i in range(0, len(ids), 500):
            part = ids[i : i + 500]
            for r in self.store.rows(
                "SELECT competition_id, COUNT(DISTINCT user_id) AS n FROM competition_participants "
                f"WHERE competition_id IN ({','.join('?' * len(part))}) AND "
                "(started_at IS NOT NULL OR status IN ('registered', 'checked_in', 'ready')) "
                "GROUP BY competition_id",
                tuple(part),
            ):
                out[r["competition_id"]] = int(r["n"])
        return out

    def catalog(self, user: str, f: dict[str, Any] | None = None) -> dict[str, Any]:
        f = f or {}
        now = self.svc.wall()
        cs = repo.comps(self.store, set(CS) - CLOSED, "mode != 'duel'")
        done = repo.comps(
            self.store, [CS.FINALIZED],
            "mode = 'live' AND owner_id IS NULL AND ended_at > ?", (now - 7 * DAY_MS,),
        )  # fmt: skip
        cs += sorted(done, key=lambda c: -(c.ended_at or 0))[:RECENT]
        mine: dict[str, Part] = {}
        for p in repo.parts_of(self.store, user):
            mine.setdefault(p.competition_id, p)
        cs = [c for c in cs if c.owner_id in (None, user) or c.id in mine]
        phase = {
            "upcoming": lambda c: c.status in UPCOMING,
            "running": lambda c: c.status in RUNNING,
            "finished": lambda c: c.status not in UPCOMING | RUNNING,
        }
        out = []
        for c in cs:
            d, own = c.d, mine.get(c.id)
            if (v := f.get("format")) and d.format != v:
                continue
            if (v := f.get("difficulty")) and d.difficulty != v:
                continue
            if (v := f.get("instrument")) and v not in d.instruments:
                continue
            if (v := f.get("ranked")) is not None and d.ranked != v:
                continue
            if (v := f.get("phase")) and (v not in phase or not phase[v](c)):
                continue
            if f.get("registered") and (own is None or own.outcome == "withdrawn"):
                continue
            if f.get("eligible") and not all(x["ok"] for x in self.svc.eligibility(user, d)):
                continue
            if (v := f.get("max_minutes")) and d.duration_ms > v * 60_000:
                continue
            if (v := (f.get("q") or "").strip().lower()) and v not in (
                f"{d.name} {d.summary} {' '.join(d.instruments)}".lower()
            ):
                continue
            out.append(c)
        n = self._counts([c.id for c in out])
        all_ = self.svc.official.values()
        return {
            "server_time": now,
            "items": [self._brief(c, mine.get(c.id), n.get(c.id, 0)) for c in out],
            "facets": {
                "formats": {k: v for k, v in s.FORMATS.items() if k != "duel"},
                "difficulties": sorted({d.difficulty for d in all_}),
                "instruments": sorted({x for d in all_ for x in d.instruments}),
            },
        }

    # ---------------------------------------------------------------------------------- detail
    def me(self, c: Comp, p: Part) -> dict[str, Any]:
        out: dict[str, Any] = {
            "participant_id": p.id,
            "status": p.status.value,
            "outcome": p.outcome,
            "reason": p.reason.get("message", ""),
            "attempt": p.attempt,
            "place": p.place,
            "score": None if p.score is None else str(p.score),
            "eligible": p.eligible,
            "registered_at": p.registered_at,
            "started_at": p.started_at,
            "ended_at": p.ended_at,
            "account_id": None,
            "market_id": None,
            "standing": None,
        }
        room = next(
            (r for r in self.svc.rooms.values() if r.comp_id == c.id and p.id in r.guards), None
        )
        if room is not None and p.status is PS.ACTIVE:
            g = room.guards[p.id]
            aid = next((a for a, x in self.svc.broker.account_guards.items() if x is g), None)
            out |= {"account_id": aid, "market_id": room.row.id, "standing": g.standing or None,
                    "end_sim": room.row.end_sim, "round": room.row.round + 1}  # fmt: skip
        return out

    def detail(self, user: str, c: Comp, invited: bool = False) -> dict[str, Any]:
        svc, now = self.svc, self.svc.wall()
        c = svc._get(c.id)
        ps = repo.parts(self.store, c.id)
        mine = [p for p in ps if p.user_id == user]
        last = mine[-1] if mine else None
        taken = sum(1 for p in ps if p.status in WAITING)
        need = svc.eligibility(user, c.d)
        fits = all(x["ok"] for x in need)
        open_ = c.status is CS.REGISTRATION_OPEN and now < c.closes_at
        waiting = last is not None and last.status in WAITING
        rows = []
        if c.status in UPCOMING and c.mode == "live":
            names = svc.people.publics([p.user_id for p in ps])
            rows = [
                names[p.user_id] | {"status": p.status.value, "me": p.user_id == user,
                                    "owner": p.user_id == c.owner_id}
                for p in ps if p.status in WAITING
            ]  # fmt: skip
        used = sum(1 for p in mine if p.outcome != "void")
        busy = svc.busy(user, c.starts_at, c.ends_at, c.id) if open_ and c.mode == "live" else None
        can = {
            "register": c.mode == "live" and open_ and fits and not waiting
            and taken < c.d.capacity.max and busy is None
            and (last is None or last.reason.get("code") != "removed"),
            "check_in": last is not None and last.status is PS.REGISTERED and open_
            and now >= c.checkin_at,
            "withdraw": (waiting and c.mode != "solo" and c.status is CS.REGISTRATION_OPEN)
            or (last is not None and last.status is PS.ACTIVE),
            "start": c.mode == "solo" and open_ and used < c.d.attempts
            and not c.data.get("closing") and now + c.d.duration_ms < c.closes_at
            and not any(p.status in (PS.READY, PS.ACTIVE) for p in mine),
            "cancel": c.owner_id == user and c.status in UPCOMING,
            "remove": c.owner_id == user and c.status in UPCOMING,
        }  # fmt: skip
        blocked = None
        if c.mode == "live" and open_ and not waiting and not can["register"]:
            blocked = (
                "You don't meet the requirements yet." if not fits
                else f"You are in {busy.d.name} at that time." if busy is not None
                else "All places are taken." if taken >= c.d.capacity.max
                else "The owner removed you."
            )  # fmt: skip
        rounds = [
            {"n": r.round + 1, "status": r.status, "started_at": r.started_at,
             "ended_at": r.ended_at}
            for r in repo.rooms(self.store, c.id)
        ] if c.mode != "solo" else []  # fmt: skip
        return self._brief(c, last, self._counts([c.id]).get(c.id, 0)) | {
            "definition": catalog.detail(c.d, c.status in CLOSED),
            "server_time": now,
            "ended_at": c.ended_at,
            "finalized_at": c.finalized_at,
            "taken": taken,
            "requirements": need,
            "eligible": fits,
            "can": can,
            "blocked": blocked,
            "participants": rows,
            "rounds_state": rounds,
            "round": c.round + 1,
            "next_at": c.data.get("next_at"),
            "canceled": c.data.get("why"),
            "me": self.me(c, last) if last else None,
            "attempts_used": used,
            "tries": [self.me(c, p) for p in mine] if c.mode == "solo" else [],
            "owner": c.owner_id == user,
            "code": c.data.get("code") if c.owner_id == user else None,
            "results": len([p for p in ps if p.status is PS.FINALIZED and p.place]),
            "events_seq": self._seq(c.id),
        }

    def _seq(self, cid: str) -> int:
        r = self.store.row(
            "SELECT COALESCE(MAX(seq), 0) AS n FROM competition_events WHERE competition_id = ?",
            (cid,),
        )
        return int(r["n"]) if r else 0

    def standings(self, user: str, c: Comp, offset: int = 0, limit: int = 50) -> dict[str, Any]:
        if not 1 <= limit <= 100 or offset < 0:
            raise invalid("invalid_page", "limit is 1 to 100 and offset at least 0")
        if c.mode == "solo":  # everybody has another market; the leaderboard compares them
            raise invalid("use_leaderboard", "Assessments are compared on their leaderboard")
        rows, at = self.svc.table(c)
        shown = [self.standing_row(r) | {"me": r["user"] == user} for r in rows]
        i = next((i for i, r in enumerate(shown) if r["me"]), None)
        return {
            "competition_id": c.id,
            "status": c.status.value,
            "provisional": c.status not in (CS.FINALIZED, CS.ARCHIVED),
            "at": at,
            "total": len(rows),
            "placed": sum(1 for r in rows if r["place"]),
            "offset": offset,
            "rows": shown[offset : offset + limit],
            "me": None if i is None else shown[i] | {"index": i},
        }

    def compare(self, user: str, c: Comp, a: str, b: str) -> dict[str, Any]:
        rows, _ = self.svc.table(c)
        x, y = (next((r for r in rows if r["handle"] == h), None) for h in (a, b))
        if x is None or y is None:
            raise not_found("participant")
        if x is y:
            raise invalid("same_participant", "Pick two different participants")
        if (y["place"] or 10**9, ranking.key(y)) < (x["place"] or 10**9, ranking.key(x)):
            x, y = y, x
        weights = catalog.detail(c.d)["scoring"]["components"]
        return report.compare(x, y, weights, c.status in (CS.FINALIZED, CS.ARCHIVED))

    def result(self, user: str, pid: str) -> dict[str, Any]:
        p = repo.part(self.store, pid)
        if p is None or p.user_id != user or p.started_at is None:
            raise not_found("result")
        if p.status is PS.ACTIVE:
            raise not_found("result yet: the competition is still running")
        c = self.svc._get(p.competition_id)
        out = report.build(self.svc, c, p)
        got = self._earned_in(user)
        return out | {"achievements": got.get(c.id, [])}

    # --------------------------------------------------------------------------------- history
    def _earned_in(self, user: str) -> dict[str, list[dict[str, Any]]]:
        """Earned competitive achievements by the competition whose result completed them."""
        facts = awards.facts(self.store, user)
        out: dict[str, list[dict[str, Any]]] = {}
        for a in self.svc.earned(user):
            refs = facts.get(a["ref"], [])
            if len(refs) >= a["count"]:
                row = {k: a[k] for k in ("id", "title")}
                out.setdefault(refs[a["count"] - 1], []).append(row)
        return out

    def history(self, user: str, f: dict[str, Any] | None = None) -> dict[str, Any]:
        f = f or {}
        got = self._earned_in(user)
        points = {
            r["competition_id"]: r["points"]
            for r in self.store.rows(
                "SELECT competition_id, points FROM competition_points WHERE user_id = ?", (user,)
            )
        }
        items = []
        for p in repo.parts_of(self.store, user):
            if p.started_at is None:
                continue
            c = self.svc._get(p.competition_id)
            at = p.ended_at or p.started_at
            if (v := f.get("season")) and c.season_id != v:
                continue
            if (v := f.get("mode")) and c.mode != v:
                continue
            if (v := f.get("instrument")) and v not in c.d.instruments:
                continue
            if (v := f.get("ranked")) is not None and c.ranked != v:
                continue
            if (v := f.get("outcome")) and p.outcome != v:
                continue
            if (v := f.get("since")) and at < v:
                continue
            if (v := f.get("until")) and at >= v:
                continue
            x = p.result or {}
            items.append(
                {
                    "participant_id": p.id,
                    "competition_id": c.id,
                    "name": c.d.name,
                    "mode": c.mode,
                    "format_name": s.FORMATS[c.d.format],
                    "ranked": c.ranked,
                    "instruments": c.d.instruments,
                    "season_id": c.season_id,
                    "attempt": p.attempt,
                    "at": at,
                    "status": p.status.value,
                    "outcome": p.outcome,
                    "place": p.place if c.mode != "solo" else None,
                    "of": report.placed(self.svc, c) if c.mode != "solo" else None,
                    "score": x.get("score"),
                    "return_pct": x.get("return_pct"),
                    "drawdown_pct": x.get("drawdown_pct"),
                    "rating": report.rating_change(self.svc, c, user) if c.mode == "duel" else None,
                    "points": points.get(c.id) if c.mode != "solo" or p.eligible else None,
                    "achievements": got.get(c.id, []),
                }
            )
        offset, limit = int(f.get("offset") or 0), int(f.get("limit") or 50)
        return {
            "total": len(items),
            "items": items[offset : offset + limit],
            "seasons": [{k: x[k] for k in ("id", "name")} for x in self.svc.seasons.all()],
        }

    def lessons_from(self, user: str) -> list[dict[str, Any]]:
        """What the Academy may reward or recommend: the latest finalized official
        results, oldest first."""
        out = []
        for p in reversed(repo.parts_of(self.store, user)[:20]):
            c = self.svc._get(p.competition_id)
            if p.status is not PS.FINALIZED or c.owner_id is not None or p.result is None:
                continue
            if p.outcome not in ("completed", "eliminated"):
                continue
            r = report.build(self.svc, c, p, curves=False)
            part = {x["id"]: float(x["score"] or 0) for x in p.result["components"]}
            valid = p.outcome == "completed" and bool(p.eligible)
            safe = part.get("drawdown", 0) >= 80 and part.get("compliance", 0) >= 95
            out.append(
                {
                    "participant_id": p.id,
                    "def_id": c.d.id,
                    "xp": c.d.xp,
                    "valid": valid,
                    "safe": valid and safe,
                    "recommendations": r["recommendations"],
                }
            )
        return out

    # -------------------------------------------------------------------------------- overview
    def overview(self, user: str) -> dict[str, Any]:
        svc, now = self.svc, self.svc.wall()
        season = svc.seasons.current()
        active: list[dict[str, Any]] = []
        waiting: list[dict[str, Any]] = []
        for p in repo.parts_of(self.store, user):
            if p.status in WAITING | {PS.ACTIVE}:
                c = svc._get(p.competition_id)
                row = self._brief(c, p, self._counts([c.id]).get(c.id, 0)) | {"me": self.me(c, p)}
                (active if p.status is PS.ACTIVE else waiting).append(row)
        return {
            "server_time": now,
            "me": svc.people.mine(user),
            "rating": svc.duels.overview(user),
            "season": season
            | {
                "standing": svc.boards.position(user, f"season:{season['id']}"),
                "results": svc.seasons.results(season["id"], user).get(user, []),
            },
            "active": active,
            "registered": sorted(waiting, key=lambda r: r["starts_at"]),
            "recent": self.history(user, {"limit": 5})["items"],
            "path": self.path(user),
            "unread": svc.people.notifications(user, 1)["unread"],
            "duel": svc.duels.status(user),
            "admin": user in svc.admins,
        }

    def path(self, user: str) -> dict[str, Any]:
        """The suggested way in. Nothing of it is required, and lessons never need a competition."""
        done = {
            r["format"]: int(r["n"])
            for r in self.store.rows(
                "SELECT json_extract(c.definition, '$.format') AS format, COUNT(*) AS n FROM "
                "competition_participants p JOIN competitions c ON c.id = p.competition_id WHERE "
                "p.user_id = ? AND p.status = 'finalized' AND p.outcome = 'completed' GROUP BY 1",
                (user,),
            )
        }
        known = self.svc.learned(user)
        steps = [
            {"id": "lessons", "title": "Read three short lessons",
             "text": "Position size, stop loss and drawdown are what the score is made of.",
             "lessons": [{"id": x, "done": x in known} for x in BEGINNER_LESSONS],
             "done": all(x in known for x in BEGINNER_LESSONS)},
            {"id": "practice", "title": "Try a practice run",
             "text": "Same screens and scoring, but nothing is ranked.",
             "done": bool(done.get("practice"))},
            {"id": "assessment", "title": "Take a ranked assessment",
             "text": "Alone and whenever you like. The best attempt counts.",
             "done": bool(done.get("assessment"))},
            {"id": "live", "title": "Join a live competition",
             "text": "Everybody starts at the same moment in the same market.",
             "done": bool(done.get("tournament") or done.get("championship"))},
        ]  # fmt: skip
        nxt = next((x["id"] for x in steps if not x["done"]), None)
        return {"steps": steps, "next": nxt}

    def method(self) -> dict[str, Any]:
        """Scoring, rating and divisions explained once, for the information pages."""
        return {
            "components": s.COMPONENTS,
            "weights": s.DEFAULT_WEIGHTS,
            "ties": [t for _, t in ranking.TIE_BREAKS],
            "rating": rating.MODEL,
            "divisions": rating.ladder(),
            "levels": LEVELS,
            "integrity": "Automatic checks only record observations. A person decides, with a "
            "reason, and you can appeal within 14 days.",
        }

    # --------------------------------------------------------------------------------- profile
    def profile(self, viewer: str, handle: str) -> dict[str, Any]:
        """The public page of a trader. Limited profiles show the name and picture only."""
        user = self.svc.people.by_handle(handle)
        row = self.svc.people.row(user)
        own = viewer == user
        base = self.svc.people.public(user) | {"me": own, "visibility": row["visibility"]}
        if row["visibility"] == "limited" and not own:
            return base | {"hidden": True}
        r = self.svc.duels.overview(user)
        best = None
        if r["best"] is not None:
            i = max(k for k, (_, low) in enumerate(rating.DIVISIONS) if r["best"] >= low or k == 0)
            best = rating.DIVISIONS[i][0]
        done = [
            x for x in self.history(user, {"ranked": True, "limit": 10_000})["items"]
            if x["status"] == "finalized" and x["outcome"] == "completed"
        ]  # fmt: skip
        sid = self.svc.seasons.current()["id"]
        season = self.svc.boards.position(user, f"season:{sid}")
        keep = ("name", "format_name", "at", "place", "of", "score", "mode")
        return base | {
            "hidden": False,
            "since": datetime.fromtimestamp(row["created_at"] / 1000, UTC).strftime("%Y-%m"),
            "division": r["division"]["label"],
            "rating": None if r["provisional"] else r["rating"],
            "matches": r["matches"],
            "wins": r["wins"],
            "losses": r["losses"],
            "draws": r["draws"],
            "highest_division": best,
            "competitions": len(done),
            "podiums": sum(1 for x in done if x["mode"] == "live" and (x["place"] or 99) <= 3),
            "recent": [{k: x[k] for k in keep} for x in done if x["place"] or x["mode"] == "solo"][
                :8
            ],
            "achievements": [
                {k: a[k] for k in ("id", "title", "description")} for a in self.svc.earned(user)
            ],
            "season": season and {"id": sid, "rank": season["rank"], "of": season["of"],
                                  "points": season["value"]},
        }  # fmt: skip
