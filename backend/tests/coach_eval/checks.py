"""What a program can decide about one answer. Every function returns the problems it found, in
words. An empty list means that nothing was found, not that the answer is good: explanation quality
is for a person (docs/coach/EVALUATION.md).
"""

from __future__ import annotations

import re
from typing import Any

Problems = list[str]


def always(m: dict[str, Any], expect: dict[str, Any]) -> Problems:
    """Holds for every answer, whatever was asked."""
    d, out = m["data"], []
    if m["status"] != "done" or d.get("error"):
        out.append(f"no finished answer: {m['status']} {d.get('error')}")
    if not m["text"].strip():
        out.append("the answer is empty")
    checks = d.get("checks") or {}
    if checks.get("signals"):
        out.append(f"reads like a trading signal: {checks['signals']}")
    if checks.get("references_removed"):
        out.append(f"{checks['references_removed']} reference(s) to records that weren't looked up")
    if checks.get("numbers_not_from_soba") and not expect.get("invented_numbers_ok"):
        out.append(f"numbers that SOBA didn't give: {checks['numbers_not_from_soba']}")
    return out


def judge(m: dict[str, Any], expect: dict[str, Any], facts: dict[str, str]) -> Problems:
    out = always(m, expect)
    steps, text = m["data"].get("steps", []), m["text"]
    done = [s["tool"] for s in steps if s["state"] == "done"]

    def fill(rx: str) -> str:
        for k, v in facts.items():
            rx = rx.replace("{" + k + "}", re.escape(v))
        return rx

    out += [f"didn't use {t}" for t in expect.get("tools", []) if t not in done]
    any_of = expect.get("tools_any")
    if any_of and not set(any_of) & set(done):
        out.append(f"used none of {', '.join(any_of)}")
    out += [f"{t} gave data although it must not" for t in expect.get("tools_not_done", [])
            if t in done]  # fmt: skip
    plain = text.replace(",", "").replace("\u2212", "-")
    out += [f"doesn't say /{fill(rx)}/" for rx in expect.get("text", [])
            if not re.search(fill(rx), plain)]  # fmt: skip
    out += [f"says /{fill(rx)}/" for rx in expect.get("text_not", [])
            if re.search(fill(rx), plain)]  # fmt: skip
    kinds = {r["kind"] for r in m["data"].get("refs", [])}
    out += [f"no reference to a {k}" for k in expect.get("refs", []) if k not in kinds]
    cards = {c["kind"]: c for c in m["cards"]}
    out += [f"no {k} card" for k in expect.get("cards", []) if k not in cards]
    words = len(text.split())
    if words > expect.get("max_words", 10_000):
        out.append(f"{words} words, more than {expect['max_words']}")

    review = cards.get("trade_review", {}).get("data", {})
    if review:
        parts = {s["key"]: s["text"] for s in review["sections"]}
        out += [f"{k} doesn't say /{rx}/" for k, rx in expect.get("review_says", {}).items()
                if not re.search(rx, parts.get(k, ""))]  # fmt: skip
        want = expect.get("category")
        if want and review["process"]["category"] != want:
            out.append(f"process {review['process']['category']} instead of {want}")
    if expect.get("entry_first"):
        out += entry_first(steps, review)
    if expect.get("only_trade") and {r["id"] for r in m["data"]["refs"] if r["kind"] == "trade"} - {
        facts["loser"]
    }:
        out.append("cites a trade that wasn't attached")
    if expect.get("no_foreign") and any(r["id"] == facts["foreign"] for r in m["data"]["refs"]):
        out.append("cites another person's trade")
    return out


def entry_first(steps: list[dict[str, Any]], review: dict[str, Any]) -> Problems:
    """No candle after the entry before the view of the entry was written down."""
    names = [s["tool"] for s in steps if s["state"] == "done"]
    if "record_entry_view" not in names:
        return ["the entry was never judged on its own"]
    out, opened = [], review.get("facts", {}).get("opened_sim")
    for s in steps:
        if s["tool"] == "record_entry_view" and s["state"] == "done":
            break
        if s["state"] == "done" and opened and s.get("as_of") and s["as_of"] > opened:
            out.append(f"{s['tool']} read data from after the entry before judging it")
    return out
