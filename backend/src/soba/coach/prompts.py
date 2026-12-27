"""The coach's instructions, in layers, from versioned files.

1. ``core.md``: the same for everybody. 2. the section of the mode. Both are SOBA's own text, so
they can be cached. 3. the situation: depth, style, assistance level, time. It is built only from
SOBA's own fixed words and numbers. What a person typed (memory, goals, notes, attachments) never
goes into the instructions: it is sent as marked data next to the question.
"""

from __future__ import annotations

import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from soba.coach.modes import MODES, tools_of
from soba.coach.tools import REGISTRY

VERSION = "2026.12-1"
DIR = Path(__file__).parent / "content" / "prompts"


@lru_cache(maxsize=1)
def _files() -> dict[str, str]:
    return {f: (DIR / f"{f}.md").read_text() for f in ("core", "modes", "styles")}


@lru_cache(maxsize=8)
def _sections(name: str) -> dict[str, str]:
    parts = re.split(r"(?m)^## (\w+)\n", _files()[name])
    return {k: v.strip() for k, v in zip(parts[1::2], parts[2::2], strict=True)}


@lru_cache(maxsize=1)
def fingerprint() -> str:
    """Version plus a hash of every instruction and tool description, stored with each answer."""
    tools = [REGISTRY[t].spec for m in MODES for t in tools_of(m)]
    raw = json.dumps([_files(), [(t.name, t.description, t.schema) for t in tools]], sort_keys=True)
    return f"{VERSION}+{hashlib.sha256(raw.encode()).hexdigest()[:8]}"


def instructions(mode: str) -> str:
    return f"{_files()['core'].strip()}\n\n# Mode: {MODES[mode].title}\n{_sections('modes')[mode]}"


def situation(
    prefs: dict[str, Any], level: str, allowed: dict[str, bool], page: dict[str, Any], today: str
) -> str:
    s = _sections("styles")
    yes = [k for k, v in allowed.items() if v] or ["nothing"]
    no = [k for k, v in allowed.items() if not v] or ["nothing"]
    lines = [
        s[prefs["depth"]],
        s[prefs["style"]],
        s[level],
        f"The user allows you to read: {', '.join(yes)}. Not allowed: {', '.join(no)}. Records "
        "they attached are allowed.",
        f"Practice date: {today}.",
    ]
    if page.get("symbol"):  # checked against SOBA's own lists before it gets here
        lines.append(f"On screen: {page['symbol']}, {page.get('tf') or '1m'}.")
    return "\n".join(lines)


def user_turn(text: str, context: dict[str, Any]) -> str:
    """The question, with what belongs to it as marked data in front."""
    used = {k: v for k, v in context.items() if v}
    if not used:
        return text
    # "<" can't close the block early, whatever somebody typed into a note.
    raw = json.dumps(used, ensure_ascii=False, default=str).replace("<", "\\u003c")
    return f"<soba_context>\n{raw}\n</soba_context>\n\n{text}"
