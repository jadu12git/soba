"""Head-to-head: finding an opponent, the match and the rating.

Matchmaking only ever pairs two real people who are waiting now. The allowed rating difference
starts at :data:`RANGE` and grows by :data:`GROW` for every second waited, up to :data:`RANGE_MAX`;
of all possible pairs the closest ratings go first. When nobody is there, nobody is offered: there
are no bots. A browser that stops asking (:data:`PRESENCE_MS`) leaves the queue.

The result: a valid result beats one that isn't (loss limit, withdrawal, not enough trading). Two
valid results are compared like in any ranking; if they are equal in everything it is a draw. When
neither is valid there is no contest and no rating changes.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from soba.broker.errors import conflict, invalid, not_found
from soba.competitions import ranking, rating, repo
from soba.competitions.guard import dumps
from soba.competitions.lifecycle import CS, PS
from soba.competitions.rating import Rating
from soba.competitions.repo import Comp, Part

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

RANGE, GROW, RANGE_MAX = 150.0, 15.0, 1200.0
PRESENCE_MS = 30_000
LEAD_MS = 15_000  # between the pairing and the start
PAIR_MS = 86_400_000
PAIR_MAX = 3  # rated matches between the same two people in 24 hours


@dataclass(slots=True)
class Waiting:
    user: str
    def_id: str
    fingerprint: str
    since: int
    seen: int


class Duels:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store
        self.queue: dict[str, Waiting] = {}

    # --------------------------------------------------------------------------------- rating
    def rating_row(self, user: str) -> sqlite3.Row | None:
        return self.store.row("SELECT * FROM competition_ratings WHERE user_id = ?", (user,))

    def _rating(self, user: str) -> tuple[Rating, int]:
        """The rating as of now: a pause has widened its deviation."""
        r = self.rating_row(user)
        if r is None:
            return Rating(), 0
        base = Rating(r["rating"], r["rd"], r["volatility"])
        return rating.aged(base, self.svc.wall() - r["updated_at"]), r["matches"]

    def overview(self, user: str) -> dict[str, Any]:
        r = self.rating_row(user)
        now, n = self._rating(user)
        last = self.store.row(
            "SELECT * FROM competition_rating_history WHERE user_id = ? ORDER BY number DESC "
            "LIMIT 1",
            (user,),
        )
        change = None
        if last is not None:
            a, b = json.loads(last["after"]), json.loads(last["before"])
            change = round(a["rating"] - b["rating"], 1)
        return {
            "rating": round(now.rating) if n else None,
            "rd": round(now.rd) if n else None,
            "matches": n,
            "wins": r["wins"] if r else 0,
            "losses": r["losses"] if r else 0,
            "draws": r["draws"] if r else 0,
            "best": round(r["best"]) if r and r["best"] is not None else None,
            "last_change": change,
            "provisional": rating.provisional(n, now.rd),
            "division": rating.division(now, n),
            "inactive": bool(
                r and self.svc.wall() - r["updated_at"] > rating.INACTIVE_DAYS * rating.DAY_MS
            ),
        }

    def history(self, user: str, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM competition_rating_history WHERE user_id = ? ORDER BY number DESC "
            "LIMIT ?",
            (user, limit),
        )
        names = self.svc.people.publics([r["opponent_id"] for r in rows])
        out = []
        for r in rows:
            a, b, o = (json.loads(r[k]) for k in ("before", "after", "opponent"))
            out.append(
                {
                    "number": r["number"],
                    "competition_id": r["competition_id"],
                    "opponent": names[r["opponent_id"]] | {"rating": round(o["rating"])},
                    "outcome": {1.0: "win", 0.5: "draw", 0.0: "loss"}[r["outcome"]],
                    "before": round(a["rating"], 1),
                    "after": round(b["rating"], 1),
                    "change": round(b["rating"] - a["rating"], 1),
                    "rd": round(b["rd"], 1),
                    "at": r["created_at"],
                }
            )
        return out

    # ---------------------------------------------------------------------------- matchmaking
    def status(self, user: str) -> dict[str, Any]:
        now = self.svc.wall()
        w = self.queue.get(user)
        if w is not None:
            w.seen = now
        match = None
        for p in repo.parts_of(self.store, user)[:5]:
            c = repo.comp(self.store, p.competition_id)
            if c and c.mode == "duel" and p.status in (PS.READY, PS.ACTIVE):
                match = c.id
                break
        return {
            "waiting": w is not None,
            "def_id": w.def_id if w else None,
            "since": w.since if w else None,
            "range": round(self._range(w, now)) if w else None,
            "others": sum(1 for x in self.queue.values() if x.user != user),
            "match": match,
            "server_time": now,
        }

    def join(self, user: str, def_id: str, fingerprint: str, accept: bool) -> dict[str, Any]:
        d = self.svc.official.get(def_id)
        if d is None or d.format != "duel" or d.status != "published":
            raise not_found("format")
        if fingerprint != d.fingerprint():
            raise conflict("rules_changed", "The rules have changed. Read them again")
        if not accept:
            raise invalid("confirmation_required", "Confirm that you have read the rules")
        now = self.svc.wall()
        with self.svc.broker.lock:
            other = self.svc.busy(user, now, now + LEAD_MS + d.duration_ms + 120_000)
            if other is not None:
                if other.mode == "duel":
                    return self.status(user)
                raise conflict("overlap", f"You are in {other.d.name} at that time")
            old = self.queue.get(user)
            since = old.since if old and old.def_id == def_id else now
            self.queue[user] = Waiting(user, def_id, fingerprint, since, now)
        self.match()
        return self.status(user)

    def leave(self, user: str) -> dict[str, Any]:
        self.queue.pop(user, None)
        return self.status(user)

    @staticmethod
    def _range(w: Waiting, now: int) -> float:
        return min(RANGE_MAX, RANGE + GROW * (now - w.since) / 1000)

    def _pairings(self, a: str, b: str) -> int:
        r = self.store.row(
            "SELECT COUNT(*) AS n FROM competition_participants x JOIN competition_participants y "
            "ON y.competition_id = x.competition_id JOIN competitions c ON c.id = "
            "x.competition_id WHERE c.mode = 'duel' AND x.user_id = ? AND y.user_id = ? AND "
            "c.created_at > ?",
            (a, b, self.svc.wall() - PAIR_MS),
        )
        return int(r["n"]) if r else 0

    def match(self) -> list[str]:
        """Pair whoever fits. Returns the ids of the new matches."""
        now = self.svc.wall()
        with self.svc.broker.lock:
            for u in [u for u, w in self.queue.items() if now - w.seen > PRESENCE_MS]:
                del self.queue[u]
            wait = sorted(self.queue.values(), key=lambda w: (w.since, w.user))
            rated = {w.user: self._rating(w.user)[0].rating for w in wait}
            pairs = []
            for i, a in enumerate(wait):
                for b in wait[i + 1 :]:
                    gap = abs(rated[a.user] - rated[b.user])
                    # Both must accept the distance, so nobody gets a far opponent early.
                    fits = gap <= min(self._range(a, now), self._range(b, now))
                    if a.def_id == b.def_id and fits:
                        pairs.append((gap, a.since + b.since, a.user, b.user))
            made: list[str] = []
            used: set[str] = set()
            for _, _, ua, ub in sorted(pairs):
                if used & {ua, ub} or self._pairings(ua, ub) >= PAIR_MAX:
                    continue
                used |= {ua, ub}
                made.append(self._create(self.queue.pop(ua), self.queue.pop(ub), now))
        return made

    def _create(self, a: Waiting, b: Waiting, now: int) -> str:
        svc, d = self.svc, self.svc.official[a.def_id]
        start = now + LEAD_MS
        with self.store.tx():
            c = svc._insert(
                d, f"{d.id}:{now}:{a.user}:{b.user}", now, now, now, start, start + d.duration_ms,
                status=CS.SCHEDULED,
            )  # fmt: skip
            for w in (a, b):
                p = svc._new_part(c, w.user, 1, now, now, PS.READY)
                repo.insert_part(self.store, p)
                svc._note(c, p, "match", "matches", "Opponent found",
                          f"{d.name} starts in {LEAD_MS // 1000} seconds.")  # fmt: skip
        svc._prepare(c, 0)
        for w in (a, b):
            svc.push_user(w.user, "match_found", {"competition_id": c.id, "starts_at": start})
        return c.id

    # --------------------------------------------------------------------------------- result
    @staticmethod
    def verdict(a: Part, b: Part) -> float | None:
        """1, 0.5 or 0 for ``a``; None = no contest."""
        if a.outcome == "disqualified" or b.outcome == "disqualified":
            if a.outcome == b.outcome:
                return None
            return 0.0 if a.outcome == "disqualified" else 1.0
        # Leaving or breaking the limit decides the match, whatever the other did so far.
        out_a, out_b = (x.outcome in ("withdrawn", "eliminated") for x in (a, b))
        if out_a or out_b:
            return None if out_a and out_b else (0.0 if out_a else 1.0)
        if not a.eligible and not b.eligible:
            return None
        if not (a.eligible and b.eligible):
            return 1.0 if a.eligible else 0.0
        ka, kb = ranking.key(a.result or {}), ranking.key(b.result or {})
        return 0.5 if ka == kb else (1.0 if ka < kb else 0.0)

    def rate(self, c: Comp, ps: list[Part]) -> None:
        """Both ratings from the values before the match. Runs in the finalizing transaction, and
        the primary key (user, competition) refuses a second update."""
        if len(ps) != 2 or not c.ranked:
            return
        a, b = ps
        res = self.verdict(a, b)
        text = {1.0: "You won", 0.5: "A draw", 0.0: "You lost", None: "No contest"}
        old = {p.user_id: self._rating(p.user_id) for p in ps}
        names = self.svc.people.publics([a.user_id, b.user_id])
        for p, o, s in ((a, b, res), (b, a, None if res is None else 1 - res)):
            against = f"against {names[o.user_id]['name']}"
            if s is None or self.integrity_void(c):
                self.svc._note(c, p, "final", "matches", f"{text[None]} {against}",
                               "The match doesn't change either rating.")  # fmt: skip
                continue
            (mine, n), (other, _) = old[p.user_id], old[o.user_id]
            new = rating.update(mine, other, s)
            now = self.svc.wall()
            cur = self.store.execute(
                "INSERT OR IGNORE INTO competition_rating_history VALUES (?,?,?,?,?,?,?,?,?)",
                (p.user_id, c.id, n + 1, o.user_id, s, dumps(mine.to_json()),
                 dumps(new.to_json()), dumps(other.to_json()), now),
            )  # fmt: skip
            if cur.rowcount == 0:
                continue
            r = self.rating_row(p.user_id)
            settled = not rating.provisional(n + 1, new.rd)
            best = r["best"] if r else None
            if settled:
                best = new.rating if best is None else max(best, new.rating)
            self.store.execute(
                "INSERT OR REPLACE INTO competition_ratings VALUES (?,?,?,?,?,?,?,?,?,?)",
                (p.user_id, new.rating, new.rd, new.vol, n + 1,
                 (r["wins"] if r else 0) + (s == 1), (r["losses"] if r else 0) + (s == 0),
                 (r["draws"] if r else 0) + (s == 0.5), best, now),
            )  # fmt: skip
            diff = new.rating - mine.rating
            self.svc._note(c, p, "final", "matches", f"{text[s]} {against}",
                           f"Rating {mine.rating:.0f} to {new.rating:.0f} "
                           f"({diff:+.0f}).")  # fmt: skip
            before, after = rating.division(mine, n), rating.division(new, n + 1)
            if before["label"] != after["label"]:
                order = ["Provisional", *(x for x, _ in rating.DIVISIONS)]
                up = (order.index(after["name"] or "Provisional"), new.rating) > (
                    order.index(before["name"] or "Provisional"), mine.rating)  # fmt: skip
                self.svc._note(
                    c, p, "division", "rating",
                    f"{'Promoted to' if up else 'You are now in'} {after['label']}",
                    f"Your rating is {new.rating:.0f}. The division always follows the rating.",
                )  # fmt: skip

    def integrity_void(self, c: Comp) -> bool:
        """A review that ran out undecided: the result stands, the ratings stay as they were."""
        return self.svc.integrity.expired(c.id)
