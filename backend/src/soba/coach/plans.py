"""Improvement plans: one main goal, at most two others, measured by SOBA.

A plan starts only when you accept it (as proposed or changed). The baseline is measured at that
moment and never rewritten. Progress counts only trades that closed afterwards, with the same
measure, so the two numbers compare like with like. Fewer than five such trades is "not enough yet",
whatever they look like. Changes and finished plans are kept.
"""

from __future__ import annotations

import json
import secrets
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from soba.coach.measures import MEASURES, MIN_TRADES, baseline, measurable, measure
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.coach.service import Coach

DAY = 86_400_000
MAX_ACTIVE = 3


def _whole(lo: int, hi: int) -> Callable[[Any, str], int]:
    def check(v: Any, w: str) -> int:
        out = tx.rating(v, w, lo, hi)
        if out is None:
            raise tx.invalid(f"{w} is missing")
        return out

    return check


FIELDS: dict[str, Any] = {
    "objective": lambda v, w: tx.line(v, w, 200, True),
    "measure": lambda v, w: tx.choice(v, w, tuple(MEASURES)),
    "target_pct": _whole(50, 100),
    "trades": _whole(MIN_TRADES, 50),
    "review_days": _whole(3, 60),
    "practice": lambda v, w: tx.line(v, w, 400),
    "why": lambda v, w: tx.line(v, w, 400),
    "lesson": lambda v, w: tx.line(v, w, 80),
    "challenge": lambda v, w: tx.line(v, w, 80),
}


class Plans:
    def __init__(self, svc: Coach) -> None:
        self.svc = svc
        self.store = svc.store

    # --------------------------------------------------------------------------------- content
    def clean(self, body: dict[str, Any]) -> dict[str, Any]:
        """A valid plan with activities that exist. Unknown lessons or challenges are an error."""
        d: dict[str, Any] = tx.shape(body, FIELDS, "The plan")
        if not d.get("objective") or not d.get("measure"):
            raise tx.invalid("A plan needs an objective and a measure")
        info = MEASURES[d["measure"]]
        d = {
            "target_pct": 80,
            "trades": 10,
            "review_days": 14,
            "practice": info["practice"],
            "lesson": info["lesson"],
            "challenge": info["challenge"],
            **d,
        }
        if not self.svc.academy.cat.published(d["lesson"]):
            raise tx.invalid(f"There is no lesson {d['lesson']!r}")
        if d["challenge"] not in self.svc.challenges.official:
            raise tx.invalid(f"There is no challenge {d['challenge']!r}")
        return d

    def describe(self, d: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
        info = MEASURES[d["measure"]]
        return d | {
            "measure_title": info["title"],
            "kind": info["kind"],
            "lesson_title": self.svc.academy.cat.lessons[d["lesson"]].title,
            "challenge_title": self.svc.challenges.official[d["challenge"]].name,
            "baseline": base,
            "criteria": f"{info['title']} in at least {d['target_pct']}% of the next "
            f"{d['trades']} finished practice trades where this can be measured.",
        }

    def proposal(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        d = self.clean(body)
        return self.describe(d, baseline(d["measure"], self.svc.practice_trades(user)))

    # ----------------------------------------------------------------------------------- write
    def accept(self, user: str, body: dict[str, Any], primary: bool | None = None) -> str:
        d = self.clean(body)
        now, pid = self.svc.wall(), f"pln_{secrets.token_hex(8)}"
        with self.store.tx():
            rows = self._rows(user, "active")
            if len(rows) >= MAX_ACTIVE:
                raise tx.JournalError(
                    409,
                    "too_many_plans",
                    f"You have {MAX_ACTIVE} active plans. Finish or stop one first: a few goals at "
                    "a time work better than many.",
                )
            if any(json.loads(r["data"])["measure"] == d["measure"] for r in rows):
                raise tx.JournalError(409, "same_measure", "An active plan already measures this.")
            main = not rows if primary is None else primary
            if main:
                self.store.execute(
                    "UPDATE coach_plans SET primary_plan = 0 WHERE user_id = ? AND status = "
                    "'active'",
                    (user,),
                )
            base = baseline(d["measure"], self.svc.practice_trades(user))
            self.store.execute(
                "INSERT INTO coach_plans VALUES (?, ?, 'active', ?, ?, ?, '[]', ?, ?, NULL, NULL)",
                (pid, user, int(main), json.dumps(d), json.dumps(base), now,
                 now + d["review_days"] * DAY),
            )  # fmt: skip
            self.svc.audit(user, None, "plan", {"action": "accepted", "id": pid})
        return pid

    def change(self, user: str, pid: str, body: dict[str, Any]) -> dict[str, Any]:
        """Edit an active plan. The measure stays: another measure is another plan."""
        r = self._row(user, pid)
        if r["status"] != "active":
            raise tx.JournalError(409, "ended", "This plan has ended")
        old = json.loads(r["data"])
        if body.get("measure", old["measure"]) != old["measure"]:
            raise tx.invalid("The measure can't change. Stop this plan and start another one")
        now = self.svc.wall()
        d = self.clean(old | body)
        hist = [*json.loads(r["history"]), {"until": now, "data": old}]
        self.store.execute(
            "UPDATE coach_plans SET data = ?, history = ?, review_at = ? WHERE id = ?",
            (json.dumps(d), json.dumps(hist), r["created_at"] + d["review_days"] * DAY, pid),
        )
        self.svc.audit(user, None, "plan", {"action": "changed", "id": pid})
        return self.view(user, pid)

    def primary(self, user: str, pid: str) -> dict[str, Any]:
        with self.store.tx():
            self._row(user, pid)
            self.store.execute(
                "UPDATE coach_plans SET primary_plan = (id = ?) WHERE user_id = ? AND status = "
                "'active'",
                (pid, user),
            )
        return self.view(user, pid)

    def finish(self, user: str, pid: str, completed: bool) -> dict[str, Any]:
        v = self.view(user, pid)
        if v["status"] != "active":
            raise tx.JournalError(409, "ended", "This plan has already ended")
        if completed and v["progress"]["state"] != "reached":
            raise tx.JournalError(409, "not_reached", "The target isn't reached yet")
        with self.store.tx():
            self.store.execute(
                "UPDATE coach_plans SET status = ?, ended_at = ?, final = ? WHERE id = ?",
                ("completed" if completed else "abandoned", self.svc.wall(),
                 json.dumps(v["progress"]), pid),
            )  # fmt: skip
            self.svc.audit(user, None, "plan", {"action": "ended", "id": pid})
        return self.view(user, pid)

    # ------------------------------------------------------------------------------------ read
    def _rows(self, user: str, status: str | None = None) -> list[Any]:
        where, args = ("AND status = ?", (user, status)) if status else ("", (user,))
        return self.store.rows(
            f"SELECT * FROM coach_plans WHERE user_id = ? {where} ORDER BY status, primary_plan "
            "DESC, created_at DESC",
            args,
        )

    def _row(self, user: str, pid: str) -> Any:
        r = self.store.row("SELECT * FROM coach_plans WHERE id = ? AND user_id = ?", (pid, user))
        if r is None:
            raise tx.not_found("plan")
        return r

    def _progress(self, user: str, r: Any, d: dict[str, Any]) -> dict[str, Any]:
        """Trades that closed after you accepted, at most as many as the plan asks for."""
        since = [t for t in self.svc.practice_trades(user) if t.closed_at > r["created_at"]]
        found = measurable(d["measure"], since)[: d["trades"]]
        m = measure(d["measure"], found)
        done = m["of"] >= d["trades"]
        if not m["enough"]:
            state = "too_early"
            text = (
                f"{m['of']} of {d['trades']} trades so far. At least {MIN_TRADES} are needed "
                "before the number means anything."
            )
        elif done:
            ok = m["pct"] >= d["target_pct"]
            state = "reached" if ok else "missed"
            text = f"{m['met']} of {m['of']} trades met it ({m['pct']}%). The target was "
            text += f"{d['target_pct']}%."
        else:
            state = "running"
            text = f"{m['met']} of {m['of']} trades met it so far ({m['pct']}%)."
        exercises = self.store.row(
            "SELECT COUNT(*) AS n FROM coach_cards WHERE user_id = ? AND kind = 'exercise' AND "
            "status = 'answered' AND decided_at > ?",
            (user, r["created_at"]),
        )
        passed = any(
            a["outcome"] == "passed"
            for a in self.svc.challenges.history(user, challenge=d["challenge"])["attempts"]
        )
        return {
            "state": state,
            "text": text,
            "now": m,
            "wanted": d["trades"],
            "lesson_done": d["lesson"] in self.svc.academy.lessons_completed(user),
            "challenge_passed": passed,
            "exercises_done": exercises["n"] if exercises else 0,
        }

    def _view(self, user: str, r: Any) -> dict[str, Any]:
        d = json.loads(r["data"])
        out = self.describe(d, json.loads(r["baseline"]))
        return out | {
            "id": r["id"],
            "status": r["status"],
            "primary": bool(r["primary_plan"]),
            "created_at": r["created_at"],
            "review_at": r["review_at"],
            "review_due": r["status"] == "active" and self.svc.wall() >= r["review_at"],
            "ended_at": r["ended_at"],
            "changes": len(json.loads(r["history"])),
            "progress": json.loads(r["final"]) if r["final"] else self._progress(user, r, d),
        }

    def view(self, user: str, pid: str) -> dict[str, Any]:
        return self._view(user, self._row(user, pid))

    def all(self, user: str) -> list[dict[str, Any]]:
        return [self._view(user, r) for r in self._rows(user)]

    def active(self, user: str, records: bool = True) -> list[dict[str, Any]]:
        """For the coach. Without permission to read trades: the goals, not the numbers."""
        out = [self._view(user, r) for r in self._rows(user, "active")]
        if not records:
            for p in out:
                p["baseline"] = p["progress"] = "Not allowed to read trades."
        return out
