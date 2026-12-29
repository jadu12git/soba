"""The AI coach: conversations, runs, proposals, reviews and plans in one place.

It reads through the services that already exist and owns only the ``coach_*`` tables. It has no
reference to a function that sends, changes or cancels an order: the broker is used for reading and
for ``preview``, which calculates and stores nothing.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from typing import Any

from soba.academy.service import Academy
from soba.analytics.dataset import TradeRow
from soba.analytics.service import Analytics
from soba.broker.service import Broker
from soba.challenges.service import Challenges
from soba.coach import attachments as att
from soba.coach import (  # noqa: F401  (importing them registers the tools)
    context,
    policy,
    prompts,
    routing,
    tools,
    tools_chart,
    tools_community,
    tools_contests,
    tools_learn,
    tools_records,
)
from soba.coach.anthropic_provider import AnthropicProvider
from soba.coach.cards import Cards
from soba.coach.engine import SAY, Engine, Run
from soba.coach.grounding import Numbers
from soba.coach.measures import MIN_TRADES
from soba.coach.modes import MODES, tools_of
from soba.coach.plans import Plans
from soba.coach.privacy import SCOPES, Privacy
from soba.coach.provider import Item, NoProvider, Provider, UserText
from soba.coach.reviews import Reviews
from soba.coach.settings import CoachSettings
from soba.coach.usage import DAY, Meter
from soba.coach.utilities import utilities
from soba.community.service import Community
from soba.competitions.service import Competitions
from soba.journal import text as tx
from soba.journal.service import Journal
from soba.market.clock import wall_ms
from soba.market.instruments import InstrumentSpec
from soba.market.registry import MarketRegistry

log = logging.getLogger(__name__)
AUDIT_DAYS = 180
KEEP_RUNS = 300_000  # ms a finished run stays in memory for a page that is still reading
FEEDBACK = {
    "helpful": "Helpful",
    "not_helpful": "Not helpful",
    "wrong_finance": "A financial fact is wrong",
    "wrong_chart": "The chart is read wrongly",
    "wrong_personal": "Something about my records is wrong",
    "missing_context": "It missed something important",
    "too_complicated": "Too complicated",
    "too_basic": "Too basic",
    "other": "Something else",
}


def make_provider(s: CoachSettings) -> Provider:
    return AnthropicProvider(s.timeout_s) if s.provider == "anthropic" else NoProvider()


class Coach:
    def __init__(
        self,
        broker: Broker,
        registry: MarketRegistry,
        journal: Journal,
        analytics: Analytics,
        academy: Academy,
        challenges: Challenges,
        competitions: Competitions,
        settings: CoachSettings,
        wall: Callable[[], int] = wall_ms,
        provider: Provider | None = None,
        admins: frozenset[str] = frozenset(),
    ) -> None:
        self.store = broker.store
        self.broker = broker
        self.registry = registry
        self.community: Community | None = None  # set by main when it could be opened
        self.journal = journal
        self.analytics = analytics
        self.academy = academy
        self.challenges = challenges
        self.competitions = competitions
        self.settings = settings
        self.wall = wall
        self.admins = admins
        self.provider = provider or make_provider(settings)
        self.public_markets = {
            rt.market_id for rt in registry if rt.market_id in ("global", "practice-demo")
        }
        self.pool = ThreadPoolExecutor(3, thread_name_prefix="coach")
        self.privacy = Privacy(self.store, wall, self.audit)
        self.cards = Cards(self)
        self.plans = Plans(self)
        self.reviews = Reviews(self)
        self.meter = Meter(self.store, settings)
        self.engine = Engine(self)
        self.runs: dict[str, Run] = {}
        self._after_restart()

    # -------------------------------------------------------------------------------- helpers
    def audit(self, user: str, run: str | None, kind: str, data: dict[str, Any]) -> None:
        """Names and ids only: never a question, an answer or a note."""
        self.store.execute(
            "INSERT INTO coach_audit (user_id, run_id, kind, data, created_at) VALUES (?,?,?,?,?)",
            (user, run, kind, json.dumps(data), self.wall()),
        )

    def assistance(self, user: str) -> policy.Assistance:
        return policy.current(self.store, user)

    def all_trades(self, user: str) -> list[TradeRow]:
        return self.analytics.loader.load(user).trades

    def practice_trades(self, user: str) -> list[TradeRow]:
        """Finished trades of the normal practice accounts, oldest first."""
        c = self.analytics._ctx(user, {"period": "all"})
        return sorted(c.trades, key=lambda t: (t.closed_at, t.closed_sim))

    def trade_row(self, user: str, entry_id: str, account_id: str) -> TradeRow | None:
        return next((t for t in self.all_trades(user) if t.entry_id == entry_id), None)

    def spec(self, symbol: str) -> InstrumentSpec:
        for rt in self.registry:
            if symbol in rt.specs:
                return rt.specs[symbol]
        raise tx.not_found("instrument")

    def check_market(self, user: str, market_id: str, symbol: str) -> None:
        mine = any(
            st.account.market_id == market_id and st.account.user_id == user
            for st in list(self.broker.accounts.values())
        )
        rt = self.registry.get(market_id)
        if rt is None or symbol not in rt.specs or not (market_id in self.public_markets or mine):
            raise tx.not_found("market")

    # ----------------------------------------------------------------------------- housekeeping
    def _after_restart(self) -> None:
        """Answers that were being written when the server stopped."""
        err = json.dumps({"code": "interrupted", "message": SAY["interrupted"]})
        self.store.execute(
            "UPDATE coach_messages SET status = 'failed', data = json_set(data, '$.error', "
            "json(?)) WHERE status = 'running'",
            (err,),
        )
        self.store.execute(
            "UPDATE coach_usage SET status = 'failed', error = 'interrupted' WHERE status = "
            "'running'"
        )
        self.clean_up()

    def clean_up(self) -> int:
        """Deletes conversations older than each user chose, and old audit records."""
        now, n = self.wall(), 0
        for r in self.store.rows("SELECT user_id FROM coach_prefs"):
            days = self.privacy.prefs(r["user_id"])["retention_days"]
            if days:
                n += self.store.execute(
                    "DELETE FROM coach_conversations WHERE user_id = ? AND updated_at < ?",
                    (r["user_id"], now - days * DAY),
                ).rowcount
        for t in ("coach_audit", "coach_usage"):
            self.store.execute(f"DELETE FROM {t} WHERE created_at < ?", (now - AUDIT_DAYS * DAY,))
        return n

    async def run_forever(self) -> None:
        while True:
            await asyncio.sleep(3600)
            try:
                self.clean_up()
            except Exception:
                log.exception("AI coach: cleaning up failed")

    async def shutdown(self) -> None:
        tasks = [r.task for r in self.runs.values() if r.task and not r.finished]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.pool.shutdown(wait=False)

    # --------------------------------------------------------------------------------- overview
    def overview(self, user: str) -> dict[str, Any]:
        a = self.assistance(user)
        t = self.meter.today(user, self.wall())
        s = self.settings
        return {
            "available": self.provider.configured,
            "provider": self.provider.label if self.provider.configured else None,
            "reason": None if self.provider.configured else SAY["not_configured"],
            "assistance": a.to_json(),
            "modes": [
                {
                    "id": m.id,
                    "title": m.title,
                    "about": m.about,
                    "ask": list(m.ask),
                    "tools": [x.name for x in tools.available(tools_of(m.id), a)],
                }
                for m in MODES.values()
            ],
            "prefs": self.privacy.prefs(user),
            "consents": self.privacy.consents(user),
            "scopes": [{"id": k, "title": x, "about": y} for k, (x, y) in SCOPES.items()],
            "feedback": [{"id": k, "title": v} for k, v in FEEDBACK.items()],
            "usage": {
                **t,
                "limit": s.daily_user_tokens,
                "left_pct": max(0, 100 - round(100 * t["tokens"] / s.daily_user_tokens)),
            },
            "limits": {"question": s.max_input_chars, "attachments": att.MAX},
            "notes": self.notes(user),
            "admin": user in self.admins,
        }

    def notes(self, user: str) -> list[dict[str, Any]]:
        """Quiet reminders inside the coach, worked out when the page asks. Nothing is pushed."""
        p, out, now = self.privacy.prefs(user), [], self.wall()
        if p["plan_reminders"]:
            for x in self.plans.active(user):
                if x["review_due"]:
                    out.append({"id": f"plan:{x['id']}:{x['review_at']}", "kind": "plan",
                                "ref": x["id"], "text": f"Time to look at your plan: "
                                f"{x['objective']}"})  # fmt: skip
        if p["session_reviews"]:
            s = next(iter(self.journal.sessions(user, 1)), None)
            if s and s["ended_at"] and now - s["ended_at"] < 2 * DAY:
                rid = s["id"]
                done = self.store.row(
                    "SELECT 1 FROM coach_reviews WHERE user_id = ? AND kind = 'session' AND ref=?",
                    (user, rid),
                )
                if not done:
                    out.append({"id": f"session:{rid}", "kind": "session", "ref": rid,
                                "text": "Your last session is ready to review."})  # fmt: skip
        if p["weekly_reviews"]:
            today = date.fromisoformat(self.today(user))
            week = self.journal.week_of((today - timedelta(days=7)).isoformat())
            if not self.store.row(
                "SELECT 1 FROM coach_reviews WHERE user_id = ? AND kind = 'week' AND ref = ?",
                (user, week),
            ):
                out.append({"id": f"week:{week}", "kind": "week", "ref": week,
                            "text": f"Week {week} can be reviewed."})  # fmt: skip
        if p["learning_notes"]:
            nxt = self.academy.recommendations(user)["next_lesson"]
            if nxt:
                out.append({"id": f"lesson:{nxt['id']}", "kind": "lesson", "ref": nxt["id"],
                            "text": f"Next lesson: {nxt['title']}"})  # fmt: skip
        return out

    def today(self, user: str) -> str:
        return self.journal.day_of(self.wall(), self.journal._tz(user))

    def utilities(self) -> dict[str, Any]:
        return utilities(self.academy.cat.lessons)

    def development(self, user: str) -> dict[str, Any]:
        """Your profile as SOBA's rules see it, from your own records. No AI, no judgement of
        character: only which checks were met, which lessons are done and what is missing."""
        rows = self.practice_trades(user)[-50:]
        r = self.reviews.figures(rows)
        m, rec = self.academy.mastery(user), self.academy.recommendations(user)
        seen = [s for s in m["skills"] if s["items"]]
        return {
            "sample": {"trades": len(rows), "enough": len(rows) >= MIN_TRADES},
            "process": r["process"],
            "strengths": r["strengths"],
            "opportunities": r["opportunities"],
            "focus": r["focus"],
            "learning": {
                "completed": len(self.academy.lessons_completed(user)),
                "next": rec["next_lesson"],
                "skills": [{k: s[k] for k in ("id", "title", "estimate", "band")} for s in seen],
            },
            "note": "From your last 50 practice trades and your Academy answers, by fixed rules. "
            "It describes what was recorded, not what kind of person you are.",
        }

    def attachable(self, user: str) -> dict[str, Any]:
        """Records you could attach, newest first. Nothing is shared by listing them here."""
        off = self.assistance(user)
        rows = [t for t in reversed(self.all_trades(user)) if t.account_id not in off.accounts]
        comp = self.competitions.views.history(user)["items"]
        return {
            "trades": [
                {"ref": t.entry_id, "label": f"{t.symbol} {t.direction}, {t.practice_day}"}
                for t in rows[:30]
            ],
            "sessions": [
                {"ref": f"session:{s['id']}", "label": "Session of "
                 + self.journal.day_of(s["started_at"], self.journal._tz(user))}
                for s in self.journal.sessions(user, 10)
                if s["account_id"] not in off.accounts
            ],
            "strategies": [
                {"ref": t["id"], "label": t["name"]}
                for t in self.journal.templates(user, "setup")["mine"]
            ],
            "challenges": [
                {"ref": a["id"], "label": f"{a['name']}, attempt {a['number']}"}
                for a in self.challenges.history(user, limit=20)["attempts"]
                if a["id"] not in off.refs and a.get("outcome")
            ],
            "competitions": [
                {"ref": x["participant_id"], "label": x["name"]}
                for x in comp if x.get("status") == "finalized"
            ][:20],
            "lessons": [
                {"ref": x.id, "label": x.title} for x in self.academy.cat.lessons.values()
            ],
            "trade_count": len(self.practice_trades(user)),
        }  # fmt: skip

    # ---------------------------------------------------------------------------- conversations
    def _conv(self, user: str, cid: str) -> Any:
        r = self.store.row(
            "SELECT * FROM coach_conversations WHERE id = ? AND user_id = ?", (cid, user)
        )
        if r is None:
            raise tx.not_found("conversation")
        return r

    @staticmethod
    def _conv_json(r: Any) -> dict[str, Any]:
        return {
            "id": r["id"],
            "title": r["title"],
            "mode": r["mode"],
            "archived": bool(r["archived"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }

    def conversations(self, user: str, q: str = "", archived: bool = False) -> list[dict[str, Any]]:
        args: list[Any] = [user, int(archived)]
        where = ""
        if q.strip():
            like = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            like += "%"
            where = (
                " AND (c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM coach_messages m WHERE "
                "m.conversation_id = c.id AND m.text LIKE ? ESCAPE '\\'))"
            )
            args += [like, like]
        rows = self.store.rows(
            f"SELECT c.* FROM coach_conversations c WHERE c.user_id = ? AND c.archived = ?{where} "
            "ORDER BY c.updated_at DESC LIMIT 200",
            tuple(args),
        )
        return [self._conv_json(r) for r in rows]

    def create(self, user: str, mode: str) -> dict[str, Any]:
        if mode not in MODES:
            raise tx.invalid("There is no such coaching mode")
        cid, now = f"cnv_{secrets.token_hex(8)}", self.wall()
        self.store.execute(
            "INSERT INTO coach_conversations VALUES (?, ?, 'New conversation', 0, ?, 0, ?, ?)",
            (cid, user, mode, now, now),
        )
        return self.conversation(user, cid)

    def conversation(self, user: str, cid: str) -> dict[str, Any]:
        c = self._conv(user, cid)
        run = next((r for r in self.runs.values() if r.conversation == cid and not r.finished),
                   None)  # fmt: skip
        return self._conv_json(c) | {
            "messages": self._messages(user, cid),
            "run": run.id if run else None,
        }

    def _messages(self, user: str, cid: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT m.*, s.created_at AS saved, f.kind AS feedback FROM coach_messages m "
            "LEFT JOIN coach_saved s ON s.message_id = m.id AND s.user_id = ? "
            "LEFT JOIN coach_feedback f ON f.message_id = m.id AND f.user_id = ? "
            "WHERE m.conversation_id = ? ORDER BY m.seq",
            (user, user, cid),
        )
        return [self._message_json(r) for r in rows]

    def _message_json(self, r: Any) -> dict[str, Any]:
        out = {
            "id": r["id"],
            "role": r["role"],
            "text": r["text"],
            "status": r["status"],
            "mode": r["mode"],
            "level": r["level"],
            "data": json.loads(r["data"]),
            "created_at": r["created_at"],
            "saved": r["saved"] is not None,
            "feedback": r["feedback"],
        }
        if r["role"] == "user":
            out["attachments"] = self._attachments(r["id"])
        else:
            out["cards"] = self.cards.of_message(r["id"])
        return out

    def _attachments(self, mid: str) -> list[dict[str, Any]]:
        return [
            {"kind": r["kind"], "ref": r["ref"], "label": r["label"], "data": json.loads(r["data"])}
            for r in self.store.rows(
                "SELECT * FROM coach_attachments WHERE message_id = ? ORDER BY rowid", (mid,)
            )
        ]

    def message(self, user: str, mid: str) -> dict[str, Any]:
        r = self.store.row(
            "SELECT m.*, s.created_at AS saved, f.kind AS feedback FROM coach_messages m JOIN "
            "coach_conversations c ON c.id = m.conversation_id "
            "LEFT JOIN coach_saved s ON s.message_id = m.id "
            "LEFT JOIN coach_feedback f ON f.message_id = m.id WHERE m.id = ? AND c.user_id = ?",
            (mid, user),
        )
        if r is None:
            raise tx.not_found("message")
        return self._message_json(r)

    def update(self, user: str, cid: str, body: dict[str, Any]) -> dict[str, Any]:
        c = self._conv(user, cid)
        title, titled = c["title"], c["titled"]
        if body.get("title") is not None:
            title, titled = tx.line(body["title"], "The name", 80, True), 1
        mode = body.get("mode") or c["mode"]
        if mode not in MODES:
            raise tx.invalid("There is no such coaching mode")
        archived = c["archived"] if body.get("archived") is None else int(bool(body["archived"]))
        self.store.execute(
            "UPDATE coach_conversations SET title = ?, titled = ?, mode = ?, archived = ? "
            "WHERE id = ?",
            (title, titled, mode, archived, cid),
        )
        return self._conv_json(self._conv(user, cid))

    def delete(self, user: str, cid: str | None = None) -> int:
        """One conversation or all. Really deleted, with its messages, attachments and cards."""
        if cid is not None:
            self._conv(user, cid)
        for r in list(self.runs.values()):
            if r.user == user and cid in (None, r.conversation) and r.task:
                r.task.cancel()
        sql, args = "DELETE FROM coach_conversations WHERE user_id = ?", (user,)
        cur = self.store.execute(
            sql + ("" if cid is None else " AND id = ?"), args if cid is None else (user, cid)
        )
        self.audit(user, None, "conversation", {"action": "deleted", "count": cur.rowcount})
        return cur.rowcount

    # ------------------------------------------------------------------------------- one answer
    def send(
        self,
        user: str,
        cid: str,
        text: str,
        attachments: list[dict[str, Any]],
        page: dict[str, Any],
    ) -> dict[str, Any]:
        """Stores your question and starts the answer. Returns before the first word is written.
        Called from the event loop, where the answer then runs as a task."""
        c = self._conv(user, cid)
        question = tx.text(text, "The question", self.settings.max_input_chars, True)
        if not self.provider.configured:
            raise tx.JournalError(503, "not_configured", SAY["not_configured"])
        prefs = self.privacy.prefs(user)
        if not prefs["notice"]:
            raise tx.JournalError(
                403, "notice_required", "Read first who receives what you send to the coach."
            )
        assist = self.assistance(user)
        if assist.silent:
            raise tx.JournalError(409, "assistance", assist.to_json()["text"])
        if len(attachments) > att.MAX:
            raise tx.invalid(f"Attach at most {att.MAX} things")
        resolved = [
            att.resolve(self, user, a["kind"], a.get("ref") or "", a.get("data") or {})
            for a in attachments
        ]
        now = self.wall()
        self._forget(now)
        busy = [r for r in self.runs.values() if not r.finished]
        if any(r.user == user for r in busy):
            raise tx.JournalError(409, "busy", "The coach is still answering. Stop it or wait.")
        if len(busy) >= self.settings.concurrent:
            raise tx.JournalError(503, "busy", "Many people are asking right now. Try again soon.")
        used = self.meter.check(user, now)

        page = self._page(user, page, assist)
        earlier = self._messages(user, cid)
        sent = [a for m in earlier for a in m.get("attachments", [])]
        route = routing.choose(
            self.settings, c["mode"], question, resolved, assist.level, used["deep"]
        )  # fmt: skip
        run = Run(f"run_{secrets.token_hex(8)}", user, cid, f"msg_{secrets.token_hex(8)}")
        with self.store.tx():
            qid = self._store_question(c, question, resolved, assist.level, now)
            seq = len(earlier) + 2
            self.store.execute(
                "INSERT INTO coach_messages VALUES (?, ?, ?, 'coach', '', 'running', ?, ?, ?, ?)",
                (run.message, cid, seq, c["mode"], assist.level, json.dumps({}), now),
            )
            self.meter.start(run.id, user, cid, c["mode"], route, self.provider.name,
                             prompts.fingerprint(), now)  # fmt: skip
        ctx = tools.Ctx(self, user, cid, run.message, run.id, c["mode"], page, sent + resolved)
        ctx.refresh()
        # The market stands still for the coach at this moment, however long the answer takes.
        for rt in self.registry:
            if rt.market_id in (page.get("market"), *(a["data"].get("market") for a in resolved)):
                ctx.cutoff(rt)
        numbers = Numbers()
        same_level = context.usable(earlier, assist.level)
        for m in same_level:
            if m["role"] == "user":
                numbers.add(m["text"])
            else:
                ctx.refs |= {f"{r['kind']}:{r['id']}": r for r in m["data"].get("known", [])}
                ctx.entry_views |= m["data"].get("entry_views", {})
                if not m["data"].get("checks", {}).get("numbers_not_from_soba"):
                    numbers.add(m["text"])
        turn, items = self._turn(user, question, resolved, sent, earlier, assist, prefs)
        numbers.add(turn)
        situation = prompts.situation(
            prefs, assist.level, self.privacy.consents(user), page, self.today(user)
        )
        self.runs[run.id] = run
        run.emit("start", run=run.id, message=run.message, tier=route.tier)
        run.task = asyncio.create_task(
            self.engine.run(run, ctx, route, prompts.instructions(c["mode"]), situation,
                            [*items, UserText(turn)], numbers),
            name=run.id,
        )  # fmt: skip
        return {"run": run.id, "question": self.message(user, qid),
                "answer": self.message(user, run.message)}  # fmt: skip

    def _turn(
        self, user: str, question: str, new: list[dict[str, Any]], sent: list[dict[str, Any]],
        earlier: list[dict[str, Any]], assist: policy.Assistance, prefs: dict[str, Any],
    ) -> tuple[str, list[Item]]:  # fmt: skip
        items, outline = context.build(earlier, assist.level, self.settings.max_context_chars)

        def short(a: dict[str, Any]) -> dict[str, Any]:
            return {"kind": a["kind"], "id": a["ref"], "label": a["label"]}

        full = assist.level == "full"
        onb = prefs["onboarding"] or {}
        data = {
            "attached_to_this_question": [short(a) for a in new],
            "attached_earlier": [short(a) for a in sent[-12:]] if full else [],
            "earlier_in_this_conversation": outline,
            "remembered": [
                {"about": m["category"], "note": m["content"]}
                for m in self.privacy.usable_memories(user)
            ]
            if full
            else [],
            "user_said_about_themselves": {
                k: onb[k] for k in ("experience", "difficult", "objectives", "styles") if k in onb
            },
        }
        return prompts.user_turn(question, data), items

    def _page(self, user: str, page: dict[str, Any], a: policy.Assistance) -> dict[str, Any]:
        """What the page says is on screen, only where it checks out."""
        out: dict[str, Any] = {}
        m, sym, tf = page.get("market"), str(page.get("symbol") or "").upper(), page.get("tf")
        if a.level == "full" and m and m not in a.markets:
            try:
                self.check_market(user, str(m), sym)
                out |= {"market": m, "symbol": sym}
                if tf in ("1m", "5m", "15m", "30m", "1h", "4h", "1d"):
                    out["tf"] = tf
            except tx.JournalError:
                pass
        acc = self.broker.accounts.get(str(page.get("account_id") or ""))
        if acc is not None and acc.account.user_id == user:
            out["account_id"] = acc.account.id
        return out

    def _store_question(
        self, c: Any, text: str, resolved: list[dict[str, Any]], level: str, now: int
    ) -> str:
        qid, cid = f"msg_{secrets.token_hex(8)}", c["id"]
        r = self.store.row(
            "SELECT COALESCE(MAX(seq), 0) AS n FROM coach_messages WHERE conversation_id = ?",
            (cid,),
        )
        seq = (r["n"] if r else 0) + 1
        self.store.execute(
            "INSERT INTO coach_messages VALUES (?, ?, ?, 'user', ?, 'done', ?, ?, '{}', ?)",
            (qid, cid, seq, text, c["mode"], level, now),
        )
        for a in resolved:
            self.store.execute(
                "INSERT INTO coach_attachments VALUES (?, ?, ?, ?, ?, ?)",
                (f"att_{secrets.token_hex(8)}", qid, a["kind"], a["ref"], a["label"],
                 json.dumps(a["data"])),
            )  # fmt: skip
        title = c["title"]
        if not c["titled"] and seq == 1:
            one = " ".join(text.split())
            title = one if len(one) <= 60 else one[:59].rsplit(" ", 1)[0] + "…"
        self.store.execute(
            "UPDATE coach_conversations SET title = ?, updated_at = ?, archived = 0 WHERE id = ?",
            (title, now, cid),
        )
        return qid

    def store_answer(self, mid: str, text: str, status: str, data: dict[str, Any]) -> None:
        self.store.execute(
            "UPDATE coach_messages SET text = ?, status = ?, data = ? WHERE id = ?",
            (text, status, json.dumps(data), mid),
        )

    def retry(
        self, user: str, cid: str, mid: str, page: dict[str, Any]
    ) -> dict[str, Any]:  # fmt: skip
        """Asks the last question again. The failed or stopped answer is replaced."""
        msgs = self._messages(user, self._conv(user, cid)["id"])
        if len(msgs) < 2 or msgs[-1]["id"] != mid or msgs[-1]["status"] == "running":
            raise tx.JournalError(409, "not_last", "Only the last answer can be repeated")
        q = msgs[-2]
        old = [{k: a[k] for k in ("kind", "ref", "data")} for a in q["attachments"]]
        with self.store.tx():
            self.store.execute("DELETE FROM coach_messages WHERE id IN (?, ?)", (mid, q["id"]))
            # Nothing is lost when sending isn't possible now: the delete is undone with it.
            return self.send(user, cid, q["text"], old, page)

    def run_of(self, user: str, rid: str) -> Run:
        r = self.runs.get(rid)
        if r is None or r.user != user:
            raise tx.not_found("run")
        return r

    def stop(self, user: str, rid: str) -> None:
        r = self.run_of(user, rid)
        if r.task and not r.finished:
            r.task.cancel()

    def _forget(self, now: int) -> None:
        done = [k for k, r in self.runs.items() if r.finished]
        for k in done[:-20]:
            del self.runs[k]

    # ----------------------------------------------------------------------- saved and feedback
    def save(self, user: str, mid: str, on: bool) -> dict[str, Any]:
        m = self.message(user, mid)
        if m["role"] != "coach" or not m["text"]:
            raise tx.invalid("Only an answer can be saved")
        if on:
            self.store.execute(
                "INSERT OR IGNORE INTO coach_saved VALUES (?, ?, ?)", (user, mid, self.wall())
            )
        else:
            self.store.execute(
                "DELETE FROM coach_saved WHERE user_id = ? AND message_id = ?", (user, mid)
            )
        return self.message(user, mid)

    def saved(self, user: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT m.id, m.conversation_id, c.title FROM coach_saved s JOIN coach_messages m ON "
            "m.id = s.message_id JOIN coach_conversations c ON c.id = m.conversation_id WHERE "
            "s.user_id = ? AND c.user_id = ? ORDER BY s.created_at DESC LIMIT 200",
            (user, user),
        )
        return [
            self.message(user, r["id"])
            | {"conversation": {"id": r["conversation_id"], "title": r["title"]}}
            for r in rows
        ]

    def feedback(self, user: str, mid: str, kind: str, text: str) -> dict[str, Any]:
        if self.message(user, mid)["role"] != "coach" or kind not in FEEDBACK:
            raise tx.invalid("Choose what the feedback is about")
        self.store.execute(
            "INSERT INTO coach_feedback VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, message_id) "
            "DO UPDATE SET kind = excluded.kind, text = excluded.text",
            (user, mid, kind, tx.text(text, "The feedback", 1000), self.wall()),
        )
        return self.message(user, mid)

    def history(self, user: str) -> dict[str, Any]:
        """Coaching history: what was proposed and decided, newest first."""
        rows = self.store.rows(
            "SELECT k.*, c.title FROM coach_cards k JOIN coach_conversations c ON c.id = "
            "k.conversation_id WHERE k.user_id = ? ORDER BY k.created_at DESC, k.rowid DESC "
            "LIMIT 200",
            (user,),
        )
        return {
            "cards": [
                Cards.json(r)
                | {"conversation": {"id": r["conversation_id"], "title": r["title"]}}
                for r in rows
            ],
            "reviews": self.reviews.saved(user),
        }  # fmt: skip

    def admin_usage(self, user: str, days: int) -> dict[str, Any]:
        if user not in self.admins:
            raise tx.not_found("page")
        return self.meter.report(self.wall(), days)
