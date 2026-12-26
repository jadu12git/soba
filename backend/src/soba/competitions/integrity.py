"""Integrity: automatic observations, reviews by people, appeals and the audit log.

An observation is a fact ("these two accounts sent 9 of 10 orders alike"), never a verdict, and
nobody is disqualified by a program. Kinds in :data:`HOLDING` make a ranked result wait until an
administrator has looked, at most 7 days: after that it stands, but unrated. Everything an
administrator does is written to an append-only log with the reason, before and after. No action
edits a score, place, rating or number of points; those are only ever calculated again.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from soba.broker.errors import BrokerError, conflict, invalid, not_found
from soba.competitions import repo
from soba.competitions.guard import dumps
from soba.competitions.lifecycle import CLOSED, CS, PS
from soba.competitions.repo import Comp, Part

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

HOLDING = {"mirrored_orders", "ledger_mismatch"}
KINDS = {
    "mirrored_orders": "Two participants sent nearly the same orders at nearly the same time",
    "ledger_mismatch": "An account's balance doesn't match its own records",
    "quick_forfeits": "The same two people played several matches that ended by leaving early",
    "repeated_pairing": "The same two people met several times in a short time",
    "impersonation": "A name was reported as impersonating somebody",
}
MIRROR_MS = 5_000  # simulated
MIRROR_MIN, MIRROR_SHARE = 6, 0.8
FORFEIT_MS, FORFEITS = 60_000, 3
WEEK_MS = 7 * 86_400_000
APPEAL_MS = 14 * 86_400_000


class Integrity:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store

    # --------------------------------------------------------------------------- observations
    def flag(
        self, kind: str, key: str, evidence: dict[str, Any], *, c: Comp | None = None,
        p: Part | None = None, user: str | None = None,
    ) -> bool:  # fmt: skip
        holds = kind in HOLDING and c is not None and c.ranked
        cur = self.store.execute(
            "INSERT OR IGNORE INTO competition_flags (competition_id, participant_id, user_id, "
            "kind, key, holds, evidence, status, created_at) VALUES (?,?,?,?,?,?,?,'open',?)",
            (c.id if c else None, p.id if p else None, p.user_id if p else user, kind, key,
             int(holds), dumps(evidence), self.svc.wall()),
        )  # fmt: skip
        return cur.rowcount > 0

    def check(self, c: Comp, ps: list[Part]) -> None:
        """Run once when a competition (or a solo attempt) has ended; repeating adds nothing."""
        with self.store.tx():
            traded: dict[str, list[tuple[str, str, str, int]]] = {}
            for p in ps:
                rows = []
                for e in repo.entries(self.store, participant=p.id):
                    ok = self.svc.broker.reconcile(p.user_id, e.account_id)
                    if not ok["balanced"]:
                        self.flag("ledger_mismatch", f"ledger:{e.account_id}", ok, c=c, p=p)
                    for i in e.evidence.entries:
                        o = e.evidence.orders[i]
                        rows.append((o["symbol"], o["side"], o["quantity"], int(o["t"])))
                traded[p.id] = rows
            if c.mode != "solo":
                self._mirrored(c, ps, traded)
            if c.mode == "duel" and len(ps) == 2:
                self._pairs(c, ps)

    def checked(self, p: Part) -> bool:
        """Solo attempts are checked once: a marker in the reason field."""
        if p.reason.get("checked"):
            return True
        repo.update_part(self.store, p, reason=p.reason | {"checked": True})
        return False

    def _mirrored(
        self, c: Comp, ps: list[Part], traded: dict[str, list[tuple[str, str, str, int]]]
    ) -> None:
        for i, a in enumerate(ps):
            for b in ps[i + 1 :]:
                xs, ys = traded[a.id], list(traded[b.id])
                n = min(len(xs), len(ys))
                if n < MIRROR_MIN:
                    continue
                same = 0
                for sym, side, qty, t in xs:
                    hit = next(
                        (y for y in ys if y[:3] == (sym, side, qty) and abs(y[3] - t) <= MIRROR_MS),
                        None,
                    )
                    if hit is not None:
                        ys.remove(hit)
                        same += 1
                if same >= MIRROR_SHARE * max(len(xs), len(traded[b.id])):
                    for p, o in ((a, b), (b, a)):
                        ev = {"with": o.id, "same": same, "orders": len(traded[p.id])}
                        self.flag("mirrored_orders", f"mirror:{p.id}:{o.id}", ev, c=c, p=p)

    def _pairs(self, c: Comp, ps: list[Part]) -> None:
        a, b = sorted(p.user_id for p in ps)
        rows = self.store.rows(
            "SELECT c.id, MIN(x.ended_at - x.started_at) AS length, "
            "MAX(x.outcome = 'withdrawn' OR y.outcome = 'withdrawn') AS left_ "
            "FROM competitions c JOIN competition_participants x ON x.competition_id = c.id AND "
            "x.user_id = ? JOIN competition_participants y ON y.competition_id = c.id AND "
            "y.user_id = ? WHERE c.mode = 'duel' AND c.created_at > ? GROUP BY c.id",
            (a, b, self.svc.wall() - WEEK_MS),
        )
        quick = [r for r in rows if r["left_"] and (r["length"] or 0) < FORFEIT_MS]
        week = self.svc.wall() // WEEK_MS
        if len(quick) >= FORFEITS:
            ev = {"matches": len(rows), "left_within_a_minute": len(quick)}
            for p in ps:
                self.flag("quick_forfeits", f"forfeit:{a}:{b}:{week}:{p.user_id}", ev, c=c, p=p)
        elif len(rows) >= 8:
            for p in ps:
                self.flag("repeated_pairing", f"pair:{a}:{b}:{week}:{p.user_id}",
                          {"matches": len(rows)}, c=c, p=p)  # fmt: skip

    def holding(self, cid: str, pid: str | None = None) -> bool:
        r = self.store.row(
            "SELECT 1 FROM competition_flags WHERE competition_id = ? AND holds = 1 AND "
            "status = 'open'" + (" AND participant_id = ?" if pid else "") + " LIMIT 1",
            (cid, pid) if pid else (cid,),
        )
        return r is not None

    def expired(self, cid: str) -> bool:
        r = self.store.row(
            "SELECT 1 FROM competition_flags WHERE competition_id = ? AND holds = 1 AND "
            "status = 'expired' LIMIT 1",
            (cid,),
        )
        return r is not None

    def expire(self) -> None:
        from soba.competitions.service import HOLD_MS

        now = self.svc.wall()
        self.store.execute(
            "UPDATE competition_flags SET status = 'expired', decided_at = ?, note = 'Not decided "
            "in time: the result stands, without a rating change.' WHERE holds = 1 AND "
            "status = 'open' AND created_at < ?",
            (now, now - HOLD_MS),
        )

    # -------------------------------------------------------------------- reports and appeals
    def report_name(self, user: str, handle: str, text: str) -> dict[str, Any]:
        target = self.svc.people.by_handle(handle)
        if target == user:
            raise invalid("own_profile", "That is your own profile")
        shown = self.svc.people.public(target)["name"]
        ev = {"name": shown, "by": user, "text": text.strip()[:500]}
        self.flag("impersonation", f"name:{target}:{shown}:{user}", ev, user=target)
        return {"received": True}

    def appeal(self, user: str, pid: str, text: str) -> dict[str, Any]:
        p = repo.part(self.store, pid)
        if p is None or p.user_id != user:
            raise not_found("result")
        if p.outcome not in ("disqualified", "eliminated"):
            raise conflict("nothing_to_appeal", "You can appeal an elimination or disqualification")
        now = self.svc.wall()
        if now - (p.ended_at or now) > APPEAL_MS:
            raise conflict("too_late", "Appeals are possible for 14 days")
        if len(text.strip()) < 20:
            raise invalid("too_short", "Describe what went wrong in at least 20 characters")
        cur = self.store.execute(
            "INSERT OR IGNORE INTO competition_appeals (participant_id, user_id, text, status, "
            "created_at) VALUES (?,?,?,'open',?)",
            (pid, user, text.strip()[:2000], now),
        )
        if cur.rowcount == 0:
            raise conflict("already_appealed", "You have already appealed this result")
        return self.appeal_of(pid) or {}

    def appeal_of(self, pid: str) -> dict[str, Any] | None:
        r = self.store.row("SELECT * FROM competition_appeals WHERE participant_id = ?", (pid,))
        if r is None:
            return None
        return {k: r[k] for k in ("text", "status", "created_at", "decided_at", "note")}

    # ------------------------------------------------------------------------- administration
    def admin(self, user: str) -> None:
        """The first line of every administrative action. Others get a plain 404."""
        if user not in self.svc.admins:
            raise BrokerError(404, "not_found", "not found")

    def _log(
        self, admin: str, action: str, target: str, reason: str, before: Any, after: Any
    ) -> None:
        self.store.execute(
            "INSERT INTO competition_audit (admin_id, action, target, reason, before, after, "
            "created_at) VALUES (?,?,?,?,?,?,?)",
            (admin, action, target, reason, dumps(before), dumps(after), self.svc.wall()),
        )

    @staticmethod
    def _reason(text: str) -> str:
        t = text.strip()[:1000]
        if len(t) < 10:
            raise invalid("reason_required", "Give a reason of at least 10 characters")
        return t

    def queue(self, admin: str) -> dict[str, Any]:
        self.admin(admin)
        flags = []
        for r in self.store.rows(
            "SELECT * FROM competition_flags WHERE status = 'open' ORDER BY holds DESC, id"
        ):
            c = repo.comp(self.store, r["competition_id"]) if r["competition_id"] else None
            flags.append(
                {
                    "id": r["id"],
                    "kind": r["kind"],
                    "meaning": KINDS[r["kind"]],
                    "holds": bool(r["holds"]),
                    "competition": {"id": c.id, "name": c.d.name} if c else None,
                    "participant_id": r["participant_id"],
                    "trader": self.svc.people.public(r["user_id"]) if r["user_id"] else None,
                    "evidence": json.loads(r["evidence"]),
                    "at": r["created_at"],
                }
            )
        appeals = [
            {
                "id": r["id"],
                "participant_id": r["participant_id"],
                "trader": self.svc.people.public(r["user_id"]),
                "text": r["text"],
                "at": r["created_at"],
            }
            for r in self.store.rows(
                "SELECT * FROM competition_appeals WHERE status = 'open' ORDER BY id"
            )
        ]
        return {"flags": flags, "appeals": appeals, "audit": self.audit(admin, 50)}

    def audit(self, admin: str, limit: int = 200) -> list[dict[str, Any]]:
        self.admin(admin)
        return [
            {
                "id": r["id"],
                "action": r["action"],
                "target": r["target"],
                "reason": r["reason"],
                "before": json.loads(r["before"]),
                "after": json.loads(r["after"]),
                "at": r["created_at"],
            }
            for r in self.store.rows(
                "SELECT * FROM competition_audit ORDER BY id DESC LIMIT ?", (limit,)
            )
        ]

    def decide(self, admin: str, flag_id: int, decision: str, reason: str) -> dict[str, Any]:
        """``dismiss`` an observation, or ``uphold`` it: the participant is disqualified (or, for a
        reported name, gets the neutral one back) and everything that follows is recalculated."""
        self.admin(admin)
        if decision not in ("dismiss", "uphold"):
            raise invalid("invalid_decision", "Decide dismiss or uphold")
        why = self._reason(reason)
        with self.svc.broker.lock, self.store.tx():
            r = self.store.row("SELECT * FROM competition_flags WHERE id = ?", (flag_id,))
            if r is None:
                raise not_found("observation")
            if r["status"] not in ("open", "expired"):
                raise conflict("already_decided", "This has already been decided")
            new = "dismissed" if decision == "dismiss" else "upheld"
            self.store.execute(
                "UPDATE competition_flags SET status = ?, decided_at = ?, decided_by = ?, note = ? "
                "WHERE id = ?",
                (new, self.svc.wall(), admin, why, flag_id),
            )
            self._log(admin, f"flag.{decision}", f"flag:{flag_id}", why,
                      {"status": r["status"]}, {"status": new})  # fmt: skip
            if new == "upheld":
                if r["participant_id"]:
                    p = repo.part(self.store, r["participant_id"])
                    assert p is not None
                    self._disqualify(admin, p, why)
                elif r["kind"] == "impersonation":
                    before = self.svc.people.public(r["user_id"])["name"]
                    self.svc.people.clear_name(r["user_id"])
                    after = self.svc.people.public(r["user_id"])["name"]
                    self._log(admin, "profile.clear_name", f"flag:{flag_id}", why, before, after)
        self.svc.boards.changed()
        return self.queue(admin)

    def _disqualify(self, admin: str, p: Part, why: str) -> None:
        c = self.svc._get(p.competition_id)
        if p.outcome == "disqualified":
            return
        if p.status not in (
            PS.COMPLETED, PS.WITHDRAWN, PS.ELIMINATED, PS.UNDER_REVIEW, PS.FINALIZED,
        ):  # fmt: skip
            raise conflict("still_running", "Wait until this participation has ended")
        before = {"status": p.status.value, "outcome": p.outcome, "place": p.place}
        final = p.status is PS.FINALIZED
        repo.move(self.store, p, PS.DISQUALIFIED, outcome="disqualified", eligible=False,
                  place=None, reason={"code": "disqualified", "message": why})  # fmt: skip
        self._log(admin, "participant.disqualify", p.id, why, before, {"outcome": "disqualified"})
        self.svc.event(c, "participant_disqualified", {"participant": p.id})
        self.svc.people.notify(
            p.user_id, f"dq:{p.id}", "integrity",
            {"title": f"{c.d.name}: disqualified",
             "text": f"{why} You can appeal within 14 days.", "competition": c.id},
        )  # fmt: skip
        if final or c.mode == "solo":
            repo.move(self.store, p, PS.FINALIZED, finalized_at=p.finalized_at or self.svc.wall())
        if final:
            self._recalculate(c)

    def _recalculate(self, c: Comp) -> None:
        """Places and points of the others after a late decision. Ratings of earlier matches stay:
        later matches were already rated on top of them, and the log shows the decision."""
        ps = [p for p in repo.parts(self.store, c.id) if p.started_at is not None]
        if c.mode != "solo":
            self.svc._place(c, ps)
        self.svc.seasons.recount(c)

    def cancel(self, admin: str, cid: str, reason: str) -> dict[str, Any]:
        self.admin(admin)
        why = self._reason(reason)
        c = self.svc._get(cid)
        if c.status in CLOSED or c.mode == "solo":
            raise conflict("not_cancelable", "This competition can't be canceled")
        self._log(admin, "competition.cancel", cid, why, {"status": c.status.value},
                  {"status": CS.CANCELED.value})  # fmt: skip
        self.svc.cancel(c, "admin", why)
        return {"status": self.svc._get(cid).status.value}

    def decide_appeal(self, admin: str, appeal_id: int, accept: bool, note: str) -> dict[str, Any]:
        """Accepting an appeal against a disqualification restores the calculated result. An
        elimination is arithmetic: accepting removes nothing but records that the attempt was
        affected by a fault, so the note must say what the user should do."""
        self.admin(admin)
        why = self._reason(note)
        with self.svc.broker.lock, self.store.tx():
            r = self.store.row("SELECT * FROM competition_appeals WHERE id = ?", (appeal_id,))
            if r is None:
                raise not_found("appeal")
            if r["status"] != "open":
                raise conflict("already_decided", "This has already been decided")
            new = "accepted" if accept else "rejected"
            self.store.execute(
                "UPDATE competition_appeals SET status = ?, decided_at = ?, note = ? WHERE id = ?",
                (new, self.svc.wall(), why, appeal_id),
            )
            self._log(admin, f"appeal.{new}", f"appeal:{appeal_id}", why, "open", new)
            p = repo.part(self.store, r["participant_id"])
            assert p is not None
            c = self.svc._get(p.competition_id)
            if accept and p.outcome == "disqualified":
                es = repo.entries(self.store, participant=p.id)
                last = es[-1].status if es else "withdrawn"
                repo.update_part(self.store, p, outcome=last, eligible=None,
                                 reason={"code": "appeal_accepted", "message": why})  # fmt: skip
                self.store.execute(
                    "UPDATE competition_participants SET result = NULL WHERE id = ?", (p.id,)
                )
                self._log(admin, "participant.restore", p.id, why, "disqualified", last)
                fresh = repo.part(self.store, p.id)
                assert fresh is not None
                self.svc._settle_part(c, fresh)
                if fresh.status is PS.FINALIZED:
                    self._recalculate(c)
            self.svc.people.notify(
                r["user_id"], f"appeal:{appeal_id}", "integrity",
                {"title": f"Your appeal was {new}", "text": why, "competition": c.id},
            )  # fmt: skip
        self.svc.boards.changed()
        return self.queue(admin)
