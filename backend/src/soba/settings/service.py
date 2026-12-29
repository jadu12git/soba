"""Settings: reading, changing, synchronizing, templates and workspaces, import and history.

Nothing here can change a balance, a position, an order, a price or a rule of a challenge or a
competition. The broker never asks this module anything, so when it fails, trading and every
protection go on as before.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from soba.broker.errors import BrokerError, conflict, invalid, not_found
from soba.broker.store import Store
from soba.market.clock import wall_ms
from soba.settings.registry import CONTROL, Registry, Setting, SettingError, check_json

log = logging.getLogger(__name__)
KINDS = {"workspace": 40, "chart_template": 60}  # kind -> how many a person may keep
TIMEFRAMES = ("1m", "5m", "15m", "30m", "1h", "4h", "1d")
FILE_FORMAT, SHARE_FORMAT = "soba-settings", "soba-workspace"
FILE_VERSION = 1
MAX_FILE = 400_000
MAX_DOC = 60_000


@dataclass(frozen=True, slots=True)
class SettingsUpdate:
    """Sent to the person's other tabs and devices. They fetch what changed themselves."""

    rev: int


def settings_topic(user: str) -> tuple[str, str]:
    return ("settings", user)


class Hub(Protocol):
    def publish_latest(self, topic: Any, item: Any) -> None: ...


class Owner(Protocol):
    """Another part of SOBA that keeps some of the settings itself."""

    def read(self, user: str) -> dict[str, Any]: ...

    def write(self, user: str, changes: dict[str, Any]) -> None: ...


class Unavailable(Exception):
    """The owner can't be used by this person right now; the text says why."""


class SettingsService:
    def __init__(
        self,
        store: Store,
        owners: dict[str, Owner],
        hub: Hub | None = None,
        wall: Callable[[], int] = wall_ms,
        registry: Registry | None = None,
    ) -> None:
        self.store, self.owners, self.hub, self.wall = store, owners, hub, wall
        self.reg = registry or Registry.load()
        self.loop: asyncio.AbstractEventLoop | None = None  # set when the server runs
        missing = {s.owner for s in self.reg.settings.values()} - {"settings"} - set(owners)
        if missing:
            raise ValueError(f"no owner for settings of {sorted(missing)}")

    # ---------------------------------------------------------------------------------- history
    def audit(self, user: str, kind: str, data: dict[str, Any]) -> None:
        self.store.execute(
            "INSERT INTO settings_audit (user_id, kind, data, created_at) VALUES (?,?,?,?)",
            (user, kind, json.dumps(data), self.wall()),
        )

    def history(self, user: str, before: int | None = None, limit: int = 50) -> dict[str, Any]:
        rows = self.store.rows(
            "SELECT * FROM settings_audit WHERE user_id=? AND id < ? ORDER BY id DESC LIMIT ?",
            (user, before or 2**62, limit + 1),
        )
        out = [
            {"id": r["id"], "kind": r["kind"], "data": json.loads(r["data"]), "at": r["created_at"]}
            for r in rows[:limit]
        ]
        return {"items": out, "more": len(rows) > limit}

    # ---------------------------------------------------------------------------------- reading
    def _state(self, user: str) -> tuple[int, list[str]]:
        r = self.store.row("SELECT * FROM user_settings_state WHERE user_id=?", (user,))
        if r is None:
            return 0, []
        if r["schema"] != self.reg.version:
            self._migrate(user, int(r["schema"]))
            r = self.store.row("SELECT * FROM user_settings_state WHERE user_id=?", (user,))
            assert r is not None
        return int(r["rev"]), list(json.loads(r["issues"]))

    def _migrate(self, user: str, version: int) -> None:
        """Runs once per person after an update that changed the registry."""
        if version > self.reg.version:
            return  # an older server after a newer one: keep everything, unknown keys are ignored
        with self.store.tx():
            rows = self.store.rows(
                "SELECT * FROM user_settings WHERE user_id=? AND value IS NOT NULL", (user,)
            )
            old = {r["key"]: json.loads(r["value"]) for r in rows}
            new, issues = self.reg.migrate(old, version)
            now = self.wall()
            state = self.store.row("SELECT rev FROM user_settings_state WHERE user_id=?", (user,))
            rev = (int(state[0]) if state else 0) + 1
            for k in set(old) - set(new):
                self.store.execute("DELETE FROM user_settings WHERE user_id=? AND key=?", (user, k))
            for k, v in new.items():
                if k not in old or old[k] != v:
                    self._put(user, k, v, rev, now)
            self.store.execute(
                "UPDATE user_settings_state SET schema=?, rev=?, issues=? WHERE user_id=?",
                (self.reg.version, rev, json.dumps(issues[:50]), user),
            )
            if issues:
                self.audit(user, "settings.migration", {"from": version, "issues": issues[:20]})

    def _put(self, user: str, key: str, value: Any, rev: int, now: int) -> None:
        self.store.execute(
            "INSERT INTO user_settings VALUES (?,?,?,?,?) ON CONFLICT(user_id, key) DO UPDATE SET "
            "value=excluded.value, rev=excluded.rev, updated_at=excluded.updated_at",
            (user, key, None if value is None else json.dumps(value), rev, now),
        )

    def _bump(self, user: str) -> int:
        self.store.execute(
            "INSERT INTO user_settings_state VALUES (?,1,?,'[]') ON CONFLICT(user_id) DO UPDATE "
            "SET rev = rev + 1",
            (user, self.reg.version),
        )
        r = self.store.row("SELECT rev FROM user_settings_state WHERE user_id=?", (user,))
        assert r is not None
        return int(r[0])

    def _announce(self, user: str, rev: int) -> None:
        """Requests run in worker threads; the hub belongs to the event loop."""
        if self.hub is None:
            return
        if self.loop is not None and self.loop.is_running():
            self.loop.call_soon_threadsafe(
                self.hub.publish_latest, settings_topic(user), SettingsUpdate(rev)
            )
        else:
            self.hub.publish_latest(settings_topic(user), SettingsUpdate(rev))

    def _owned(self, user: str) -> tuple[dict[str, Any], dict[str, str]]:
        values: dict[str, Any] = {}
        why: dict[str, str] = {}
        got: dict[str, dict[str, Any]] = {}
        for name, owner in self.owners.items():
            keys = [s for s in self.reg.settings.values() if s.owner == name]
            if not keys:
                continue
            try:
                got[name] = owner.read(user)
            except Unavailable as e:
                why |= {s.id: str(e) for s in keys}
                continue
            except Exception:
                log.exception("settings of %s could not be read", name)
                why |= {s.id: "This can't be loaded right now. Try again in a moment."
                        for s in keys}  # fmt: skip
                continue
            for s in keys:
                values[s.id] = got[name].get(s.field, s.default)
        return values, why

    def read(self, user: str) -> dict[str, Any]:
        """Every account setting that differs from its default, plus those kept by other parts."""
        rev, issues = self._state(user)
        values: dict[str, Any] = {}
        revs: dict[str, int] = {}
        for r in self.store.rows("SELECT * FROM user_settings WHERE user_id=?", (user,)):
            s = self.reg.settings.get(r["key"])
            if s is None or s.owner != "settings":
                continue
            revs[s.id] = r["rev"]
            if r["value"] is None:
                continue
            try:
                values[s.id] = s.check(json.loads(r["value"]))
            except (SettingError, ValueError):
                log.warning("setting %s of a person is damaged; the default is used", s.id)
        owned, why = self._owned(user)
        return {
            "schema": self.reg.version,
            "rev": rev,
            "values": values | owned,
            "revs": revs,
            "unavailable": why,
            "issues": issues,
        }

    # --------------------------------------------------------------------------------- changing
    def _checked(self, changes: dict[str, Any]) -> dict[str, tuple[Setting, Any]]:
        out: dict[str, tuple[Setting, Any]] = {}
        errors: dict[str, str] = {}
        for k, v in changes.items():
            s = self.reg.settings.get(k)
            if s is None:
                errors[k[:80]] = "This setting doesn't exist"
            elif s.scope == "device":
                errors[k] = f"{s.label} is kept on the device only"
            else:
                try:
                    out[k] = (s, s.check(v))
                except SettingError as e:
                    errors[k] = f"{s.label} {e}"
        if errors:
            raise SettingsRejected(errors)
        return out

    def update(
        self, user: str, changes: dict[str, Any], base_rev: int | None = None,
        was: dict[str, Any] | None = None,
    ) -> dict[str, Any]:  # fmt: skip
        """Save the settings named in ``changes`` and only those.

        A setting that was changed elsewhere since ``base_rev`` (or that no longer has the value
        in ``was``): an ordinary one is saved anyway (the last change wins) and listed under
        ``overwrote``; a sensitive one isn't saved and is listed under ``conflicts``.
        """
        todo = self._checked(changes)
        was = was or {}
        now = self.wall()
        owned, why = self._owned(user) if any(s.owner != "settings" for s, _ in todo.values()) \
            else ({}, {})  # fmt: skip
        blocked = {k: why[k] for k in todo if k in why}
        if blocked:
            raise SettingsRejected(blocked, 409)
        applied: dict[str, Any] = {}
        conflicts: dict[str, Any] = {}
        overwrote: dict[str, Any] = {}
        audits: list[tuple[str, Any, Any]] = []
        saved_outside = False
        self._external(user, todo, owned, was)
        with self.store.tx():
            self._state(user)
            rows = {
                r["key"]: r
                for r in self.store.rows("SELECT * FROM user_settings WHERE user_id=?", (user,))
            }
            own: dict[str, dict[str, Any]] = {}
            plain: dict[str, Any] = {}
            for k, (s, v) in todo.items():
                row = rows.get(k)
                if s.owner == "settings":
                    cur = (
                        json.loads(row["value"]) if row is not None and row["value"] is not None
                        else s.default
                    )  # fmt: skip
                    changed = base_rev is not None and row is not None and row["rev"] > base_rev
                else:
                    cur, changed = owned.get(k, s.default), False
                if k in was and was[k] != cur:
                    changed = True
                if cur == v:
                    applied[k] = v
                    continue
                if changed and s.sensitive:
                    conflicts[k] = cur
                    continue
                if changed:
                    overwrote[k] = cur
                if s.owner == "settings":
                    plain[k] = None if v == s.default else v
                elif s.owner != "community":
                    own.setdefault(s.owner, {})[s.field] = v
                else:
                    saved_outside = True
                if s.sensitive:
                    audits.append((k, cur, v))
                applied[k] = v
            # The other parts first: if one refuses its value, nothing of this request is saved.
            for name, part in own.items():
                self._write(name, user, part)
            rev = self._state(user)[0]
            if plain or own or saved_outside:
                rev = self._bump(user)
                for k, v in plain.items():
                    self._put(user, k, v, rev, now)
            for k, old, new in audits:
                self.audit(user, "setting.changed", {"key": k, "from": old, "to": new})
        if plain or own or saved_outside:
            self._announce(user, rev)
        return {"rev": rev, "applied": applied, "conflicts": conflicts, "overwrote": overwrote}

    def _external(
        self, user: str, todo: dict[str, tuple[Setting, Any]], owned: dict[str, Any],
        was: dict[str, Any],
    ) -> None:  # fmt: skip
        """The community has a database of its own. Its settings are written before (never inside)
        the transaction of this one, so the two locks are never held at the same time."""
        part = {
            s.field: v
            for k, (s, v) in todo.items()
            if s.owner == "community"
            and owned.get(k, s.default) != v
            and not (s.sensitive and k in was and was[k] != owned.get(k, s.default))
        }
        if part:
            self._write("community", user, part)

    def _write(self, owner: str, user: str, part: dict[str, Any]) -> None:
        try:
            self.owners[owner].write(user, part)
        except Unavailable as e:
            raise conflict("unavailable", str(e)) from None
        except BrokerError:
            raise
        except Exception as e:  # the errors of the other parts look alike but share no class
            if hasattr(e, "status") and hasattr(e, "code") and hasattr(e, "message"):
                raise BrokerError(e.status, e.code, e.message) from None
            raise

    def note_one_click(self, user: str, on: bool, device: str) -> None:
        """One-click trading is a choice of one device; switching it is kept in the history."""
        self.audit(user, "trading.one_click", {"on": on, "device": device[:60]})

    def preview_reset(self, user: str, categories: list[str]) -> dict[str, Any]:
        cur = self.read(user)["values"]
        items = []
        for s in self.reg.settings.values():
            if s.category in categories and not s.hidden and s.scope == "account":
                now = cur.get(s.id, s.default)
                if now != s.default:
                    items.append({"key": s.id, "label": s.label, "category": s.category,
                                  "from": now, "to": s.default,
                                  "sensitive": s.sensitive})  # fmt: skip
        return {"changes": items}

    def reset(self, user: str, categories: list[str]) -> dict[str, Any]:
        """Back to the defaults. Sensitive settings (privacy, permissions) are left alone: their
        default isn't always the more private choice, so each is changed by itself."""
        unknown = set(categories) - set(self.reg.raw["categories"])
        if unknown:
            raise invalid("unknown_category", f"Unknown category {sorted(unknown)[0]}")
        todo = {
            c["key"]: c["to"]
            for c in self.preview_reset(user, categories)["changes"]
            if not c["sensitive"]
        }
        if "shortcuts" in categories:
            todo["shortcuts.custom"] = {}
        out = self.update(user, todo) if todo else {"rev": self._state(user)[0], "applied": {}}
        self.audit(user, "settings.reset", {"categories": categories, "changed": len(todo)})
        return out

    # --------------------------------------------------------------------- workspaces, templates
    def check_document(self, kind: str, data: Any) -> dict[str, Any]:
        """Only what a workspace or template is made of; anything else is refused, not kept."""
        if kind not in KINDS:
            raise invalid("unknown_kind", "Unknown kind of template")
        if not isinstance(data, dict):
            raise invalid("invalid_document", "This isn't a workspace")
        allowed = {"values", "chart_type", "chart_options"} | (
            {"timeframe", "panel", "indicators", "symbol"} if kind == "workspace" else set()
        )
        extra = set(data) - allowed
        if extra:
            raise invalid("invalid_document", f"{sorted(map(str, extra))[0][:60]} can't be part "
                          "of it")  # fmt: skip
        out: dict[str, Any] = {"values": {}}
        try:
            check_json(data, MAX_DOC)
            values = data.get("values", {})
            if not isinstance(values, dict):
                raise SettingError("has no settings")
            for k, v in values.items():
                s = self.reg.settings.get(k)
                if s is None or not (s.workspace if kind == "workspace" else s.template):
                    raise SettingError(f"contains a setting that can't be part of it ({k[:60]})")
                out["values"][k] = s.check(v)
            for name, limit in (("chart_type", 30), ("panel", 30), ("symbol", 12)):
                if (v := data.get(name)) is not None:
                    ok = isinstance(v, str) and len(v) <= limit
                    # An empty panel means: no panel open.
                    if not ok or not (
                        v.replace("-", "").isalnum() or (v == "" and name == "panel")
                    ):
                        raise SettingError(f"has an unknown {name.replace('_', ' ')}")
                    out[name] = v
            if (v := data.get("timeframe")) is not None:
                if v not in TIMEFRAMES:
                    raise SettingError("has an unknown timeframe")
                out["timeframe"] = v
            for name in ("chart_options", "indicators"):
                if (v := data.get(name)) is not None:
                    if not isinstance(v, dict):
                        raise SettingError(f"has damaged {name.replace('_', ' ')}")
                    out[name] = v
        except SettingError as e:
            raise invalid("invalid_document", f"This {e}") from None
        return out

    @staticmethod
    def _name(raw: Any) -> str:
        name = " ".join(str(raw).split())
        if not name or len(name) > 60 or CONTROL.search(name):
            raise invalid("invalid_name", "Give it a name of at most 60 characters")
        return name

    @staticmethod
    def _doc(r: Any) -> dict[str, Any]:
        return {
            "id": r["id"], "kind": r["kind"], "name": r["name"], "data": json.loads(r["data"]),
            "is_default": bool(r["is_default"]), "rev": r["rev"], "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }  # fmt: skip

    def documents(self, user: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM user_documents WHERE user_id=? ORDER BY kind, created_at, id", (user,)
        )
        return [self._doc(r) for r in rows]

    def document(self, user: str, did: str) -> dict[str, Any]:
        r = self.store.row("SELECT * FROM user_documents WHERE id=? AND user_id=?", (did, user))
        if r is None:
            raise not_found("workspace or template")
        return self._doc(r)

    def _free_name(self, user: str, kind: str, name: str) -> str:
        taken = {
            r["name"].lower()
            for r in self.store.rows(
                "SELECT name FROM user_documents WHERE user_id=? AND kind=?", (user, kind)
            )
        }
        out, n = name, 2
        while out.lower() in taken:
            out, n = f"{name[:54]} {n}", n + 1
        return out

    def create_document(
        self, user: str, kind: str, name: str, data: Any, unique: bool = False
    ) -> dict[str, Any]:
        clean, label = self.check_document(kind, data), self._name(name)
        with self.store.tx():
            self._state(user)
            n = self.store.row(
                "SELECT count(*) FROM user_documents WHERE user_id=? AND kind=?", (user, kind)
            )
            if n is not None and n[0] >= KINDS[kind]:
                raise conflict("too_many", f"You can keep {KINDS[kind]}. Delete one first")
            free = self._free_name(user, kind, label)
            if free != label and not unique:
                raise conflict("name_taken", f"You already have one called {label}")
            now, rev = self.wall(), self._bump(user)
            did = f"doc_{secrets.token_hex(8)}"
            self.store.execute(
                "INSERT INTO user_documents VALUES (?,?,?,?,?,0,?,?,?)",
                (did, user, kind, free, json.dumps(clean), rev, now, now),
            )
        self._announce(user, rev)
        return self.document(user, did)

    def update_document(
        self, user: str, did: str, base_rev: int | None, name: str | None = None,
        data: Any = None, is_default: bool | None = None,
    ) -> dict[str, Any]:  # fmt: skip
        with self.store.tx():
            cur = self.document(user, did)
            if base_rev is not None and cur["rev"] != base_rev:
                raise conflict(
                    "document_changed",
                    f"{cur['name']} was changed on another device. Load it again, or save yours "
                    "under a new name",
                )
            label = cur["name"] if name is None else self._name(name)
            if label.lower() != cur["name"].lower() and (
                self._free_name(user, cur["kind"], label) != label
            ):
                raise conflict("name_taken", f"You already have one called {label}")
            body = cur["data"] if data is None else self.check_document(cur["kind"], data)
            rev = self._bump(user)
            if is_default:
                self.store.execute(
                    "UPDATE user_documents SET is_default=0 WHERE user_id=? AND kind=?",
                    (user, cur["kind"]),
                )
            flag = cur["is_default"] if is_default is None else is_default
            self.store.execute(
                "UPDATE user_documents SET name=?, data=?, is_default=?, rev=?, updated_at=? "
                "WHERE id=? AND user_id=?",
                (label, json.dumps(body), int(flag), rev, self.wall(), did, user),
            )
        self._announce(user, rev)
        return self.document(user, did)

    def delete_document(self, user: str, did: str) -> None:
        self.document(user, did)
        with self.store.tx():
            self.store.execute("DELETE FROM user_documents WHERE id=? AND user_id=?", (did, user))
            rev = self._bump(user)
        self._announce(user, rev)

    # --------------------------------------------------------------------------- settings files
    def export_file(self, user: str) -> dict[str, Any]:
        """Preferences only: no accounts, records, permissions, names or tokens."""
        values = self.read(user)["values"]
        return {
            "format": FILE_FORMAT,
            "version": FILE_VERSION,
            "schema": self.reg.version,
            "exported_at": self.wall(),
            "settings": {
                k: v for k, v in sorted(values.items())
                if self.reg[k].exportable and v != self.reg[k].default
            },
            "documents": [
                {"kind": d["kind"], "name": d["name"], "data": d["data"]}
                for d in self.documents(user)
            ],
        }  # fmt: skip

    def preview_import(self, user: str, file: Any) -> dict[str, Any]:
        """What a file would change. Nothing is saved, and nothing in it is ever run."""
        try:
            check_json(file, MAX_FILE, 14)
        except (SettingError, RecursionError):
            raise invalid("invalid_file", "This file is damaged or too large") from None
        if not isinstance(file, dict):
            raise invalid("invalid_file", "This isn't a SOBA settings file")
        if file.get("format") == SHARE_FORMAT:
            file = {"format": FILE_FORMAT, "version": file.get("version"),
                    "schema": file.get("schema", 1), "settings": {},
                    "documents": [{"kind": "workspace", "name": file.get("name", "Shared"),
                                   "data": file.get("data")}]}  # fmt: skip
        if file.get("format") != FILE_FORMAT:
            raise invalid("invalid_file", "This isn't a SOBA settings file")
        version, schema = file.get("version"), file.get("schema")
        if not isinstance(version, int) or not isinstance(schema, int):
            raise invalid("invalid_file", "The file doesn't say which version it is")
        if version > FILE_VERSION or schema > self.reg.version:
            raise invalid("newer_file", "This file was made by a newer version of SOBA")
        settings, docs = file.get("settings", {}), file.get("documents", [])
        if not isinstance(settings, dict) or not isinstance(docs, list) or len(docs) > 100:
            raise invalid("invalid_file", "This file is damaged")
        skipped = [
            {"key": str(k)[:80], "why": "Not part of a settings file"}
            for k in set(file) - {"format", "version", "schema", "exported_at", "settings",
                                  "documents"}
        ]  # fmt: skip
        kept: dict[str, Any] = {}
        for k, v in settings.items():
            s = self.reg.settings.get(k)
            if s is not None and not s.exportable:
                why = (
                    "Privacy, permission and safety settings are never imported"
                    if s.sensitive
                    else "Kept on each device"
                )
                skipped.append({"key": k[:80], "why": why})
            else:
                kept[k] = v
        moved, _ = self.reg.migrate(kept, schema)
        for k in kept:
            if k not in moved and k in self.reg.settings:
                skipped.append({"key": k, "why": "The value isn't allowed"})
            elif k not in moved:
                skipped.append({"key": k[:80], "why": "This version doesn't know it"})
        now = self.read(user)
        changes = []
        for k, v in moved.items():
            s = self.reg[k]
            if k in now["unavailable"]:
                skipped.append({"key": k, "why": now["unavailable"][k]})
            elif (cur := now["values"].get(k, s.default)) != v:
                changes.append({"key": k, "label": s.label, "category": s.category, "from": cur,
                                "to": v, "hidden": s.hidden})  # fmt: skip
        good = []
        for d in docs:
            name = str(d.get("name", ""))[:60] if isinstance(d, dict) else "?"
            try:
                if not isinstance(d, dict) or set(d) - {"kind", "name", "data"}:
                    raise invalid("invalid_document", "It has parts that aren't allowed")
                data = self.check_document(str(d.get("kind")), d.get("data"))
                good.append({"kind": d["kind"], "name": self._name(name), "data": data})
            except BrokerError as e:
                skipped.append({"key": name or "?", "why": e.message})
        digest = hashlib.sha256(
            json.dumps([changes, good], sort_keys=True).encode()
        ).hexdigest()[:24]  # fmt: skip
        return {"changes": changes, "documents": good, "skipped": skipped, "preview": digest}

    def import_file(
        self, user: str, file: Any, preview: str, categories: list[str], documents: bool
    ) -> dict[str, Any]:
        """Apply a file after its preview; ``preview`` proves that nothing changed in between."""
        p = self.preview_import(user, file)
        if p["preview"] != preview:
            raise conflict(
                "preview_outdated", "Your settings changed since the preview. Look at it again"
            )
        todo = {c["key"]: c["to"] for c in p["changes"] if c["category"] in categories}
        done = self.update(user, todo) if todo else None
        with self.store.tx():
            made = [
                self.create_document(user, d["kind"], d["name"], d["data"], unique=True)
                for d in (p["documents"] if documents else [])
            ]
            self.audit(user, "settings.import", {"settings": len(todo), "documents": len(made)})
        return {
            "applied": done["applied"] if done else {},
            "documents": made,
            "rev": self._state(user)[0],
        }

    # --------------------------------------------------------------------------------- feedback
    def feedback(self, user: str, kind: str, text: str, context: dict[str, Any]) -> dict[str, Any]:
        day = self.wall() - 86_400_000
        n = self.store.row(
            "SELECT count(*) FROM feedback WHERE user_id=? AND created_at > ?", (user, day)
        )
        if n is not None and n[0] >= 20:
            raise BrokerError(429, "too_many", "That's a lot of reports today. Try tomorrow")
        fid = f"fb_{secrets.token_hex(6)}"
        self.store.execute(
            "INSERT INTO feedback VALUES (?,?,?,?,?,?)",
            (fid, user, kind, text, json.dumps(context), self.wall()),
        )
        return {"id": fid}


class SettingsRejected(BrokerError):
    """One readable reason per setting; nothing of the request was saved."""

    def __init__(self, errors: dict[str, str], status: int = 422) -> None:
        super().__init__(status, "invalid_settings", "; ".join(list(errors.values())[:3]))
        self.errors = errors
