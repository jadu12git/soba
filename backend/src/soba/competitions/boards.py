"""Leaderboards: finalized records, put in order.

Every board is computed from the tables of finalized results and kept in memory for a minute (or
until a result, name or decision changes). Nothing is stored that couldn't be computed again, so a
lost cache is only a slower first request. A board says how it is made, when it was made and how
many people are on it; it never shows somebody who doesn't qualify.

Movement compares with the places at the first moment of the current UTC day on which this server
was running (``competition_board_days``).
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from soba.broker.errors import invalid, not_found
from soba.competitions import rating, repo
from soba.competitions.ranking import key, places
from soba.competitions.rating import Rating
from soba.competitions.scoring import q6

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

TTL_MS = 60_000
RISK_LAST, RISK_MIN = 10, 3
BEST_OF = 3
FIRST_TRIES = 3
KEEP_DAYS = 8


@dataclass(slots=True)
class Board:
    id: str
    name: str
    group: str
    method: str
    value: str  # title of the main number
    columns: list[tuple[str, str]]  # further numbers: key, title
    built: int = 0
    rows: list[dict[str, Any]] = field(default_factory=list)  # user, rank, value, columns
    index: dict[str, int] = field(default_factory=dict)  # user -> position in rows


class Boards:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store
        self.cache: dict[str, Board] = {}
        self.builds = 0
        self._day = ""

    def changed(self) -> None:
        self.cache.clear()

    # ----------------------------------------------------------------------------- which ones
    def ids(self) -> list[str]:
        svc = self.svc
        out = ["rating", f"season:{svc.seasons.current()['id']}"]
        out += [f"assessment:{d.id}" for d in self._assessments()]
        out += [f"challenge:{c}" for c in self._challenges()]
        out += ["risk", *(f"instrument:{s}" for s in self._instruments())]
        return out

    def _assessments(self) -> list[Any]:
        return [d for d in self.svc.official.values() if d.mode == "solo" and d.ranked]

    def _instruments(self) -> list[str]:
        return sorted(
            {d.instruments[0] for d in self.svc.official.values()
             if d.ranked and d.mode != "duel" and len(d.instruments) == 1}
        )  # fmt: skip

    def _challenges(self) -> dict[str, Any]:
        return self.svc.challenges

    def listing(self) -> list[dict[str, Any]]:
        out = []
        for i in self.ids():
            b = self.board(i)
            out.append({"id": b.id, "name": b.name, "group": b.group, "total": len(b.rows)})
        return out

    # ------------------------------------------------------------------------------- building
    def board(self, bid: str) -> Board:
        now = self.svc.wall()
        b = self.cache.get(bid)
        if b is not None and 0 <= now - b.built < TTL_MS:
            return b
        kind, _, ref = bid.partition(":")
        make = {
            "rating": self._rating,
            "season": self._season,
            "assessment": self._assessment,
            "challenge": self._challenge,
            "risk": self._risk,
            "instrument": self._instrument,
        }.get(kind)
        if make is None or bool(ref) != (kind not in ("rating", "risk")):
            raise not_found("leaderboard")
        b = make(bid, ref)
        b.built = now
        b.index = {r["user"]: i for i, r in enumerate(b.rows)}
        self.cache[bid] = b
        self.builds += 1
        return b

    @staticmethod
    def _rank(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Rows carry their sort key under ``key``; equal keys share a rank."""
        out = []
        for n, r in places(rows, lambda r: r["key"]):
            del r["key"]
            out.append(r | {"rank": n})
        return out

    def _rating(self, bid: str, _: str) -> Board:
        now, rows = self.svc.wall(), []
        for r in self.store.rows("SELECT * FROM competition_ratings"):
            away = now - r["updated_at"]
            cur = rating.aged(Rating(r["rating"], r["rd"], r["volatility"]), away)
            if away > rating.INACTIVE_DAYS * rating.DAY_MS or rating.provisional(
                r["matches"], cur.rd
            ):
                continue
            rows.append(
                {
                    "user": r["user_id"],
                    "key": (-round(cur.rating, 6),),
                    "value": round(cur.rating),
                    "division": rating.division(cur, r["matches"])["name"],
                    "matches": r["matches"],
                    "rd": round(cur.rd),
                }
            )
        return Board(
            bid, "Global rating", "Rating",
            "The head-to-head rating (Glicko-2). It changes only through finished ranked matches. "
            f"Shown after {rating.PROVISIONAL_MATCHES} matches with a deviation of "
            f"{rating.PROVISIONAL_RD:.0f} or less; hidden after "
            f"{rating.INACTIVE_DAYS} days without a match.",
            "Rating", [("division", "Division"), ("matches", "Matches"), ("rd", "Deviation")],
            rows=self._rank(rows),
        )  # fmt: skip

    def _season(self, bid: str, sid: str) -> Board:
        r = self.store.row("SELECT * FROM competition_seasons WHERE id = ?", (sid,))
        if r is None:
            raise not_found("season")
        kept = self.svc.seasons.archive(sid)
        table = kept if kept is not None else self.svc.seasons.standings(sid)
        rows = [
            {
                "user": x["user"],
                "rank": x["rank"],
                "value": round(float(x["points"]), 1),
                "best": round(float(x["best"]), 1),
                "counted": x["counted"],
                "results": x["results"],
            }
            for x in table
        ]
        return Board(
            bid, f"{r['name']} standings", "Season",
            "The sum of the best 5 results of the season. A placed result in a ranked competition "
            "gives weight x (20 + 80 x share of the field behind you); an assessment gives weight "
            "x score of the best attempt. Ties: the best single result, then fewer results."
            + (" This season is archived and can't change." if kept is not None else ""),
            "Points",
            [("best", "Best result"), ("counted", "Counted"), ("results", "Results")],
            rows=rows,
        )  # fmt: skip

    @staticmethod
    def _numbers(r: sqlite3.Row) -> dict[str, Any]:
        x = json.loads(r["result"])
        return {k: x[k] for k in ("score", "drawdown_pct", "compliance", "return_pct")} | {
            "components": {c["id"]: c["score"] for c in x["components"]}
        }

    def _result_row(self, user: str, x: dict[str, Any], **more: Any) -> dict[str, Any]:
        return {
            "user": user,
            "key": key(x),
            "value": round(float(x["score"]), 1),
            "return_pct": round(float(x["return_pct"]), 2),
            "drawdown_pct": round(float(x["drawdown_pct"]), 2),
            "compliance": None if x["compliance"] is None else round(float(x["compliance"])),
        } | more

    def _assessment(self, bid: str, ref: str) -> Board:
        d = self.svc.official.get(ref)
        if d is None or d.mode != "solo" or not d.ranked:
            raise not_found("assessment")
        best: dict[str, dict[str, Any]] = {}
        tries: dict[str, int] = defaultdict(int)
        for r in repo.finalized_parts(
            self.store, "c.def_id = ? AND c.fingerprint = ?", (ref, d.fingerprint())
        ):
            x, u = self._numbers(r), r["user_id"]
            tries[u] += 1
            if u not in best or key(x) < key(best[u]):
                best[u] = x
        rows = [self._result_row(u, x, tries=tries[u]) for u, x in best.items()]
        return Board(
            bid, d.name, "Assessments",
            f"Everybody's best counted attempt under exactly these rules (version {d.version}). "
            "Each attempt runs in a market nobody has seen, from a common range of difficulty. "
            "Ties: smaller drawdown, higher compliance, higher return, otherwise a shared rank.",
            "Score",
            [("return_pct", "Return %"), ("drawdown_pct", "Drawdown %"),
             ("compliance", "Compliance"), ("tries", "Attempts")],
            rows=self._rank(rows),
        )  # fmt: skip

    def _challenge(self, bid: str, ref: str) -> Board:
        """Passing is compared first, then the educational score; profit is never compared."""
        d = self._challenges().get(ref)
        if d is None:
            raise not_found("challenge")
        rows_ = self.store.rows(
            "SELECT user_id, outcome, json_extract(report, '$.assessment.score') AS score, "
            "ended_at - started_at AS time FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY "
            "user_id ORDER BY number) AS nth FROM challenge_attempts WHERE challenge_id = ? AND "
            "fingerprint = ? AND official = 1 AND ended_at IS NOT NULL) WHERE nth <= ? AND "
            "outcome != 'withdrawn' AND score IS NOT NULL",
            (ref, d.fingerprint(), FIRST_TRIES),
        )
        best: dict[str, dict[str, Any]] = {}
        for r in rows_:
            passed = r["outcome"] == "passed"
            row = {
                "user": r["user_id"],
                "key": (not passed, -int(r["score"])),
                "value": int(r["score"]),
                "passed": "Yes" if passed else "No",
            }
            if r["user_id"] not in best or row["key"] < best[r["user_id"]]["key"]:
                best[r["user_id"]] = row
        return Board(
            bid, d.name, "Challenges",
            f"The best of everybody's first {FIRST_TRIES} finished attempts at this version. "
            "Passing counts first, then the challenge's own educational score. Profit isn't "
            "compared, and more attempts don't help.",
            "Score", [("passed", "Passed")], rows=self._rank(list(best.values())),
        )  # fmt: skip

    def _risk(self, bid: str, _: str) -> Board:
        by: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for r in repo.finalized_parts(self.store):
            by[r["user_id"]].append(self._numbers(r))
        rows = []
        for u, all_ in by.items():
            last = [
                x["components"] for x in all_
                if x["components"].get("drawdown") and x["components"].get("compliance")
            ][-RISK_LAST:]  # fmt: skip
            if len(last) < RISK_MIN:
                continue
            dd, co = (
                sum((Decimal(x[k]) for x in last), Decimal(0)) / len(last)
                for k in ("drawdown", "compliance")
            )
            value = q6((dd + co) / 2)
            rows.append(
                {
                    "user": u,
                    "key": (-value, -q6(co)),
                    "value": round(float(value), 1),
                    "drawdown": round(float(dd), 1),
                    "compliance": round(float(co), 1),
                    "results": len(last),
                }
            )
        return Board(
            bid, "Risk management", "Skills",
            f"The average of the drawdown and compliance parts over the last {RISK_LAST} ranked "
            f"results that count, with at least {RISK_MIN}. Return plays no part.",
            "Risk score",
            [("drawdown", "Drawdown"), ("compliance", "Compliance"), ("results", "Results")],
            rows=self._rank(rows),
        )  # fmt: skip

    def _instrument(self, bid: str, sym: str) -> Board:
        if sym not in self._instruments():
            raise not_found("instrument")
        by: dict[str, list[Decimal]] = defaultdict(list)
        for r in repo.finalized_parts(self.store, "c.mode != 'duel'"):
            markets = {
                s for x in json.loads(r["definition"])["rounds"] for s in x["market"]["instruments"]
            }
            if markets == {sym}:
                by[r["user_id"]].append(Decimal(json.loads(r["result"])["score"]))
        rows = []
        for u, scores in by.items():
            top = sorted(scores, reverse=True)[:BEST_OF]
            value = q6(sum(top, Decimal(0)) / BEST_OF)
            rows.append({"user": u, "key": (-value,), "value": round(float(value), 1),
                         "best": round(float(top[0]), 1), "results": len(scores)})  # fmt: skip
        return Board(
            bid, f"{sym} specialists", "Skills",
            f"The best {BEST_OF} scores in ranked competitions and assessments that trade only "
            f"{sym}, added and divided by {BEST_OF}. Fewer than {BEST_OF} results count, with 0 "
            "for the missing ones.",
            "Score", [("best", "Best score"), ("results", "Results")], rows=self._rank(rows),
        )  # fmt: skip

    # -------------------------------------------------------------------------------- reading
    def page(
        self, user: str, bid: str, offset: int = 0, limit: int = 50, q: str = "",
        division: str = "", members: set[str] | None = None,
    ) -> dict[str, Any]:  # fmt: skip
        """``members`` restricts a board to a set of people. It is what a friends leaderboard will
        use once friendships exist; until then no route offers it."""
        if not 1 <= limit <= 100 or offset < 0:
            raise invalid("invalid_page", "limit is 1 to 100 and offset at least 0")
        b = self.board(bid)
        rows = b.rows
        if members is not None:
            rows = [r for r in rows if r["user"] in members]
        if division:
            rows = [r for r in rows if r.get("division") == division]
        if q.strip():
            want = q.strip().lower()[:30]
            names = self.svc.people.publics([r["user"] for r in rows])
            rows = [r for r in rows if want in names[r["user"]]["name"].lower()]
        part = rows[offset : offset + limit]
        before = self._before(bid, [r["user"] for r in part] + [user])
        i = b.index.get(user)
        return {
            "id": b.id,
            "name": b.name,
            "group": b.group,
            "method": b.method,
            "value": b.value,
            "columns": [{"id": k, "title": t} for k, t in b.columns],
            "updated_at": b.built,
            "total": len(rows),
            "offset": offset,
            "limit": limit,
            "rows": self._shown(part, before, user),
            "me": None if i is None else self._shown([b.rows[i]], before, user)[0] | {"index": i},
            "divisions": [n for n, _ in rating.DIVISIONS] if bid == "rating" else [],
        }

    def _shown(
        self, rows: list[dict[str, Any]], before: dict[str, int], user: str
    ) -> list[dict[str, Any]]:
        names = self.svc.people.publics([r["user"] for r in rows])
        return [
            {k: v for k, v in r.items() if k != "user"}
            | names[r["user"]]
            | {"me": r["user"] == user,
               "move": before[r["user"]] - r["rank"] if r["user"] in before else None}
            for r in rows
        ]  # fmt: skip

    def position(self, user: str, bid: str) -> dict[str, Any] | None:
        b = self.board(bid)
        i = b.index.get(user)
        if i is None:
            return None
        return {k: v for k, v in b.rows[i].items() if k != "user"} | {"of": len(b.rows)}

    # ------------------------------------------------------------------------------- movement
    def _today(self) -> str:
        return datetime.fromtimestamp(self.svc.wall() / 1000, UTC).strftime("%Y-%m-%d")

    def _before(self, bid: str, users: list[str]) -> dict[str, int]:
        marks = ",".join("?" * len(users))
        return {
            r["user_id"]: r["rank"]
            for r in self.store.rows(
                "SELECT user_id, rank FROM competition_board_days WHERE board = ? AND day = ? "
                f"AND user_id IN ({marks})",
                (bid, self._today(), *users),
            )
        }

    def snapshot(self) -> None:
        """Remember today's first places, once a day."""
        day = self._today()
        if self._day == day:
            return
        with self.store.tx():
            if not self.store.row(
                "SELECT 1 FROM competition_board_days WHERE day = ? LIMIT 1", (day,)
            ):
                for bid in self.ids():
                    for r in self.board(bid).rows:
                        self.store.execute(
                            "INSERT OR IGNORE INTO competition_board_days VALUES (?,?,?,?)",
                            (bid, day, r["user"], r["rank"]),
                        )
                old = datetime.fromtimestamp(
                    self.svc.wall() / 1000 - KEEP_DAYS * 86_400, UTC
                ).strftime("%Y-%m-%d")
                self.store.execute("DELETE FROM competition_board_days WHERE day < ?", (old,))
        self._day = day
