"""How much the coach is used, and the limits.

Limits are in tokens and requests, because those are measured. An amount of money appears only when
the operator entered their provider's current prices (``SOBA_AI_PRICES``).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from soba.broker.store import Store
from soba.coach.provider import Usage
from soba.coach.routing import Route
from soba.coach.settings import CoachSettings
from soba.journal.text import JournalError

DAY = 86_400_000
TOKENS = "input_tokens + output_tokens + cache_read_tokens + cache_write_tokens"


def day_start(ms: int) -> int:
    return ms - ms % DAY


def month_start(ms: int) -> int:
    d = datetime.fromtimestamp(ms / 1000, UTC)
    return int(datetime(d.year, d.month, 1, tzinfo=UTC).timestamp() * 1000)


class Meter:
    def __init__(self, store: Store, s: CoachSettings) -> None:
        self.store = store
        self.s = s

    def _one(self, sql: str, args: tuple[Any, ...]) -> int:
        r = self.store.row(sql, args)
        return int(r["n"] or 0) if r else 0

    def today(self, user: str, now: int) -> dict[str, int]:
        a = (user, day_start(now))
        w = "FROM coach_usage WHERE user_id = ? AND created_at >= ?"
        return {
            "tokens": self._one(f"SELECT SUM({TOKENS}) AS n {w}", a),
            "answers": self._one(f"SELECT COUNT(*) AS n {w}", a),
            "deep": self._one(f"SELECT COUNT(*) AS n {w} AND tier = 'deep'", a),
        }

    def check(self, user: str, now: int) -> dict[str, int]:
        """Raises when a limit is reached. Checked before anything is sent."""
        minute = self._one(
            "SELECT COUNT(*) AS n FROM coach_usage WHERE user_id = ? AND created_at > ?",
            (user, now - 60_000),
        )
        if minute >= self.s.per_minute:
            raise JournalError(
                429, "too_fast", "That's a lot of questions in one minute. Wait a moment."
            )
        t = self.today(user, now)
        if t["tokens"] >= self.s.daily_user_tokens:
            raise JournalError(
                429,
                "daily_limit",
                "You have used today's coaching allowance. It starts again at midnight UTC. Your "
                "conversations, reviews, plans and the calculators keep working.",
            )
        month = self._one(
            f"SELECT SUM({TOKENS}) AS n FROM coach_usage WHERE created_at >= ?",
            (month_start(now),),
        )
        if month >= self.s.monthly_tokens:
            raise JournalError(
                429,
                "platform_limit",
                "SOBA's coaching allowance for this month is used up. Everything that works "
                "without AI is still available.",
            )
        return t

    def start(self, run: str, user: str, conv: str, mode: str, r: Route, provider: str,
              prompt: str, now: int) -> None:  # fmt: skip
        self.store.execute(
            "INSERT INTO coach_usage (run_id, user_id, conversation_id, mode, tier, provider, "
            "model, prompt_version, status, created_at) VALUES (?,?,?,?,?,?,?,?, 'running', ?)",
            (run, user, conv, mode, r.tier, provider, r.model, prompt, now),
        )

    def record(
        self, run: str, status: str, error: str | None, u: Usage, requests: int, tools: int,
        first_ms: int | None, total_ms: int, model: str = "",
    ) -> None:  # fmt: skip
        self.store.execute(
            "UPDATE coach_usage SET status = ?, error = ?, input_tokens = ?, output_tokens = ?, "
            "cache_read_tokens = ?, cache_write_tokens = ?, requests = ?, tool_calls = ?, "
            "first_text_ms = ?, total_ms = ?, model = CASE WHEN ? = '' THEN model ELSE ? END "
            "WHERE run_id = ?",
            (status, error, u.input, u.output, u.cache_read, u.cache_write, requests, tools,
             first_ms, total_ms, model, model, run),
        )  # fmt: skip

    def cost(self, model: str, r: Any) -> float | None:
        p = self.s.prices.get(model)
        if p is None:
            return None
        parts = (("input", "i"), ("output", "o"), ("cache_read", "cr"), ("cache_write", "cw"))
        return sum((r[c] or 0) * p.get(k, p.get("input", 0.0)) for k, c in parts) / 1_000_000

    def report(self, now: int, days: int = 30) -> dict[str, Any]:
        """Totals for the operator. No users, no conversations, no texts."""
        rows = self.store.rows(
            "SELECT model, tier, mode, COUNT(*) AS answers, SUM(status = 'failed') AS failed, "
            "SUM(status = 'stopped') AS stopped, SUM(input_tokens) AS i, SUM(output_tokens) AS o, "
            "SUM(cache_read_tokens) AS cr, SUM(cache_write_tokens) AS cw, SUM(tool_calls) AS "
            "tools, AVG(first_text_ms) AS first_ms, AVG(total_ms) AS total_ms, COUNT(DISTINCT "
            "user_id) AS users FROM coach_usage WHERE created_at >= ? GROUP BY model, tier, mode "
            "ORDER BY answers DESC",
            (day_start(now) - (days - 1) * DAY,),
        )
        fb = self.store.rows(
            "SELECT f.kind, COUNT(*) AS n FROM coach_feedback f WHERE f.created_at >= ? GROUP BY "
            "f.kind ORDER BY n DESC",
            (day_start(now) - (days - 1) * DAY,),
        )
        errors = self.store.rows(
            "SELECT error, COUNT(*) AS n FROM coach_usage WHERE created_at >= ? AND error IS NOT "
            "NULL GROUP BY error ORDER BY n DESC",
            (day_start(now) - (days - 1) * DAY,),
        )
        month = self._one(
            f"SELECT SUM({TOKENS}) AS n FROM coach_usage WHERE created_at >= ?",
            (month_start(now),),
        )
        return {
            "days": days,
            "rows": [
                {
                    "model": r["model"], "tier": r["tier"], "mode": r["mode"],
                    "answers": r["answers"], "failed": r["failed"], "stopped": r["stopped"],
                    "input_tokens": r["i"], "output_tokens": r["o"], "cache_read_tokens": r["cr"],
                    "cache_write_tokens": r["cw"], "tool_calls": r["tools"],
                    "first_text_ms": round(r["first_ms"]) if r["first_ms"] else None,
                    "total_ms": round(r["total_ms"]) if r["total_ms"] else None,
                    "cost": self.cost(r["model"], r),
                }
                for r in rows
            ],
            "errors": [{"error": r["error"], "count": r["n"]} for r in errors],
            "feedback": [{"kind": r["kind"], "count": r["n"]} for r in fb],
            "month": {"tokens": month, "limit": self.s.monthly_tokens},
            "prices": "entered by the operator" if self.s.prices else None,
        }  # fmt: skip
