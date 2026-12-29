"""The community's own SQLite connection: same rules as the broker's store, another file.

Requests run in worker threads. One lock guards the connection, and nothing on the event loop (which
moves the markets) ever waits for it.
"""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from soba.community.schema import SCHEMA, VERSION

Row = sqlite3.Row


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def dumps(x: Any) -> str:
    return json.dumps(x, separators=(",", ":"), ensure_ascii=False)


class Db:
    def __init__(self, path: str = ":memory:") -> None:
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._depth = 0
        self._db.execute("PRAGMA foreign_keys = ON")
        if path != ":memory:":
            self._db.execute("PRAGMA journal_mode = WAL")
            self._db.execute("PRAGMA synchronous = NORMAL")
        self._db.executescript(SCHEMA)
        r = self._db.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
        if r is not None and int(r[0]) > VERSION:
            raise RuntimeError("the community database was created by a newer version of SOBA")
        self._db.execute("INSERT OR REPLACE INTO meta VALUES ('version', ?)", (str(VERSION),))

    def close(self) -> None:
        with self._lock:
            self._db.close()

    @contextmanager
    def tx(self) -> Iterator[None]:
        """All or nothing. A nested block joins the outer one."""
        with self._lock:
            level = self._depth
            self._db.execute("BEGIN IMMEDIATE" if level == 0 else f"SAVEPOINT s{level}")
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if level == 0:
                    self._db.execute("ROLLBACK")
                else:
                    self._db.execute(f"ROLLBACK TO s{level}")
                    self._db.execute(f"RELEASE s{level}")
                raise
            self._depth -= 1
            self._db.execute("COMMIT" if level == 0 else f"RELEASE s{level}")

    # Arguments are either all positional (``?``) or all by name (``:name``).
    def run(self, sql: str, *args: Any, **named: Any) -> sqlite3.Cursor:
        with self._lock:
            return self._db.execute(sql, named or args)

    def rows(self, sql: str, *args: Any, **named: Any) -> list[Row]:
        with self._lock:
            return self._db.execute(sql, named or args).fetchall()

    def row(self, sql: str, *args: Any, **named: Any) -> Row | None:
        with self._lock:
            r: Row | None = self._db.execute(sql, named or args).fetchone()
            return r

    def one(self, sql: str, *args: Any, **named: Any) -> Any:
        """The first column of the first row, or None."""
        r = self.row(sql, *args, **named)
        return None if r is None else r[0]
