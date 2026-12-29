"""The settings registry: one typed definition per setting (``registry.json``).

The page builds its settings pages, search and quick settings from the same file, and the server
checks every value against it, so a setting can't exist in one place only.

* ``scope`` "account": saved on the server and synchronized. "device": stays in the browser; the
  server refuses to store it.
* ``owner``: the value belongs to another part of SOBA (the journal, the coach, ...), which keeps
  and checks it. The settings system reads and writes it there and stores no copy.
* ``sensitive``: never optimistic, never exported or imported, conflicts are always reported.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PATH = Path(__file__).parent / "registry.json"
TYPES = {"toggle", "select", "multi", "number", "color", "text", "time", "timezone", "json"}
HEX = re.compile(r"^#[0-9a-f]{6}$")
TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
BAD_KEYS = {"__proto__", "constructor", "prototype"}
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


class SettingError(ValueError):
    """A value that doesn't fit its setting, in words for the person."""


def check_json(value: Any, max_bytes: int, depth: int = 10) -> Any:
    """Plain data only: bounded size and depth, no keys that could change a page's objects."""

    def walk(v: Any, left: int) -> None:
        if left < 0:
            raise SettingError("is nested too deeply")
        if isinstance(v, dict):
            for k, x in v.items():
                if not isinstance(k, str) or k in BAD_KEYS or len(k) > 120:
                    raise SettingError("contains a name that isn't allowed")
                walk(x, left - 1)
        elif isinstance(v, list):
            for x in v:
                walk(x, left - 1)
        elif isinstance(v, float) and not math.isfinite(v):
            raise SettingError("contains a number that isn't allowed")
        elif not isinstance(v, (str, int, float, bool, type(None))):
            raise SettingError("contains something that isn't allowed")

    walk(value, depth)
    if len(json.dumps(value)) > max_bytes:
        raise SettingError(f"is too large (at most {max_bytes // 1000} KB)")
    return value


@dataclass(frozen=True, slots=True)
class Setting:
    id: str
    category: str
    type: str
    default: Any
    label: str
    scope: str
    apply: str
    owner: str = "settings"
    field: str = ""
    options: tuple[tuple[Any, str], ...] = ()
    nullable: bool = False
    min: float | None = None
    max: float | None = None
    max_bytes: int = 0
    max_length: int = 100
    sensitive: bool = False
    workspace: bool = False
    template: bool = False
    hidden: bool = False
    portable: bool = True
    also: tuple[str, ...] = ()

    @property
    def exportable(self) -> bool:
        return self.portable and not self.sensitive and self.scope == "account"

    def check(self, v: Any) -> Any:
        """The clean value, or :class:`SettingError`."""
        t = self.type
        if t == "toggle":
            if not isinstance(v, bool):
                raise SettingError("must be on or off")
            return v
        if t == "select":
            for o, _ in self.options:
                if type(o) is bool or type(v) is bool:
                    continue
                if o == v and isinstance(o, str) == isinstance(v, str):
                    return o
            raise SettingError("isn't one of the choices")
        if t == "multi":
            allowed = [o for o, _ in self.options]
            if not isinstance(v, list) or any(x not in allowed for x in v):
                raise SettingError("contains something that isn't one of the choices")
            return list(dict.fromkeys(v))
        if t == "number":
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise SettingError("must be a number")
            if (self.min is not None and v < self.min) or (self.max is not None and v > self.max):
                raise SettingError(f"must be between {self.min:g} and {self.max:g}")
            return v
        if t == "color":
            if v == "" and self.nullable:
                return v
            if not isinstance(v, str) or not HEX.match(v.lower()):
                raise SettingError("must be a color like #ff7a1a")
            return v.lower()
        if t == "time":
            if not isinstance(v, str) or not TIME.match(v):
                raise SettingError("must be a time like 22:00")
            return v
        if t == "timezone":
            if v == "" and self.nullable:
                return v
            try:
                if not isinstance(v, str) or len(v) > 60:
                    raise ValueError
                ZoneInfo(v)
            except (ZoneInfoNotFoundError, ValueError, OSError):
                raise SettingError("isn't a known time zone") from None
            return v
        if t == "json":
            if not isinstance(v, dict):
                raise SettingError("must be an object")
            return check_json(v, self.max_bytes)
        if not isinstance(v, str) or len(v) > self.max_length or CONTROL.search(v):
            raise SettingError(f"must be a short text (at most {self.max_length} characters)")
        return v


# Changes a stored set of values from one version of the registry to the next one:
# version -> function(values). Values of settings that no longer exist are dropped afterwards.
Migration = Callable[[dict[str, Any]], dict[str, Any]]


@dataclass(slots=True)
class Registry:
    version: int
    settings: dict[str, Setting]
    raw: dict[str, Any]
    migrations: dict[int, Migration] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path = PATH) -> Registry:
        return cls.from_dict(json.loads(path.read_text()))

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> Registry:
        out: dict[str, Setting] = {}
        for s in raw["settings"]:
            if s["id"] in out:
                raise ValueError(f"setting {s['id']} is defined twice")
            if s["type"] not in TYPES or s["category"] not in raw["categories"]:
                raise ValueError(f"setting {s['id']} has an unknown type or category")
            x = Setting(
                id=s["id"], category=s["category"], type=s["type"], default=s["default"],
                label=s["label"], scope=s["scope"], apply=s["apply"],
                owner=s.get("owner", "settings"), field=s.get("field", ""),
                options=tuple((o[0], o[1]) for o in s.get("options", [])),
                nullable="nullable" in s, min=s.get("min"), max=s.get("max"),
                max_bytes=s.get("max_bytes", 0), max_length=s.get("max_length", 100),
                sensitive=s.get("sensitive", False), workspace=s.get("workspace", False),
                template=s.get("template", False), hidden=s.get("hidden", False),
                portable=s.get("portable", True), also=tuple(s.get("also", ())),
            )  # fmt: skip
            x.check(x.default)  # a default that breaks its own rule is a bug
            out[x.id] = x
        return cls(int(raw["version"]), out, raw)

    def __getitem__(self, key: str) -> Setting:
        return self.settings[key]

    def __contains__(self, key: object) -> bool:
        return key in self.settings

    def migrate(self, values: dict[str, Any], version: int) -> tuple[dict[str, Any], list[str]]:
        """Bring values saved by ``version`` up to date. What can't be kept is named in words and
        falls back to its default; everything else stays exactly as it was."""
        issues: list[str] = []
        cur = dict(values)
        for v in range(version, self.version):
            step = self.migrations.get(v)
            if step is None:
                continue
            try:
                cur = step(dict(cur))
            except Exception:
                issues.append(f"The update from settings version {v} could not be applied fully.")
        out: dict[str, Any] = {}
        for k, val in cur.items():
            s = self.settings.get(k)
            if s is None:
                issues.append(f"{k} doesn't exist any more.")
                continue
            try:
                out[k] = s.check(val)
            except SettingError as e:
                issues.append(f"{s.label} {e}; the default is used.")
        return out, issues
