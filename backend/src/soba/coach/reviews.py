"""Reviews of a practice day, a session or a week, written by fixed rules without any AI.

They use the same trades, checks and categories as the Journal and Analytics. The page shows them
when no language model is set up, and the coach reads the same review when it talks about a day. So
both always agree. A day without trades is a normal day.
"""

from __future__ import annotations

import json
import secrets
from collections import Counter
from collections.abc import Collection
from datetime import date, timedelta
from typing import TYPE_CHECKING, Any

from soba.analytics import common
from soba.analytics.dataset import TradeRow
from soba.analytics.filters import day_bounds
from soba.analytics.service import CELLS, _cell
from soba.coach.measures import MEASURES, priorities
from soba.journal import text as tx

if TYPE_CHECKING:
    from soba.coach.service import Coach

KINDS = ("day", "session", "week")
WRITTEN = ("objective", "stop_conditions", "restrictions", "observations", "lessons", "went_well",
           "went_poorly", "followed_plan", "respected_risk", "learned", "improve_next")  # fmt: skip


class Reviews:
    def __init__(self, svc: Coach) -> None:
        self.svc = svc
        self.store = svc.store

    # --------------------------------------------------------------------------------- content
    def build(
        self, user: str, kind: str, rid: str, journal: bool = True, hidden: Collection[str] = ()
    ) -> dict[str, Any]:
        if kind not in KINDS:
            raise tx.invalid("A review is of a day, a session or a week")
        if kind == "week":
            return self._week(user, rid)
        j = self.svc.journal
        rows = {t.entry_id: t for t in self.svc.all_trades(user)}
        if kind == "day":
            d = j.day(user, rid)
            title, written = f"Practice day {d['day']}", d["data"]
            listed = d["trades"]
        else:
            s = j.session(user, rid)
            if s["account_id"] in hidden:
                raise tx.JournalError(409, "running", "This belongs to a running event")
            day = j.day_of(s["started_at"], j._tz(user))
            title, written = f"Session of {day}", {"session": s["data"]}
            listed = s["trades"]
        tr = [rows[t["id"]] for t in listed if t["id"] in rows]
        tr = [t for t in tr if t.account_id not in hidden]
        out = {"kind": kind, "ref": rid, "title": title, **self.figures(tr)}
        words = {
            k: v
            for part in written.values()
            if isinstance(part, dict)
            for k, v in part.items()
            if k in WRITTEN and v
        }
        out["written"] = words if journal else None
        if not tr:
            out["summary"] = "No trades were closed. Deciding not to trade is a valid result" + (
                ", and you wrote down why." if words else ". A short note on why is worth having."
            )
        return out

    def figures(self, tr: list[TradeRow]) -> dict[str, Any]:
        """What the rules say about these trades."""
        st = common.stats(tr)
        cells = Counter(_cell(t) for t in tr)
        weak = priorities(tr)
        strong = [
            {"measure": k, "title": info["title"], "of": n}
            for k, info in MEASURES.items()
            if (n := sum(t.check(k) == "met" for t in tr))
            and not any(t.check(k) == "not_met" for t in tr)
        ]
        focus = None
        if weak:
            info = MEASURES[weak[0]["measure"]]
            focus = {
                "measure": weak[0]["measure"],
                "title": info["title"],
                "why": f"Not met in {weak[0]['of'] - weak[0]['met']} of {weak[0]['of']} trades.",
                "practice": info["practice"],
                "lesson": info["lesson"],
                "lesson_title": self.svc.academy.cat.lessons[info["lesson"]].title,
            }
        s = "" if len(tr) == 1 else "s"
        return {
            "trades": [
                {
                    "id": t.entry_id,
                    "label": f"Trade {t.symbol} {t.direction}",
                    "net": common.money(t.net),
                    "r": common.ratio(t.r),
                    "closed_at": t.closed_at,
                    "closed_sim": t.closed_sim,
                    "process": _cell(t),
                    "process_title": CELLS[_cell(t)],
                    "missed": [MEASURES[c["key"]]["title"] for c in t.checks
                               if c["result"] == "not_met" and c["key"] != "review_completed"],
                }
                for t in tr
            ],
            "summary": f"{len(tr)} trade{s}, net {st['net']} USD (virtual).",
            "stats": {k: st[k] for k in ("trades", "wins", "losses", "breakeven", "net", "costs",
                                         "win_rate", "expectancy", "avg_r", "sample")},
            "process": [{"key": k, "title": v, "trades": cells[k]} for k, v in CELLS.items()],
            "strengths": strong,
            "opportunities": weak,
            "focus": focus,
            "engine": "Written by fixed rules from your records, without AI.",
        }  # fmt: skip

    def _week(self, user: str, week: str) -> dict[str, Any]:
        w = self.svc.journal.week(user, week)
        tz = self.svc.journal._tz(user)
        first = date.fromisoformat(w["start_day"])
        lo, mid = day_bounds(first.isoformat(), tz), first + timedelta(days=7)
        hi, prev = day_bounds(mid.isoformat(), tz), day_bounds(
            (first - timedelta(days=7)).isoformat(), tz)  # fmt: skip
        rows = self.svc.practice_trades(user)
        now = [t for t in rows if lo <= t.closed_at < hi]
        before = [t for t in rows if prev <= t.closed_at < lo]
        lessons = [
            {"id": r["lesson_id"], "title": self.svc.academy.cat.lessons[r["lesson_id"]].title}
            for r in self.store.rows(
                "SELECT lesson_id FROM academy_progress WHERE user_id = ? AND completed_at >= ? "
                "AND completed_at < ?",
                (user, lo, hi),
            )
            if r["lesson_id"] in self.svc.academy.cat.lessons
        ]
        was = {p["measure"]: p for p in priorities(before)}
        changes = [
            {"title": p["title"], "this_week": f"{p['met']} of {p['of']}",
             "last_week": f"{was[p['measure']]['met']} of {was[p['measure']]['of']}"}
            for p in priorities(now) if p["measure"] in was
        ]  # fmt: skip
        out = {"kind": "week", "ref": week, "title": f"Week {week}", **self.figures(now)}
        if not now:
            out["summary"] = "No trades were closed this week. That is fine: there is no quota."
        return out | {
            "practice_dates": [first.isoformat(), (first + timedelta(days=6)).isoformat()],
            "dates_note": w["rule"],
            "sessions": w["sessions_completed"],
            "reviewed": w["reviewed"],
            "lessons": lessons,
            "previous": {"trades": len(before)},
            "changes": changes,
            "changes_note": None
            if len(now) >= 5 and len(before) >= 5
            else "Too few trades in one of the weeks to call a difference a change.",
            "plans": [
                {"id": p["id"], "objective": p["objective"], "text": p["progress"]["text"]}
                for p in self.svc.plans.active(user)
            ],
        }

    # ----------------------------------------------------------------------------------- saved
    def save(self, user: str, kind: str, rid: str) -> dict[str, Any]:
        data = self.build(user, kind, rid, hidden=self.svc.assistance(user).accounts)
        now = self.svc.wall()
        self.store.execute(
            "INSERT INTO coach_reviews VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, kind, ref) "
            "DO UPDATE SET data = excluded.data, created_at = excluded.created_at",
            (f"rev_{secrets.token_hex(8)}", user, kind, rid, json.dumps(data), now),
        )
        return data | {"created_at": now}

    def saved(self, user: str) -> list[dict[str, Any]]:
        return [
            json.loads(r["data"]) | {"created_at": r["created_at"]}
            for r in self.store.rows(
                "SELECT * FROM coach_reviews WHERE user_id = ? ORDER BY created_at DESC LIMIT 60",
                (user,),
            )
        ]

    def delete(self, user: str, kind: str, rid: str) -> None:
        self.store.execute(
            "DELETE FROM coach_reviews WHERE user_id = ? AND kind = ? AND ref = ?",
            (user, kind, rid),
        )
