"""Everything SOBA keeps about one person: what it is, a copy of it, and its deletion.

``DATASETS`` is the export: named columns only, so nothing is included by accident. Left out on
purpose, and said so in the file itself: sign-in tokens, the seeds and hidden settings of markets
(they would give away prices that haven't happened yet), the answers of open exercises, and what
other people wrote or did.

``PERSON``, ``ACCOUNT`` and ``KEPT`` name every table of the database; a test fails when a new
table is in none of them.
"""

from __future__ import annotations

import csv
import io
import json
import logging
import zipfile
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from soba.academy.labs import LabEnvironment
from soba.broker.auth import Identity
from soba.broker.errors import BrokerError, conflict, invalid
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.challenges import repo as challenge_repo
from soba.challenges.lifecycle import OPEN as OPEN_ATTEMPT
from soba.challenges.service import Challenges
from soba.coach.service import Coach
from soba.community.erase import erase as erase_community
from soba.community.service import Community
from soba.competitions import repo as competition_repo
from soba.competitions.lifecycle import CLOSED, UPCOMING, WAITING
from soba.competitions.lifecycle import PS as PartStatus
from soba.competitions.people import AVATARS
from soba.competitions.service import Competitions
from soba.practice.service import PracticeMarkets

if TYPE_CHECKING:
    from soba.settings.service import SettingsService

log = logging.getLogger(__name__)
MINE = "account_id IN (SELECT id FROM accounts WHERE user_id=:u)"
MY_PHASES = (
    "phase_id IN (SELECT p.id FROM challenge_phases p JOIN challenge_attempts a ON a.id = "
    "p.attempt_id WHERE a.user_id=:u)"
)

# table -> which rows are the person's. Deleted in this order (foreign keys are checked at the
# end of the transaction).
PERSON: dict[str, str] = {
    "watchlist_items": "watchlist_id IN (SELECT id FROM watchlists WHERE user_id=:u)",
    "watchlist_sections": "watchlist_id IN (SELECT id FROM watchlists WHERE user_id=:u)",
    "journal_charts": f"position_id IN (SELECT id FROM positions WHERE {MINE})",
    "journal_entry_tags": "entry_id IN (SELECT id FROM journal_entries WHERE user_id=:u)",
    "coach_attachments": "message_id IN (SELECT m.id FROM coach_messages m JOIN "
    "coach_conversations c ON c.id = m.conversation_id WHERE c.user_id=:u)",
    "coach_messages": "conversation_id IN (SELECT id FROM coach_conversations WHERE user_id=:u)",
    "challenge_breaches": MY_PHASES,
    "challenge_charts": MY_PHASES,
    "challenge_equity": MY_PHASES,
    "challenge_phases": "attempt_id IN (SELECT id FROM challenge_attempts WHERE user_id=:u)",
    "challenge_template_versions": "template_id IN (SELECT id FROM challenge_templates WHERE "
    "user_id=:u)",
} | {
    t: "user_id=:u"
    for t in (
        "academy_achievements", "academy_attempts", "academy_bookmarks", "academy_certificates",
        "academy_days", "academy_evidence", "academy_labs", "academy_notes", "academy_profiles",
        "academy_progress", "academy_recommendations", "academy_reviews", "academy_xp",
        "analytics_prefs", "challenge_attempts", "challenge_prefs", "challenge_reviews",
        "challenge_templates", "coach_audit", "coach_cards", "coach_consents",
        "coach_conversations", "coach_feedback", "coach_memory", "coach_plans", "coach_prefs",
        "coach_reviews", "coach_saved", "coach_usage", "competition_notifications", "feedback",
        "journal_attachments", "journal_days", "journal_entries", "journal_notes",
        "journal_objectives", "journal_plans", "journal_prefs", "journal_revisions",
        "journal_sessions", "journal_tags", "journal_templates", "journal_weeks", "market_prefs",
        "one_time_codes", "practice_markets", "sessions", "settings_audit", "tokens",
        "user_documents", "user_settings", "user_settings_state", "watchlists",
    )
}  # fmt: skip
# Brokerage records, for the accounts that go.
ACCOUNT = (
    "account_periods", "account_risk", "analytics_conditions", "analytics_equity", "events",
    "executions", "idempotency", "ledger", "orders", "positions", "trades",
)  # fmt: skip
KEPT = {
    "accounts": "deleted, except those of competitions whose results others rely on",
    "users": "deleted, except when a competition or community record still points to the empty id",
    "competition_profiles": "emptied: no name, no picture",
    "competition_participants": "results of competitions, without a name",
    "competition_entries": "results of competitions, without a name",
    "competition_breaches": "results of competitions, without a name",
    "competition_equity": "results of competitions, without a name",
    "competition_points": "results of competitions, without a name",
    "competition_ratings": "results of competitions, without a name",
    "competition_rating_history": "results of competitions, without a name",
    "competition_board_days": "results of competitions, without a name",
    "competition_appeals": "the decision stays, the text goes",
    "competition_flags": "evidence of a fairness review",
    "competition_audit": "append-only log of administrators",
    "competitions": "shared by everybody in it",
    "competition_events": "shared by everybody in it",
    "competition_rooms": "shared by everybody in it",
    "competition_seasons": "shared by everybody in it",
    "marks": "prices, no person",
    "ended_tokens": "a fingerprint, so this device can say what happened",
    "schema_version": "no person",
}

# name -> (what it is, query). ``:u`` is the person.
DATASETS: dict[str, tuple[str, str]] = {
    "accounts": ("Virtual accounts", "SELECT id, name, type, currency, market_id, leverage, "
                 "initial_balance, status, period_number, risk, created_at FROM accounts WHERE "
                 "user_id=:u"),
    "account_periods": ("Balance periods of each account", "SELECT id, account_id, number, "
                        "initial_balance, final_balance, started_at, ended_at, end_reason FROM "
                        f"account_periods WHERE {MINE}"),
    "orders": ("Orders", "SELECT id, account_id, period_id, symbol, side, type, role, tif, status, "
               "quantity, filled_qty, limit_ticks, stop_ticks, sl_ticks, tp_ticks, reject_code, "
               "cancel_reason, source, plan, created_sim, updated_sim, created_at FROM orders "
               f"WHERE {MINE}"),
    "fills": ("Fills", "SELECT id, order_id, account_id, symbol, side, quantity, price_ticks, "
              f"commission, realized, reason, sim_t, created_at FROM executions WHERE {MINE}"),
    "positions": ("Positions", "SELECT id, account_id, period_id, symbol, side, quantity, "
                  "initial_qty, avg_price, commissions, realized, status, opened_sim, updated_sim "
                  f"FROM positions WHERE {MINE}"),
    "trades": ("Closed trades", "SELECT id, account_id, period_id, position_id, symbol, side, "
               "quantity, entry_price, exit_ticks, gross, commission, financing, net, "
               "planned_risk, exit_reason, opened_sim, closed_sim, created_at FROM trades WHERE "
               f"{MINE}"),
    "ledger": ("Every change of a virtual balance", "SELECT account_id, period_id, seq, type, "
               "amount, currency, balance_after, order_id, position_id, sim_t, created_at FROM "
               f"ledger WHERE {MINE}"),
    "watchlists": ("Watchlists", "SELECT w.id, w.name, i.symbol, s.name AS section, i.position "
                   "FROM watchlists w LEFT JOIN watchlist_items i ON i.watchlist_id = w.id LEFT "
                   "JOIN watchlist_sections s ON s.id = i.section_id WHERE w.user_id=:u"),
    "journal_entries": ("Journal reviews", "SELECT id, account_id, position_id, symbol, status, "
                        "setup_id, plan_id, review, draft, reviewed_at, created_at FROM "
                        "journal_entries WHERE user_id=:u"),
    "journal_notes": ("Journal notes", "SELECT id, account_id, position_id, kind, body, emotion, "
                      "intensity, symbol, price, sim_t, created_at FROM journal_notes WHERE "
                      "user_id=:u"),
    "journal_plans": ("Trade plans", "SELECT id, account_id, symbol, side, original, current, "
                      "revisions, created_at FROM journal_plans WHERE user_id=:u"),
    "journal_days": ("Daily reviews", "SELECT day, data, updated_at FROM journal_days WHERE "
                     "user_id=:u"),
    "journal_weeks": ("Weekly reviews", "SELECT week, data, updated_at FROM journal_weeks WHERE "
                      "user_id=:u"),
    "journal_objectives": ("Improvement goals", "SELECT id, description, data, status, created_at "
                           "FROM journal_objectives WHERE user_id=:u"),
    "journal_templates": ("Journal templates and setups", "SELECT id, kind, name, data, archived "
                          "FROM journal_templates WHERE user_id=:u"),
    "journal_tags": ("Tags", "SELECT id, kind, category, label, archived FROM journal_tags WHERE "
                     "user_id=:u"),
    "journal_images": ("Journal pictures (the files are in the images folder)", "SELECT id, "
                       "position_id, day, phase, source, mime, size, created_at FROM "
                       "journal_attachments WHERE user_id=:u"),
    "academy_progress": ("Lessons", "SELECT lesson_id, lesson_version, status, started_at, "
                         "completed_at FROM academy_progress WHERE user_id=:u"),
    "academy_answers": ("Finished exercises", "SELECT id, item, item_kind, status, submission, "
                        "score, passed, hints, created_at, submitted_at FROM academy_attempts "
                        "WHERE user_id=:u AND submitted_at IS NOT NULL"),
    "academy_notes": ("Lesson notes", "SELECT lesson_id, ref, body, created_at, updated_at FROM "
                      "academy_notes WHERE user_id=:u"),
    "academy_xp": ("Learning points", "SELECT key, amount, reason, ref, created_at FROM "
                   "academy_xp WHERE user_id=:u"),
    "academy_achievements": ("Achievements", "SELECT achievement_id, awarded_at FROM "
                             "academy_achievements WHERE user_id=:u"),
    "academy_certificates": ("Certificates", "SELECT id, scope, issued_at, data FROM "
                             "academy_certificates WHERE user_id=:u"),
    "challenges": ("Challenge attempts", "SELECT id, challenge_id, version, name, number, status, "
                   "outcome, reason, report, created_at, started_at, ended_at FROM "
                   "challenge_attempts WHERE user_id=:u"),
    "challenge_reviews": ("Challenge reviews", "SELECT attempt_id, data, created_at FROM "
                          "challenge_reviews WHERE user_id=:u"),
    "challenge_templates": ("Challenges you built", "SELECT t.id, t.name, v.version, v.config, "
                            "t.archived FROM challenge_templates t JOIN "
                            "challenge_template_versions v ON v.template_id = t.id WHERE "
                            "t.user_id=:u"),
    "competitions": ("Your competition results", "SELECT p.competition_id, p.attempt, p.status, "
                     "p.outcome, p.score, p.eligible, p.place, p.result, p.registered_at, "
                     "p.finalized_at FROM competition_participants p WHERE p.user_id=:u"),
    "rating": ("Your rating", "SELECT rating, rd, matches, wins, losses, draws, best, updated_at "
               "FROM competition_ratings WHERE user_id=:u"),
    "coach_conversations": ("Coach conversations", "SELECT id, title, mode, archived, created_at, "
                            "updated_at FROM coach_conversations WHERE user_id=:u"),
    "coach_messages": ("Coach messages", "SELECT m.id, m.conversation_id, m.seq, m.role, m.text, "
                       "m.status, m.created_at FROM coach_messages m JOIN coach_conversations c "
                       "ON c.id = m.conversation_id WHERE c.user_id=:u"),
    "coach_memory": ("What the coach remembers", "SELECT id, category, content, source, "
                     "confirmed, archived, created_at FROM coach_memory WHERE user_id=:u"),
    "coach_plans": ("Improvement plans", "SELECT id, status, data, created_at, ended_at FROM "
                    "coach_plans WHERE user_id=:u"),
    "coach_reviews": ("Coach reviews", "SELECT id, kind, ref, data, created_at FROM coach_reviews "
                      "WHERE user_id=:u"),
    "coach_permissions": ("Permissions of the coach", "SELECT scope, granted, updated_at FROM "
                          "coach_consents WHERE user_id=:u"),
    "practice_markets": ("Practice markets", "SELECT id, name, CASE WHEN blind=1 AND "
                         "status='active' THEN NULL ELSE config END AS config, speed, status, "
                         "created_at, ended_at FROM practice_markets WHERE user_id=:u"),
    "devices": ("Signed-in devices", "SELECT browser, device, name, created_at, last_seen FROM "
                "sessions WHERE user_id=:u"),
    "history": ("History of sensitive settings", "SELECT kind, data, created_at FROM "
                "settings_audit WHERE user_id=:u"),
    "feedback": ("Your feedback", "SELECT id, kind, text, created_at FROM feedback WHERE "
                 "user_id=:u"),
}  # fmt: skip
COMMUNITY: dict[str, tuple[str, str]] = {
    "community_profile": ("Community profile", "SELECT display_name, bio, data, restricted, "
                          "privacy, notify, joined_at FROM profiles WHERE user_id=:u"),
    "community_posts": ("Your posts", "SELECT id, type, title, body, data, audience, status, "
                        "symbol, tf, ai, created_at, edited_at FROM posts WHERE author_id=:u"),
    "community_comments": ("Your comments", "SELECT id, post_id, body, status, created_at FROM "
                           "comments WHERE author_id=:u"),
    "community_messages": ("Messages you wrote", "SELECT id, conversation_id, body, status, "
                           "created_at FROM messages WHERE sender_id=:u"),
    "community_drafts": ("Drafts", "SELECT id, data, created_at FROM drafts WHERE user_id=:u"),
    "community_reports": ("Reports you made", "SELECT target_kind, category, text, status, "
                          "created_at FROM reports WHERE reporter_id=:u"),
}  # fmt: skip
JSON_COLUMNS = frozenset({
    "risk", "plan", "review", "draft", "data", "original", "current", "revisions", "reason",
    "report", "config", "result", "submission", "privacy", "notify",
})  # fmt: skip
SUFFIX = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}
README = """Your SOBA data

Everything here is from a simulation: markets, prices, balances and trades are not real, and none
of it is a record of real trading.

data.json     everything in one file
csv/          the same tables for a spreadsheet
images/       pictures of your journal
Times ending in _sim or called sim_t are simulated time; created_at is real time. Both are
milliseconds since 1970 (UTC). Prices ending in _ticks are in the smallest price steps of the
instrument.

Not included: sign-in tokens (they would let anybody use your profile), the hidden settings of
markets that are still running, open exercises, what other people wrote, and the community's
pictures. Settings that are kept only on one device are not on the server, so they can't be here.
"""


def _cell(v: Any) -> Any:
    """A spreadsheet must never run what somebody typed into a note."""
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        try:
            float(v)
        except ValueError:
            return "'" + v
    return v


class Personal:
    def __init__(
        self, broker: Broker, identity: Identity, settings: SettingsService,
        practice: PracticeMarkets, challenges: Challenges, competitions: Competitions,
        coach: Coach, community: Community | None, labs: LabEnvironment, wall: Callable[[], int],
    ) -> None:  # fmt: skip
        self.broker, self.store, self.identity = broker, broker.store, identity
        self.settings, self.practice = settings, practice
        self.challenges, self.competitions, self.coach = challenges, competitions, coach
        self.community, self.labs, self.wall = community, labs, wall

    # ------------------------------------------------------------------------------------ export
    def _read(self, user: str, name: str) -> list[dict[str, Any]]:
        if name in COMMUNITY:
            assert self.community is not None
            rows = self.community.db.rows(COMMUNITY[name][1], u=user)
        else:
            with self.store._lock:
                rows = self.store._db.execute(DATASETS[name][1], {"u": user}).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            for k in JSON_COLUMNS & d.keys():
                if isinstance(d[k], str) and d[k][:1] in ("{", "["):
                    d[k] = json.loads(d[k])
            out.append(d)
        return out

    def names(self) -> dict[str, str]:
        out = {k: v[0] for k, v in DATASETS.items()}
        return out | ({k: v[0] for k, v in COMMUNITY.items()} if self.community else {})

    def overview(self, user: str) -> dict[str, Any]:
        """How much there is of each kind, for the privacy page."""
        out = []
        for name, label in self.names().items():
            try:
                n: int | None = len(self._read(user, name))
            except Exception:
                log.exception("%s can't be counted", name)
                n = None
            out.append({"id": name, "label": label, "count": n})
        return {"data": out}

    def export(self, user: str) -> bytes:
        data: dict[str, Any] = {}
        missing: list[str] = []
        for name in self.names():
            try:
                data[name] = self._read(user, name)
            except Exception:
                log.exception("%s is missing in an export", name)
                missing.append(name)
        doc = {
            "format": "soba-personal-data", "version": 1, "exported_at": self.wall(),
            "simulated": True, "note": "Markets, balances and trades are simulated.",
            "missing": missing, "settings": self.settings.read(user)["values"],
            "documents": self.settings.documents(user), "data": data,
        }  # fmt: skip
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("README.txt", README)
            z.writestr("data.json", json.dumps(doc, indent=1, ensure_ascii=False))
            for name, rows in data.items():
                if not rows:
                    continue
                text = io.StringIO()
                w = csv.writer(text)
                w.writerow(rows[0])
                for r in rows:
                    w.writerow([_cell(json.dumps(v) if isinstance(v, (dict, list)) else v)
                                for v in r.values()])  # fmt: skip
                z.writestr(f"csv/{name}.csv", text.getvalue())
            for r in self.store.rows(
                "SELECT id, mime, data FROM journal_attachments WHERE user_id=?", (user,)
            ):
                z.writestr(f"images/{r['id']}.{SUFFIX.get(r['mime'], 'bin')}", bytes(r["data"]))
        self.settings.audit(user, "data.export", {})
        return buf.getvalue()

    # ---------------------------------------------------------------------------------- deletion
    def _attempts(self, user: str) -> list[Any]:
        return challenge_repo.attempts(self.store, user, sorted(OPEN_ATTEMPT))

    def _parts(self, user: str) -> list[tuple[Any, Any]]:
        out = []
        for r in self.store.rows(
            "SELECT DISTINCT competition_id FROM competition_participants WHERE user_id=?", (user,)
        ):
            c = self.competitions._get(r[0])
            for p in competition_repo.parts(self.store, c.id):
                if p.user_id == user and (p.status in WAITING or p.status is PartStatus.ACTIVE):
                    out.append((c, p))
        return out

    def _hosted(self, user: str) -> list[Any]:
        ids = self.store.rows("SELECT id FROM competitions WHERE owner_id=?", (user,))
        return [c for r in ids if (c := self.competitions._get(r[0])).status not in CLOSED]

    def request_deletion(self, user: str) -> dict[str, Any]:
        """What will happen, and a code that confirms this preview for ten minutes."""
        token, until = self.identity.issue_code(user, "delete")
        accounts = [
            st for st in self.broker.accounts.values() if st.account.user_id == user
        ]  # fmt: skip
        return {
            "token": token,
            "expires_at": until,
            "accounts": len(accounts),
            "open_positions": sum(len(st.positions) for st in accounts),
            "challenges": [a.name for a in self._attempts(user)],
            "competitions": [c.d.name for c, _ in self._parts(user)],
            "hosted": [c.d.name for c in self._hosted(user)],
            "devices": len(self.store.rows("SELECT 1 FROM tokens WHERE user_id=?", (user,))),
            "kept": [
                "Results of finished competitions, without your name, because other people's "
                "places depend on them",
                "Moderation reports and decisions about posts",
                "Messages that other people wrote to you, in their own mailbox",
            ],
        }

    def delete(self, user: str, token: str, confirm: str) -> dict[str, Any]:
        """For good. Nobody, the operator included, can bring it back from the live database."""
        if confirm != "DELETE":
            raise invalid("confirmation_required", "Type DELETE to confirm")
        self.identity.use_code(token, "delete", user)
        with self.broker.lock:
            self._leave_everything(user)
            if self.community is not None:
                erase_community(self.community, user)
            self._delete_labs(user)
            hashes = [
                r[0] for r in self.store.rows(
                    "SELECT token_hash FROM tokens WHERE user_id=?", (user,)
                )
            ]  # fmt: skip
            gone = self._delete_rows(user)
            for aid in gone:
                self.broker.forget_account(aid)
            for mid in [m for m, u in self.broker.market_owners.items() if u == user]:
                self.broker.market_owners.pop(mid)
                self.broker.detach_market(mid)
                self.practice.registry.remove(mid)
        for h in hashes:
            self.identity._tell(h)
        return {"deleted": True, "accounts": len(gone)}

    def _leave_everything(self, user: str) -> None:
        """End what is still running. If something can't be ended right now, nothing is deleted."""
        for r in list(self.coach.runs.values()):
            if r.user == user and r.task and not r.finished:
                r.task.cancel()
        try:
            for a in self._attempts(user):
                self.challenges.withdraw(user, a.id, True)
            for c, _ in self._parts(user):
                self.competitions.withdraw(user, c.id, True)
            for c in self._hosted(user):
                if c.status in UPCOMING:
                    self.competitions.cancel(c, "owner_left", "Its organizer left SOBA.")
            for mid in [m for m, v in self.practice.live.items() if v.user == user]:
                self.practice.end(user, mid)
        except BrokerError as e:
            raise conflict(
                "still_running", f"Something of yours can't be ended right now: {e.message}. "
                "Nothing was deleted. Try again in a minute",
            ) from None  # fmt: skip
        if any(
            r["id"] in self.practice.recovering
            for r in self.store.rows("SELECT id FROM practice_markets WHERE user_id=?", (user,))
        ):
            raise conflict("still_running", "A practice market is being restored. Try again soon")

    def _delete_labs(self, user: str) -> None:
        for r in self.store.rows(
            "SELECT lab_market FROM academy_labs WHERE user_id=? AND lab_market IS NOT NULL",
            (user,),
        ):
            self.labs.drop(r[0])
        lab = self.labs.store
        ids = [r[0] for r in lab.rows("SELECT id FROM accounts WHERE user_id=?", (user,))]
        with lab.tx():
            lab.execute("PRAGMA defer_foreign_keys=ON")
            for aid in ids:
                self._delete_account(lab, aid)
            lab.execute("DELETE FROM users WHERE id=?", (user,))
        for aid in ids:
            self.labs.broker.forget_account(aid)

    @staticmethod
    def _delete_account(store: Store, aid: str) -> None:
        for t in ACCOUNT:
            store.execute(f"DELETE FROM {t} WHERE account_id=?", (aid,))
        store.execute("DELETE FROM accounts WHERE id=?", (aid,))

    def _delete_rows(self, user: str) -> list[str]:
        s = self.store
        with s.tx():
            s.execute("PRAGMA defer_foreign_keys=ON")
            for h in s.rows("SELECT token_hash FROM tokens WHERE user_id=?", (user,)):
                s.execute(
                    "INSERT OR REPLACE INTO ended_tokens VALUES (?,'deleted',?)",
                    (h[0], self.wall()),
                )
            for table, where in PERSON.items():
                s._db.execute(f"DELETE FROM {table} WHERE {where}", {"u": user})
            kept = {
                r[0] for r in s.rows(
                    "SELECT e.account_id FROM competition_entries e JOIN accounts a ON a.id = "
                    "e.account_id WHERE a.user_id=?", (user,),
                )
            }  # fmt: skip
            gone = [
                r[0] for r in s.rows("SELECT id FROM accounts WHERE user_id=?", (user,))
                if r[0] not in kept
            ]  # fmt: skip
            for aid in gone:
                self._delete_account(s, aid)
            for aid in kept:
                s.execute("UPDATE orders SET plan='{}' WHERE account_id=?", (aid,))
                for t in ("analytics_equity", "analytics_conditions"):
                    s.execute(f"DELETE FROM {t} WHERE account_id=?", (aid,))
            s.execute(
                "UPDATE competition_profiles SET username=NULL, username_key=NULL, "
                "avatar=?, visibility='limited', prefs='{}' WHERE user_id=?",
                (AVATARS[0], user),
            )
            s.execute("UPDATE competition_appeals SET text='' WHERE user_id=?", (user,))
            if s.row("SELECT 1 FROM competition_profiles WHERE user_id=?", (user,)) is None:
                s.execute("DELETE FROM users WHERE id=?", (user,))
        return gone
