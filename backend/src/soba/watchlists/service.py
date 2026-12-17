"""Watchlists, sections, favorites, recently viewed instruments and Market Watch preferences.

Stored in the same SQLite database as the brokerage (tables added in schema version 3), and
owned by the same practice identity (the guest token). Every call takes the caller's user id
and only ever reads or writes that user's rows: someone else's watchlist answers "not found",
exactly like a missing one.

A watchlist holds instrument ids (symbols) and how they are arranged. It never holds prices,
orders or positions, so creating, editing or deleting one cannot change any trade.

Layout: a watchlist has optional named sections. Items without a section ("ungrouped") are
shown first, then each section in order with its items. One call (``set_layout``) saves the
whole arrangement atomically, which covers reordering items, moving them between sections and
reordering sections.
"""

from __future__ import annotations

import json
import re
import secrets
import sqlite3
from collections.abc import Callable, Iterable
from typing import Any

from soba.broker.store import Store
from soba.market.clock import wall_ms

MAX_LISTS = 50
MAX_ITEMS = 200
MAX_SECTIONS = 30
MAX_NAME = 40
MAX_FAVORITES = 100
MAX_RECENTS = 20

DEFAULT_NAME = "My Watchlist"
# A balanced first watchlist: metals, forex, crypto and indices. Only symbols the server runs
# are used (see Watchlists.__init__).
DEFAULT_SYMBOLS = (
    "XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "BTCUSD", "ETHUSD", "NAS100", "SPX500",
)  # fmt: skip

COLUMNS = (
    "last", "change", "change_pct", "bid", "ask", "spread", "open", "high", "low",
    "volume", "volatility", "spark", "trading",
)  # fmt: skip
SORT_KEYS = (
    "manual", "symbol", "name", "category", "last", "change", "change_pct", "spread",
    "volatility",
)  # fmt: skip
PERIODS = ("24h", "day", "1h")
DEFAULT_PREFS: dict[str, Any] = {
    "favorites": [],
    "recents": [],
    "last_watchlist": None,
    "last_symbol": None,
    "columns": ["last", "change", "change_pct"],
    "sort": {"key": "manual", "dir": "asc"},
    "period": "24h",
    "details_open": True,
    "learning_seen": [],
}

_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


class WatchlistError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _not_found(what: str = "watchlist") -> WatchlistError:
    return WatchlistError(404, "not_found", f"{what} not found")


def clean_name(raw: object, what: str = "Watchlist") -> str:
    """Trim and validate a watchlist or section name: 1-40 characters, no control characters."""
    if not isinstance(raw, str):
        raise WatchlistError(422, "invalid_name", f"{what} name must be text")
    name = " ".join(raw.split())
    if not name:
        raise WatchlistError(422, "invalid_name", f"{what} name can't be empty")
    if len(name) > MAX_NAME:
        raise WatchlistError(422, "invalid_name", f"{what} name is longer than {MAX_NAME}")
    if _CONTROL.search(name):
        raise WatchlistError(422, "invalid_name", f"{what} name has invalid characters")
    return name


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


class Watchlists:
    def __init__(
        self, store: Store, symbols: Iterable[str], wall: Callable[[], int] = wall_ms
    ) -> None:
        self.store = store
        self.symbols = frozenset(symbols)
        self.wall = wall
        self.default_symbols = [s for s in DEFAULT_SYMBOLS if s in self.symbols]

    # ------------------------------------------------------------------ helpers
    def _symbol(self, raw: object) -> str:
        if not isinstance(raw, str) or raw.upper() not in self.symbols:
            raise WatchlistError(422, "unknown_symbol", f"No instrument {raw}")
        return raw.upper()

    def _own(self, user: str, wid: str) -> sqlite3.Row:
        row = self.store.row("SELECT * FROM watchlists WHERE id = ? AND user_id = ?", (wid, user))
        if row is None:
            raise _not_found()
        return row

    def _touch(self, wid: str) -> None:
        self.store.execute("UPDATE watchlists SET updated_at = ? WHERE id = ?", (self.wall(), wid))

    def _name_free(self, user: str, name: str, except_id: str | None = None) -> None:
        row = self.store.row(
            "SELECT id FROM watchlists WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?",
            (user, name, except_id or ""),
        )
        if row is not None:
            raise WatchlistError(409, "name_taken", f"You already have a watchlist called {name}")

    def _insert_list(self, user: str, name: str, symbols: list[str]) -> str:
        count = self.store.row("SELECT COUNT(*) FROM watchlists WHERE user_id = ?", (user,))
        if count is not None and count[0] >= MAX_LISTS:
            raise WatchlistError(409, "limit", f"At most {MAX_LISTS} watchlists")
        self._name_free(user, name)
        if len(symbols) > MAX_ITEMS:
            raise WatchlistError(409, "limit", f"At most {MAX_ITEMS} instruments per watchlist")
        pos = self.store.row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists WHERE user_id = ?", (user,)
        )
        now = self.wall()
        wid = _id("wl")
        self.store.execute(
            "INSERT INTO watchlists VALUES (?, ?, ?, ?, ?, ?)",
            (wid, user, name, pos[0] if pos else 0, now, now),
        )
        for i, sym in enumerate(dict.fromkeys(symbols)):
            self.store.execute(
                "INSERT INTO watchlist_items VALUES (?, ?, ?, NULL, ?, ?)",
                (_id("wi"), wid, sym, i, now),
            )
        return wid

    def _prefs_row(self, user: str) -> sqlite3.Row | None:
        return self.store.row("SELECT * FROM market_prefs WHERE user_id = ?", (user,))

    # ------------------------------------------------------------------ watchlists
    def ensure_default(self, user: str) -> None:
        """Create the starter watchlist once per user. Never again, even if they delete it."""
        with self.store.tx():
            row = self._prefs_row(user)
            if row is not None and row["defaults_created"]:
                return
            has_any = self.store.row("SELECT 1 FROM watchlists WHERE user_id = ?", (user,))
            wid = None if has_any else self._insert_list(user, DEFAULT_NAME, self.default_symbols)
            now = self.wall()
            if row is None:
                prefs = {**DEFAULT_PREFS, "last_watchlist": wid}
                self.store.execute(
                    "INSERT INTO market_prefs VALUES (?, ?, 1, ?)", (user, json.dumps(prefs), now)
                )
            else:
                self.store.execute(
                    "UPDATE market_prefs SET defaults_created = 1, updated_at = ?"
                    " WHERE user_id = ?",
                    (now, user),
                )

    def lists(self, user: str) -> list[dict[str, Any]]:
        self.ensure_default(user)
        rows = self.store.rows(
            "SELECT w.id, w.name, w.position, w.created_at, w.updated_at, COUNT(i.id) AS count"
            " FROM watchlists w LEFT JOIN watchlist_items i ON i.watchlist_id = w.id"
            " WHERE w.user_id = ? GROUP BY w.id ORDER BY w.position, w.created_at",
            (user,),
        )
        return [dict(r) for r in rows]

    def get(self, user: str, wid: str) -> dict[str, Any]:
        w = self._own(user, wid)
        sections = self.store.rows(
            "SELECT id, name, position, collapsed FROM watchlist_sections"
            " WHERE watchlist_id = ? ORDER BY position",
            (wid,),
        )
        items = self.store.rows(
            "SELECT id, symbol, section_id, position, created_at FROM watchlist_items"
            " WHERE watchlist_id = ? ORDER BY position",
            (wid,),
        )
        return {
            "id": w["id"],
            "name": w["name"],
            "position": w["position"],
            "created_at": w["created_at"],
            "updated_at": w["updated_at"],
            "sections": [{**dict(s), "collapsed": bool(s["collapsed"])} for s in sections],
            "items": [dict(i) for i in items],
        }

    def create(self, user: str, name: object, symbols: Iterable[object] = ()) -> dict[str, Any]:
        clean = clean_name(name)
        syms = [self._symbol(s) for s in symbols]
        with self.store.tx():
            wid = self._insert_list(user, clean, syms)
        return self.get(user, wid)

    def rename(self, user: str, wid: str, name: object) -> dict[str, Any]:
        clean = clean_name(name)
        with self.store.tx():
            self._own(user, wid)
            self._name_free(user, clean, wid)
            self.store.execute("UPDATE watchlists SET name = ? WHERE id = ?", (clean, wid))
            self._touch(wid)
        return self.get(user, wid)

    def duplicate(self, user: str, wid: str, name: object = None) -> dict[str, Any]:
        src = self.get(user, wid)
        if name is None:
            base = f"{src['name']} copy"[:MAX_NAME]
            taken = {r["name"].lower() for r in self.lists(user)}
            name, n = base, 2
            while name.lower() in taken:
                suffix = f" {n}"
                name, n = base[: MAX_NAME - len(suffix)] + suffix, n + 1
        clean = clean_name(name)
        with self.store.tx():
            new = self._insert_list(user, clean, [])
            now = self.wall()
            section_map: dict[str, str] = {}
            for s in src["sections"]:
                sid = _id("ws")
                section_map[s["id"]] = sid
                self.store.execute(
                    "INSERT INTO watchlist_sections VALUES (?, ?, ?, ?, ?, ?)",
                    (sid, new, s["name"], s["position"], int(s["collapsed"]), now),
                )
            for it in src["items"]:
                self.store.execute(
                    "INSERT INTO watchlist_items VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        _id("wi"),
                        new,
                        it["symbol"],
                        section_map.get(it["section_id"] or ""),
                        it["position"],
                        now,
                    ),
                )
        return self.get(user, new)

    def delete(self, user: str, wid: str) -> None:
        """Deletes the list and its arrangement only. Instruments, prices, orders, positions,
        trades and drawings are untouched (they don't reference watchlists at all)."""
        with self.store.tx():
            self._own(user, wid)
            self.store.execute("DELETE FROM watchlist_items WHERE watchlist_id = ?", (wid,))
            self.store.execute("DELETE FROM watchlist_sections WHERE watchlist_id = ?", (wid,))
            self.store.execute("DELETE FROM watchlists WHERE id = ?", (wid,))
            prefs = self.prefs(user)
            if prefs["last_watchlist"] == wid:
                self._save_prefs(user, {**prefs, "last_watchlist": None})

    def reorder_lists(self, user: str, ids: list[str]) -> list[dict[str, Any]]:
        with self.store.tx():
            mine = {r["id"] for r in self.store.rows(
                "SELECT id FROM watchlists WHERE user_id = ?", (user,)
            )}  # fmt: skip
            if set(ids) != mine or len(ids) != len(mine):
                raise WatchlistError(422, "invalid_order", "List every one of your watchlists once")
            for i, wid in enumerate(ids):
                self.store.execute("UPDATE watchlists SET position = ? WHERE id = ?", (i, wid))
        return self.lists(user)

    # ------------------------------------------------------------------ items
    def add_item(
        self, user: str, wid: str, symbol: object, section_id: str | None = None
    ) -> dict[str, Any]:
        sym = self._symbol(symbol)
        with self.store.tx():
            self._own(user, wid)
            if section_id is not None:
                self._section(wid, section_id)
            exists = self.store.row(
                "SELECT 1 FROM watchlist_items WHERE watchlist_id = ? AND symbol = ?", (wid, sym)
            )
            if exists:
                raise WatchlistError(409, "already_listed", f"{sym} is already in this watchlist")
            count = self.store.row(
                "SELECT COUNT(*), COALESCE(MAX(position), -1) + 1 FROM watchlist_items"
                " WHERE watchlist_id = ?",
                (wid,),
            )
            assert count is not None
            if count[0] >= MAX_ITEMS:
                raise WatchlistError(409, "limit", f"At most {MAX_ITEMS} instruments per watchlist")
            self.store.execute(
                "INSERT INTO watchlist_items VALUES (?, ?, ?, ?, ?, ?)",
                (_id("wi"), wid, sym, section_id, count[1], self.wall()),
            )
            self._touch(wid)
        return self.get(user, wid)

    def remove_item(self, user: str, wid: str, symbol: str) -> dict[str, Any]:
        """Takes the instrument off this list. Its positions and orders stay exactly as they are."""
        with self.store.tx():
            self._own(user, wid)
            cur = self.store.execute(
                "DELETE FROM watchlist_items WHERE watchlist_id = ? AND symbol = ?",
                (wid, symbol.upper()),
            )
            if cur.rowcount == 0:
                raise _not_found("instrument in this watchlist")
            self._touch(wid)
        return self.get(user, wid)

    def set_layout(
        self, user: str, wid: str, ungrouped: list[str], sections: list[dict[str, Any]]
    ) -> dict[str, Any]:
        """Save the whole arrangement at once. Must list every item and section exactly once."""
        with self.store.tx():
            current = self.get(user, wid)
            have_items = {i["symbol"] for i in current["items"]}
            have_sections = {s["id"] for s in current["sections"]}
            listed_items = [s.upper() for s in ungrouped] + [
                str(sym).upper() for sec in sections for sym in sec.get("symbols", [])
            ]
            listed_sections = [str(sec.get("id")) for sec in sections]
            if sorted(listed_items) != sorted(have_items) or len(set(listed_items)) != len(
                listed_items
            ):
                raise WatchlistError(
                    422, "invalid_layout", "The layout must list every instrument once"
                )
            if sorted(listed_sections) != sorted(have_sections):
                raise WatchlistError(
                    422, "invalid_layout", "The layout must list every section once"
                )
            pos = 0
            for sym in ungrouped:
                self.store.execute(
                    "UPDATE watchlist_items SET section_id = NULL, position = ?"
                    " WHERE watchlist_id = ? AND symbol = ?",
                    (pos, wid, sym.upper()),
                )
                pos += 1
            for spos, sec in enumerate(sections):
                self.store.execute(
                    "UPDATE watchlist_sections SET position = ? WHERE id = ?", (spos, sec["id"])
                )
                for sym in sec.get("symbols", []):
                    self.store.execute(
                        "UPDATE watchlist_items SET section_id = ?, position = ?"
                        " WHERE watchlist_id = ? AND symbol = ?",
                        (sec["id"], pos, wid, str(sym).upper()),
                    )
                    pos += 1
            self._touch(wid)
        return self.get(user, wid)

    # ------------------------------------------------------------------ sections
    def _section(self, wid: str, sid: str) -> sqlite3.Row:
        row = self.store.row(
            "SELECT * FROM watchlist_sections WHERE id = ? AND watchlist_id = ?", (sid, wid)
        )
        if row is None:
            raise _not_found("section")
        return row

    def add_section(self, user: str, wid: str, name: object) -> dict[str, Any]:
        clean = clean_name(name, "Section")
        with self.store.tx():
            self._own(user, wid)
            row = self.store.row(
                "SELECT COUNT(*), COALESCE(MAX(position), -1) + 1 FROM watchlist_sections"
                " WHERE watchlist_id = ?",
                (wid,),
            )
            assert row is not None
            if row[0] >= MAX_SECTIONS:
                raise WatchlistError(409, "limit", f"At most {MAX_SECTIONS} sections")
            self.store.execute(
                "INSERT INTO watchlist_sections VALUES (?, ?, ?, ?, 0, ?)",
                (_id("ws"), wid, clean, row[1], self.wall()),
            )
            self._touch(wid)
        return self.get(user, wid)

    def update_section(
        self, user: str, wid: str, sid: str, name: object = None, collapsed: bool | None = None
    ) -> dict[str, Any]:
        with self.store.tx():
            self._own(user, wid)
            self._section(wid, sid)
            if name is not None:
                self.store.execute(
                    "UPDATE watchlist_sections SET name = ? WHERE id = ?",
                    (clean_name(name, "Section"), sid),
                )
            if collapsed is not None:
                self.store.execute(
                    "UPDATE watchlist_sections SET collapsed = ? WHERE id = ?",
                    (int(collapsed), sid),
                )
            self._touch(wid)
        return self.get(user, wid)

    def delete_section(
        self, user: str, wid: str, sid: str, keep_items: bool = True
    ) -> dict[str, Any]:
        """Remove a section. By default its instruments stay in the list, ungrouped."""
        with self.store.tx():
            self._own(user, wid)
            self._section(wid, sid)
            if keep_items:
                self.store.execute(
                    "UPDATE watchlist_items SET section_id = NULL WHERE section_id = ?", (sid,)
                )
            else:
                self.store.execute("DELETE FROM watchlist_items WHERE section_id = ?", (sid,))
            self.store.execute("DELETE FROM watchlist_sections WHERE id = ?", (sid,))
            self._touch(wid)
        return self.get(user, wid)

    # ------------------------------------------------------------------ preferences
    def prefs(self, user: str) -> dict[str, Any]:
        row = self._prefs_row(user)
        saved = json.loads(row["data"]) if row is not None else {}
        return {**DEFAULT_PREFS, **saved}

    def _save_prefs(self, user: str, prefs: dict[str, Any]) -> None:
        now = self.wall()
        self.store.execute(
            "INSERT INTO market_prefs VALUES (?, ?, 0, ?) ON CONFLICT(user_id)"
            " DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            (user, json.dumps(prefs), now),
        )

    def update_prefs(self, user: str, changes: dict[str, Any]) -> dict[str, Any]:
        """Validate and merge preference changes (only the keys given change)."""
        with self.store.tx():
            prefs = self.prefs(user)
            for key, value in changes.items():
                prefs[key] = self._valid_pref(user, key, value)
            self._save_prefs(user, prefs)
        return prefs

    def _valid_pref(self, user: str, key: str, value: Any) -> Any:
        def symbols(v: Any, limit: int) -> list[str]:
            if not isinstance(v, list):
                raise WatchlistError(422, "invalid_prefs", f"{key} must be a list")
            out = list(dict.fromkeys(self._symbol(s) for s in v))
            return out[:limit]

        if key == "favorites":
            return symbols(value, MAX_FAVORITES)
        if key == "recents":
            return symbols(value, MAX_RECENTS)
        if key == "last_symbol":
            return None if value is None else self._symbol(value)
        if key == "last_watchlist":
            if value is not None:
                self._own(user, str(value))
            return value
        if key == "columns":
            if not isinstance(value, list) or not all(c in COLUMNS for c in value):
                raise WatchlistError(422, "invalid_prefs", f"columns must be from {COLUMNS}")
            return list(dict.fromkeys(value))
        if key == "sort":
            if (
                not isinstance(value, dict)
                or value.get("key") not in SORT_KEYS
                or value.get("dir") not in ("asc", "desc")
            ):
                raise WatchlistError(422, "invalid_prefs", "sort needs a known key and asc/desc")
            return {"key": value["key"], "dir": value["dir"]}
        if key == "period":
            if value not in PERIODS:
                raise WatchlistError(422, "invalid_prefs", f"period must be one of {PERIODS}")
            return value
        if key == "details_open":
            if not isinstance(value, bool):
                raise WatchlistError(422, "invalid_prefs", "details_open must be true or false")
            return value
        if key == "learning_seen":
            return symbols(value, MAX_FAVORITES)
        raise WatchlistError(422, "invalid_prefs", f"Unknown preference {key}")

    def note_viewed(self, user: str, symbol: object) -> dict[str, Any]:
        """An instrument was opened: move it to the front of the bounded recents list."""
        sym = self._symbol(symbol)
        prefs = self.prefs(user)
        recents = [sym, *(s for s in prefs["recents"] if s != sym)][:MAX_RECENTS]
        return self.update_prefs(user, {"recents": recents, "last_symbol": sym})
