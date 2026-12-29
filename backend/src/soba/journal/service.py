"""The trading journal service: entries, reviews, plans, notes, sessions, days and more.

Stored in the brokerage database (tables ``journal_*``, schema version 4) and owned by the same
practice identity as the accounts. Every method takes the caller's user id and only touches that
user's rows; someone else's record answers "not found", exactly like a missing one.

Rules this module keeps:

* **Brokerage records are read, never written.** The journal references positions, orders and
  trades by id and recomputes nothing the broker already decided. No journal call can change a
  balance, a price, a quantity or a timestamp.
* **One entry per closed position**, created automatically. ``journal_entries.position_id`` is
  UNIQUE and rows are inserted with ``INSERT OR IGNORE``, so a duplicated or replayed "position
  closed" event can't create a second entry. ``sync`` rebuilds any missing entry from the
  positions table (after a restart, a crash, or a missed event), so the event hook is only a
  shortcut, never the source of truth.
* **Practice time vs market time.** Calendar days, sessions and weeks use the server's wall
  clock in your time zone (when you practised). Charts and executions use simulated time
  (when it happened in the market). An accelerated simulated day is never a calendar day.
* **The original plan is kept.** A pre-trade plan's first version is stored once and never
  changed; edits add revisions.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import secrets
import sqlite3
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from soba import scopes
from soba.broker.instruments import BrokerInstrument
from soba.broker.models import Position
from soba.broker.service import Broker
from soba.broker.store import Store
from soba.journal import assess, catalog, facts
from soba.journal import text as tx
from soba.journal.text import JournalError, invalid, not_found
from soba.market.candles import Timeframe
from soba.market.clock import wall_ms
from soba.market.registry import MarketRegistry
from soba.streaming.protocol import candle_json

log = logging.getLogger(__name__)

STATUSES = ("not_reviewed", "draft", "in_progress", "reviewed")
YES_NO = ("yes", "partly", "no")
MAX_ATTACHMENT = 3 * 1024 * 1024
MAX_THUMB = 256 * 1024
MAX_USER_ATTACHMENTS = 400
MAX_USER_BYTES = 200 * 1024 * 1024
MIMES = {"image/png": b"\x89PNG\r\n\x1a\n", "image/jpeg": b"\xff\xd8\xff", "image/webp": b"RIFF"}
CHART_BARS_BEFORE = 60
CHART_MAX_BARS = 160
CHART_TFS = (Timeframe.M1, Timeframe.M5, Timeframe.M15, Timeframe.H1, Timeframe.H4, Timeframe.D1)
SORTS = ("closed", "opened", "practice", "net", "r", "status", "holding")


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _row(r: sqlite3.Row, *drop: str) -> dict[str, Any]:
    """A database row as a dict, without the given columns."""
    return {k: r[k] for k in r.keys() if k not in drop}  # noqa: SIM118 (Row iterates values)


def _j(raw: str | None) -> Any:
    return json.loads(raw) if raw else None


def _yesno(v: Any, w: str) -> str | None:
    return tx.choice(v, w, YES_NO)


REVIEW_FIELDS: dict[str, Callable[[Any, str], Any]] = {
    "mode": lambda v, w: tx.choice(v, w, ("quick", "detailed")),
    "plan_adherence": lambda v, w: tx.choice(v, w, catalog.PLAN_ADHERENCE),
    "entry_justified": _yesno,
    "emotional_influence": lambda v, w: tx.choice(v, w, ("yes", "somewhat", "no")),
    "exit_appropriate": _yesno,
    "setup_conditions_met": lambda v, w: tx.choice(v, w, ("yes", "partly", "no", "unsure")),
    "take_again": lambda v, w: tx.choice(v, w, ("yes", "no", "unsure")),
    "emotion_before": lambda v, w: tx.choice(v, w, catalog.EMOTIONS),
    "emotion_after": lambda v, w: tx.choice(v, w, catalog.EMOTIONS),
    "emotion_intensity": tx.rating,
    "confidence_before": tx.rating,
    "emotion_note": lambda v, w: tx.text(v, w, 1000),
    "strategy": tx.line,
    "entry_reason": tx.text,
    "exit_reason": tx.text,
    "market_condition": tx.text,
    "did_well": tx.text,
    "improve": tx.text,
    "lesson": lambda v, w: tx.text(v, w, 2000),
    "improvement_action": lambda v, w: tx.text(v, w, 2000),
    "reasoning": tx.text,
    "risk_assessment": tx.text,
    "emotional_reflection": tx.text,
    "notes": tx.text,
    "tag_ids": lambda v, w: tx.ids(v, w, 60),
    "setup_id": lambda v, w: tx.ids([v], w)[0] if v else None,
}

PLAN_FIELDS: dict[str, Callable[[Any, str], Any]] = {
    "reason": tx.text,
    "strategy": tx.line,
    "template_id": lambda v, w: tx.ids([v], w)[0] if v else None,
    "template_key": tx.line,
    "setup_id": lambda v, w: tx.ids([v], w)[0] if v else None,
    "entry_conditions": tx.text,
    "market_structure": tx.text,
    "entry": tx.number,
    "stop_loss": tx.number,
    "take_profit": tx.number,
    "quantity": tx.number,
    "max_risk": tx.number,
    "reward_risk": tx.number,
    "invalidation": tx.text,
    "confidence": tx.rating,
    "emotion": lambda v, w: tx.choice(v, w, catalog.EMOTIONS),
    "emotion_intensity": tx.rating,
    "checklist": lambda v, w: _checklist(v, w),
    "notes": tx.text,
}


def _checklist(v: Any, w: str) -> list[dict[str, Any]]:
    if v in (None, ""):
        return []
    if not isinstance(v, list) or len(v) > 30:
        raise invalid(f"{w} must be a list of at most 30 items")
    out = []
    for item in v:
        if not isinstance(item, dict) or set(item) - {"text", "checked"}:
            raise invalid(f"{w}: each item needs text and checked")
        out.append(
            {"text": tx.line(item.get("text"), w, 300, True), "checked": bool(item.get("checked"))}
        )
    return out


SESSION_FIELDS: dict[str, Callable[[Any, str], Any]] = {
    "objective": tx.text,
    "instruments": lambda v, w: tx.lines(v, w, 20, 12),
    "strategies": lambda v, w: tx.lines(v, w, 10),
    "max_risk": tx.number,
    "restrictions": tx.text,
    "emotion": lambda v, w: tx.choice(v, w, catalog.EMOTIONS),
    "emotion_intensity": tx.rating,
    "stop_conditions": tx.text,
    "notes": tx.text,
    "went_well": tx.text,
    "went_poorly": tx.text,
    "followed_plan": lambda v, w: tx.choice(v, w, ("yes", "partly", "no")),
    "respected_risk": lambda v, w: tx.choice(v, w, ("yes", "partly", "no")),
    "learned": tx.text,
    "improve_next": tx.text,
    "emotion_after": lambda v, w: tx.choice(v, w, catalog.EMOTIONS),
}

DAY_SECTIONS = {
    "before": (
        "objective",
        "instruments",
        "strategies",
        "max_risk",
        "restrictions",
        "emotion",
        "emotion_intensity",
        "stop_conditions",
    ),
    "during": ("observations", "ideas", "emotions", "mistakes", "lessons"),
    "after": (
        "went_well",
        "went_poorly",
        "followed_plan",
        "respected_risk",
        "learned",
        "improve_next",
        "emotion",
    ),
}

SETUP_FIELDS: dict[str, Callable[[Any, str], Any]] = {
    "description": tx.text,
    "market_conditions": tx.text,
    "instruments": lambda v, w: tx.lines(v, w, 20, 12),
    "timeframes": lambda v, w: tx.lines(v, w, 10, 8),
    "indicators": lambda v, w: tx.lines(v, w, 20, 60),
    "entry_criteria": tx.lines,
    "confirmation": tx.lines,
    "invalidation": tx.lines,
    "risk_rules": tx.lines,
    "exit_criteria": tx.lines,
    "exit_conditions": tx.lines,
    "entry_conditions": tx.lines,
    "common_mistakes": tx.lines,
    "checklist": tx.lines,
    "observations": tx.text,
    "strategy": tx.line,
    "note": tx.text,
    "key": tx.line,
    "strategy_rules": lambda v, w: tx.text(v, w, 2000),
}

WEEK_FIELDS: dict[str, Callable[[Any, str], Any]] = {
    "improved": tx.text,
    "difficult": tx.text,
    "next_focus": tx.text,
}


class Journal:
    def __init__(
        self,
        store: Store,
        broker: Broker,
        registry: MarketRegistry | None = None,
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.store = store
        self.broker = broker
        self.registry = registry
        self.wall = wall

    # ============================================================== ownership
    def _account(self, user: str, account_id: str) -> Any:
        st = self.broker.accounts.get(account_id)
        if st is None or st.account.user_id != user:
            raise not_found("account")
        return st.account

    def _accounts(self, user: str) -> list[Any]:
        return [s.account for s in self.broker.accounts.values() if s.account.user_id == user]

    def _ids(self, user: str, scope: str | None) -> list[str] | None:
        """The accounts a scope covers: one account, a group of challenge accounts, or None for
        the learner's own practice accounts (challenge accounts are only ever asked for)."""
        if not scope:
            return None
        if scopes.is_group(scope):
            found = scopes.group(self.store, user, scope)
            if found is None:
                raise not_found("attempt")
            return found[0]
        return [self._account(user, scope).id]

    def _where(self, user: str, scope: str | None) -> tuple[str, tuple[Any, ...]]:
        """SQL condition on journal_entries for a scope."""
        ids = self._ids(user, scope)
        if ids is None:
            return f"user_id=? AND {scopes.PERSONAL}", (user,)
        return f"user_id=? AND account_id IN ({','.join('?' * len(ids))})", (user, *ids)

    def _inst(self, market_id: str, symbol: str) -> BrokerInstrument:
        reg = self.broker.instruments.get(market_id)
        inst = reg.get(symbol) if reg else None
        if inst is None:
            raise not_found("instrument")
        return inst

    def _count(self, sql: str, args: tuple[Any, ...]) -> int:
        r = self.store.row(sql, args)
        return int(r[0]) if r is not None else 0

    def _entry_row(self, user: str, entry_id: str) -> sqlite3.Row:
        r = self.store.row(
            "SELECT * FROM journal_entries WHERE id=? AND user_id=?", (entry_id, user)
        )
        if r is None:
            raise not_found("journal entry")
        return r

    def _position(self, user: str, position_id: str) -> Position:
        p = self.store.position(position_id)
        if p is None:
            raise not_found("position")
        self._account(user, p.account_id)
        return p

    # ================================================================== prefs
    def prefs(self, user: str) -> dict[str, Any]:
        r = self.store.row("SELECT data FROM journal_prefs WHERE user_id=?", (user,))
        saved = _j(r["data"]) if r else {}
        return {**catalog.DEFAULT_PREFS, **(saved or {})}

    def discipline(self, rule: str, account: Any, symbol: str, plan: dict[str, Any]) -> str | None:
        """What is missing for the personal rules "a plan before each trade" and "review the last
        trade first", or None. The broker asks this before a new position is opened."""
        if rule == "plan":
            r = self.store.row(
                "SELECT symbol FROM journal_plans WHERE id=? AND user_id=? AND account_id=?",
                (str(plan.get("journal_plan_id") or ""), account.user_id, account.id),
            )
            if r is None or r["symbol"] != symbol:
                return f"Write a trade plan for {symbol} first (your rule: no trade without a plan)"
            return None
        r = self.store.row(
            "SELECT e.symbol, e.status FROM trades t LEFT JOIN journal_entries e ON "
            "e.position_id = t.position_id JOIN positions p ON p.id = t.position_id WHERE "
            "t.account_id=? AND t.period_id=? AND p.status='closed' ORDER BY t.closed_sim DESC, "
            "t.rowid DESC LIMIT 1",
            (account.id, account.period_id),
        )
        if r is None or r["status"] == "reviewed":
            return None
        return "Review your last trade in the journal first (your rule: review before the next one)"

    def update_prefs(self, user: str, changes: dict[str, Any]) -> dict[str, Any]:
        cur = self.prefs(user)
        for k, v in changes.items():
            if k == "timezone":
                try:
                    ZoneInfo(str(v))
                except (ZoneInfoNotFoundError, ValueError):
                    raise invalid(f"Unknown time zone {v}") from None
                cur[k] = str(v)
            elif k == "checklist_mode":
                cur[k] = tx.choice(v, "checklist mode", ("off", "plan", "prompt")) or "off"
            elif k in (
                "checklist_required",
                "auto_screenshots",
                "first_review_done",
                "legacy_imported",
            ):
                cur[k] = bool(v)
            elif k == "checklist":
                cur[k] = tx.lines(v, "checklist", 20)
            elif k == "max_risk_pct":
                n = tx.number(v, "max risk %")
                if n is not None and not 0 < Decimal(n) <= 100:
                    raise invalid("max risk % must be between 0 and 100")
                cur[k] = n
            elif k in ("hidden_templates", "dismissed_suggestions"):
                cur[k] = tx.lines(v, k, 100, 40)
            elif k == "objective_id":
                cur[k] = tx.ids([v], k)[0] if v else None
            elif k == "filters":
                if not isinstance(v, dict) or len(json.dumps(v)) > 2000:
                    raise invalid("filters must be a small object")
                cur[k] = v
            else:
                raise invalid(f"unknown preference {k}")
        self.store.execute(
            "INSERT INTO journal_prefs VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET "
            "data=excluded.data, updated_at=excluded.updated_at",
            (user, json.dumps(cur), self.wall()),
        )
        return cur

    def _tz(self, user: str) -> ZoneInfo:
        try:
            return ZoneInfo(self.prefs(user)["timezone"])
        except (ZoneInfoNotFoundError, ValueError):
            return ZoneInfo("UTC")

    @staticmethod
    def day_of(ms: int, tz: ZoneInfo) -> str:
        return datetime.fromtimestamp(ms / 1000, tz).date().isoformat()

    @staticmethod
    def week_of(day: str) -> str:
        y, w, _ = date.fromisoformat(day).isocalendar()
        return f"{y}-W{w:02d}"

    # =========================================================== auto-journal
    def on_broker_events(self, account_id: str, events: list[dict[str, Any]]) -> None:
        """Broker hook (after commit). Creates entries for closed positions right away and
        copies the chart around the trade while the market still has it in memory."""
        for ev in events:
            if ev["type"] == "position.closed" and ev.get("position_id"):
                try:
                    self._create_entry(ev["position_id"])
                except Exception:  # never let the journal break trading; sync repairs it
                    log.exception("journal: entry for %s failed", ev["position_id"])

    def sync_all(self) -> int:
        """At start-up: entries for positions that closed while the journal wasn't listening
        (or before it existed)."""
        made = 0
        for user in {s.account.user_id for s in self.broker.accounts.values()}:
            try:
                made += self.sync(user)
            except Exception:
                log.exception("journal: start-up sync failed for %s", user)
        return made

    def sync(self, user: str, account_ids: list[str] | None = None) -> int:
        """Create every missing entry for the user's closed positions. Idempotent."""
        accts = [a.id for a in self._accounts(user)] if account_ids is None else account_ids
        if not accts:
            return 0
        marks = ",".join("?" * len(accts))
        rows = self.store.rows(
            "SELECT p.id FROM positions p LEFT JOIN journal_entries j ON j.position_id = p.id "
            f"WHERE p.account_id IN ({marks}) AND p.status = 'closed' AND j.id IS NULL",
            tuple(accts),
        )
        made = 0
        for r in rows:
            made += self._create_entry(r["id"])
        return made

    def _create_entry(self, position_id: str) -> int:
        pos = self.store.position(position_id)
        if pos is None or pos.status != "closed":
            return 0
        trades = self.store.position_trades([pos.id])[pos.id]
        if not trades:
            return 0
        st = self.broker.accounts.get(pos.account_id)
        if st is None:
            return 0
        user = st.account.user_id
        last = trades[-1]
        now = self.wall()
        plan_id = self._plan_for(user, pos)
        with self.store.tx():
            cur = self.store.execute(
                "INSERT OR IGNORE INTO journal_entries (id, user_id, account_id, period_id, "
                "position_id, symbol, closed_at, closed_sim, plan_id, created_at, updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    _id("jrn"),
                    user,
                    pos.account_id,
                    pos.period_id,
                    pos.id,
                    pos.symbol,
                    last.created_at,
                    last.closed_sim,
                    plan_id,
                    now,
                    now,
                ),
            )
            made = cur.rowcount
        if made:
            try:
                self._capture_chart(pos, last.closed_sim, "at_close")
            except Exception:
                log.exception("journal: chart capture for %s failed", pos.id)
        return made

    def _plan_for(self, user: str, pos: Position) -> str | None:
        """The journal plan the opening order carried (checked to be the same user's)."""
        if not pos.open_order_id:
            return None
        r = self.store.row("SELECT plan FROM orders WHERE id=?", (pos.open_order_id,))
        pid = (_j(r["plan"]) or {}).get("journal_plan_id") if r else None
        if not isinstance(pid, str):
            return None
        ok = self.store.row(
            "SELECT id FROM journal_plans WHERE id=? AND user_id=? AND account_id=?",
            (pid, user, pos.account_id),
        )
        return pid if ok else None

    # ================================================================== charts
    def _capture_chart(self, pos: Position, closed_sim: int, source: str) -> dict[str, Any] | None:
        if self.registry is None:
            return None
        rt = self.registry.get(pos.market_id)
        if rt is None or rt.instance != pos.instance or pos.symbol not in rt.specs:
            return None
        span = max(1, closed_sim - pos.opened_sim)
        tf = next(
            (t for t in CHART_TFS if span / t.ms <= CHART_MAX_BARS - CHART_BARS_BEFORE),
            Timeframe.D1,
        )
        start = tf.bucket(pos.opened_sim) - CHART_BARS_BEFORE * tf.ms
        fmt = rt.specs[pos.symbol].price_format
        bars = [c for c in rt.closed_candles(pos.symbol, tf, 5000, closed_sim + 1) if c.t >= start]
        forming = rt.forming_candle(pos.symbol, tf)
        if forming is not None and forming.t <= closed_sim and (not bars or forming.t > bars[-1].t):
            bars.append(forming)
        if not bars:
            return None
        data = {
            "tf": tf.code,
            "candles": [candle_json(c, fmt) for c in bars],
            "complete": bars[0].t <= start,
            "start": start,
            "end": closed_sim,
        }
        self.store.execute(
            "INSERT OR IGNORE INTO journal_charts VALUES (?,?,?,?,?,?)",
            (pos.id, pos.instance, tf.code, json.dumps(data), source, self.wall()),
        )
        return data

    def chart(self, user: str, entry_id: str) -> dict[str, Any]:
        """Historical chart data for a closed trade: the original market instance only."""
        e = self._entry_row(user, entry_id)
        pos = self._position(user, e["position_id"])
        r = self.store.row("SELECT * FROM journal_charts WHERE position_id=?", (pos.id,))
        data = _j(r["data"]) if r else None
        source = r["source"] if r else None
        if data is None:
            data = self._capture_chart(pos, e["closed_sim"], "later")
            source = "later" if data else None
        rec = self._records(pos)
        inst = self._inst(pos.market_id, pos.symbol)
        d = facts.details(rec, inst)
        markers = [
            {
                "sim_t": x["sim_t"],
                "price": x["price"],
                "side": x["side"],
                "kind": "entry" if x["side"] == ("buy" if pos.long else "sell") else "exit",
                "quantity": x["quantity"],
            }
            for x in d["executions"]
        ]
        notes = [
            {"sim_t": n["sim_t"], "text": n["body"][:140], "price": n["price"]}
            for n in self._notes_for_position(user, pos.id)
            if n["sim_t"] is not None
        ]
        base = {
            "position_id": pos.id,
            "symbol": pos.symbol,
            "market_id": pos.market_id,
            "instance": pos.instance,
            "opened_sim": pos.opened_sim,
            "closed_sim": e["closed_sim"],
            "markers": markers,
            "protection": d["protection"],
            "initial_stop_loss": d["initial_stop_loss"],
            "initial_take_profit": d["initial_take_profit"],
            "notes": notes,
            "simulated": True,
            "read_only": True,
        }
        if data is None:
            return base | {
                "available": False,
                "reason": "The market history for this trade is no longer available: the "
                "market instance it traded on has been replaced (for example after a server "
                "restart) or its in-memory history no longer reaches back that far. A different "
                "price path is never shown in its place.",
            }
        return base | {
            "available": True,
            "source": source,
            "label": "Reconstructed from the simulated market's recorded candles"
            + (" when the trade closed" if source == "at_close" else " after the trade closed"),
            **data,
        }

    # ================================================================ records
    def _records(self, pos: Position) -> facts.TradeRecords:
        trades = self.store.position_trades([pos.id])[pos.id]
        orders = self.store.position_orders(pos.id, pos.open_order_id)
        oids = [o.id for o in orders]
        return facts.TradeRecords(
            position=pos,
            trades=trades,
            orders=orders,
            executions=self.store.position_executions(pos.id, oids),
            events=self.store.position_events(pos.account_id, pos.id, oids),
        )

    def _rows(self, user: str, account_id: str | None, period_id: str | None) -> list[sqlite3.Row]:
        where, args = self._where(user, account_id)
        if account_id and not scopes.is_group(account_id):
            if period_id in (None, "", "current"):
                where += " AND period_id=?"
                args = (*args, self._account(user, account_id).period_id)
            elif period_id != "all":
                where += " AND period_id=?"
                args = (*args, period_id)
        return self.store.rows(
            f"SELECT * FROM journal_entries WHERE {where} ORDER BY closed_at, rowid", args
        )

    def _tags_by_entry(self, entry_ids: list[str]) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {e: [] for e in entry_ids}
        for i in range(0, len(entry_ids), 500):
            chunk = entry_ids[i : i + 500]
            marks = ",".join("?" * len(chunk))
            for r in self.store.rows(
                f"SELECT entry_id, tag_id FROM journal_entry_tags WHERE entry_id IN ({marks})",
                tuple(chunk),
            ):
                out[r["entry_id"]].append(r["tag_id"])
        return out

    def _summaries(self, rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
        pids = [r["position_id"] for r in rows]
        positions = self.store.positions_by_id(pids)
        trades = self.store.position_trades(pids)
        tags = self._tags_by_entry([r["id"] for r in rows])
        out = []
        for r in rows:
            pos = positions.get(r["position_id"])
            if pos is None:
                continue
            inst = self._inst(pos.market_id, pos.symbol)
            out.append(
                self._entry_json(r, facts.summary(pos, trades[pos.id], inst), tags[r["id"]], inst)
            )
        return out

    def _entry_json(
        self, r: sqlite3.Row, f: dict[str, Any], tag_ids: list[str], inst: BrokerInstrument
    ) -> dict[str, Any]:
        review = _j(r["review"]) or {}
        return {
            "id": r["id"],
            "status": r["status"],
            "has_draft": r["draft"] is not None,
            "setup_id": r["setup_id"],
            "plan_id": r["plan_id"],
            "tag_ids": tag_ids,
            "strategy": review.get("strategy"),
            "emotion_before": review.get("emotion_before"),
            "emotion_after": review.get("emotion_after"),
            "lesson": review.get("lesson"),
            "closed_at": r["closed_at"],
            "reviewed_at": r["reviewed_at"],
            "asset_class": inst.spec.asset_class,
            "facts": f,
            "_search": r["search"],
        }

    # ================================================================ entries
    def list_entries(self, user: str, q: dict[str, Any]) -> dict[str, Any]:
        """Filter, sort and page the journal. Unknown values are ``None``, never zero, and
        filters on them (R range...) leave those entries out rather than treat them as 0."""
        acct = q.get("account_id")
        self.sync(user, self._ids(user, acct))
        rows = self._rows(user, acct, q.get("period_id"))
        items = self._summaries(rows)
        tz = self._tz(user)
        notes_text: dict[str, str] = {}
        if q.get("q"):
            for n in self.store.rows(
                "SELECT position_id, body FROM journal_notes WHERE user_id=? AND position_id IS "
                "NOT NULL",
                (user,),
            ):
                notes_text[n["position_id"]] = (
                    notes_text.get(n["position_id"], "") + " " + n["body"].lower()
                )

        def keep(e: dict[str, Any]) -> bool:
            f = e["facts"]
            day = self.day_of(e["closed_at"], tz)
            checks: list[tuple[str, Callable[[Any], bool]]] = [
                ("from", lambda v: day >= v),
                ("to", lambda v: day <= v),
                ("sim_from", lambda v: f["closed_sim"] >= int(v)),
                ("sim_to", lambda v: f["closed_sim"] <= int(v)),
                ("symbol", lambda v: f["symbol"] == v),
                ("asset_class", lambda v: e["asset_class"] == v),
                ("direction", lambda v: f["direction"] == v),
                ("outcome", lambda v: f["outcome"] == v),
                ("status", lambda v: e["status"] in str(v).split(",")),
                ("setup_id", lambda v: e["setup_id"] == v),
                ("strategy", lambda v: (e["strategy"] or "").lower() == str(v).lower()),
                ("tag_id", lambda v: all(t in e["tag_ids"] for t in str(v).split(","))),
                ("emotion", lambda v: v in (e["emotion_before"], e["emotion_after"])),
                ("exit_reason", lambda v: f["exit_reason"] == v),
                (
                    "r_min",
                    lambda v: (
                        f["r_multiple"] is not None and Decimal(f["r_multiple"]) >= Decimal(v)
                    ),
                ),
                (
                    "r_max",
                    lambda v: (
                        f["r_multiple"] is not None and Decimal(f["r_multiple"]) <= Decimal(v)
                    ),
                ),
                ("hold_min", lambda v: f["holding_ms"] >= int(v)),
                ("hold_max", lambda v: f["holding_ms"] <= int(v)),
                (
                    "q",
                    lambda v: (
                        str(v).lower()
                        in (
                            e["_search"]
                            + " "
                            + f["symbol"].lower()
                            + notes_text.get(f["position_id"], "")
                        )
                    ),
                ),
            ]
            return all(fn(q[k]) for k, fn in checks if q.get(k) not in (None, ""))

        try:
            items = [e for e in items if keep(e)]
        except (ValueError, ArithmeticError):
            raise invalid("A filter value is not valid") from None
        sort = q.get("sort") or "closed"
        if sort not in SORTS:
            raise invalid(f"sort must be one of {', '.join(SORTS)}")
        desc = q.get("dir", "desc") != "asc"

        def key(e: dict[str, Any]) -> Any:
            f = e["facts"]
            return {
                "closed": e["closed_at"],
                "practice": e["closed_at"],
                "opened": f["opened_sim"],
                "net": Decimal(f["net_pnl"]),
                "r": None if f["r_multiple"] is None else Decimal(f["r_multiple"]),
                "status": STATUSES.index(e["status"]),
                "holding": f["holding_ms"],
            }[sort]

        known = [e for e in items if key(e) is not None]
        unknown = [e for e in items if key(e) is None]  # unavailable values always go last
        known.sort(key=key, reverse=desc)
        items = known + unknown
        total = len(items)
        limit = max(1, min(int(q.get("limit") or 50), 200))
        offset = max(0, int(q.get("offset") or 0))
        page = items[offset : offset + limit]
        for e in page:
            e.pop("_search", None)
            e["practice_day"] = self.day_of(e["closed_at"], tz)
        return {
            "entries": page,
            "total": total,
            "offset": offset,
            "limit": limit,
            "unreviewed": sum(1 for e in items if e["status"] != "reviewed"),
            "scope": self._scope(user, acct, q.get("period_id")),
        }

    def _scope(self, user: str, account_id: str | None, period_id: str | None) -> dict[str, Any]:
        if not account_id:
            return {"kind": "all_accounts", "label": "All your practice accounts and periods"}
        if scopes.is_group(account_id):
            found = scopes.group(self.store, user, account_id)
            return {"kind": "challenges", "id": account_id, "label": found[1] if found else ""}
        acc = self._account(user, account_id)
        if period_id == "all":
            return {
                "kind": "account",
                "account_id": acc.id,
                "label": f"{acc.name}: all periods (including archived)",
            }
        pid = acc.period_id if period_id in (None, "", "current") else period_id
        periods = {p["id"]: p for p in self.store.periods(acc.id)}
        p = periods.get(pid)
        if p is None:
            raise not_found("period")
        return {
            "kind": "period",
            "account_id": acc.id,
            "period_id": pid,
            "period_number": p["number"],
            "archived": pid != acc.period_id,
            "label": f"{acc.name}, period {p['number']}"
            + (" (archived)" if pid != acc.period_id else " (current)"),
        }

    def entry(self, user: str, entry_id: str) -> dict[str, Any]:
        r = self._entry_row(user, entry_id)
        pos = self._position(user, r["position_id"])
        inst = self._inst(pos.market_id, pos.symbol)
        rec = self._records(pos)
        d = facts.details(rec, inst)
        acc = self._account(user, pos.account_id)
        prefs = self.prefs(user)
        plan = self.plan(user, r["plan_id"]) if r["plan_id"] else None
        limit = acc.risk.max_risk_pct or (
            Decimal(prefs["max_risk_pct"]) if prefs.get("max_risk_pct") else None
        )
        reviewed = r["status"] == "reviewed"
        checks = assess.objective_checks(d, plan=plan, reviewed=reviewed, limit_pct=limit)
        review = _j(r["review"]) or {}
        prev = self._previous(user, r)
        notes = self._notes_for_position(user, pos.id)
        tl = facts.timeline(rec, inst, d)
        if plan:
            tl.append(
                {
                    "sim_t": plan["created_sim"],
                    "at": plan["created_at"],
                    "source": "journal",
                    "type": "plan",
                    "text": "Pre-trade plan recorded",
                }
            )
            for rv in plan["revisions"]:
                tl.append(
                    {
                        "sim_t": rv.get("sim_t"),
                        "at": rv["created_at"],
                        "source": "journal",
                        "type": "plan_revision",
                        "text": "Plan revised",
                    }
                )
        for n in notes:
            tl.append(
                {
                    "sim_t": n["sim_t"],
                    "at": n["created_at"],
                    "source": "journal",
                    "type": "note",
                    "text": n["body"],
                    "price": n["price"],
                    "emotion": n["emotion"],
                    "note_id": n["id"],
                }
            )
        tl.sort(key=lambda x: (x.get("sim_t") or 0, x.get("at") or 0))
        tags = self._tags_by_entry([r["id"]])[r["id"]]
        tz = self._tz(user)
        return {
            "id": r["id"],
            "status": r["status"],
            "practice_day": self.day_of(r["closed_at"], tz),
            "closed_at": r["closed_at"],
            "reviewed_at": r["reviewed_at"],
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            "account": {
                "id": acc.id,
                "name": acc.name,
                "type": acc.type.value,
                "period_id": pos.period_id,
                "archived_period": pos.period_id != acc.period_id,
            },
            "facts": d,
            "plan": plan,
            "review": review,
            "draft": _j(r["draft"]),
            "tag_ids": tags,
            "setup_id": r["setup_id"],
            "timeline": tl,
            "notes": notes,
            "attachments": self.attachments(user, position_id=pos.id),
            "assessment": {
                "checks": checks,
                "summary": assess.process_summary(checks),
                "subjective": assess.subjective(review),
                "outcome": {
                    "net_pnl": d["net_pnl"],
                    "r_multiple": d["r_multiple"],
                    "outcome": d["outcome"],
                },
                "rubric": assess.RUBRIC,
                "limit_pct": None if limit is None else str(limit),
            },
            "comparison": compare(d, plan),
            "observations": assess.observations(d, checks, prev),
            "prompts": catalog.REFLECTION_PROMPTS,
            "first_trade": self._count(
                "SELECT COUNT(*) FROM journal_entries WHERE user_id=?", (user,)
            )
            == 1,
        }

    def _previous(self, user: str, r: sqlite3.Row) -> dict[str, Any] | None:
        p = self.store.row(
            "SELECT * FROM journal_entries WHERE user_id=? AND account_id=? AND closed_at < ? "
            "ORDER BY closed_at DESC LIMIT 1",
            (user, r["account_id"], r["closed_at"]),
        )
        if p is None:
            return None
        s = self._summaries([p])
        return s[0]["facts"] | {"closed_at": p["closed_at"]} if s else None

    def save_draft(self, user: str, entry_id: str, draft: dict[str, Any]) -> dict[str, Any]:
        r = self._entry_row(user, entry_id)
        clean = tx.shape(draft, REVIEW_FIELDS, "Review draft")
        status = "draft" if r["status"] == "not_reviewed" else r["status"]
        self.store.execute(
            "UPDATE journal_entries SET draft=?, status=?, updated_at=? WHERE id=?",
            (json.dumps(clean), status, self.wall(), r["id"]),
        )
        return {"id": r["id"], "status": status, "saved_at": self.wall()}

    def discard_draft(self, user: str, entry_id: str) -> dict[str, Any]:
        r = self._entry_row(user, entry_id)
        status = "not_reviewed" if r["status"] == "draft" else r["status"]
        self.store.execute(
            "UPDATE journal_entries SET draft=NULL, status=?, updated_at=? WHERE id=?",
            (status, self.wall(), r["id"]),
        )
        return {"id": r["id"], "status": status}

    def save_review(
        self, user: str, entry_id: str, review: dict[str, Any], complete: bool
    ) -> dict[str, Any]:
        """Save your review. ``complete`` marks it reviewed; otherwise it is in progress. Each
        save keeps the previous version as a revision. Only journal fields change."""
        r = self._entry_row(user, entry_id)
        clean = tx.shape(review, REVIEW_FIELDS, "Review")
        tag_ids = clean.pop("tag_ids", [])
        setup_id = clean.pop("setup_id", None)
        if tag_ids:
            marks = ",".join("?" * len(tag_ids))
            owned = {
                x["id"]
                for x in self.store.rows(
                    f"SELECT id FROM journal_tags WHERE user_id=? AND id IN ({marks})",
                    (user, *tag_ids),
                )
            }
            if owned != set(tag_ids):
                raise not_found("tag")
        if setup_id:
            self._template(user, setup_id, "setup")
        now = self.wall()
        status = "reviewed" if complete else "in_progress"
        names = [t["label"] for t in self.tags(user) if t["id"] in tag_ids]
        with self.store.tx():
            self.store.execute(
                "INSERT INTO journal_revisions VALUES (?,?,?,?,?,?)",
                (
                    _id("rev"),
                    user,
                    "review",
                    r["id"],
                    json.dumps(
                        {
                            "review": clean,
                            "tag_ids": tag_ids,
                            "setup_id": setup_id,
                            "status": status,
                        }
                    ),
                    now,
                ),
            )
            self.store.execute(
                "UPDATE journal_entries SET review=?, draft=NULL, status=?, setup_id=?, search=?, "
                "reviewed_at=?, updated_at=? WHERE id=?",
                (
                    json.dumps(clean),
                    status,
                    setup_id,
                    tx.search_text(clean, names),
                    now if complete else r["reviewed_at"],
                    now,
                    r["id"],
                ),
            )
            self.store.execute("DELETE FROM journal_entry_tags WHERE entry_id=?", (r["id"],))
            for t in tag_ids:
                self.store.execute("INSERT INTO journal_entry_tags VALUES (?,?)", (r["id"], t))
        return self.entry(user, entry_id)

    def revisions(self, user: str, kind: str, ref_id: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM journal_revisions WHERE user_id=? AND kind=? AND ref_id=? ORDER BY "
            "created_at, rowid",
            (user, kind, ref_id),
        )
        return [{"id": x["id"], "created_at": x["created_at"], **_j(x["data"])} for x in rows]

    # =================================================================== tags
    def _seed_tags(self, user: str) -> None:
        if self.store.row("SELECT 1 FROM journal_tags WHERE user_id=? LIMIT 1", (user,)):
            return
        now = self.wall()
        with self.store.tx():
            for kind, table in (
                ("mistake", catalog.MISTAKE_TAGS),
                ("positive", catalog.POSITIVE_TAGS),
            ):
                for key, cat, label in table:
                    self.store.execute(
                        "INSERT OR IGNORE INTO journal_tags VALUES (?,?,?,?,?,?,0,?)",
                        (_id("tag"), user, kind, cat, label, key, now),
                    )

    def tags(self, user: str, include_archived: bool = True) -> list[dict[str, Any]]:
        self._seed_tags(user)
        rows = self.store.rows(
            "SELECT * FROM journal_tags WHERE user_id=? ORDER BY kind, category, rowid", (user,)
        )
        return [
            {
                "id": r["id"],
                "kind": r["kind"],
                "category": r["category"],
                "label": r["label"],
                "builtin": r["builtin"],
                "archived": bool(r["archived"]),
            }
            for r in rows
            if include_archived or not r["archived"]
        ]

    def create_tag(self, user: str, kind: str, category: str, label: str) -> dict[str, Any]:
        self._seed_tags(user)
        k = tx.choice(kind, "kind", ("mistake", "positive"))
        if k is None:
            raise invalid("kind is required")
        cat = tx.line(category or "Custom", "category", 40, True)
        lab = tx.line(label, "label", 60, True)
        if self._count("SELECT COUNT(*) FROM journal_tags WHERE user_id=?", (user,)) >= 300:
            raise invalid("You have too many tags (300)")
        tid = _id("tag")
        try:
            self.store.execute(
                "INSERT INTO journal_tags VALUES (?,?,?,?,?,NULL,0,?)",
                (tid, user, k, cat, lab, self.wall()),
            )
        except sqlite3.IntegrityError:
            raise JournalError(409, "duplicate", f"You already have a tag called {lab}") from None
        return next(t for t in self.tags(user) if t["id"] == tid)

    def update_tag(self, user: str, tag_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        self._seed_tags(user)
        r = self.store.row("SELECT * FROM journal_tags WHERE id=? AND user_id=?", (tag_id, user))
        if r is None:
            raise not_found("tag")
        label = tx.line(changes["label"], "label", 60, True) if "label" in changes else r["label"]
        cat = (
            tx.line(changes["category"], "category", 40, True)
            if "category" in changes
            else r["category"]
        )
        arch = bool(changes["archived"]) if "archived" in changes else bool(r["archived"])
        try:
            self.store.execute(
                "UPDATE journal_tags SET label=?, category=?, archived=? WHERE id=?",
                (label, cat, int(arch), tag_id),
            )
        except sqlite3.IntegrityError:
            raise JournalError(409, "duplicate", f"You already have a tag called {label}") from None
        return next(t for t in self.tags(user) if t["id"] == tag_id)

    # ================================================================== plans
    def create_plan(self, user: str, account_id: str, body: dict[str, Any]) -> dict[str, Any]:
        acc = self._account(user, account_id)
        symbol = tx.line(body.get("symbol"), "symbol", 12, True).upper()
        self._inst(acc.market_id, symbol)
        side = tx.choice(body.get("side"), "side", ("buy", "sell"))
        if side is None:
            raise invalid("side is required")
        data = tx.shape(body.get("plan"), PLAN_FIELDS, "Plan")
        for k in ("template_id", "setup_id"):
            if data.get(k):
                self._template(user, data[k], "plan" if k == "template_id" else "setup")
        market = self.broker.markets.get(acc.market_id)
        sim = market.sim_now() if market else 0
        now = self.wall()
        pid = _id("pln")
        self.store.execute(
            "INSERT INTO journal_plans VALUES (?,?,?,?,?,?,?,?,0,?,?,?,?,?)",
            (
                pid,
                user,
                acc.id,
                acc.period_id,
                symbol,
                side,
                json.dumps(data),
                json.dumps(data),
                data.get("template_id"),
                data.get("setup_id"),
                sim,
                now,
                now,
            ),
        )
        return self.plan(user, pid)

    def revise_plan(self, user: str, plan_id: str, body: dict[str, Any]) -> dict[str, Any]:
        """A later change: the original stays as it was, the change is a new revision."""
        r = self.store.row("SELECT * FROM journal_plans WHERE id=? AND user_id=?", (plan_id, user))
        if r is None:
            raise not_found("plan")
        data = tx.shape(body.get("plan"), PLAN_FIELDS, "Plan")
        reason = tx.text(body.get("reason"), "reason for the change", 1000)
        acc = self._account(user, r["account_id"])
        market = self.broker.markets.get(acc.market_id)
        now = self.wall()
        with self.store.tx():
            self.store.execute(
                "INSERT INTO journal_revisions VALUES (?,?,?,?,?,?)",
                (
                    _id("rev"),
                    user,
                    "plan",
                    plan_id,
                    json.dumps(
                        {
                            "plan": data,
                            "reason": reason,
                            "sim_t": market.sim_now() if market else None,
                        }
                    ),
                    now,
                ),
            )
            self.store.execute(
                "UPDATE journal_plans SET current=?, revisions=revisions+1, updated_at=? WHERE "
                "id=?",
                (json.dumps(data), now, plan_id),
            )
        return self.plan(user, plan_id)

    def plan(self, user: str, plan_id: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM journal_plans WHERE id=? AND user_id=?", (plan_id, user))
        if r is None:
            raise not_found("plan")
        linked = self.store.row(
            "SELECT id FROM journal_entries WHERE plan_id=? AND user_id=?", (plan_id, user)
        )
        return {
            "id": r["id"],
            "account_id": r["account_id"],
            "period_id": r["period_id"],
            "symbol": r["symbol"],
            "side": r["side"],
            "original": _j(r["original"]),
            "current": _j(r["current"]),
            "revisions": self.revisions(user, "plan", plan_id),
            "template_id": r["template_id"],
            "setup_id": r["setup_id"],
            "created_sim": r["created_sim"],
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            "entry_id": linked["id"] if linked else None,
        }

    def plans(
        self, user: str, account_id: str | None = None, limit: int = 50
    ) -> list[dict[str, Any]]:
        args: tuple[Any, ...] = (user,)
        where = "user_id=?"
        if account_id:
            self._account(user, account_id)
            where += " AND account_id=?"
            args = (user, account_id)
        rows = self.store.rows(
            f"SELECT id FROM journal_plans WHERE {where} ORDER BY created_at DESC LIMIT ?",
            (*args, min(limit, 200)),
        )
        return [self.plan(user, r["id"]) for r in rows]

    # ======================================================= open positions
    def open_position(self, user: str, position_id: str) -> dict[str, Any]:
        """Journal view of an OPEN position: its plan, your notes and the broker's events so far."""
        pos = self._position(user, position_id)
        inst = self._inst(pos.market_id, pos.symbol)
        rec = self._records(pos)
        prot = facts.protection_history(rec, inst)
        plan_id = self._plan_for(user, pos)
        entry = self.store.row(
            "SELECT id FROM journal_entries WHERE position_id=? AND user_id=?", (pos.id, user)
        )
        return {
            "position_id": pos.id,
            "symbol": pos.symbol,
            "status": pos.status,
            "direction": "long" if pos.long else "short",
            "opened_sim": pos.opened_sim,
            "plan": self.plan(user, plan_id) if plan_id else None,
            "protection": prot,
            "notes": self._notes_for_position(user, pos.id),
            "entry_id": entry["id"] if entry else None,
        }

    # ================================================================== notes
    def add_note(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        kind = tx.choice(
            body.get("kind") or "quick",
            "kind",
            ("position", "session", "quick", "replay", "emotion"),
        )
        text_ = tx.text(body.get("body"), "note", tx.LONG, kind != "emotion")
        emotion = tx.choice(body.get("emotion"), "emotion", catalog.EMOTIONS)
        if kind == "emotion" and not emotion:
            raise invalid("Pick an emotion")
        intensity = tx.rating(body.get("intensity"), "intensity")
        account_id = body.get("account_id")
        position_id = body.get("position_id")
        symbol = price = None
        sim_t: int | None = None
        if position_id:
            pos = self._position(user, str(position_id))
            account_id, symbol = pos.account_id, pos.symbol
            q = self.broker.quotes.get(pos.market_id, pos.symbol)
            if pos.status == "open" and q is not None:
                inst = self._inst(pos.market_id, pos.symbol)
                price = inst.fmt(q.bid if pos.long else q.ask)
        if account_id:
            acc = self._account(user, str(account_id))
            market = self.broker.markets.get(acc.market_id)
            sim_t = market.sim_now() if market else None
        if body.get("sim_t") is not None and kind == "replay":
            sim_t = int(body["sim_t"])
        session = self.store.row(
            "SELECT id FROM journal_sessions WHERE user_id=? AND status='active' "
            "ORDER BY started_at DESC LIMIT 1",
            (user,),
        )
        now = self.wall()
        nid = _id("not")
        self.store.execute(
            "INSERT INTO journal_notes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                nid,
                user,
                account_id,
                position_id,
                session["id"] if session else None,
                kind,
                text_,
                emotion,
                intensity,
                symbol or (tx.line(body.get("symbol"), "symbol", 12) or None),
                price,
                sim_t,
                now,
                now,
            ),
        )
        return self._note(user, nid)

    def _note(self, user: str, nid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM journal_notes WHERE id=? AND user_id=?", (nid, user))
        if r is None:
            raise not_found("note")
        return _row(r, "user_id")

    def update_note(self, user: str, nid: str, body: dict[str, Any]) -> dict[str, Any]:
        r = self._note(user, nid)
        text_ = tx.text(body.get("body"), "note", tx.LONG, r["kind"] != "emotion")
        self.store.execute(
            "UPDATE journal_notes SET body=?, updated_at=? WHERE id=?", (text_, self.wall(), nid)
        )
        return self._note(user, nid)

    def delete_note(self, user: str, nid: str) -> None:
        self._note(user, nid)
        self.store.execute("DELETE FROM journal_notes WHERE id=? AND user_id=?", (nid, user))

    def _notes_for_position(self, user: str, position_id: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM journal_notes WHERE user_id=? AND position_id=? ORDER BY created_at",
            (user, position_id),
        )
        return [_row(r, "user_id") for r in rows]

    def notes(self, user: str, q: dict[str, Any]) -> list[dict[str, Any]]:
        where, args = "user_id=?", [user]
        for k in ("session_id", "position_id", "kind"):
            if q.get(k):
                where += f" AND {k}=?"
                args.append(q[k])
        rows = self.store.rows(
            f"SELECT * FROM journal_notes WHERE {where} ORDER BY created_at DESC LIMIT ?",
            (*args, min(int(q.get("limit") or 50), 500)),
        )
        tz = self._tz(user)
        out = [_row(r, "user_id") for r in rows]
        if q.get("day"):
            out = [n for n in out if self.day_of(n["created_at"], tz) == q["day"]]
        return out

    # =============================================================== sessions
    def start_session(self, user: str, account_id: str, data: dict[str, Any]) -> dict[str, Any]:
        acc = self._account(user, account_id)
        if self.store.row(
            "SELECT id FROM journal_sessions WHERE user_id=? AND status='active'", (user,)
        ):
            raise JournalError(409, "session_active", "Finish your current practice session first")
        clean = tx.shape(data, SESSION_FIELDS, "Session")
        market = self.broker.markets.get(acc.market_id)
        sid = _id("ses")
        self.store.execute(
            "INSERT INTO journal_sessions VALUES (?,?,?,?,?,NULL,?,NULL,?,'active')",
            (
                sid,
                user,
                acc.id,
                acc.period_id,
                self.wall(),
                market.sim_now() if market else None,
                json.dumps(clean),
            ),
        )
        return self.session(user, sid)

    def update_session(self, user: str, sid: str, data: dict[str, Any]) -> dict[str, Any]:
        r = self._session_row(user, sid)
        merged = {**(_j(r["data"]) or {}), **tx.shape(data, SESSION_FIELDS, "Session")}
        self.store.execute(
            "UPDATE journal_sessions SET data=? WHERE id=?", (json.dumps(merged), sid)
        )
        return self.session(user, sid)

    def finish_session(self, user: str, sid: str, data: dict[str, Any]) -> dict[str, Any]:
        """Ends the JOURNAL session only: no order is cancelled and no position is closed."""
        r = self._session_row(user, sid)
        if r["status"] != "active":
            raise JournalError(409, "session_finished", "This session is already finished")
        merged = {**(_j(r["data"]) or {}), **tx.shape(data, SESSION_FIELDS, "Session")}
        acc = self._account(user, r["account_id"])
        market = self.broker.markets.get(acc.market_id)
        self.store.execute(
            "UPDATE journal_sessions SET data=?, status='completed', ended_at=?, ended_sim=? "
            "WHERE id=?",
            (json.dumps(merged), self.wall(), market.sim_now() if market else None, sid),
        )
        return self.session(user, sid)

    def _session_row(self, user: str, sid: str) -> sqlite3.Row:
        r = self.store.row("SELECT * FROM journal_sessions WHERE id=? AND user_id=?", (sid, user))
        if r is None:
            raise not_found("session")
        return r

    def session(self, user: str, sid: str) -> dict[str, Any]:
        """Association rule: a trade belongs to the session in which it CLOSED (same account,
        close time between the session's start and end). A trade opened before the session
        started is listed there too, marked ``carried_over``."""
        r = self._session_row(user, sid)
        end = r["ended_at"] or self.wall()
        rows = self.store.rows(
            "SELECT * FROM journal_entries WHERE user_id=? AND account_id=? AND closed_at>=? "
            "AND closed_at<=? ORDER BY closed_at",
            (user, r["account_id"], r["started_at"], end),
        )
        self.sync(user, [r["account_id"]])
        trades = self._summaries(rows)
        for t in trades:
            t.pop("_search", None)
            # practice time of the opening fill vs the session start
            pos = self.store.position(t["facts"]["position_id"])
            ex = self.store.position_executions(pos.id, [pos.open_order_id or ""]) if pos else []
            t["carried_over"] = bool(ex) and ex[0].created_at < r["started_at"]
        open_now = (
            [p.id for p in self.store.open_positions(r["account_id"])]
            if r["status"] == "active"
            else []
        )
        net = sum((Decimal(t["facts"]["net_pnl"]) for t in trades), Decimal(0))
        return {
            "id": r["id"],
            "account_id": r["account_id"],
            "period_id": r["period_id"],
            "status": r["status"],
            "started_at": r["started_at"],
            "ended_at": r["ended_at"],
            "started_sim": r["started_sim"],
            "ended_sim": r["ended_sim"],
            "data": _j(r["data"]) or {},
            "trades": trades,
            "open_positions": open_now,
            "notes": self.notes(user, {"session_id": sid, "limit": 500}),
            "summary": {
                "trades": len(trades),
                "reviewed": sum(1 for t in trades if t["status"] == "reviewed"),
                "net_pnl": f"{net:.2f}",
                "rule": "Trades are counted in the session where they closed.",
            },
        }

    def sessions(self, user: str, limit: int = 30) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT id FROM journal_sessions WHERE user_id=? ORDER BY started_at DESC LIMIT ?",
            (user, min(limit, 200)),
        )
        return [self.session(user, r["id"]) for r in rows]

    def active_session(self, user: str) -> dict[str, Any] | None:
        r = self.store.row(
            "SELECT id FROM journal_sessions WHERE user_id=? AND status='active'", (user,)
        )
        return self.session(user, r["id"]) if r else None

    # ==================================================================== days
    def _valid_day(self, day: str) -> str:
        try:
            return date.fromisoformat(day).isoformat()
        except ValueError:
            raise invalid("day must be YYYY-MM-DD") from None

    def day(self, user: str, day: str, account_id: str | None = None) -> dict[str, Any]:
        day = self._valid_day(day)
        r = self.store.row("SELECT * FROM journal_days WHERE user_id=? AND day=?", (user, day))
        tz = self._tz(user)
        start, end = self._day_bounds(day, tz)
        self.sync(user, self._ids(user, account_id))
        where, args = self._where(user, account_id)
        where, args = f"{where} AND closed_at>=? AND closed_at<?", (*args, start, end)
        rows = self.store.rows(
            f"SELECT * FROM journal_entries WHERE {where} ORDER BY closed_at", args
        )
        trades = self._summaries(rows)
        for t in trades:
            t.pop("_search", None)
        sess = self.store.rows(
            "SELECT id FROM journal_sessions WHERE user_id=? AND started_at>=? AND started_at<?",
            (user, start, end),
        )
        return {
            "day": day,
            "data": _j(r["data"]) if r else {},
            "updated_at": r["updated_at"] if r else None,
            "trades": trades,
            "sessions": [self.session(user, s["id"]) for s in sess],
            "notes": [
                n for n in self.notes(user, {"limit": 500}) if start <= n["created_at"] < end
            ],
            "attachments": self.attachments(user, day=day),
            "timezone": str(tz),
        }

    def save_day(self, user: str, day: str, data: dict[str, Any]) -> dict[str, Any]:
        day = self._valid_day(day)
        if not isinstance(data, dict) or set(data) - set(DAY_SECTIONS):
            raise invalid("A day has before, during and after sections")
        clean: dict[str, Any] = {}
        for sec, keys in DAY_SECTIONS.items():
            fields: dict[str, Callable[[Any, str], Any]] = {}
            for k in keys:
                fields[k] = SESSION_FIELDS.get(k, tx.text)
            got = tx.shape(data.get(sec), fields, f"Day {sec}")
            if got:
                clean[sec] = got
        self.store.execute(
            "INSERT INTO journal_days VALUES (?,?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET "
            "data=excluded.data, updated_at=excluded.updated_at",
            (user, day, json.dumps(clean), self.wall()),
        )
        return self.day(user, day)

    @staticmethod
    def _day_bounds(day: str, tz: ZoneInfo) -> tuple[int, int]:
        d = date.fromisoformat(day)
        start = datetime(d.year, d.month, d.day, tzinfo=tz)
        nxt = d + timedelta(days=1)
        end = datetime(nxt.year, nxt.month, nxt.day, tzinfo=tz)
        return int(start.timestamp() * 1000), int(end.timestamp() * 1000)

    # ================================================================ calendar
    def calendar(
        self, user: str, month: str, account_id: str | None, period_id: str | None
    ) -> dict[str, Any]:
        """Practice days of a month (your time zone). A day's trades are the ones that CLOSED
        that day; the simulated market time of each trade is shown separately."""
        try:
            first = date.fromisoformat(month + "-01")
        except ValueError:
            raise invalid("month must be YYYY-MM") from None
        tz = self._tz(user)
        self.sync(user, self._ids(user, account_id))
        items = self._summaries(self._rows(user, account_id, period_id))
        nxt = date(first.year + (first.month == 12), first.month % 12 + 1, 1)
        days: dict[str, dict[str, Any]] = {}
        for e in items:
            d = self.day_of(e["closed_at"], tz)
            if not first.isoformat() <= d < nxt.isoformat():
                continue
            x = days.setdefault(
                d, {"trades": 0, "reviewed": 0, "net": Decimal(0), "wins": 0, "losses": 0}
            )
            x["trades"] += 1
            x["reviewed"] += e["status"] == "reviewed"
            x["net"] += Decimal(e["facts"]["net_pnl"])
            x["wins"] += e["facts"]["outcome"] == "profit"
            x["losses"] += e["facts"]["outcome"] == "loss"
        journal_days = {
            r["day"]: bool(_j(r["data"]))
            for r in self.store.rows(
                "SELECT day, data FROM journal_days WHERE user_id=? AND day>=? AND day<?",
                (user, first.isoformat(), nxt.isoformat()),
            )
        }
        reflections = set()
        for s in self.store.rows(
            "SELECT started_at, data FROM journal_sessions WHERE user_id=? AND status='completed'",
            (user,),
        ):
            sdata = _j(s["data"]) or {}
            if any(sdata.get(k) for k in ("went_well", "went_poorly", "learned", "improve_next")):
                reflections.add(self.day_of(s["started_at"], tz))
        out: list[dict[str, Any]] = []
        cur = first
        while cur < nxt:
            k = cur.isoformat()
            dx = days.get(k)
            net = dx["net"] if dx else None
            out.append(
                {
                    "day": k,
                    "trades": dx["trades"] if dx else 0,
                    "reviewed": dx["reviewed"] if dx else 0,
                    "net_pnl": None if net is None else f"{net:.2f}",
                    "result": None
                    if net is None
                    else "profit"
                    if net > 0
                    else "loss"
                    if net < 0
                    else "breakeven",
                    "journal": journal_days.get(k, False),
                    "reflection": k in reflections
                    or bool(journal_days.get(k) and self._has_after(user, k)),
                    "all_reviewed": dx is not None and dx["reviewed"] == dx["trades"],
                }
            )
            cur += timedelta(days=1)
        traded = [d for d in out if d["trades"]]
        total = sum((Decimal(d["net_pnl"]) for d in traded), Decimal(0))
        return {
            "month": month,
            "timezone": str(tz),
            "grouping": "Trades are grouped by the practice date (your time zone) on which they "
            "closed. Simulated market dates are shown on each trade.",
            "days": out,
            "summary": {
                "net_pnl": f"{total:.2f}",
                "trading_days": len(traded),
                "profit_days": sum(1 for d in traded if d["result"] == "profit"),
                "loss_days": sum(1 for d in traded if d["result"] == "loss"),
                "breakeven_days": sum(1 for d in traded if d["result"] == "breakeven"),
                "trades": sum(d["trades"] for d in out),
                "reviewed": sum(d["reviewed"] for d in out),
                "journal_days": sum(1 for d in out if d["journal"]),
            },
            "scope": self._scope(user, account_id, period_id),
        }

    def _has_after(self, user: str, day: str) -> bool:
        r = self.store.row("SELECT data FROM journal_days WHERE user_id=? AND day=?", (user, day))
        return bool(r and (_j(r["data"]) or {}).get("after"))

    # ======================================================== templates/setups
    def _template(self, user: str, tid: str, kind: str) -> sqlite3.Row:
        r = self.store.row(
            "SELECT * FROM journal_templates WHERE id=? AND user_id=? AND kind=?", (tid, user, kind)
        )
        if r is None:
            raise not_found("setup" if kind == "setup" else "template")
        return r

    def _template_json(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "kind": r["kind"],
            "name": r["name"],
            "archived": bool(r["archived"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            **_j(r["data"]),
        }

    def templates(self, user: str, kind: str, include_archived: bool = False) -> dict[str, Any]:
        rows = self.store.rows(
            "SELECT * FROM journal_templates WHERE user_id=? AND kind=? ORDER BY name COLLATE "
            "NOCASE",
            (user, kind),
        )
        mine = [self._template_json(r) for r in rows if include_archived or not r["archived"]]
        hidden = set(self.prefs(user).get("hidden_templates", []))
        starters = catalog.STARTER_SETUPS if kind == "setup" else catalog.STARTER_PLAN_TEMPLATES
        return {
            "mine": mine,
            "starters": [s | {"hidden": s["key"] in hidden} for s in starters],
            "note": "Starter templates are educational frameworks, not trading recommendations. "
            "Following one does not make a trade profitable.",
        }

    def save_template(
        self, user: str, kind: str, body: dict[str, Any], tid: str | None = None
    ) -> dict[str, Any]:
        name = tx.line(body.get("name"), "name", 60, True)
        data = tx.shape(
            {k: v for k, v in body.items() if k not in ("name", "archived")},
            SETUP_FIELDS,
            "Setup" if kind == "setup" else "Template",
        )
        now = self.wall()
        if tid is None:
            n = self._count("SELECT COUNT(*) FROM journal_templates WHERE user_id=?", (user,))
            if n >= 200:
                raise invalid("You have too many templates and setups (200)")
            tid = _id("set" if kind == "setup" else "tpl")
            self.store.execute(
                "INSERT INTO journal_templates VALUES (?,?,?,?,?,0,?,?)",
                (tid, user, kind, name, json.dumps(data), now, now),
            )
        else:
            r = self._template(user, tid, kind)
            arch = bool(body["archived"]) if "archived" in body else bool(r["archived"])
            with self.store.tx():
                self.store.execute(
                    "INSERT INTO journal_revisions VALUES (?,?,?,?,?,?)",
                    (
                        _id("rev"),
                        user,
                        kind,
                        tid,
                        json.dumps({"name": r["name"], **_j(r["data"])}),
                        now,
                    ),
                )
                self.store.execute(
                    "UPDATE journal_templates SET name=?, data=?, archived=?, updated_at=? WHERE "
                    "id=?",
                    (name, json.dumps(data), int(arch), now, tid),
                )
        return self._template_json(self._template(user, tid, kind))

    def archive_template(self, user: str, kind: str, tid: str, archived: bool) -> dict[str, Any]:
        self._template(user, tid, kind)
        self.store.execute(
            "UPDATE journal_templates SET archived=?, updated_at=? WHERE id=?",
            (int(archived), self.wall(), tid),
        )
        return self._template_json(self._template(user, tid, kind))

    def duplicate_template(self, user: str, kind: str, source: str) -> dict[str, Any]:
        """Copy one of your setups (by id) or a starter (by key) into a new editable setup."""
        starters = catalog.STARTER_SETUPS if kind == "setup" else catalog.STARTER_PLAN_TEMPLATES
        st = next((s for s in starters if s["key"] == source), None)
        if st is not None:
            body = {k: v for k, v in st.items()}
        else:
            body = self._template_json(self._template(user, source, kind))
            body["name"] = f"{body['name']} (copy)"[:60]
            for k in ("id", "kind", "archived", "created_at", "updated_at"):
                body.pop(k, None)
        return self.save_template(user, kind, body)

    def setup_detail(self, user: str, tid: str) -> dict[str, Any]:
        """A playbook setup with its journal trades and a simple outcome comparison."""
        r = self._template(user, tid, "setup")
        rows = self.store.rows(
            f"SELECT * FROM journal_entries WHERE user_id=? AND setup_id=? AND {scopes.PERSONAL} "
            "ORDER BY closed_at",
            (user, tid),
        )
        items = self._summaries(rows)
        for e in items:
            e.pop("_search", None)
        return self._template_json(r) | {
            "trades": items,
            "stats": _outcomes(items),
            "attachments": self.attachments(user, setup_id=tid),
            "revisions": self.revisions(user, "setup", tid),
        }

    def compare_setups(self, user: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM journal_entries WHERE user_id=? AND setup_id IS NOT NULL AND "
            + scopes.PERSONAL,
            (user,),
        )
        by: dict[str, list[dict[str, Any]]] = {}
        for e in self._summaries(rows):
            by.setdefault(e["setup_id"], []).append(e)
        names = {t["id"]: t["name"] for t in self.templates(user, "setup", True)["mine"]}
        return [{"setup_id": k, "name": names.get(k, "?"), **_outcomes(v)} for k, v in by.items()]

    # ============================================================== analysis
    def _reviewed_rows(
        self, user: str, account_id: str | None, period_id: str | None
    ) -> list[dict[str, Any]]:
        items = [
            e
            for e in self._summaries(self._rows(user, account_id, period_id))
            if e["status"] == "reviewed"
        ]
        items.sort(key=lambda e: e["reviewed_at"] or e["closed_at"])
        return [
            {
                "id": e["id"],
                "tag_ids": e["tag_ids"],
                "net_pnl": e["facts"]["net_pnl"],
                "r_multiple": e["facts"]["r_multiple"],
                "symbol": e["facts"]["symbol"],
                "setup": e["setup_id"],
                "closed_at": e["closed_at"],
                "strategy": e["strategy"],
            }
            for e in items
        ]

    def analysis(self, user: str, account_id: str | None, period_id: str | None) -> dict[str, Any]:
        if account_id:
            self.sync(user, self._ids(user, account_id))
        reviewed = self._reviewed_rows(user, account_id, period_id)
        tags = self.tags(user)
        a = assess.tag_analysis(reviewed, tags)
        names = {t["id"]: t["name"] for t in self.templates(user, "setup", True)["mine"]}
        for r in a["mistakes"] + a["positives"]:
            r["setups"] = {names.get(k, k): v for k, v in r["setups"].items()}
        prefs = self.prefs(user)
        sug = assess.suggest_objective(reviewed, tags)
        if sug and sug["tag_id"] in prefs.get("dismissed_suggestions", []):
            sug = None
        return a | {"suggestion": sug, "scope": self._scope(user, account_id, period_id)}

    def overview(self, user: str, account_id: str | None, period_id: str | None) -> dict[str, Any]:
        if account_id:
            self.sync(user, self._ids(user, account_id))
        else:
            self.sync(user)
        items = self._summaries(self._rows(user, account_id, period_id))
        reviewed = [e for e in items if e["status"] == "reviewed"]
        out = _outcomes(items)
        # planned risk adherence: entries whose opening order recorded risk vs your limit
        prefs = self.prefs(user)
        adher = {"met": 0, "of": 0}
        for e in items:
            acc = self.broker.accounts.get(e["facts"]["account_id"])
            limit = (acc.account.risk.max_risk_pct if acc else None) or (
                Decimal(prefs["max_risk_pct"]) if prefs.get("max_risk_pct") else None
            )
            pos = self.store.position(e["facts"]["position_id"])
            r = (
                self.store.row("SELECT plan FROM orders WHERE id=?", (pos.open_order_id or "",))
                if pos
                else None
            )
            pct = (_j(r["plan"]) or {}).get("risk_pct_of_equity") if r else None
            if limit is not None and pct is not None:
                adher["of"] += 1
                adher["met"] += Decimal(pct) <= limit
        tags = {t["id"]: t for t in self.tags(user)}
        counts: dict[str, int] = {}
        for e in reviewed:
            for t in e["tag_ids"]:
                counts[t] = counts.get(t, 0) + 1

        def top(kind: str) -> dict[str, Any] | None:
            best = max(
                (c for c in counts.items() if tags.get(c[0], {}).get("kind") == kind),
                key=lambda c: c[1],
                default=None,
            )
            if best is None:
                return None
            return {
                "tag_id": best[0],
                "label": tags[best[0]]["label"],
                "count": best[1],
                "of": len(reviewed),
                "text": f"{tags[best[0]]['label']}: {best[1]} of {len(reviewed)} reviewed trades",
            }

        obj_id = prefs.get("objective_id")
        objective = None
        if obj_id:
            try:
                objective = self.objective(user, obj_id)
            except JournalError:
                objective = None
        return {
            "scope": self._scope(user, account_id, period_id),
            "completed": len(items),
            "reviewed": len(reviewed),
            "review_rate": None if not items else round(len(reviewed) / len(items) * 100, 1),
            **out,
            "risk_adherence": adher
            | {
                "text": "Unavailable: set a per-trade risk limit in your practice rules or "
                "journal settings"
                if not adher["of"]
                else f"{adher['met']} of {adher['of']} trades with a measurable risk stayed "
                "within your limit"
            },
            "top_mistake": top("mistake"),
            "top_positive": top("positive"),
            "objective": objective,
            "activity": self.activity(user),
            "unreviewed": len(items) - len(reviewed),
        }

    def activity(self, user: str, limit: int = 20) -> list[dict[str, Any]]:
        acts: list[dict[str, Any]] = []
        for r in self.store.rows(
            f"SELECT id, symbol, closed_at FROM journal_entries WHERE user_id=? AND "
            f"{scopes.PERSONAL} ORDER BY closed_at DESC LIMIT ?",
            (user, limit),
        ):
            acts.append(
                {
                    "at": r["closed_at"],
                    "kind": "trade",
                    "ref": r["id"],
                    "text": f"{r['symbol']} trade closed",
                }
            )
        for r in self.store.rows(
            "SELECT ref_id, created_at, data FROM journal_revisions WHERE user_id=? AND "
            "kind='review' "
            "ORDER BY created_at DESC LIMIT ?",
            (user, limit),
        ):
            if (_j(r["data"]) or {}).get("status") == "reviewed":
                acts.append(
                    {
                        "at": r["created_at"],
                        "kind": "review",
                        "ref": r["ref_id"],
                        "text": "Review completed",
                    }
                )
        for r in self.store.rows(
            "SELECT id, body, created_at, kind FROM journal_notes WHERE user_id=? ORDER BY "
            "created_at DESC LIMIT ?",
            (user, limit),
        ):
            acts.append(
                {
                    "at": r["created_at"],
                    "kind": "note",
                    "ref": r["id"],
                    "text": "Note: " + (r["body"][:80] or r["kind"]),
                }
            )
        for r in self.store.rows(
            "SELECT id, name, created_at FROM journal_templates WHERE user_id=? AND kind='setup' "
            "ORDER BY created_at DESC LIMIT ?",
            (user, limit),
        ):
            acts.append(
                {
                    "at": r["created_at"],
                    "kind": "setup",
                    "ref": r["id"],
                    "text": f"New setup: {r['name']}",
                }
            )
        for r in self.store.rows(
            "SELECT id, ended_at FROM journal_sessions WHERE user_id=? AND status='completed' "
            "ORDER BY ended_at DESC LIMIT ?",
            (user, limit),
        ):
            acts.append(
                {
                    "at": r["ended_at"],
                    "kind": "session",
                    "ref": r["id"],
                    "text": "Practice session finished",
                }
            )
        acts.sort(key=lambda a: a["at"], reverse=True)
        return acts[:limit]

    # ============================================================ objectives
    def objective(self, user: str, oid: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM journal_objectives WHERE id=? AND user_id=?", (oid, user))
        if r is None:
            raise not_found("objective")
        data = _j(r["data"]) or {}
        out = _row(r, "user_id", "data") | data
        out["current"] = self.prefs(user).get("objective_id") == oid
        out["progress_by_week"] = (
            self._objective_progress(user, r["tag_id"]) if r["tag_id"] else None
        )
        return out

    def _objective_progress(self, user: str, tag_id: str) -> list[dict[str, Any]]:
        """Share of reviewed trades with the objective's tag, per practice week (last 6)."""
        tz = self._tz(user)
        weeks: dict[str, list[int]] = {}
        for e in self._reviewed_rows(user, None, None):
            w = self.week_of(self.day_of(e["closed_at"], tz))
            x = weeks.setdefault(w, [0, 0])
            x[1] += 1
            x[0] += tag_id in e["tag_ids"]
        return [{"week": w, "count": c, "of": n} for w, (c, n) in sorted(weeks.items())[-6:]]

    def objectives(self, user: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT id FROM journal_objectives WHERE user_id=? ORDER BY created_at DESC", (user,)
        )
        return [self.objective(user, r["id"]) for r in rows]

    def create_objective(self, user: str, body: dict[str, Any]) -> dict[str, Any]:
        desc = tx.line(body.get("description"), "description", 200, True)
        tag_id = body.get("tag_id")
        if tag_id and not any(t["id"] == tag_id for t in self.tags(user)):
            raise not_found("tag")
        criterion = tx.text(body.get("criterion"), "criterion", 500)
        source = tx.choice(body.get("source") or "manual", "source", ("manual", "suggested"))
        now = self.wall()
        oid = _id("obj")
        data = {
            "criterion": criterion,
            "reflections": [],
            "evidence": tx.text(body.get("evidence"), "evidence", 500),
        }
        self.store.execute(
            "INSERT INTO journal_objectives VALUES (?,?,?,?,?,?,'active',?,?)",
            (oid, user, desc, tag_id, json.dumps(data), source, now, now),
        )
        if body.get("make_current", True):
            self.update_prefs(user, {"objective_id": oid})
        return self.objective(user, oid)

    def update_objective(self, user: str, oid: str, body: dict[str, Any]) -> dict[str, Any]:
        cur = self.objective(user, oid)
        r = self.store.row("SELECT data FROM journal_objectives WHERE id=?", (oid,))
        data = _j(r["data"]) if r else {}
        desc = (
            tx.line(body["description"], "description", 200, True)
            if "description" in body
            else cur["description"]
        )
        status = tx.choice(
            body.get("status") or cur["status"], "status", ("active", "completed", "dismissed")
        )
        if body.get("reflection"):
            data.setdefault("reflections", []).append(
                {"at": self.wall(), "text": tx.text(body["reflection"], "reflection", 2000, True)}
            )
        if "criterion" in body:
            data["criterion"] = tx.text(body["criterion"], "criterion", 500)
        self.store.execute(
            "UPDATE journal_objectives SET description=?, status=?, data=?, updated_at=? WHERE "
            "id=?",
            (desc, status, json.dumps(data), self.wall(), oid),
        )
        if body.get("make_current"):
            self.update_prefs(user, {"objective_id": oid})
        elif status != "active" and self.prefs(user).get("objective_id") == oid:
            self.update_prefs(user, {"objective_id": None})
        return self.objective(user, oid)

    # ================================================================= weekly
    def week(self, user: str, week: str) -> dict[str, Any]:
        try:
            y, w = week.split("-W")
            monday = date.fromisocalendar(int(y), int(w), 1)
        except ValueError:
            raise invalid("week must look like 2026-W51") from None
        tz = self._tz(user)
        start = self._day_bounds(monday.isoformat(), tz)[0]
        end = self._day_bounds((monday + timedelta(days=7)).isoformat(), tz)[0]
        prev_start = self._day_bounds((monday - timedelta(days=7)).isoformat(), tz)[0]
        self.sync(user)
        items = self._summaries(
            self.store.rows(
                "SELECT * FROM journal_entries WHERE user_id=? AND closed_at>=? AND closed_at<? "
                f"AND {scopes.PERSONAL}",
                (user, prev_start, end),
            )
        )
        this = [e for e in items if e["closed_at"] >= start]
        last = [e for e in items if e["closed_at"] < start]
        tags = {t["id"]: t for t in self.tags(user)}

        def tagcount(es: list[dict[str, Any]], kind: str) -> list[dict[str, Any]]:
            rv = [e for e in es if e["status"] == "reviewed"]
            c: dict[str, int] = {}
            for e in rv:
                for t in e["tag_ids"]:
                    if tags.get(t, {}).get("kind") == kind:
                        c[t] = c.get(t, 0) + 1
            return [
                {"tag_id": k, "label": tags[k]["label"], "count": v, "of": len(rv)}
                for k, v in sorted(c.items(), key=lambda x: -x[1])[:5]
            ]

        sessions = self.store.rows(
            "SELECT id FROM journal_sessions WHERE user_id=? AND status='completed' AND "
            "ended_at>=? AND ended_at<?",
            (user, start, end),
        )
        prefs = self.prefs(user)
        obj = None
        if prefs.get("objective_id"):
            try:
                obj = self.objective(user, prefs["objective_id"])
            except JournalError:
                obj = None
        observations = []
        rv_this = [e for e in this if e["status"] == "reviewed"]
        rv_last = [e for e in last if e["status"] == "reviewed"]
        if obj and obj.get("tag_id"):
            c1 = sum(1 for e in rv_this if obj["tag_id"] in e["tag_ids"])
            c0 = sum(1 for e in rv_last if obj["tag_id"] in e["tag_ids"])
            observations.append(
                f"Your objective's tag was recorded in {c1} of {len(rv_this)} reviewed trades this "
                f"week, and {c0} of {len(rv_last)} the week before."
            )
        if len(rv_this) < assess.MIN_SAMPLE:
            observations.append(
                f"{len(rv_this)} reviewed trades this week: too few to read much into the numbers."
            )
        r = self.store.row(
            "SELECT data FROM journal_weeks WHERE user_id=? AND week=?", (user, week)
        )
        return {
            "week": week,
            "start_day": monday.isoformat(),
            "timezone": str(tz),
            "sessions_completed": len(sessions),
            "trades": len(this),
            "reviewed": len(rv_this),
            "mistakes": tagcount(this, "mistake"),
            "positives": tagcount(this, "positive"),
            "previous_week": {
                "trades": len(last),
                "reviewed": len(rv_last),
                "mistakes": tagcount(last, "mistake"),
            },
            "objective": obj,
            "observations": observations,
            "answers": _j(r["data"]) if r else {},
            "rule": "Weeks are ISO weeks (Monday to Sunday) of your practice dates, not "
            "simulated market dates.",
        }

    def save_week(self, user: str, week: str, data: dict[str, Any]) -> dict[str, Any]:
        self.week(user, week)  # validates
        clean = tx.shape(data, WEEK_FIELDS, "Weekly review")
        self.store.execute(
            "INSERT INTO journal_weeks VALUES (?,?,?,?) ON CONFLICT(user_id, week) DO UPDATE SET "
            "data=excluded.data, updated_at=excluded.updated_at",
            (user, week, json.dumps(clean), self.wall()),
        )
        return self.week(user, week)

    # ============================================================ attachments
    def upload(self, user: str, data: bytes, mime: str, params: dict[str, Any]) -> dict[str, Any]:
        mime = mime.split(";")[0].strip().lower()
        magic = MIMES.get(mime)
        if magic is None:
            raise JournalError(415, "unsupported_type", "Only PNG, JPEG or WebP images")
        if not data.startswith(magic) or (mime == "image/webp" and data[8:12] != b"WEBP"):
            raise JournalError(
                415, "unsupported_type", "The file content isn't the image type it claims"
            )
        if len(data) > MAX_ATTACHMENT:
            raise JournalError(
                413, "too_large", f"Images can be at most {MAX_ATTACHMENT // 1024 // 1024} MB"
            )
        n = self.store.row(
            "SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM journal_attachments WHERE "
            "user_id=?",
            (user,),
        )
        if n is not None and (
            n["n"] >= MAX_USER_ATTACHMENTS or n["b"] + len(data) > MAX_USER_BYTES
        ):
            raise JournalError(
                413, "quota", "Your journal image storage is full; delete some images"
            )
        position_id = params.get("position_id") or None
        entry_id = params.get("entry_id") or None
        setup_id = params.get("setup_id") or None
        day = params.get("day") or None
        if entry_id:
            e = self._entry_row(user, entry_id)
            position_id = position_id or e["position_id"]
        if position_id:
            self._position(user, position_id)
        if setup_id:
            self._template(user, setup_id, "setup")
        if day:
            day = self._valid_day(day)
        if not (position_id or setup_id or day):
            raise invalid("Attach the image to a trade, a day or a setup")
        phase = tx.choice(
            params.get("phase") or "manual",
            "phase",
            ("before", "during", "after", "manual", "example"),
        )
        source = tx.choice(
            params.get("source") or "upload", "source", ("screenshot", "auto", "upload")
        )
        meta_raw = params.get("meta") or "{}"
        try:
            meta = json.loads(meta_raw) if isinstance(meta_raw, str) else meta_raw
        except json.JSONDecodeError:
            raise invalid("meta must be JSON") from None
        if not isinstance(meta, dict) or len(json.dumps(meta)) > 4000:
            raise invalid("meta must be a small object")
        meta["description"] = tx.line(meta.get("description"), "description", 300)
        aid = _id("att")
        self.store.execute(
            "INSERT INTO journal_attachments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)",
            (
                aid,
                user,
                position_id,
                entry_id,
                day,
                setup_id,
                phase,
                source,
                mime,
                len(data),
                hashlib.sha256(data).hexdigest(),
                data,
                json.dumps(meta),
                self.wall(),
            ),
        )
        return self._attachment(user, aid)

    def set_thumb(self, user: str, aid: str, data: bytes, mime: str) -> dict[str, Any]:
        self._attachment(user, aid)
        if mime.split(";")[0].strip().lower() != "image/jpeg" or not data.startswith(
            MIMES["image/jpeg"]
        ):
            raise JournalError(415, "unsupported_type", "Thumbnails must be JPEG")
        if len(data) > MAX_THUMB:
            raise JournalError(413, "too_large", "Thumbnail too large")
        self.store.execute("UPDATE journal_attachments SET thumb=? WHERE id=?", (data, aid))
        return self._attachment(user, aid)

    def _attachment(self, user: str, aid: str) -> dict[str, Any]:
        r = self.store.row(
            "SELECT id, position_id, entry_id, day, setup_id, phase, source, mime, size, sha256, "
            "meta, created_at, thumb IS NOT NULL AS has_thumb FROM journal_attachments "
            "WHERE id=? AND user_id=?",
            (aid, user),
        )
        if r is None:
            raise not_found("attachment")
        return _row(r, "meta") | {
            "meta": _j(r["meta"]),
            "has_thumb": bool(r["has_thumb"]),
        }

    def attachment_bytes(self, user: str, aid: str, thumb: bool = False) -> tuple[bytes, str]:
        r = self.store.row(
            "SELECT data, thumb, mime FROM journal_attachments WHERE id=? AND user_id=?",
            (aid, user),
        )
        if r is None:
            raise not_found("attachment")
        if thumb and r["thumb"] is not None:
            return bytes(r["thumb"]), "image/jpeg"
        return bytes(r["data"]), str(r["mime"])

    def attachments(
        self,
        user: str,
        position_id: str | None = None,
        day: str | None = None,
        setup_id: str | None = None,
    ) -> list[dict[str, Any]]:
        col, val = (
            ("position_id", position_id)
            if position_id
            else ("day", day)
            if day
            else ("setup_id", setup_id)
        )
        rows = self.store.rows(
            f"SELECT id FROM journal_attachments WHERE user_id=? AND {col}=? ORDER BY created_at",
            (user, val),
        )
        return [self._attachment(user, r["id"]) for r in rows]

    def delete_attachment(self, user: str, aid: str) -> None:
        self._attachment(user, aid)
        self.store.execute("DELETE FROM journal_attachments WHERE id=? AND user_id=?", (aid, user))

    # ================================================================= export
    def export(
        self, user: str, fmt: str, account_id: str | None, period_id: str | None
    ) -> tuple[str, str]:
        """Your journal as JSON (everything), CSV (one row per trade) or Markdown (reviews and
        days). Brokerage facts and your own words are in separate fields. Images are listed by
        id only: they are downloaded through the signed-in API, never a public link."""
        self.sync(user, self._ids(user, account_id))
        rows = self._rows(user, account_id, period_id)
        items = self._summaries(rows)
        reviews = {r["id"]: _j(r["review"]) or {} for r in rows}
        tags = {t["id"]: t for t in self.tags(user)}
        tz = self._tz(user)
        scope = self._scope(user, account_id, period_id)
        if fmt == "csv":
            buf = io.StringIO()
            w = csv.writer(buf)
            fcols = [
                "account_id",
                "period_id",
                "symbol",
                "direction",
                "quantity",
                "entry_price",
                "exit_price",
                "gross_pnl",
                "commission",
                "financing",
                "net_pnl",
                "planned_risk",
                "r_multiple",
                "exit_reason",
                "opened_sim",
                "closed_sim",
                "holding_ms",
            ]
            rcols = [
                "plan_adherence",
                "emotion_before",
                "emotion_after",
                "strategy",
                "lesson",
                "improvement_action",
            ]
            w.writerow(
                ["entry_id", "practice_day", "review_status"]
                + [f"broker_{c}" for c in fcols]
                + [f"journal_{c}" for c in rcols]
                + ["journal_mistakes", "journal_positives"]
            )
            for e in items:
                rv = reviews[e["id"]]
                w.writerow(
                    [e["id"], self.day_of(e["closed_at"], tz), e["status"]]
                    + [e["facts"][c] for c in fcols]
                    + [_csv_safe(rv.get(c, "")) for c in rcols]
                    + [
                        "; ".join(
                            tags[t]["label"]
                            for t in e["tag_ids"]
                            if tags.get(t, {}).get("kind") == "mistake"
                        ),
                        "; ".join(
                            tags[t]["label"]
                            for t in e["tag_ids"]
                            if tags.get(t, {}).get("kind") == "positive"
                        ),
                    ]
                )
            return buf.getvalue(), "text/csv"
        if fmt == "md":
            out = [f"# SOBA trading journal (simulated)\n\nScope: {scope['label']}\n"]
            for e in items:
                f, rv = e["facts"], reviews[e["id"]]
                out.append(
                    f"## {f['symbol']} {f['direction']} {f['quantity']} "
                    f"({self.day_of(e['closed_at'], tz)})\n"
                )
                out.append(
                    f"*Broker record:* entry {f['entry_price']}, exit {f['exit_price']}, "
                    f"net {f['net_pnl']}, R {f['r_multiple'] or 'unavailable'}, "
                    f"exit {f['exit_reason']}.  \n*Review:* {e['status'].replace('_', ' ')}\n"
                )
                for k, v in rv.items():
                    if isinstance(v, str) and v:
                        out.append(f"- **{k.replace('_', ' ')}**: {v}")
                labels = [tags[t]["label"] for t in e["tag_ids"] if t in tags]
                if labels:
                    out.append(f"- **tags**: {', '.join(labels)}")
                out.append("")
            for d in self.store.rows(
                "SELECT * FROM journal_days WHERE user_id=? ORDER BY day", (user,)
            ):
                out.append(f"## Day {d['day']}\n")
                for sec, vals in (_j(d["data"]) or {}).items():
                    for k, v in vals.items():
                        out.append(f"- **{sec} / {k.replace('_', ' ')}**: {v}")
                out.append("")
            return "\n".join(out), "text/markdown"
        if fmt != "json":
            raise invalid("format must be json, csv or md")
        doc = {
            "format": "soba-journal/1",
            "exported_at": datetime.fromtimestamp(self.wall() / 1000, UTC).isoformat(),
            "scope": scope,
            "simulated": True,
            "note": "broker_record fields come from SOBA's brokerage records and can't be edited; "
            "journal fields are your own words.",
            "entries": [
                {
                    "id": e["id"],
                    "practice_day": self.day_of(e["closed_at"], tz),
                    "status": e["status"],
                    "broker_record": e["facts"],
                    "journal": {
                        "review": reviews[e["id"]],
                        "tags": [tags[t]["label"] for t in e["tag_ids"] if t in tags],
                        "setup_id": e["setup_id"],
                        "plan_id": e["plan_id"],
                        "revisions": self.revisions(user, "review", e["id"]),
                    },
                }
                for e in items
            ],
            "plans": self.plans(user, account_id, 200),
            "notes": self.notes(user, {"limit": 500}),
            "sessions": self.sessions(user, 200),
            "days": [
                {"day": d["day"], **(_j(d["data"]) or {})}
                for d in self.store.rows("SELECT * FROM journal_days WHERE user_id=?", (user,))
            ],
            "setups": self.templates(user, "setup", True)["mine"],
            "plan_templates": self.templates(user, "plan", True)["mine"],
            "objectives": self.objectives(user),
            "tags": list(tags.values()),
            "attachments": [
                self._attachment(user, r["id"])
                for r in self.store.rows(
                    "SELECT id FROM journal_attachments WHERE user_id=?", (user,)
                )
            ],
        }
        return json.dumps(doc, indent=1, default=str), "application/json"

    # ================================================================= legacy
    def import_legacy(self, user: str, items: list[dict[str, Any]]) -> dict[str, Any]:
        """Bring in notes saved by the earlier browser-only journal (trade id -> note, rating).
        An entry that already has a review is left alone."""
        self.sync(user)
        done = 0
        rating = {"followed": "followed", "partly": "partly", "broke": "broke"}
        for it in items[:2000]:
            tid = it.get("trade_id")
            if not isinstance(tid, str):
                continue
            t = self.store.row("SELECT position_id, account_id FROM trades WHERE id=?", (tid,))
            if t is None:
                continue
            e = self.store.row(
                "SELECT * FROM journal_entries WHERE position_id=? AND user_id=?",
                (t["position_id"], user),
            )
            if e is None or e["status"] != "not_reviewed":
                continue
            review = {"notes": tx.text(it.get("note"), "note", 2000)}
            if it.get("rating") in rating:
                review["plan_adherence"] = rating[it["rating"]]
            review = {k: v for k, v in review.items() if v}
            if not review:
                continue
            self.save_review(user, e["id"], review, complete=False)
            done += 1
        self.update_prefs(user, {"legacy_imported": True})
        return {"imported": done}


def _csv_safe(v: Any) -> str:
    """Stop spreadsheet formula injection from text you typed."""
    s = str(v)
    return "'" + s if s[:1] in ("=", "+", "-", "@") else s


def _outcomes(items: list[dict[str, Any]]) -> dict[str, Any]:
    nets = [Decimal(e["facts"]["net_pnl"]) for e in items]
    rs = [Decimal(e["facts"]["r_multiple"]) for e in items if e["facts"]["r_multiple"] is not None]
    wins = sum(1 for n in nets if n > 0)
    losses = sum(1 for n in nets if n < 0)
    return {
        "trades": len(items),
        "net_pnl": f"{sum(nets, Decimal(0)):.2f}",
        "wins": wins,
        "losses": losses,
        "breakeven": len(items) - wins - losses,
        "win_rate": None if not items else round(wins / len(items) * 100, 1),
        "avg_r": None if not rs else str((sum(rs, Decimal(0)) / len(rs)).quantize(Decimal("0.01"))),
        "r_trades": len(rs),
    }


def compare(d: dict[str, Any], plan: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Planned vs actual, with WHY they differ when the broker records show it. Market effects
    (spread, slippage, partial fills) are never counted as your mistakes."""
    eo = d.get("entry_order") or {}
    p = (plan or {}).get("original") or {}
    rows: list[dict[str, Any]] = []

    def row(item: str, planned: Any, actual: Any, why: str, cause: str, src: str) -> None:
        rows.append(
            {
                "item": item,
                "planned": planned,
                "actual": actual,
                "explanation": why,
                "cause": cause,
                "planned_source": src,
            }
        )

    planned_entry = p.get("entry") or eo.get("planned_entry")
    src = "your plan" if p.get("entry") else "the order (price shown when sent)"
    why, cause = "", "none"
    if eo:
        if eo.get("type") == "market":
            why = "Market order: it fills at the ask (buy) or bid (sell) of the next quote."
            cause = "market"
            if eo.get("slippage_ticks"):
                why += f" Slippage: {eo['slippage_ticks']} tick(s)."
        elif eo.get("type") in ("limit", "stop_limit"):
            why, cause = "Limit order: filled at your limit price or better.", "market"
        elif eo.get("type") == "stop":
            why = "Stop order: became a market order at the trigger; the fill can be worse."
            cause = "market"
        if (eo.get("fills") or 0) > 1:
            why += f" Filled in {eo['fills']} parts as it used the simulated order book."
    row("Entry", planned_entry, eo.get("first_fill_price"), why, cause, src)
    moved = [
        x for x in d.get("protection", []) if x["role"] == "stop_loss" and x["action"] != "set"
    ]
    row(
        "Stop loss",
        p.get("stop_loss") or eo.get("planned_stop_loss"),
        {"initial": d.get("initial_stop_loss"), "final": d.get("final_stop_loss")},
        f"Changed {len(moved)} time(s) after entry." if moved else "Not changed after entry.",
        "you" if moved else "none",
        "your plan" if p.get("stop_loss") else "the order",
    )
    reason = str(d.get("exit_reason") or "").replace("_", " ")
    row(
        "Exit",
        p.get("take_profit") or eo.get("planned_take_profit"),
        d.get("exit_price"),
        f"Exit reason: {reason}.",
        "you"
        if d.get("exit_reason") in ("manual", "partial_close")
        else "system"
        if d.get("system_exit")
        else "plan",
        "your plan" if p.get("take_profit") else "the order",
    )
    row(
        "Quantity",
        p.get("quantity") or eo.get("quantity"),
        d.get("max_quantity"),
        "Increased after entry." if d.get("increases") else "",
        "you" if d.get("increases") else "none",
        "your plan" if p.get("quantity") else "the order",
    )
    row(
        "Risk",
        p.get("max_risk") or eo.get("planned_risk"),
        {
            "planned_risk": d.get("planned_risk"),
            "net_pnl": d.get("net_pnl"),
            "r": d.get("r_multiple"),
        },
        "Planned risk vs the realized result (after costs).",
        "none",
        "your plan" if p.get("max_risk") else "the order's estimate",
    )
    row(
        "Costs",
        eo.get("est_entry_commission"),
        d.get("commission"),
        "Estimate covered the entry commission only; the actual figure is entry + exit commission.",
        "market",
        "the order's estimate",
    )
    return rows
