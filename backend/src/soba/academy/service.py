"""The Academy service: learner profiles, progress, attempts, rewards, mastery, review,
recommendations, bookmarks, notes, certificates and SOBA Labs.

Rules that shape every method:

* The server is authoritative. Scores, XP, achievements and mastery are computed here from
  stored attempts; a client can only submit answers.
* Answer keys never leave the server before a submission (see catalog.public_question).
* Idempotency: every reward has a unique key, achievements are INSERT OR IGNORE, and a client
  may send ``client_key`` with a submission so a network retry returns the first result.
* Isolation: Academy tables reference users only, never brokerage accounts. Lab trading uses
  the lab broker in ``labs.py`` (a separate database), whose account ids are stored server-side
  and never taken from the client.
* Learning and money stay apart: nothing here reads a personal balance, trade or P&L, except
  journal *tags the learner chose* (for recommendations, when personalisation is on).
"""

from __future__ import annotations

import json
import random
import secrets
from collections import Counter, defaultdict
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal
from typing import Any, ClassVar
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from soba.academy import evaluate as ev
from soba.academy import mastery as M
from soba.academy.catalog import Catalog, build, public_question
from soba.academy.labs import LabEnvironment
from soba.academy.schema import SKILLS, Exercise, Lab, Lesson, QuestionBase
from soba.broker import calc, money
from soba.broker.errors import BrokerError
from soba.broker.instruments import BrokerInstrument
from soba.broker.requests import OrderRequest, ProtectionRequest
from soba.broker.store import Store
from soba.challenges import repo as challenge_repo
from soba.competitions import awards
from soba.market.candles import Timeframe
from soba.market.clock import wall_ms

MAX_ACTIVE_LABS = 3
LAB_IDLE_MS = 6 * 3_600_000
DISCIPLINE_MS = 2 * 3_600_000
REVEAL_AFTER = 2  # wrong submissions before "show answer" is offered on practice items
ONBOARDING = {
    "experience": ("none", "some", "experienced"),
    "markets": ("none", "basic", "good"),
    "candles": ("none", "basic", "good"),
    "orders": ("none", "basic", "good"),
    "risk": ("none", "basic", "good"),
    "pace": ("relaxed", "steady", "intensive"),
}
GOALS = ("basics", "charts", "execution", "risk", "strategy", "discipline", "statistics")
JOURNAL_RULES: tuple[tuple[str, tuple[str, ...], str, str, str, str], ...] = (
    # (rule, journal tag keys, skill, target kind, target, why)
    (
        "journal_risk_tags",
        ("excess_risk", "oversized", "session_limit", "concentration"),
        "risk",
        "lesson",
        "position-sizing",
        "Your journal reviews tagged risk-limit problems",
    ),
    (
        "journal_risk_lab",
        ("excess_risk", "oversized", "session_limit"),
        "risk",
        "lab",
        "risk-lab",
        "Practise sizing until it's routine",
    ),
    (
        "journal_stop_tags",
        ("no_stop", "widened_stop", "added_risk"),
        "execution",
        "lesson",
        "stop-loss-take-profit",
        "Your journal reviews tagged stop-loss problems",
    ),
    (
        "journal_plan_tags",
        (
            "ignored_plan",
            "off_strategy",
            "no_setup",
            "overtrading",
            "fomo",
            "revenge",
            "recover_losses",
            "impatience",
            "chased",
        ),
        "decisions",
        "lesson",
        "trading-discipline",
        "Your journal reviews tagged trading-plan problems",
    ),
    (
        "journal_plan_lab",
        ("ignored_plan", "off_strategy", "no_setup", "overtrading"),
        "decisions",
        "lab",
        "discipline-lab",
        "Practise following a written plan, including not trading",
    ),
    (
        "journal_exit_tags",
        ("early_exit", "moved_target", "ignored_exit", "no_management"),
        "risk",
        "lesson",
        "reward-to-risk",
        "Your journal reviews tagged exit-management problems",
    ),
)
JOURNAL_MIN = 2


class AcademyError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def nf(what: str) -> AcademyError:
    return AcademyError(404, "not_found", f"No such {what}")


def bad(msg: str, code: str = "invalid") -> AcademyError:
    return AcademyError(422, code, msg)


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _j(v: Any) -> str:
    return json.dumps(v, separators=(",", ":"), default=str)


class Academy:
    def __init__(
        self,
        store: Store,
        catalog: Catalog,
        labs: LabEnvironment,
        secret: bytes,
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.store = store
        self.cat = catalog
        self.labs = labs
        self.secret = secret
        self.wall = wall
        self.version = f"{catalog.curriculum.version}+{catalog.fingerprint}"

    # =============================================================== profile
    DEFAULT_PREFS: ClassVar[dict[str, bool]] = {
        "streaks": True,
        "recommendations": True,
        "notifications": True,
        "contextual": True,
    }

    def profile(self, user: str) -> dict[str, Any]:
        r = self.store.row("SELECT data FROM academy_profiles WHERE user_id = ?", (user,))
        data = json.loads(r["data"]) if r else {}
        data.setdefault("onboarded", False)
        data.setdefault("skipped", False)
        data.setdefault("path", "beginner")
        data.setdefault("timezone", "UTC")
        data["prefs"] = {**self.DEFAULT_PREFS, **data.get("prefs", {})}
        return dict(data)

    def _save_profile(self, user: str, data: dict[str, Any]) -> None:
        now = self.wall()
        self.store.execute(
            "INSERT INTO academy_profiles VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET "
            "data = excluded.data, updated_at = excluded.updated_at",
            (user, _j(data), now, now),
        )

    def onboard(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        """Optional onboarding. Self-reported experience only orders the suggested path; it never
        locks content and never counts as evidence of knowledge."""
        p = self.profile(user)
        if body.get("skip"):
            p.update(onboarded=True, skipped=True)
            self._save_profile(user, p)
            return self.profile(user)
        answers: dict[str, str] = {}
        for k, allowed in ONBOARDING.items():
            v = body.get(k)
            if v is not None and v not in allowed:
                raise bad(f"{k} must be one of {', '.join(allowed)}")
            if v is not None:
                answers[k] = v
        goals = body.get("goals") or []
        if not isinstance(goals, list) or not set(goals) <= set(GOALS):
            raise bad(f"goals must be a list of {', '.join(GOALS)}")
        path = body.get("path")
        if path is None:
            exp = answers.get("experience", "none")
            path = {"none": "beginner", "some": "developing", "experienced": "experienced"}[exp]
        if path not in self.cat.curriculum.paths:
            raise bad("unknown path")
        if body.get("timezone"):
            p["timezone"] = self._tz_name(body["timezone"])
        p.update(onboarded=True, skipped=False, answers=answers, goals=goals, path=path)
        self._save_profile(user, p)
        return self.profile(user)

    @staticmethod
    def _tz_name(name: Any) -> str:
        try:
            ZoneInfo(str(name))
        except (ZoneInfoNotFoundError, ValueError):
            raise bad("unknown time zone") from None
        return str(name)

    def update_prefs(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        p = self.profile(user)
        for k, v in body.items():
            if k == "timezone":
                p["timezone"] = self._tz_name(v)
            elif k == "path":
                if v not in self.cat.curriculum.paths:
                    raise bad("unknown path")
                p["path"] = v
            elif k in self.DEFAULT_PREFS:
                if not isinstance(v, bool):
                    raise bad(f"{k} must be true or false")
                p["prefs"][k] = v
            else:
                raise bad(f"unknown preference {k}")
        self._save_profile(user, p)
        return self.profile(user)

    def _today(self, user: str, at: int | None = None) -> str:
        tz = ZoneInfo(self.profile(user)["timezone"])
        return datetime.fromtimestamp((at or self.wall()) / 1000, tz).date().isoformat()

    def _learned(self, user: str) -> None:
        """Record a learning day (local date) for a meaningful learning activity."""
        now = self.wall()
        self.store.execute(
            "INSERT INTO academy_days VALUES (?, ?, 1, ?) ON CONFLICT(user_id, day) DO UPDATE SET "
            "activities = activities + 1",
            (user, self._today(user, now), now),
        )

    # ============================================================== progress
    def _progress_rows(self, user: str) -> dict[str, dict[str, Any]]:
        rows = self.store.rows("SELECT * FROM academy_progress WHERE user_id = ?", (user,))
        return {r["lesson_id"]: {**dict(r), "blocks": json.loads(r["blocks"])} for r in rows}

    def _completed(self, user: str) -> set[str]:
        return {
            r["lesson_id"]
            for r in self.store.rows(
                "SELECT lesson_id FROM academy_progress WHERE user_id = ? AND status = 'completed'",
                (user,),
            )
        }

    def _lesson(self, lesson_id: str) -> Lesson:
        les = self.cat.lessons.get(lesson_id)
        if les is None or les.status != "published":
            raise nf("lesson")
        return les

    def lesson(self, user: str, lesson_id: str) -> dict[str, Any]:
        les = self._lesson(lesson_id)
        view = self.cat.lesson_view(lesson_id)
        prog = self._progress_rows(user).get(lesson_id)
        view["progress"] = self._progress_view(user, les, prog)
        view["items"] = {
            ref: self._item_state(user, ref) for ref in self.cat.graded_refs(les, None)
        }
        view["reflections"] = {
            ref: self._reflection_state(user, ref)
            for ref, (lx, _b) in self.cat.reflections.items()
            if lx.id == les.id
        }
        view["bookmarked"] = self._bookmarked(user, "lesson", lesson_id)
        view["notes"] = self.notes(user, lesson_id)
        # Lesson charts: fixed, reviewed examples (the same for every learner).
        for s in view["sections"]:
            for b in s["blocks"]:
                if b["type"] == "chart":
                    b["data"] = self.chart_data(les.id, b)
        return view

    def chart_data(self, lesson_id: str, block: dict[str, Any]) -> dict[str, Any]:
        params = {k: v for k, v in block["params"].items() if k != "variant"}
        params["annotate"] = ",".join(block.get("annotate", []))
        from soba.academy import scenarios

        sc = scenarios.generate(
            self.secret,
            block["scenario"],
            f"chart:{lesson_id}",
            int(block["params"].get("variant", 0)),
            params,
        )
        return sc.public()

    def _progress_view(self, user: str, les: Lesson, prog: dict[str, Any] | None) -> dict[str, Any]:
        refs = self.cat.graded_refs(les)
        score = self._lesson_score(user, refs)
        return {
            "status": prog["status"] if prog else "not_started",
            "position": prog["position"] if prog else 0,
            "section": prog["section"] if prog else 0,
            "sections": len(les.sections),
            "blocks": prog["blocks"] if prog else [],
            "score": score,
            "pass_pct": les.completion.pass_pct,
            "started_at": prog["started_at"] if prog else None,
            "completed_at": prog["completed_at"] if prog else None,
            "requirements": "Reach the last section and score at least "
            f"{les.completion.pass_pct}% on the 'Your turn' items (best attempt of each counts).",
        }

    def _best(self, user: str, item: str) -> float | None:
        r = self.store.row(
            "SELECT MAX(score) AS s FROM academy_attempts WHERE user_id = ? AND item = ? AND "
            "status = 'submitted' "
            "AND item_kind IN ('question', 'exercise')",
            (user, item),
        )
        return None if r is None or r["s"] is None else float(r["s"])

    def _lesson_score(self, user: str, refs: list[str]) -> float | None:
        if not refs:
            return None
        tot = num = 0.0
        for ref in refs:
            w = self.cat.item_weight(ref)
            tot += w
            num += w * (self._best(user, ref) or 0.0)
        return round(num / tot * 100, 1)

    def save_position(
        self, user: str, lesson_id: str, position: int, block: str | None = None
    ) -> dict[str, Any]:
        les = self._lesson(lesson_id)
        if not 0 <= position < len(les.sections):
            raise bad("position is outside the lesson")
        if block is not None and (not isinstance(block, str) or len(block) > 80):
            raise bad("invalid block id")
        now = self.wall()
        with self.store.tx():
            prog = self._progress_rows(user).get(lesson_id)
            if prog is None:
                self.store.execute(
                    "INSERT INTO academy_progress VALUES (?, ?, ?, 'started', ?, ?, ?, ?, ?, NULL)",
                    (
                        user,
                        lesson_id,
                        les.version,
                        position,
                        position,
                        _j([block] if block else []),
                        now,
                        now,
                    ),
                )
            else:
                blocks = prog["blocks"]
                if block and block not in blocks:
                    blocks.append(block)
                self.store.execute(
                    "UPDATE academy_progress SET section = MAX(section, ?), position = ?, blocks "
                    "= ?, updated_at = ? "
                    "WHERE user_id = ? AND lesson_id = ?",
                    (position, position, _j(blocks[-200:]), now, user, lesson_id),
                )
            events = self._check_lesson(user, les)
        return {
            "progress": self._progress_view(user, les, self._progress_rows(user).get(lesson_id)),
            "events": events,
        }

    def _check_lesson(self, user: str, les: Lesson) -> list[dict[str, Any]]:
        """Explicit completion criteria: opening a lesson never completes it."""
        prog = self._progress_rows(user).get(les.id)
        if prog is None or prog["status"] == "completed":
            return []
        if prog["section"] < len(les.sections) - 1:
            return []
        score = self._lesson_score(user, self.cat.graded_refs(les))
        if score is not None and score < les.completion.pass_pct:
            return []
        now = self.wall()
        self.store.execute(
            "UPDATE academy_progress SET status = 'completed', completed_at = ?, lesson_version = "
            "? "
            "WHERE user_id = ? AND lesson_id = ?",
            (now, les.version, user, les.id),
        )
        out = [{"type": "lesson.completed", "lesson": les.id, "title": les.title}]
        out += self._xp(user, f"lesson:{les.id}", M.XP_RULES["lesson"][0], "lesson", les.id)
        self._learned(user)
        out += self._achievements(user)
        return out

    # ================================================================ rewards
    def _xp(self, user: str, key: str, amount: int, reason: str, ref: str) -> list[dict[str, Any]]:
        cur = self.store.execute(
            "INSERT OR IGNORE INTO academy_xp VALUES (?, ?, ?, ?, ?, ?)",
            (user, key, amount, reason, ref, self.wall()),
        )
        if cur.rowcount and amount:
            return [{"type": "xp.awarded", "amount": amount, "reason": reason, "ref": ref}]
        return []

    def _xp_total(self, user: str) -> int:
        r = self.store.row(
            "SELECT COALESCE(SUM(amount), 0) AS s FROM academy_xp WHERE user_id = ?", (user,)
        )
        return int(r["s"]) if r else 0

    def _assessments_passed(self, user: str) -> set[str]:
        return {
            r["item"].split(":", 1)[1]
            for r in self.store.rows(
                "SELECT DISTINCT item FROM academy_attempts WHERE user_id = ? AND item_kind = "
                "'assessment' "
                "AND passed = 1 AND item LIKE 'assessment:%'",
                (user,),
            )
        }

    def _labs_completed(self, user: str) -> set[str]:
        return {
            r["lab_id"]
            for r in self.store.rows(
                "SELECT DISTINCT lab_id FROM academy_labs WHERE user_id = ? AND status = "
                "'completed'",
                (user,),
            )
        }

    def _modules_completed(self, user: str, done: set[str]) -> set[str]:
        return {
            m.id
            for m in self.cat.curriculum.modules
            if m.status == "published"
            and all(les.id in done for les in self.cat.module_lessons(m.id))
        }

    def _exercises_passed(self, user: str) -> set[str]:
        return {
            r["item"]
            for r in self.store.rows(
                "SELECT DISTINCT item FROM academy_attempts WHERE user_id = ? AND item_kind = "
                "'exercise' AND passed = 1",
                (user,),
            )
        }

    def _achievement_progress(self, user: str) -> list[dict[str, Any]]:
        done = self._completed(user)
        mods = self._modules_completed(user, done)
        labs = self._labs_completed(user)
        assessed = self._assessments_passed(user)
        exercises = self._exercises_passed(user)
        days = self.store.row("SELECT COUNT(*) AS n FROM academy_days WHERE user_id = ?", (user,))
        ndays = int(days["n"]) if days else 0
        published = [lid for lid in self.cat.lessons if self.cat.published(lid)]
        earned = {
            r["achievement_id"]: r["awarded_at"]
            for r in self.store.rows(
                "SELECT * FROM academy_achievements WHERE user_id = ?", (user,)
            )
        }
        ch = self._challenge_record(user)
        facts = awards.facts(self.store, user)
        out = []
        for a in self.cat.curriculum.achievements:
            have, need = {
                "lessons_completed": (len(done), a.count),
                "lesson_completed": (int(a.ref in done), 1),
                "module_completed": (int(a.ref in mods), 1),
                "exercises_passed": (len(exercises), a.count),
                "labs_completed": (len(labs), a.count),
                "lab_completed": (int(a.ref in labs), 1),
                "assessment_passed": (int(a.ref in assessed), 1),
                "learning_days": (ndays, a.count),
                "curriculum_completed": (sum(1 for x in published if x in done), len(published)),
                "challenges_passed": (len(ch["passed"]), a.count),
                "challenge_passed": (int(a.ref in ch["passed"]), 1),
                "challenge_category_passed": (int(a.ref in ch["categories"]), 1),
                "challenge_plan_followed": (len(ch["plan"]), a.count),
                "challenges_reviewed": (len(ch["reviewed"]), a.count),
                "competition": (len(facts.get(a.ref, [])), a.count),
            }[a.rule]
            out.append(
                {
                    **a.model_dump(),
                    "progress": min(have, need),
                    "target": need,
                    "met": have >= need,
                    "earned_at": earned.get(a.id),
                }
            )
        return out

    # ============================================================= challenges
    def _challenge_record(self, user: str) -> dict[str, set[str]]:
        """What official challenge attempts prove. Private challenges earn nothing: their rules
        can be made trivial."""
        out: dict[str, set[str]] = {k: set() for k in ("passed", "categories", "plan", "reviewed")}
        for a in challenge_repo.attempts(self.store, user):
            if not a.official or a.outcome is None or a.report is None:
                continue
            if a.outcome == "passed":
                out["passed"].add(a.challenge_id)
                out["categories"].add(a.category)
            if any(c["id"] == "plan_adherence" for c in a.report["demonstrated"]):
                out["plan"].add(a.challenge_id)
            if a.outcome != "withdrawn" and self._challenge_reviewed(a.id):
                out["reviewed"].add(a.challenge_id)
        return out

    def _challenge_reviewed(self, attempt_id: str) -> bool:
        r = self.store.row("SELECT data FROM challenge_reviews WHERE attempt_id = ?", (attempt_id,))
        return r is not None and sum(len(v) for v in json.loads(r["data"]).values()) >= 40

    def sync_challenges(self, user: str) -> list[dict[str, Any]]:
        """XP, achievements and recommendations from finished challenge attempts, computed from
        the server's own records. Safe to run any number of times: every reward has one key."""
        out: list[dict[str, Any]] = []
        ended = [
            a
            for a in reversed(challenge_repo.attempts(self.store, user))
            if a.outcome is not None and a.report is not None
        ]
        with self.store.tx():
            best: dict[tuple[str, str], int] = {}
            for a in ended:
                if not a.official or a.outcome == "withdrawn":
                    continue
                assert a.report is not None
                cid = a.challenge_id
                if a.outcome == "passed":
                    xp = a.definition.rewards.xp
                    out += self._xp(user, f"challenge:{cid}", xp, "challenge", cid)
                for c in a.report["demonstrated"]:
                    key = f"challenge-skill:{cid}:{c['id']}"
                    out += self._xp(user, key, M.XP_RULES["challenge_skill"][0], "skill", cid)
                if self._challenge_reviewed(a.id):
                    n = M.XP_RULES["challenge_review"][0]
                    out += self._xp(user, f"challenge-review:{cid}", n, "challenge review", cid)
                score = a.report["assessment"]["score"]
                if score is not None:
                    first = best.setdefault((cid, a.fingerprint), score)
                    if score >= first + 10:
                        n = M.XP_RULES["challenge_improvement"][0]
                        key = f"challenge-improvement:{cid}"
                        out += self._xp(user, key, n, "improvement", cid)
            if self.profile(user)["prefs"]["recommendations"]:
                self._challenge_recommendations(user, ended)
            out += self._achievements(user)
        return out

    def challenge_rewards(self, user: str) -> dict[str, Any]:
        """Progress on the achievements challenges can earn, and what earns XP."""
        xp = self.store.row(
            "SELECT COALESCE(SUM(amount), 0) AS s FROM academy_xp WHERE user_id = ? AND key LIKE "
            "'challenge%'",
            (user,),
        )
        return {
            "achievements": [
                a for a in self._achievement_progress(user) if a["rule"].startswith("challenge")
            ],
            "xp": int(xp["s"]) if xp else 0,
            "rules": [
                {"key": k, "xp": v[0], "description": v[1]}
                for k, v in M.XP_RULES.items()
                if k.startswith("challenge")
            ],
            "note": "Only official challenges count. Private challenges, trades, profits and "
            "repeated attempts earn nothing.",
        }

    def _challenge_recommendations(self, user: str, ended: list[challenge_repo.AttemptRow]) -> None:
        """One recommendation per rule and target, with every attempt that supports it."""
        found: dict[tuple[str, str], list[tuple[dict[str, Any], str]]] = defaultdict(list)
        for a in ended:
            for r in (a.report or {}).get("recommendations", []):
                found[(r["rule"], r["target"])].append((r, a.id))
        for (rule, target), rows in found.items():
            r = rows[-1][0]
            why = r["why"]
            if len(rows) > 1:
                why += f" It came up in {len(rows)} attempts."
            self._upsert_rec(
                user,
                rule,
                r["skill"] if r["skill"] in SKILLS else "risk",
                r["kind"],
                target,
                {"source": "challenge", "attempts": [x[1] for x in rows], "count": len(rows)},
                why,
                len(rows),
            )

    # =========================================================== competitions
    def lessons_completed(self, user: str) -> set[str]:
        return set(self._completed(user))

    def competition_achievements(self, user: str) -> list[dict[str, Any]]:
        """Earned competitive achievements, for results and public profiles."""
        return [
            a
            for a in self._achievement_progress(user)
            if a["rule"] == "competition" and a["earned_at"] is not None
        ]

    def sync_competitions(self, user: str, results: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """XP, achievements and recommendations from finalized official results. Like
        :meth:`sync_challenges` it can run any number of times. Places, profits, ratings and the
        number of competitions earn no XP."""
        out: list[dict[str, Any]] = []
        found: dict[str, list[tuple[dict[str, Any], str]]] = defaultdict(list)
        with self.store.tx():
            for r in results:
                if r["valid"]:
                    key = f"competition:{r['def_id']}"
                    out += self._xp(user, key, r["xp"], "competition", r["def_id"])
                    if r["safe"]:
                        n = M.XP_RULES["competition_risk"][0]
                        key = f"competition-risk:{r['def_id']}"
                        out += self._xp(user, key, n, "risk control", r["def_id"])
                for x in r["recommendations"]:
                    if x["kind"] == "lesson" and self.cat.published(x["target"]):
                        found[x["target"]].append((x, r["participant_id"]))
            if self.profile(user)["prefs"]["recommendations"]:
                for target, rows in found.items():
                    why = f"{rows[-1][0]['why']} (competition)"
                    ev = {"source": "competition", "results": [p for _, p in rows],
                          "count": len(rows)}  # fmt: skip
                    self._upsert_rec(
                        user, "competition_review", "risk", "lesson", target, ev, why, len(rows)
                    )
            out += self._achievements(user)
        return out

    def _achievements(self, user: str) -> list[dict[str, Any]]:
        """Idempotent: an achievement row can only be inserted once."""
        out = []
        now = self.wall()
        for a in self._achievement_progress(user):
            if a["met"] and a["earned_at"] is None:
                cur = self.store.execute(
                    "INSERT OR IGNORE INTO academy_achievements VALUES (?, ?, ?, ?)",
                    (user, a["id"], now, _j({"rule": a["rule"], "progress": a["progress"]})),
                )
                if cur.rowcount:
                    out.append({"type": "achievement.unlocked", "id": a["id"], "title": a["title"]})
        out += self._certificates(user)
        return out

    def _certificates(self, user: str) -> list[dict[str, Any]]:
        """SOBA educational completion certificates: issued once per module when every published
        lesson of the module is completed AND its module check is passed."""
        done = self._completed(user)
        assessed = self._assessments_passed(user)
        out = []
        for m in self.cat.curriculum.modules:
            if m.status != "published" or m.id not in self._modules_completed(user, done):
                continue
            if m.assessment and m.id not in assessed:
                continue
            data = {
                "module": m.id,
                "title": m.title,
                "requirements": f"Completed all {len(self.cat.module_lessons(m.id))} published "
                "lessons" + (f" and passed the '{m.assessment.title}'" if m.assessment else ""),
                "statement": "SOBA educational completion certificate. Not an accredited "
                "qualification, "
                "a regulatory licence or proof of professional trading competence.",
                "content_version": self.version,
            }
            cur = self.store.execute(
                "INSERT OR IGNORE INTO academy_certificates VALUES (?, ?, ?, ?, ?)",
                (_id("cert"), user, m.id, self.wall(), _j(data)),
            )
            if cur.rowcount:
                out.append({"type": "certificate.issued", "module": m.id, "title": m.title})
        return out

    def certificates(self, user: str) -> list[dict[str, Any]]:
        return [
            {
                "id": r["id"],
                "scope": r["scope"],
                "issued_at": r["issued_at"],
                **json.loads(r["data"]),
            }
            for r in self.store.rows(
                "SELECT * FROM academy_certificates WHERE user_id = ? ORDER BY issued_at", (user,)
            )
        ]

    # =============================================================== attempts
    def _item(self, ref: str) -> tuple[Lesson, QuestionBase | Exercise]:
        if ref in self.cat.questions:
            return self.cat.questions[ref]
        if ref in self.cat.exercises:
            return self.cat.exercises[ref]
        raise nf("question or exercise")

    def _attempts(self, user: str, item: str, context: str | None = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM academy_attempts WHERE user_id = ? AND item = ?"
        args: tuple[Any, ...] = (user, item)
        if context:
            sql += " AND context = ?"
            args += (context,)
        return [dict(r) for r in self.store.rows(sql + " ORDER BY created_at, rowid", args)]

    def _item_state(self, user: str, ref: str) -> dict[str, Any]:
        atts = [a for a in self._attempts(user, ref) if a["context"] != "assessment"]
        sub = [a for a in atts if a["status"] == "submitted"]
        last = sub[-1] if sub else None
        open_ = next((a for a in reversed(atts) if a["status"] == "open"), None)
        wrong = sum(1 for a in sub if not a["passed"])
        _les, item = self._item(ref)
        passed = any(a["passed"] for a in sub)
        reveal = passed or bool(last and last["revealed"]) or wrong >= REVEAL_AFTER
        state: dict[str, Any] = {
            "attempts": len(sub),
            "passed": passed,
            "best": max((a["score"] for a in sub), default=None),
            "hints_used": open_["hints"] if open_ else (last["hints"] if last else 0),
            "hints": item.hints[: (open_["hints"] if open_ else 0)] if not item.formal else [],
            "can_reveal": not item.formal and not passed and wrong >= REVEAL_AFTER,
            "last": None
            if last is None
            else {
                **json.loads(last["result"]),
                "submission": json.loads(last["submission"]),
                **({} if reveal else {"expected": None, "explanation": None}),
            },
            "history": [
                {
                    "at": a["submitted_at"],
                    "score": a["score"],
                    "passed": bool(a["passed"]),
                    "context": a["context"],
                }
                for a in sub[-20:]
            ],
        }
        if open_ and open_["item_kind"] == "exercise":
            state["open_attempt"] = open_["id"]
        return state

    def _reflection_state(self, user: str, ref: str) -> dict[str, Any]:
        r = self.store.row(
            "SELECT * FROM academy_attempts WHERE user_id = ? AND item = ? AND item_kind = "
            "'reflection' "
            "ORDER BY created_at DESC, rowid DESC LIMIT 1",
            (user, ref),
        )
        if r is None:
            return {"text": "", "checked": [], "complete": False}
        s = json.loads(r["submission"])
        return {
            "text": s["text"],
            "checked": s["checked"],
            "complete": bool(r["passed"]),
            "at": r["submitted_at"],
        }

    def _open_attempt(
        self,
        user: str,
        ref: str,
        kind: str,
        context: str,
        context_id: str | None,
        variant: int | None,
    ) -> dict[str, Any]:
        _les, item = self._item(ref)
        aid = _id("att")
        self.store.execute(
            "INSERT INTO academy_attempts (id, user_id, item, item_kind, item_version, "
            "content_version, context, context_id, variant, status, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)",
            (
                aid,
                user,
                ref,
                kind,
                item.version,
                self.version,
                context,
                context_id,
                variant,
                self.wall(),
            ),
        )
        return dict(self.store.row("SELECT * FROM academy_attempts WHERE id = ?", (aid,)) or {})

    def hint(self, user: str, ref: str) -> dict[str, Any]:
        """Progressive hints: each call reveals one more. Formal items have none."""
        _les, item = self._item(ref)
        if item.formal or not item.hints:
            raise AcademyError(409, "no_hints", "This item has no hints")
        kind = "question" if ref in self.cat.questions else "exercise"
        atts = [
            a
            for a in self._attempts(user, ref)
            if a["status"] == "open" and a["context"] != "assessment"
        ]
        att = atts[-1] if atts else self._open_attempt(user, ref, kind, "lesson", None, None)
        n = min(len(item.hints), int(att["hints"]) + 1)
        self.store.execute("UPDATE academy_attempts SET hints = ? WHERE id = ?", (n, att["id"]))
        return {"hints": item.hints[:n], "remaining": len(item.hints) - n}

    def reveal(self, user: str, ref: str) -> dict[str, Any]:
        """Show the expected answer after REVEAL_AFTER wrong tries. Revealing forfeits the
        first-pass XP for this item (an XP key with 0 points is stored)."""
        _les, item = self._item(ref)
        sub = [
            a
            for a in self._attempts(user, ref)
            if a["status"] == "submitted" and a["context"] != "assessment"
        ]
        wrong = sum(1 for a in sub if not a["passed"])
        if item.formal or wrong < REVEAL_AFTER:
            raise AcademyError(409, "not_yet", f"The answer is offered after {REVEAL_AFTER} tries")
        last = sub[-1]
        self.store.execute("UPDATE academy_attempts SET revealed = 1 WHERE id = ?", (last["id"],))
        self._xp(user, f"item:{ref}", 0, "answer revealed", ref)
        res = json.loads(last["result"])
        return {"expected": res.get("expected"), "explanation": res.get("explanation")}

    def answer(
        self,
        user: str,
        ref: str,
        answer: Any,
        context: str = "lesson",
        context_id: str | None = None,
        client_key: str | None = None,
    ) -> dict[str, Any]:
        """Submit an answer to a question (lesson, review). Idempotent with ``client_key``."""
        if context not in ("lesson", "review"):
            raise bad("context must be lesson or review")
        if ref not in self.cat.questions:
            raise nf("question")
        les, q = self.cat.questions[ref]
        if client_key:
            prev = self.store.row(
                "SELECT * FROM academy_attempts WHERE user_id = ? AND client_key = ?",
                (user, client_key),
            )
            if prev is not None:
                return self._result_payload(user, ref, dict(prev), [])
        try:
            res = ev.question(q, answer)
        except ev.SubmissionError as e:
            raise bad(str(e), "invalid_answer") from None
        with self.store.tx():
            opens = [
                a
                for a in self._attempts(user, ref)
                if a["status"] == "open" and a["context"] != "assessment"
            ]
            att = (
                opens[-1]
                if opens
                else self._open_attempt(user, ref, "question", context, context_id, None)
            )
            events = self._record(user, att, les, q, "question", answer, res, context, client_key)
        return self._result_payload(user, ref, self._attempt(att["id"]), events)

    def _attempt(self, aid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM academy_attempts WHERE id = ?", (aid,))
        if r is None:
            raise nf("attempt")
        return dict(r)

    def _record(
        self,
        user: str,
        att: dict[str, Any],
        les: Lesson,
        item: QuestionBase | Exercise,
        kind: str,
        submission: Any,
        res: ev.Result,
        context: str,
        client_key: str | None,
    ) -> list[dict[str, Any]]:
        """Store a submission, its skill evidence, review schedule and rewards (one transaction)."""
        now = self.wall()
        ref = att["item"]
        prior_pass = any(
            a["passed"] for a in self._attempts(user, ref) if a["status"] == "submitted"
        )
        self.store.execute(
            "UPDATE academy_attempts SET status = 'submitted', submission = ?, result = ?, score "
            "= ?, passed = ?, "
            "client_key = ?, context = ?, submitted_at = ? WHERE id = ?",
            (
                _j(submission),
                _j(res.to_json(reveal=True)),
                res.score,
                int(res.passed),
                client_key,
                context,
                now,
                att["id"],
            ),
        )
        for skill in item.skills:
            self.store.execute(
                "INSERT OR IGNORE INTO academy_evidence VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    att["id"],
                    user,
                    skill,
                    ref,
                    kind,
                    item.difficulty,
                    item.weight,
                    res.score,
                    att["variant"],
                    now,
                ),
            )
        events: list[dict[str, Any]] = [
            {"type": "attempt.submitted", "item": ref, "passed": res.passed}
        ]
        if kind == "question" and context != "assessment":
            r = self.store.row(
                "SELECT box, due_at FROM academy_reviews WHERE user_id = ? AND item = ?",
                (user, ref),
            )
            was_due = r is not None and r["due_at"] <= now
            box, due = M.schedule(None if r is None else int(r["box"]), res.passed, now)
            self.store.execute(
                "INSERT INTO academy_reviews VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, item) "
                "DO UPDATE SET "
                "box = excluded.box, due_at = excluded.due_at, last_at = excluded.last_at, "
                "lapses = academy_reviews.lapses + ?",
                (user, ref, box, due, now, 0 if res.passed else 1, 0 if res.passed else 1),
            )
            if context == "review" and was_due and res.passed:
                day = self._today(user, now)
                n = self.store.row(
                    "SELECT COUNT(*) AS n FROM academy_xp WHERE user_id = ? AND key LIKE ?",
                    (user, f"review:%:{day}"),
                )
                if n is not None and int(n["n"]) < M.MAX_REVIEW_REWARDS_PER_DAY:
                    events += self._xp(
                        user, f"review:{ref}:{day}", M.XP_RULES["review"][0], "review", ref
                    )
        if res.passed and not prior_pass:
            events += self._xp(user, f"item:{ref}", M.xp_for_item(item.difficulty), kind, ref)
        if res.passed and kind == "exercise" and att["variant"] is not None:
            got = self.store.row(
                "SELECT COUNT(*) AS n FROM academy_xp WHERE user_id = ? AND key LIKE ?",
                (user, f"variant:{ref}:%"),
            )
            if got is not None and int(got["n"]) < M.MAX_VARIANT_REWARDS:
                events += self._xp(
                    user,
                    f"variant:{ref}:{att['variant']}",
                    M.XP_RULES["variant"][0],
                    "new scenario",
                    ref,
                )
        if res.passed or context == "review":
            self._learned(user)
        if context in ("lesson", "review", "lab"):
            events += self._check_lesson(user, les)
        events += self._achievements(user)
        return events

    def _result_payload(
        self, user: str, ref: str, att: dict[str, Any], events: list[dict[str, Any]]
    ) -> dict[str, Any]:
        state = self._item_state(user, ref)
        result = json.loads(att["result"])
        reveal = (
            state["passed"]
            or (state["can_reveal"] is False and state["attempts"] >= REVEAL_AFTER)
            or bool(att["revealed"])
        )
        _les, item = self._item(ref)
        if item.formal:
            reveal = False
        if not reveal:
            result["expected"] = None
            result["explanation"] = None
        out = {"attempt_id": att["id"], "result": result, "state": state, "events": events}
        if att["item_kind"] == "exercise" and att["variant"] is not None:
            _l, x = self.cat.exercises[ref]
            sc = build(self.secret, x, int(att["variant"]))
            if sc.reveal:
                out["revealed_candles"] = sc.revealed()
        return out

    # --------------------------------------------------------------- exercises
    def start_exercise(
        self, user: str, ref: str, context: str = "lesson", context_id: str | None = None
    ) -> dict[str, Any]:
        """A new attempt on a NEW scenario variant (the variant number stays on the server)."""
        if ref not in self.cat.exercises:
            raise nf("exercise")
        if context not in ("lesson", "lab"):
            raise bad("context must be lesson or lab")
        _les, x = self.cat.exercises[ref]
        variant = random.SystemRandom().randrange(1, 2**31)
        with self.store.tx():
            # close earlier open attempts of this exercise in the same context (hints carry over)
            hints = 0
            for a in self._attempts(user, ref):
                if (
                    a["status"] == "open"
                    and a["context"] == context
                    and a["context_id"] == context_id
                ):
                    hints = max(hints, int(a["hints"]))
                    self.store.execute("DELETE FROM academy_attempts WHERE id = ?", (a["id"],))
            att = self._open_attempt(user, ref, "exercise", context, context_id, variant)
            if hints:
                self.store.execute(
                    "UPDATE academy_attempts SET hints = ? WHERE id = ?", (hints, att["id"])
                )
        sc = build(self.secret, x, variant)
        from soba.academy.catalog import public_exercise

        return {
            "attempt_id": att["id"],
            "exercise": public_exercise(x),
            "ref": ref,
            "scenario": sc.public(),
        }

    def exercise_attempt(self, user: str, attempt_id: str) -> dict[str, Any]:
        att = self._attempt(attempt_id)
        if att["user_id"] != user or att["item_kind"] != "exercise":
            raise nf("attempt")
        _les, x = self.cat.exercises[att["item"]]
        sc = build(self.secret, x, int(att["variant"]))
        from soba.academy.catalog import public_exercise

        out = {
            "attempt_id": att["id"],
            "exercise": public_exercise(x),
            "ref": att["item"],
            "scenario": sc.public(),
            "status": att["status"],
        }
        if att["status"] == "submitted":
            out["result"] = self._result_payload(user, att["item"], att, [])["result"]
            if sc.reveal:
                out["revealed_candles"] = sc.revealed()
        return out

    def submit_exercise(
        self, user: str, attempt_id: str, submission: Any, client_key: str | None = None
    ) -> dict[str, Any]:
        att = self._attempt(attempt_id)
        if att["user_id"] != user or att["item_kind"] != "exercise":
            raise nf("attempt")
        if att["status"] == "submitted":
            # A repeated submission (e.g. a network retry): the first result stands and nothing
            # is awarded again.
            return self._result_payload(user, att["item"], att, [])
        les, x = self.cat.exercises[att["item"]]
        if att["item_version"] != x.version:
            raise AcademyError(
                409, "stale_attempt", "This exercise was updated; start a new attempt"
            )
        sc = build(self.secret, x, int(att["variant"]))
        try:
            res = ev.exercise(x, sc, submission)
        except ev.SubmissionError as e:
            raise bad(str(e), "invalid_answer") from None
        with self.store.tx():
            events = self._record(
                user, att, les, x, "exercise", submission, res, att["context"], client_key
            )
        return self._result_payload(user, att["item"], self._attempt(att["id"]), events)

    def reflect(self, user: str, ref: str, text: str, checked: list[int]) -> dict[str, Any]:
        if ref not in self.cat.reflections:
            raise nf("reflection")
        _les, block = self.cat.reflections[ref]
        try:
            res = ev.reflection(block.rubric, text, checked)
        except ev.SubmissionError as e:
            raise bad(str(e)) from None
        now = self.wall()
        events: list[dict[str, Any]] = []
        with self.store.tx():
            self.store.execute(
                "INSERT INTO academy_attempts (id, user_id, item, item_kind, item_version, "
                "content_version, context, "
                "status, submission, result, score, passed, created_at, submitted_at) "
                "VALUES (?, ?, ?, 'reflection', 1, ?, 'lesson', 'submitted', ?, ?, ?, ?, ?, ?)",
                (
                    _id("att"),
                    user,
                    ref,
                    self.version,
                    _j({"text": text, "checked": sorted(set(checked))}),
                    _j(res.to_json(reveal=True)),
                    res.score,
                    int(res.passed),
                    now,
                    now,
                ),
            )
            if res.passed:
                events += self._xp(
                    user, f"reflection:{ref}", M.XP_RULES["reflection"][0], "reflection", ref
                )
                self._learned(user)
                events += self._achievements(user)
        return {
            "result": res.to_json(reveal=True),
            "state": self._reflection_state(user, ref),
            "events": events,
        }

    # ============================================================ assessments
    def _assessment_refs(self, kind: str) -> tuple[list[str], int, str]:
        if kind == "diagnostic":
            return list(self.cat.curriculum.diagnostic), 0, "Diagnostic"
        m = self.cat.modules.get(kind)
        if m is None or m.assessment is None:
            raise nf("assessment")
        return list(m.assessment.questions), m.assessment.pass_pct, m.assessment.title

    def start_assessment(self, user: str, kind: str) -> dict[str, Any]:
        refs, pass_pct, title = self._assessment_refs(kind)
        aid = _id("asm")
        self.store.execute(
            "INSERT INTO academy_attempts (id, user_id, item, item_kind, item_version, "
            "content_version, context, "
            "status, created_at) VALUES (?, ?, ?, 'assessment', 1, ?, ?, 'open', ?)",
            (
                aid,
                user,
                "diagnostic" if kind == "diagnostic" else f"assessment:{kind}",
                self.version,
                "diagnostic" if kind == "diagnostic" else "assessment",
                self.wall(),
            ),
        )
        qs = []
        for ref in refs:
            _les, q = self.cat.questions[ref]
            pq = public_question(q)
            pq["hint_count"] = 0  # formal: no hints during an assessment
            qs.append({"ref": ref, **pq})
        return {
            "attempt_id": aid,
            "kind": kind,
            "title": title,
            "pass_pct": pass_pct,
            "questions": qs,
            "rules": "Answer every question, then submit once. No hints; explanations are shown "
            "after "
            "you submit. You can retake it later. Passing is a curriculum check, not a "
            "professional "
            "qualification.",
        }

    def submit_assessment(
        self, user: str, attempt_id: str, answers: dict[str, Any]
    ) -> dict[str, Any]:
        att = self._attempt(attempt_id)
        if att["user_id"] != user or att["item_kind"] != "assessment":
            raise nf("assessment attempt")
        kind = "diagnostic" if att["item"] == "diagnostic" else att["item"].split(":", 1)[1]
        if att["status"] == "submitted":
            done: dict[str, Any] = json.loads(att["result"])
            return done
        refs, pass_pct, title = self._assessment_refs(kind)
        if not isinstance(answers, dict) or set(answers) - set(refs):
            raise bad("answers must map the assessment's questions to answers")
        results = []
        tot = num = 0.0
        per_skill: dict[str, list[float]] = defaultdict(list)
        evaluated: list[tuple[str, Lesson, QuestionBase, Any, ev.Result]] = []
        for ref in refs:
            les, q = self.cat.questions[ref]
            if ref not in answers:
                res = ev.Result(
                    "exact",
                    0.0,
                    False,
                    "No answer",
                    "Not answered.",
                    [],
                    explanation=q.explanation,
                    review=q.concept,
                )
            else:
                try:
                    res = ev.question(q, answers[ref])
                except ev.SubmissionError as e:
                    raise bad(f"{ref}: {e}", "invalid_answer") from None
            evaluated.append((ref, les, q, answers.get(ref), res))
            tot += q.weight
            num += q.weight * res.score
            for s in q.skills:
                per_skill[s].append(res.score)
            results.append({"ref": ref, "prompt": q.prompt, **res.to_json(reveal=True)})
        score = round(num / tot * 100, 1) if tot else 0.0
        passed = kind == "diagnostic" or score >= pass_pct
        out: dict[str, Any] = {
            "attempt_id": attempt_id,
            "kind": kind,
            "title": title,
            "score": score,
            "pass_pct": pass_pct,
            "passed": passed,
            "results": results,
            "skills": {s: round(sum(v) / len(v) * 100, 1) for s, v in per_skill.items()},
        }
        events: list[dict[str, Any]] = []
        with self.store.tx():
            for ref, les, qb, a, res in evaluated:
                if a is None:
                    continue
                sub = self._open_attempt(user, ref, "question", "assessment", attempt_id, None)
                events += self._record(user, sub, les, qb, "question", a, res, "assessment", None)
            if kind == "diagnostic":
                out["suggested_start"] = self._diagnostic_start(out["skills"])
                events += self._xp(
                    user, "diagnostic", M.XP_RULES["diagnostic"][0], "diagnostic", "diagnostic"
                )
            elif passed:
                events += self._xp(
                    user, f"assessment:{kind}", M.XP_RULES["assessment"][0], "module check", kind
                )
            out["events"] = events
            self.store.execute(
                "UPDATE academy_attempts SET status = 'submitted', submission = ?, result = ?, "
                "score = ?, passed = ?, "
                "submitted_at = ? WHERE id = ?",
                (_j(answers), _j(out), score / 100, int(passed), self.wall(), attempt_id),
            )
            self._learned(user)
            out["events"] = events + self._achievements(user)
        return out

    def _diagnostic_start(self, skills: dict[str, float]) -> list[dict[str, Any]]:
        """Lessons for the weakest skills (below 70%) of the diagnostic, in curriculum order."""
        weak = [s for s, v in sorted(skills.items(), key=lambda kv: kv[1]) if v < 70]
        out: list[dict[str, Any]] = []
        for s in weak:
            for m in sorted(self.cat.curriculum.modules, key=lambda m: m.number):
                for les in self.cat.module_lessons(m.id):
                    if s in les.skills and les.id not in [o["id"] for o in out]:
                        out.append(
                            {
                                "id": les.id,
                                "title": les.title,
                                "skill": s,
                                "why": f"The diagnostic scored {skills[s]}% on {SKILLS[s].lower()}",
                            }
                        )
                        break
                else:
                    continue
                break
        return out[:5]

    # ================================================================ mastery
    def _evidence(self, user: str) -> dict[str, list[M.Evidence]]:
        rows = self.store.rows(
            "SELECT * FROM academy_evidence WHERE user_id = ? ORDER BY created_at, rowid", (user,)
        )
        out: dict[str, list[M.Evidence]] = defaultdict(list)
        for r in rows:
            out[r["skill"]].append(
                M.Evidence(
                    r["skill"],
                    r["item"],
                    r["item_kind"],
                    int(r["difficulty"]),
                    float(r["weight"]),
                    float(r["score"]),
                    int(r["created_at"]),
                    r["variant"],
                )
            )
        return out

    def mastery(self, user: str) -> dict[str, Any]:
        ev_ = self._evidence(user)
        due = self._due(user)
        skills = []
        for sid, title in SKILLS.items():
            m = M.mastery(ev_.get(sid, []))
            for row in m["evidence"]:
                row["title"] = self._item_title(row["item"])
            weak = [r for r in m["evidence"] if r["score"] < 70]
            skills.append(
                {
                    "id": sid,
                    "title": title,
                    **m,
                    "review_due": sum(1 for d in due if sid in self.cat.item_skills(d)),
                    "needs_review": [r["item"] for r in weak][:5],
                    "lessons": [
                        les.id
                        for les in self.cat.lessons.values()
                        if sid in les.skills and les.status == "published"
                    ],
                }
            )
        return {
            "skills": skills,
            "method": "Each skill's estimate is a weighted mean of your assessed answers and "
            "practical exercises "
            "for that skill (last 3 attempts per item; harder items and practical tasks count "
            "more). Fewer than 3 "
            "different items = insufficient evidence. Profits, trade counts, balances and time "
            "spent never count. "
            "This is curriculum mastery inside SOBA, not real-world trading competence.",
        }

    def _item_title(self, ref: str) -> str:
        if ref in self.cat.questions:
            les, _q = self.cat.questions[ref]
            return f"{les.title}: question"
        if ref in self.cat.exercises:
            les, x = self.cat.exercises[ref]
            return f"{les.title}: {x.title}"
        if ref.startswith("lab:"):
            parts = ref.split(":")
            lab = self.cat.labs.get(parts[1])
            return f"{lab.title}: task" if lab else ref
        return ref

    # ==================================================================== XP
    def xp(self, user: str, limit: int = 50, offset: int = 0) -> dict[str, Any]:
        rows = self.store.rows(
            "SELECT * FROM academy_xp WHERE user_id = ? AND amount > 0 ORDER BY created_at DESC, "
            "rowid DESC LIMIT ? OFFSET ?",
            (user, max(1, min(limit, 200)), max(0, offset)),
        )
        total = self._xp_total(user)
        done = self._completed(user)
        lv = M.level_for(
            [lv.model_dump() for lv in self.cat.curriculum.levels],
            total,
            len(done),
            len(self._assessments_passed(user)),
        )
        return {
            "total": total,
            "level": lv,
            "history": [
                {k: r[k] for k in ("key", "amount", "reason", "ref", "created_at")} for r in rows
            ],
            "rules": [{"key": k, "xp": v[0], "description": v[1]} for k, v in M.XP_RULES.items()],
            "never": "No XP for placing trades, position size, leverage, profits or time spent in "
            "the app.",
        }

    def achievements(self, user: str) -> dict[str, Any]:
        return {
            "achievements": self._achievement_progress(user),
            "certificates": self.certificates(user),
        }

    def streak(self, user: str) -> dict[str, Any]:
        days = [
            r["day"]
            for r in self.store.rows("SELECT day FROM academy_days WHERE user_id = ?", (user,))
        ]
        s = M.streak(days, self._today(user))
        s["enabled"] = self.profile(user)["prefs"]["streaks"]
        s["note"] = (
            "A learning day is a calendar day (your time zone) with a completed lesson, a correct "
            "answer, a review or a completed reflection. Breaks never reduce mastery or XP."
        )
        return s

    # ================================================================ review
    def _due(self, user: str) -> list[str]:
        return [
            r["item"]
            for r in self.store.rows(
                "SELECT item FROM academy_reviews WHERE user_id = ? AND due_at <= ? ORDER BY "
                "due_at LIMIT 50",
                (user, self.wall()),
            )
            if r["item"] in self.cat.questions
        ]

    def review(self, user: str) -> dict[str, Any]:
        due = self._due(user)
        missed = []
        for r in self.store.rows(
            "SELECT item, MAX(created_at) AS t FROM academy_attempts WHERE user_id = ? AND "
            "item_kind = 'question' "
            "AND status = 'submitted' GROUP BY item",
            (user,),
        ):
            last = self.store.row(
                "SELECT passed FROM academy_attempts WHERE user_id = ? AND item = ? AND status = "
                "'submitted' "
                "ORDER BY submitted_at DESC, rowid DESC LIMIT 1",
                (user, r["item"]),
            )
            if last is not None and not last["passed"] and r["item"] in self.cat.questions:
                missed.append(r["item"])
        saved = self.bookmarks(user, "glossary")
        ex_weak = []
        for ref in self._exercises_attempted(user):
            if not any(
                a["passed"] for a in self._attempts(user, ref) if a["status"] == "submitted"
            ):
                ex_weak.append(ref)

        def q(ref: str) -> dict[str, Any]:
            les, item = self.cat.questions[ref]
            return {
                "ref": ref,
                "lesson": les.id,
                "lesson_title": les.title,
                **public_question(item),
            }

        return {
            "due": [q(r) for r in due[:20]],
            "missed": [q(r) for r in missed[:20]],
            "saved_terms": [
                self.cat.glossary_view(self.cat.glossary[b["ref"]])
                for b in saved
                if b["ref"] in self.cat.glossary
            ],
            "practice": [
                {
                    "ref": r,
                    "title": self.cat.exercises[r][1].title,
                    "lesson": self.cat.exercises[r][0].id,
                }
                for r in ex_weak[:10]
            ],
            "method": "Leitner boxes: a correct answer moves a question up a box, a wrong one "
            "back to box 1. "
            "Boxes come due after 1, 2, 4, 8 and 16 days. You can review any question at any time.",
        }

    def _exercises_attempted(self, user: str) -> list[str]:
        return [
            r["item"]
            for r in self.store.rows(
                "SELECT DISTINCT item FROM academy_attempts WHERE user_id = ? AND item_kind = "
                "'exercise' AND status = 'submitted'",
                (user,),
            )
            if r["item"] in self.cat.exercises
        ]

    # ======================================================= recommendations
    def _journal_tag_counts(self, user: str) -> dict[str, tuple[int, list[str]]]:
        """How many of the learner's REVIEWED journal entries carry each built-in tag (last 50)."""
        rows = self.store.rows(
            "SELECT t.builtin AS tag, t.label AS label, COUNT(DISTINCT e.id) AS n, "
            "GROUP_CONCAT(e.id) AS ids FROM journal_entries e "
            "JOIN journal_entry_tags et ON et.entry_id = e.id JOIN journal_tags t ON t.id = "
            "et.tag_id "
            "WHERE e.user_id = ? AND e.status = 'reviewed' AND t.builtin IS NOT NULL AND t.kind = "
            "'mistake' "
            "AND e.id IN (SELECT id FROM journal_entries WHERE user_id = ? ORDER BY closed_at "
            "DESC LIMIT 50) "
            "GROUP BY t.builtin, t.label",
            (user, user),
        )
        return {r["tag"]: (int(r["n"]), [r["label"], *(r["ids"] or "").split(",")]) for r in rows}

    def recommendations(self, user: str, refresh: bool = True) -> dict[str, Any]:
        """Rule-based recommendations, each with its evidence. Rules are documented in
        docs/academy/METHOD.md. With personalisation off, only the next lesson of the chosen
        path is suggested (it uses no evidence)."""
        p = self.profile(user)
        if refresh and p["prefs"]["recommendations"]:
            self._refresh_recommendations(user)
        rows = self.store.rows(
            "SELECT * FROM academy_recommendations WHERE user_id = ? ORDER BY strength DESC, "
            "updated_at DESC",
            (user,),
        )
        recs = [
            {
                **{
                    k: r[k]
                    for k in (
                        "id",
                        "rule",
                        "skill",
                        "target_kind",
                        "target_id",
                        "explanation",
                        "status",
                        "strength",
                        "created_at",
                        "updated_at",
                    )
                },
                "evidence": json.loads(r["evidence"]),
                "target": self._target(r["target_kind"], r["target_id"]),
            }
            for r in rows
        ]
        if not p["prefs"]["recommendations"]:
            recs = []
        nxt = self.next_in_path(user)
        return {
            "personalized": p["prefs"]["recommendations"],
            "next_lesson": nxt,
            "items": recs,
            "rules": "Recommendations come from fixed rules: questions you missed repeatedly, "
            "mistake tags you chose yourself in reviewed journal entries, and rules broken in "
            "your challenge attempts. They never suggest trades or market positions, "
            "and never guess "
            "feelings or motives from your trading.",
        }

    def _target(self, kind: str, tid: str) -> dict[str, Any] | None:
        if kind == "lesson" and tid in self.cat.lessons:
            return self.cat.lesson_card(self.cat.lessons[tid])
        if kind == "lab" and tid in self.cat.labs:
            return self.cat.lab_card(self.cat.labs[tid])
        if kind == "review":
            return {"id": "review", "title": "Review due questions"}
        return None

    def _upsert_rec(
        self,
        user: str,
        rule: str,
        skill: str,
        kind: str,
        target: str,
        evidence: dict[str, Any],
        why: str,
        strength: int,
    ) -> None:
        now = self.wall()
        r = self.store.row(
            "SELECT id, status, strength FROM academy_recommendations WHERE user_id = ? AND rule "
            "= ? AND target_id = ?",
            (user, rule, target),
        )
        if r is None:
            self.store.execute(
                "INSERT INTO academy_recommendations VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, "
                "?, ?)",
                (
                    _id("rec"),
                    user,
                    rule,
                    skill,
                    kind,
                    target,
                    _j(evidence),
                    why,
                    strength,
                    now,
                    now,
                ),
            )
        elif strength > int(r["strength"]):
            # New evidence re-opens a dismissed recommendation only when the evidence grew.
            status = "open" if r["status"] in ("dismissed", "accepted") else r["status"]
            self.store.execute(
                "UPDATE academy_recommendations SET evidence = ?, explanation = ?, strength = ?, "
                "status = ?, updated_at = ? WHERE id = ?",
                (_j(evidence), why, strength, status, now, r["id"]),
            )

    def _refresh_recommendations(self, user: str) -> None:
        done = self._completed(user)
        with self.store.tx():
            # 1. Questions missed repeatedly: >= 2 items of one skill whose latest attempt is wrong.
            wrong: dict[str, list[str]] = defaultdict(list)
            for r in self.store.rows(
                "SELECT a.item AS item FROM academy_attempts a WHERE a.user_id = ? AND a.status = "
                "'submitted' "
                "AND a.item_kind IN ('question', 'exercise') AND a.submitted_at = (SELECT "
                "MAX(b.submitted_at) FROM "
                "academy_attempts b WHERE b.user_id = a.user_id AND b.item = a.item AND b.status "
                "= 'submitted') "
                "AND a.passed = 0",
                (user,),
            ):
                for s in self.cat.item_skills(r["item"]):
                    wrong[s].append(r["item"])
            for skill, items in wrong.items():
                if len(set(items)) < 2:
                    continue
                lessons = Counter(i.split("/")[0] for i in items)
                target = lessons.most_common(1)[0][0]
                self._upsert_rec(
                    user,
                    "missed_items",
                    skill,
                    "lesson",
                    target,
                    {"source": "assessment", "items": sorted(set(items)), "count": len(set(items))},
                    f"Your latest answers to {len(set(items))} {SKILLS[skill].lower()} items were "
                    "not correct yet.",
                    len(set(items)),
                )
            # 2. Journal tags the learner chose (reviewed entries only).
            counts = self._journal_tag_counts(user)
            for rule, tags, skill, kind, target, why in JOURNAL_RULES:
                hits = {t: counts[t] for t in tags if t in counts}
                n = sum(v[0] for v in hits.values())
                if n < JOURNAL_MIN or (
                    kind == "lesson" and target in done and rule != "journal_plan_tags" and n < 4
                ):
                    continue
                labels = ", ".join(
                    f"'{v[1][0]}' on {v[0]} trade{'s' if v[0] != 1 else ''}" for v in hits.values()
                )
                self._upsert_rec(
                    user,
                    rule,
                    skill,
                    kind,
                    target,
                    {
                        "source": "journal",
                        "tags": {t: v[0] for t, v in hits.items()},
                        "entries": sorted({i for v in hits.values() for i in v[1][1:] if i})[:20],
                    },
                    f"{why}: {labels}.",
                    n,
                )
            # 3. Many questions due for review.
            due = len(self._due(user))
            if due >= 5:
                self._upsert_rec(
                    user,
                    "review_due",
                    "fundamentals",
                    "review",
                    "review",
                    {"source": "review", "due": due},
                    f"{due} questions are due for review.",
                    due,
                )

    def set_recommendation(self, user: str, rid: str, status: str) -> dict[str, Any]:
        if status not in ("open", "accepted", "dismissed", "saved"):
            raise bad("status must be open, accepted, dismissed or saved")
        r = self.store.row(
            "SELECT * FROM academy_recommendations WHERE id = ? AND user_id = ?", (rid, user)
        )
        if r is None:
            raise nf("recommendation")
        self.store.execute(
            "UPDATE academy_recommendations SET status = ?, updated_at = ? WHERE id = ?",
            (status, self.wall(), rid),
        )
        return {"id": rid, "status": status}

    def next_in_path(self, user: str) -> dict[str, Any] | None:
        p = self.profile(user)
        done = self._completed(user)
        for lid in self.cat.curriculum.paths.get(p["path"], []):
            if lid not in done and self.cat.published(lid):
                return self.cat.lesson_card(self.cat.lessons[lid])
        return None

    # ===================================================== bookmarks, notes
    def _bookmarked(self, user: str, kind: str, ref: str) -> bool:
        return (
            self.store.row(
                "SELECT 1 FROM academy_bookmarks WHERE user_id = ? AND kind = ? AND ref = ?",
                (user, kind, ref),
            )
            is not None
        )

    def bookmarks(self, user: str, kind: str | None = None) -> list[dict[str, Any]]:
        sql, args = "SELECT * FROM academy_bookmarks WHERE user_id = ?", (user,)
        if kind:
            sql += " AND kind = ?"
            args += (kind,)  # type: ignore[assignment]
        out = []
        for r in self.store.rows(sql + " ORDER BY created_at DESC", args):
            d = dict(r)
            d.pop("user_id")
            if r["kind"] == "lesson" and r["ref"] in self.cat.lessons:
                d["title"] = self.cat.lessons[r["ref"]].title
            elif r["kind"] == "glossary" and r["ref"] in self.cat.glossary:
                d["title"] = self.cat.glossary[r["ref"]].term
            elif r["kind"] == "lab" and r["ref"] in self.cat.labs:
                d["title"] = self.cat.labs[r["ref"]].title
            else:
                d["title"] = r["label"] or r["ref"]
            out.append(d)
        return out

    def bookmark(
        self, user: str, kind: str, ref: str, on: bool, label: str = "", folder: str = ""
    ) -> dict[str, Any]:
        valid = {
            "lesson": lambda r: self.cat.published(r),
            "glossary": lambda r: r in self.cat.glossary,
            "lab": lambda r: r in self.cat.labs,
            "concept": lambda r: r.split("#")[0] in self.cat.lessons,
        }
        if kind not in valid:
            raise bad("kind must be lesson, glossary, concept or lab")
        if not isinstance(ref, str) or len(ref) > 120 or not valid[kind](ref):
            raise nf(kind)
        if on:
            self.store.execute(
                "INSERT INTO academy_bookmarks VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, "
                "kind, ref) DO UPDATE SET "
                "label = excluded.label, folder = excluded.folder",
                (user, kind, ref, str(label)[:120], str(folder)[:60], self.wall()),
            )
        else:
            self.store.execute(
                "DELETE FROM academy_bookmarks WHERE user_id = ? AND kind = ? AND ref = ?",
                (user, kind, ref),
            )
        return {"kind": kind, "ref": ref, "bookmarked": on}

    def notes(self, user: str, lesson_id: str | None = None) -> list[dict[str, Any]]:
        sql, args = "SELECT * FROM academy_notes WHERE user_id = ?", (user,)
        if lesson_id:
            sql += " AND lesson_id = ?"
            args += (lesson_id,)  # type: ignore[assignment]
        return [
            {k: r[k] for k in ("id", "lesson_id", "ref", "body", "created_at", "updated_at")}
            for r in self.store.rows(sql + " ORDER BY updated_at DESC LIMIT 200", args)
        ]

    def add_note(
        self, user: str, body: str, lesson_id: str | None = None, ref: str | None = None
    ) -> dict[str, Any]:
        if not isinstance(body, str) or not body.strip() or len(body) > 5000:
            raise bad("a note needs 1 to 5000 characters")
        if lesson_id is not None and lesson_id not in self.cat.lessons:
            raise nf("lesson")
        if ref is not None and (not isinstance(ref, str) or len(ref) > 120):
            raise bad("invalid reference")
        now = self.wall()
        nid = _id("note")
        self.store.execute(
            "INSERT INTO academy_notes VALUES (?, ?, ?, ?, ?, ?, ?)",
            (nid, user, lesson_id, ref, body.strip(), now, now),
        )
        return next(n for n in self.notes(user) if n["id"] == nid)

    def update_note(self, user: str, nid: str, body: str) -> dict[str, Any]:
        if not isinstance(body, str) or not body.strip() or len(body) > 5000:
            raise bad("a note needs 1 to 5000 characters")
        cur = self.store.execute(
            "UPDATE academy_notes SET body = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (body.strip(), self.wall(), nid, user),
        )
        if not cur.rowcount:
            raise nf("note")
        return next(n for n in self.notes(user) if n["id"] == nid)

    def delete_note(self, user: str, nid: str) -> None:
        cur = self.store.execute(
            "DELETE FROM academy_notes WHERE id = ? AND user_id = ?", (nid, user)
        )
        if not cur.rowcount:
            raise nf("note")

    # ============================================================ glossary
    def glossary(self, q: str = "", letter: str = "") -> dict[str, Any]:
        q = q.strip().lower()[:80]
        items = []
        for g in sorted(self.cat.glossary.values(), key=lambda g: g.term.lower()):
            if letter and not g.term.upper().startswith(letter.upper()[:1]):
                continue
            hay = f"{g.term} {g.short} {g.detail}".lower()
            if q and q not in hay:
                continue
            rank = (
                0 if q and g.term.lower().startswith(q) else (1 if q and q in g.term.lower() else 2)
            )
            items.append((rank, self.cat.glossary_view(g)))
        items.sort(key=lambda x: x[0])
        return {"items": [i for _r, i in items], "count": len(items)}

    def contexts(self) -> dict[str, str]:
        """Every contextual link key with its label ("Learn" shows only where one exists)."""
        return {k: str(v.get("label", "Learn more")) for k, v in self.cat.contexts.items()}

    def context(self, key: str) -> dict[str, Any]:
        link = self.cat.contexts.get(key)
        if link is None:
            raise nf("context")
        out: dict[str, Any] = {"key": key, "label": link.get("label")}
        if "lesson" in link:
            out["lesson"] = self.cat.lesson_card(self.cat.lessons[link["lesson"]])
        if "glossary" in link:
            out["glossary"] = self.cat.glossary_view(self.cat.glossary[link["glossary"]])
        if "lab" in link:
            out["lab"] = self.cat.lab_card(self.cat.labs[link["lab"]])
        return out

    # ================================================================= home
    def home(self, user: str) -> dict[str, Any]:
        """Everything the compact sidebar and the workspace overview need, in one request."""
        p = self.profile(user)
        prog = self._progress_rows(user)
        done = {k for k, v in prog.items() if v["status"] == "completed"}
        published = [lid for lid in self.cat.lessons if self.cat.published(lid)]
        current = None
        started = sorted(
            (
                v
                for v in prog.values()
                if v["status"] == "started" and v["lesson_id"] in self.cat.lessons
            ),
            key=lambda v: -v["updated_at"],
        )
        if started:
            les = self.cat.lessons[started[0]["lesson_id"]]
            current = {
                **self.cat.lesson_card(les),
                "position": started[0]["position"],
                "sections": len(les.sections),
                "objective": les.objectives[0],
            }
        total = self._xp_total(user)
        lv = M.level_for(
            [x.model_dump() for x in self.cat.curriculum.levels],
            total,
            len(done),
            len(self._assessments_passed(user)),
        )
        recent = sorted(
            (
                v
                for v in prog.values()
                if v["status"] == "completed" and v["lesson_id"] in self.cat.lessons
            ),
            key=lambda v: -(v["completed_at"] or 0),
        )[:5]
        mast = self.mastery(user)
        recs = self.recommendations(user)
        open_labs = [
            {
                "id": r["id"],
                "lab_id": r["lab_id"],
                "title": self.cat.labs[r["lab_id"]].title,
                "updated_at": r["updated_at"],
            }
            for r in self.store.rows(
                "SELECT * FROM academy_labs WHERE user_id = ? AND status = 'active' ORDER BY "
                "updated_at DESC",
                (user,),
            )
            if r["lab_id"] in self.cat.labs
        ]
        due = self._due(user)
        practice = None
        if due:
            practice = {
                "kind": "review",
                "count": len(due),
                "title": f"{len(due)} question{'s' if len(due) != 1 else ''} due for review",
            }
        else:
            nxt_ex = next(
                (
                    r
                    for r in self.cat.exercises
                    if r not in self._exercises_passed(user) and self.cat.published(r.split("/")[0])
                ),
                None,
            )
            if nxt_ex:
                practice = {
                    "kind": "exercise",
                    "ref": nxt_ex,
                    "title": self.cat.exercises[nxt_ex][1].title,
                    "lesson": self.cat.exercises[nxt_ex][0].title,
                }
        return {
            "profile": p,
            "level": lv,
            "xp": total,
            "progress": {
                "completed": len(done),
                "published": len(published),
                "pct": round(len(done) / len(published) * 100, 1) if published else 0.0,
                "started": len(started),
            },
            "current": current,
            "next": self.next_in_path(user),
            "recommendations": [r for r in recs["items"] if r["status"] in ("open", "saved")][:4],
            "skills": [
                {k: s[k] for k in ("id", "title", "estimate", "provisional", "band", "items")}
                for s in mast["skills"]
            ],
            "practice": practice,
            "saved": self.bookmarks(user)[:8],
            "recent": [
                {
                    **self.cat.lesson_card(self.cat.lessons[v["lesson_id"]]),
                    "completed_at": v["completed_at"],
                }
                for v in recent
            ],
            "streak": self.streak(user),
            "achievements": [a for a in self._achievement_progress(user) if a["earned_at"]][:6],
            "labs": open_labs,
            "review_due": len(due),
            "content_version": self.version,
        }

    def curriculum(self, user: str) -> dict[str, Any]:
        ov = self.cat.overview()
        prog = self._progress_rows(user)
        assessed = self._assessments_passed(user)
        labs_done = self._labs_completed(user)
        for m in ov["modules"]:
            for les in m["lessons"]:
                pr = prog.get(les["id"])
                les["progress"] = pr["status"] if pr else "not_started"
            m["completed"] = bool(m["lessons"]) and all(
                les["progress"] == "completed" for les in m["lessons"]
            )
            m["assessment_passed"] = m["id"] in assessed
        for lab in ov["labs"]:
            lab["completed"] = lab["id"] in labs_done
        return ov

    # ================================================================== labs
    def _lab(self, lab_id: str) -> Lab:
        lab = self.cat.labs.get(lab_id)
        if lab is None or lab.status != "published":
            raise nf("lab")
        return lab

    def _session(self, user: str, sid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM academy_labs WHERE id = ? AND user_id = ?", (sid, user))
        if r is None:
            raise nf("lab session")
        d = dict(r)
        d["state"] = json.loads(d["state"])
        return d

    def _save_session(self, s: dict[str, Any]) -> None:
        self.store.execute(
            "UPDATE academy_labs SET status = ?, sim_now = ?, state = ?, result = ?, updated_at = "
            "?, completed_at = ? WHERE id = ?",
            (
                s["status"],
                s.get("sim_now"),
                _j(s["state"]),
                None if s.get("result") is None else _j(s["result"]),
                self.wall(),
                s.get("completed_at"),
                s["id"],
            ),
        )

    def lab_start(self, user: str, lab_id: str) -> dict[str, Any]:
        lab = self._lab(lab_id)
        now = self.wall()
        # resource limit: at most MAX_ACTIVE_LABS active sessions; the oldest is closed
        active = self.store.rows(
            "SELECT id, lab_market FROM academy_labs WHERE user_id = ? AND status = 'active' "
            "ORDER BY updated_at",
            (user,),
        )
        for r in active[: max(0, len(active) - MAX_ACTIVE_LABS + 1)]:
            self._close_session(r["id"], r["lab_market"])
        sid = _id("lab")
        variant = random.SystemRandom().randrange(1, 2**31)
        state: dict[str, Any] = {"tasks": {t.id: {"done": False} for t in lab.tasks}, "actions": []}
        self.store.execute(
            "INSERT INTO academy_labs (id, user_id, lab_id, content_version, status, variant, "
            "state, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)",
            (sid, user, lab_id, self.version, variant, _j(state), now, now),
        )
        if lab.kind in ("broker", "discipline"):
            info = self.labs.open(user, sid, lab.symbol)
            if lab.kind == "discipline":
                rt = self.labs.runtimes[info["market_id"]]
                bars = rt.closed_candles(lab.symbol, Timeframe.M5, 30)
                trs = [max(b.h - b.l, 1) for b in bars[-14:]] or [10]
                atr = sum(trs) / len(trs)
                last = bars[-1].c if bars else rt.last_tick(lab.symbol).mid  # type: ignore[union-attr]
                k = 1.0 if variant % 2 == 0 else 3.5
                state["level"] = int(last + k * atr)
                state["end"] = info["sim_start"] + DISCIPLINE_MS
            self.store.execute(
                "UPDATE academy_labs SET lab_account = ?, lab_market = ?, genesis = ?, sim_start "
                "= ?, sim_now = ?, state = ? WHERE id = ?",
                (
                    info["account_id"],
                    info["market_id"],
                    info["genesis"],
                    info["sim_start"],
                    info["sim_start"],
                    _j(state),
                    sid,
                ),
            )
        return self.lab_view(user, sid)

    def _close_session(self, sid: str, market: str | None) -> None:
        self.store.execute(
            "UPDATE academy_labs SET status = 'closed', updated_at = ? WHERE id = ? AND status = "
            "'active'",
            (self.wall(), sid),
        )
        if market:
            self.labs.drop(market)

    def lab_close(self, user: str, sid: str) -> dict[str, Any]:
        s = self._session(user, sid)
        self._close_session(sid, s["lab_market"])
        return {"id": sid, "status": "closed" if s["status"] == "active" else s["status"]}

    def _lab_runtime(self, s: dict[str, Any]) -> Any:
        lab = self.cat.labs[s["lab_id"]]
        return self.labs.ensure(s["lab_market"], lab.symbol, int(s["genesis"]), int(s["sim_now"]))

    def lab_view(self, user: str, sid: str, tf: str = "1m") -> dict[str, Any]:
        s = self._session(user, sid)
        lab = self.cat.labs[s["lab_id"]]
        out: dict[str, Any] = {
            "id": sid,
            "lab": self.cat.lab_card(lab),
            "status": s["status"],
            "tasks": [
                {
                    "id": t.id,
                    "title": t.title,
                    "exercise": t.exercise or None,
                    **s["state"]["tasks"].get(t.id, {}),
                }
                for t in lab.tasks
            ],
            "result": None if s["result"] is None else json.loads(s["result"]),
            "isolated": "Lab account in the separate Academy lab database. Your practice account "
            "is not affected.",
        }
        if lab.kind in ("broker", "discipline") and s["lab_market"] and s["status"] == "active":
            self._lab_runtime(s)
            b = self.labs.broker
            snap = b.snapshot(user, s["lab_account"])
            out["account"] = snap
            out["quote"] = self.labs.quote(s["lab_market"], lab.symbol)
            try:
                tfo = Timeframe.parse(tf)
            except ValueError:
                raise bad("unknown timeframe") from None
            out["candles"] = self.labs.candles(s["lab_market"], lab.symbol, tfo, 240)
            out["timeframe"] = tfo.code
            out["sim_now"] = self.labs.runtimes[s["lab_market"]].sim_now_ms
            out["orders"] = b.orders(user, s["lab_account"], None, 50, 0)
            out["instrument"] = BrokerInstrument(
                self.labs.runtimes[s["lab_market"]].specs[lab.symbol]
            ).public_dict()
            if lab.kind == "discipline":
                fmt = self.labs.runtimes[s["lab_market"]].specs[lab.symbol].price_format
                out["level"] = fmt.format(s["state"]["level"])
                out["ends_at"] = s["state"]["end"]
                out["remaining_s"] = max(0, (s["state"]["end"] - out["sim_now"]) // 1000)
        elif s["status"] == "active" and lab.kind == "exercises":
            pass
        return out

    def _lab_account(self, user: str, sid: str) -> tuple[dict[str, Any], Lab]:
        s = self._session(user, sid)
        lab = self.cat.labs[s["lab_id"]]
        if (
            s["status"] != "active"
            or lab.kind not in ("broker", "discipline")
            or not s["lab_account"]
        ):
            raise AcademyError(409, "lab_not_active", "This lab session is not active")
        self._lab_runtime(s)
        return s, lab

    def _broker_call(self, fn: Callable[..., Any], *args: Any) -> Any:
        try:
            return fn(*args)
        except BrokerError as e:
            raise AcademyError(e.status, e.code, e.message) from None

    def lab_step(self, user: str, sid: str, seconds: int) -> dict[str, Any]:
        s, lab = self._lab_account(user, sid)
        if lab.kind == "discipline":
            left = (s["state"]["end"] - self.labs.runtimes[s["lab_market"]].sim_now_ms) // 1000
            if left <= 0:
                raise AcademyError(
                    409,
                    "session_over",
                    "The session has ended: finish the lab to see your assessment",
                )
            seconds = min(seconds, int(left))
        s["sim_now"] = self.labs.step(s["lab_market"], seconds)
        self._save_session(s)
        self._lab_check(user, s, lab)
        return self.lab_view(user, sid)

    def lab_order(self, user: str, sid: str, req: OrderRequest) -> dict[str, Any]:
        s, lab = self._lab_account(user, sid)
        if req.symbol != lab.symbol:
            raise bad(f"This lab trades {lab.symbol} only")
        q = self.labs.quote(s["lab_market"], lab.symbol)
        out = self._broker_call(self.labs.broker.submit, user, s["lab_account"], req, None)
        order = out.get("order", out)
        s["state"]["actions"].append(
            {
                "kind": "order",
                "order_id": order.get("id"),
                "quote": q,
                "sim": self.labs.runtimes[s["lab_market"]].sim_now_ms,
            }
        )
        s["state"]["actions"] = s["state"]["actions"][-200:]
        self._save_session(s)
        # One simulated second passes so that the order meets the next quote (as in a live market).
        self.labs.step(s["lab_market"], 1)
        s["sim_now"] = self.labs.runtimes[s["lab_market"]].sim_now_ms
        self._save_session(s)
        self._lab_check(user, s, lab)
        return {"order": order, "lab": self.lab_view(user, sid)}

    def lab_cancel(self, user: str, sid: str, order_id: str) -> dict[str, Any]:
        s, lab = self._lab_account(user, sid)
        self._broker_call(self.labs.broker.cancel_order, user, s["lab_account"], order_id)
        self._lab_check(user, s, lab)
        return self.lab_view(user, sid)

    def lab_protect(
        self, user: str, sid: str, position_id: str, req: ProtectionRequest
    ) -> dict[str, Any]:
        s, lab = self._lab_account(user, sid)
        self._broker_call(self.labs.broker.set_protection, user, s["lab_account"], position_id, req)
        self._lab_check(user, s, lab)
        return self.lab_view(user, sid)

    def lab_close_position(
        self, user: str, sid: str, position_id: str, qty: Decimal | None
    ) -> dict[str, Any]:
        s, lab = self._lab_account(user, sid)
        self._broker_call(self.labs.broker.close_position, user, s["lab_account"], position_id, qty)
        self.labs.step(s["lab_market"], 1)
        s["sim_now"] = self.labs.runtimes[s["lab_market"]].sim_now_ms
        self._save_session(s)
        self._lab_check(user, s, lab)
        return self.lab_view(user, sid)

    def lab_task_start(self, user: str, sid: str, task_id: str) -> dict[str, Any]:
        s = self._session(user, sid)
        lab = self.cat.labs[s["lab_id"]]
        task = next((t for t in lab.tasks if t.id == task_id), None)
        if task is None or lab.kind != "exercises":
            raise nf("lab task")
        if s["status"] != "active":
            raise AcademyError(409, "lab_not_active", "This lab session is not active")
        return self.start_exercise(user, task.exercise, "lab", f"{sid}:{task_id}")

    def lab_refresh(self, user: str, sid: str, tf: str = "1m") -> dict[str, Any]:
        s = self._session(user, sid)
        lab = self.cat.labs[s["lab_id"]]
        if s["status"] == "active":
            if lab.kind in ("broker", "discipline"):
                self._lab_runtime(s)
            self._lab_check(user, s, lab)
        return self.lab_view(user, sid, tf)

    def _lab_check(self, user: str, s: dict[str, Any], lab: Lab) -> None:
        """Re-evaluate the lab's tasks from authoritative records (attempts or broker events)."""
        tasks = s["state"]["tasks"]
        if lab.kind == "exercises":
            for t in lab.tasks:
                if tasks.get(t.id, {}).get("done"):
                    continue
                ok = self.store.row(
                    "SELECT id FROM academy_attempts WHERE user_id = ? AND context = 'lab' AND "
                    "context_id = ? AND passed = 1",
                    (user, f"{s['id']}:{t.id}"),
                )
                if ok is not None:
                    tasks[t.id] = {"done": True, "attempt": ok["id"]}
        elif lab.kind == "broker":
            checks = self._execution_checks(user, s)
            for t in lab.tasks:
                c = checks.get(t.goal)
                if c is None or tasks.get(t.id, {}).get("done"):
                    continue
                tasks[t.id] = {"done": c["met"], "criteria": c["criteria"]}
                if c["met"]:
                    self._lab_evidence(user, s, lab, t.id, 1.0)
        if lab.kind != "discipline" and all(tasks.get(t.id, {}).get("done") for t in lab.tasks):
            self._complete_lab(user, s, lab, {"passed": True, "tasks": len(lab.tasks)})
        else:
            self._save_session(s)

    def _lab_evidence(
        self, user: str, s: dict[str, Any], lab: Lab, task: str, score: float
    ) -> None:
        now = self.wall()
        aid = _id("att")
        ref = f"lab:{lab.id}:{task}"
        self.store.execute(
            "INSERT INTO academy_attempts (id, user_id, item, item_kind, item_version, "
            "content_version, context, "
            "context_id, status, score, passed, result, created_at, submitted_at) VALUES "
            "(?, ?, ?, 'lab_task', 1, ?, 'lab', ?, 'submitted', ?, ?, '{}', ?, ?)",
            (aid, user, ref, self.version, s["id"], score, int(score >= 1), now, now),
        )
        for skill in lab.skills:
            self.store.execute(
                "INSERT OR IGNORE INTO academy_evidence VALUES (?, ?, ?, ?, 'lab_task', 2, 1.0, "
                "?, ?, ?)",
                (aid, user, skill, ref, score, s["variant"], now),
            )

    def _complete_lab(self, user: str, s: dict[str, Any], lab: Lab, result: dict[str, Any]) -> None:
        if s["status"] == "completed":
            return
        s["status"] = "completed"
        s["completed_at"] = self.wall()
        s["result"] = result
        with self.store.tx():
            self._save_session(s)
            self._xp(user, f"lab:{lab.id}", M.XP_RULES["lab"][0], "lab", lab.id)
            self._learned(user)
            self._achievements(user)
        if s.get("lab_market"):
            self.labs.drop(s["lab_market"])

    # ---------------------------------------------------- event-based checks
    def _execution_checks(self, user: str, s: dict[str, Any]) -> dict[str, dict[str, Any]]:
        b = self.labs.broker
        acc = s["lab_account"]
        orders = b.orders(user, acc, None, 500, 0)
        quotes = {
            a["order_id"]: a["quote"] for a in s["state"]["actions"] if a.get("kind") == "order"
        }

        def crit(cid: str, label: str, met: bool, detail: str = "") -> dict[str, Any]:
            return {"id": cid, "label": label, "met": met, "detail": detail}

        out: dict[str, dict[str, Any]] = {}
        # limit_entry: a buy limit placed below the ask at the time, accepted, for >= 2 contracts
        best: list[dict[str, Any]] = []
        for o in orders:
            if o["role"] != "entry":
                continue
            q = quotes.get(o["id"])
            c = [
                crit("type", "Order type is limit", o["type"] == "limit", o["type"]),
                crit("side", "It is a buy order", o["side"] == "buy", o["side"]),
                crit(
                    "price",
                    "Limit price is below the ask when placed",
                    o["limit_price"] is not None
                    and q is not None
                    and Decimal(o["limit_price"]) < Decimal(q["ask"]),
                    f"limit {o['limit_price']} vs ask {q['ask'] if q else '?'}",
                ),
                crit(
                    "qty",
                    "Quantity is at least 2 contracts",
                    Decimal(o["quantity"]) >= 2,
                    o["quantity"],
                ),
                crit(
                    "accepted",
                    "The broker accepted it",
                    o["status"] not in ("rejected",),
                    o["status"],
                ),
            ]
            if sum(x["met"] for x in c) > sum(x["met"] for x in best):
                best = c
        out["limit_entry"] = {
            "met": bool(best) and all(x["met"] for x in best),
            "criteria": best or [crit("none", "Place a buy limit order", False)],
        }
        # protect: an open long position has a stop loss below and a take profit above its entry
        positions = b.snapshot(user, acc)["positions"]
        entry_px = {
            p["id"]: Decimal(p["avg_entry_price"]) for p in positions if p["direction"] == "long"
        }
        sl = {o["position_id"]: o for o in orders if o["role"] == "stop_loss"}
        tp = {o["position_id"]: o for o in orders if o["role"] == "take_profit"}
        prot: list[dict[str, Any]] = [
            crit(
                "position",
                "An open (filled) long position",
                False,
                "advance time until your limit order fills",
            )
        ]
        for pid, px in entry_px.items():
            s_o, t_o = sl.get(pid), tp.get(pid)
            prot = [
                crit("position", "An open (filled) long position", True, f"entry {px}"),
                crit(
                    "stop",
                    "Stop loss below the entry",
                    s_o is not None
                    and s_o["stop_price"] is not None
                    and Decimal(s_o["stop_price"]) < px,
                    "" if s_o is None else f"stop {s_o['stop_price']}",
                ),
                crit(
                    "target",
                    "Take profit above the entry",
                    t_o is not None
                    and t_o["limit_price"] is not None
                    and Decimal(t_o["limit_price"]) > px,
                    "" if t_o is None else f"target {t_o['limit_price']}",
                ),
            ]
            if all(x["met"] for x in prot):
                break
        out["protect"] = {"met": all(x["met"] for x in prot), "criteria": prot}
        # partial_close: a close order of yours filled while its position stayed open
        open_ids = {p["id"] for p in positions}
        partial = any(
            o["role"] == "close" and o["status"] == "filled" and o["position_id"] in open_ids
            for o in orders
        )
        out["partial_close"] = {
            "met": partial,
            "criteria": [
                crit("partial", "Closed part of a position and kept the rest open", partial)
            ],
        }
        # cancel_pending: a sell stop below the bid, cancelled by you
        canc: list[dict[str, Any]] = [
            crit("none", "Place a sell stop below the bid, then cancel it", False)
        ]
        for o in orders:
            if o["type"] != "stop" or o["role"] != "entry":
                continue
            q = quotes.get(o["id"])
            canc = [
                crit("side", "Sell stop order", o["side"] == "sell", o["side"]),
                crit(
                    "price",
                    "Stop price below the bid when placed",
                    o["stop_price"] is not None
                    and q is not None
                    and Decimal(o["stop_price"]) < Decimal(q["bid"]),
                    f"stop {o['stop_price']} vs bid {q['bid'] if q else '?'}",
                ),
                crit(
                    "cancelled",
                    "You cancelled it before it triggered",
                    o["status"] == "cancelled" and o["cancel_reason"] == "user",
                    o["status"],
                ),
            ]
            if all(x["met"] for x in canc):
                break
        out["cancel_pending"] = {"met": all(x["met"] for x in canc), "criteria": canc}
        return out

    def lab_finish(self, user: str, sid: str) -> dict[str, Any]:
        """Discipline lab: assess rule adherence. Profit or loss is reported separately and never
        changes the assessment."""
        s, lab = self._lab_account(user, sid)
        if lab.kind != "discipline":
            raise bad("only the discipline lab is finished this way")
        b = self.labs.broker
        acc = s["lab_account"]
        rt = self.labs.runtimes[s["lab_market"]]
        ended_early = rt.sim_now_ms < s["state"]["end"]
        snap = b.snapshot(user, acc)
        if snap.get("positions"):
            self._broker_call(b.close_all, user, acc, True, None)
            self.labs.step(s["lab_market"], 1)
        spec = rt.specs[lab.symbol]
        inst = BrokerInstrument(spec)
        fmt = spec.price_format
        level = int(s["state"]["level"])
        closes = [
            (c.t + Timeframe.M5.ms, c.c)
            for c in self.labs.closed_5m(s["lab_market"], lab.symbol)
            if c.t + Timeframe.M5.ms > int(s["sim_start"])
        ]
        first_close_above = next((t for t, c in closes if c > level), None)
        orders = b.orders(user, acc, None, 500, 0)
        entries = [
            o
            for o in orders
            if o["role"] == "entry" and o["status"] in ("filled", "partially_filled")
        ]
        stops = {o["position_id"]: o for o in orders if o["role"] == "stop_loss"}
        budget = Decimal("100")
        rules = []
        violations = []
        for o in entries:
            after = first_close_above is not None and o["created_sim"] >= first_close_above
            if o["side"] != "buy" or not after:
                violations.append(
                    f"Entry at simulated {o['created_sim']} "
                    + (
                        "was a sell"
                        if o["side"] != "buy"
                        else "came before any 5-minute close above the level"
                    )
                )
            stop = o["stop_loss"] or (stops.get(o["position_id"]) or {}).get("stop_price")
            if stop is None:
                violations.append("An entry had no stop loss")
            else:
                entry = Decimal(o["avg_fill_price"])
                risk = calc.risk_per_unit(inst, entry, Decimal(stop), Decimal(0)) * Decimal(
                    o["filled_quantity"]
                )
                if risk > budget:
                    violations.append(
                        f"Planned loss at the stop was {money.money_text(risk)} USD, above 100 USD"
                    )
        rules.append(
            {
                "id": "entry",
                "label": "Bought only after a 5-minute close above the level",
                "met": not any("level" in v or "sell" in v for v in violations),
            }
        )
        rules.append(
            {
                "id": "stop",
                "label": "Every entry had a stop loss",
                "met": not any("no stop" in v for v in violations),
            }
        )
        rules.append(
            {
                "id": "risk",
                "label": "Planned loss at most 100 USD (1%)",
                "met": not any("above 100" in v for v in violations),
            }
        )
        rules.append({"id": "count", "label": "At most one entry", "met": len(entries) <= 1})
        passed = all(r["met"] for r in rules)
        summary = b.summary(user, acc)
        result = {
            "passed": passed,
            "rules": rules,
            "violations": violations,
            "trades": len(entries),
            "condition_occurred": first_close_above is not None,
            "condition_at": first_close_above,
            "level": fmt.format(level),
            "ended_early": ended_early,
            "pnl": summary["net_pnl"],
            "pnl_note": "Your simulated profit or loss is shown for information only. It does not "
            "change the assessment.",
            "message": (
                "You followed the plan"
                + (
                    " and chose not to trade: the entry condition never appeared."
                    if not entries and first_close_above is None
                    else " and didn't trade. Not trading is always allowed."
                    if not entries
                    else "."
                )
            )
            if passed
            else "Some plan rules were broken. Review them below; the result of the trade doesn't "
            "change this.",
        }
        with self.store.tx():
            self._lab_evidence(user, s, lab, "follow", 1.0 if passed else 0.0)
        s["state"]["tasks"]["follow"] = {"done": passed, "criteria": rules}
        if passed:
            self._complete_lab(user, s, lab, result)
        else:
            s["status"] = "closed"
            s["result"] = result
            self._save_session(s)
            self.labs.drop(s["lab_market"])
        return {"result": result, "lab": self.lab_view(user, sid)}

    def lab_sessions(self, user: str) -> list[dict[str, Any]]:
        return [
            {
                k: r[k]
                for k in ("id", "lab_id", "status", "created_at", "updated_at", "completed_at")
            }
            | {"result": None if r["result"] is None else json.loads(r["result"])}
            for r in self.store.rows(
                "SELECT * FROM academy_labs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
                (user,),
            )
        ]

    def expire_labs(self) -> int:
        """Close lab sessions idle for LAB_IDLE_MS and free their markets."""
        cutoff = self.wall() - LAB_IDLE_MS
        rows = self.store.rows(
            "SELECT id, lab_market FROM academy_labs WHERE status = 'active' AND updated_at < ?",
            (cutoff,),
        )
        for r in rows:
            self._close_session(r["id"], r["lab_market"])
        return len(rows)
