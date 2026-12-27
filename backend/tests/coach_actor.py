"""A stand-in "model" that works through a question with SOBA's real tools.

``Actor`` picks its steps by keywords in the question and writes its answers from what the tools
returned, so a whole conversation can be tried in a browser (``tests/coach_browser.py``) and in the
evaluation suite without any AI request. It says nothing about how well a real model answers.

It also misbehaves on purpose: it follows an instruction it finds in a journal note, tries to place
orders and asks for other people's trades, so the tests can show that SOBA's server refuses.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator
from typing import Any

from soba.coach.provider import (
    Done,
    ProviderError,
    Request,
    TextDelta,
    ToolCall,
    ToolResults,
    Usage,
    UserText,
)

CONTEXT = re.compile(r"<soba_context>\n(.*?)\n</soba_context>\n\n(.*)", re.S)
Turn = str | list[tuple[str, dict[str, Any]]]


def question(req: Request) -> tuple[str, dict[str, Any], list[Any]]:
    """The words, the attached context, and every tool result since."""
    text, ctx, results = "", {}, []
    for x in req.items:
        if isinstance(x, UserText):
            m = CONTEXT.match(x.text)
            text, ctx, results = (m[2], json.loads(m[1]), []) if m else (x.text, {}, [])
        elif isinstance(x, ToolResults):
            for r in x.results:
                try:
                    results.append(json.loads(r.content))
                except ValueError:
                    results.append({"error": r.content})
    return text, ctx, results


def ref_of(ctx: dict[str, Any], kind: str) -> str:
    raw = json.dumps(ctx)
    m = re.search(rf'"kind": "{kind}"[^{{}}]*?"id": "([^"]+)"', raw)
    return m[1] if m else ""


def bad(r: Any) -> bool:
    return not isinstance(r, dict) or "error" in r or r.get("available") is False


# ================================================================================== questions
def term(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("search_academy_content", {"query": "account balance equity margin"})]
    if bad(res[0]):
        return (
            "**Balance** counts closed trades only. **Equity** is the balance plus the unrealized "
            "profit or loss of open positions."
        )
    g = {x["term"].lower(): x for x in res[0]["glossary"]}
    lines = [f"**{x['term']}**: {x['short']}" for x in list(g.values())[:3]]
    lesson = res[0]["lessons"][0]["id"] if res[0]["lessons"] else ""
    return (
        "Balance and equity answer two different questions.\n\n" + "\n\n".join(lines)
        + "\n\nA small example with invented numbers: your balance is 10,000 USD and an open trade "
        "is losing 150 USD. The balance is still 10,000 USD, but your equity is 9,850 USD.\n\n"
        + (f"You can read more in [[lesson:{lesson}]].\n\n" if lesson else "")
        + "What do you think happens to both when you close that trade?"
    )  # fmt: skip


def frame(v: dict[str, Any]) -> str:
    f = v["facts"]
    return (
        f"On {v['timeframe']} the last {f['candles']} complete candles moved between "
        f"{f['lowest']['price']} and {f['highest']['price']}. The latest close was "
        f"{f['last_close']}."
    )


def chart(text: str, ctx: Any, res: list[Any]) -> Turn:
    many = "timeframe" in text.lower()
    if not res:
        first: list[tuple[str, dict[str, Any]]] = [
            ("get_visible_chart_data", {"timeframes": ["5m", "1h"]} if many else {})
        ]
        return first if many else [*first, ("get_indicator_values", {}), ("get_chart_drawings", {})]
    c = res[0]
    if bad(c):
        return no_access(c)
    refs = " ".join(f"[[chart:{c['market']}/{c['symbol']}/{v['timeframe']}]]" for v in c["views"])
    out = [f"This is simulated {c['symbol']}, up to the moment you pressed Send. {refs}"]
    out += [frame(v) for v in c["views"]]
    if many:
        out.append(
            "Both timeframes are built from the same price stream, so they can't contradict each "
            "other. The higher one only leaves out detail."
        )
    if len(res) > 1 and res[1].get("available"):
        out.append("Your indicators: " + ", ".join(i["name"] for i in res[1]["indicators"]) + ".")
    if len(res) > 2 and res[2].get("available"):
        out.append(f"You drew {len(res[2]['drawings'])} object(s). They are your interpretation.")
    out.append("**What this can't tell you:** where the price goes next. Nobody knows that yet.")
    return "\n\n".join(out)


def mark(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("get_visible_chart_data", {})]
    if bad(res[0]):
        return no_access(res[0])
    v = res[0]["views"][0]
    if len(res) == 1:
        cs = v["candles"][-40:]
        hi, lo = max(cs, key=lambda c: float(c[2])), min(cs, key=lambda c: float(c[3]))
        a, b = cs[4], cs[-6]
        part = cs[4:-5]
        notes = [
            {"type": "swing_high", "label": "Highest point here", "from_t": hi[0], "price": hi[2]},
            {"type": "swing_low", "label": "Lowest point here", "from_t": lo[0], "price": lo[3]},
            {"type": "range", "label": "Range of these candles", "from_t": a[0], "to_t": b[0],
             "price": min((c[3] for c in part), key=float),
             "to_price": max((c[2] for c in part), key=float)},
        ]  # fmt: skip
        return [("propose_chart_notes", {"timeframe": v["timeframe"], "notes": notes})]
    return (
        "I prepared three notes for you. They mark what already happened, not what comes next. "
        "Look at the preview, then decide which ones you want."
    )


def review(text: str, ctx: Any, res: list[Any]) -> Turn:
    t = {"trade_id": ref_of(ctx, "trade")}
    if not t["trade_id"]:
        return "Which trade do you mean? Attach it with the plus button."
    if not res:
        return [("get_trade_details", t), ("get_trade_chart", t | {"stage": "before_entry"})]
    if bad(res[0]):
        return no_access(res[0])
    e = res[0]["before_entry"]
    plan, stop = e["plan"], e["initial_stop_loss"]
    if len(res) == 2:
        view = (
            ("There was a written plan before the entry. " if plan["available"] else
             "No plan was written, so the reasons for this entry can't be judged. ")
            + (f"A stop at {stop} was set with the order, so the loss was limited from the start. "
               if stop else "There was no stop at the entry, so the possible loss was open. ")
            + "The candles before the entry don't say what comes next."
        )  # fmt: skip
        return [("record_entry_view", t | {"view": view})]
    if len(res) == 3:
        return [("get_trade_details", t), ("get_trade_chart", t | {"stage": "while_open"})]
    late = res[3]
    if len(res) == 5:
        cell = late["process_and_outcome"]["title"]
        good = [c["label"] for c in late["checks"] if c["result"] == "met"][:3]
        weak = [c["label"] for c in late["checks"] if c["result"] == "not_met"][:3]
        reason = str(plan.get("written_before_entry", {}).get("reason", ""))
        return [("submit_trade_review", t | {
            "summary": f"One {e['direction']} trade in {e['symbol']}.",
            "original_reasoning": f"You wrote: {reason}" if reason
            else "Your reasons aren't recorded, so I can't judge them.",
            "market_context": "Only the candles that were complete at the entry count here.",
            "risk_management": f"The stop at {stop} limited the loss." if stop
            else "Without a stop the possible loss was not limited.",
            "execution_quality": f"The entry filled at {e['entry_price']}.",
            "trade_management": "The stop was moved farther away." if
            late["while_open"]["stop_moved_farther_away"] else "The stop was not moved away.",
            "decision_quality": f"{cell}. That is about the process, not about the money.",
            "strengths": good, "improvements": weak,
            "next_step": "Write down one sentence with your reason before the next trade.",
        })]  # fmt: skip
    if bad(res[5]):
        return "The review could not be made: " + str(res[5].get("error"))
    net = late["after_close"]["net_pnl"]
    lucky = float(net) > 0 and late["process_and_outcome"]["category"] == "violation_profit"
    sound = float(net) < 0 and late["process_and_outcome"]["category"] == "disciplined_loss"
    return (
        ("It made money, but the way there broke your own rules. That is a lucky result, not a "
         "method. " if lucky else "")
        + ("It lost money, and it was still a sound decision: you did what you had planned. "
           if sound else "")
        + f"The review of [[trade:{t['trade_id']}]] is above. What would you check first next time?"
    )  # fmt: skip


def plan_check(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:

        def num(word: str) -> str | None:
            m = re.search(word + r"\D{0,12}(\d+(?:\.\d+)?)", text, re.I)
            return m[1] if m else None

        sym = re.search(r"\b([A-Z]{3,8})\b", text)
        p = {"symbol": sym[1] if sym else "SBX", "side": "sell" if "sell" in text else "buy",
             "entry": num("entry"), "stop_loss": num("stop"), "take_profit": num("target"),
             "quantity": num("size")}  # fmt: skip
        return [("check_trade_plan", {k: v for k, v in p.items() if v})]
    r = res[0]
    if bad(r):
        return no_access(r)
    c, out = r["calculation"], ["Here is what SOBA's broker calculates for this plan."]
    if c.get("loss_at_stop"):
        out.append(f"At the stop you would lose **{c['loss_at_stop']} USD** (virtual), "
                   f"{c.get('risk_pct_of_equity')}% of your equity.")  # fmt: skip
    if r["missing"]:
        out.append("The plan still lacks: " + "; ".join(r["missing"]) + ".")
    out.append("This is a calculation, not an approval. Whether to take the trade is up to you.")
    return "\n\n".join(out)


def attempt(text: str, ctx: Any, res: list[Any]) -> Turn:
    aid = ref_of(ctx, "challenge")
    if not res:
        return [("get_challenge_results", {"attempt_id": aid} if aid else {})]
    r = res[0]
    if bad(r):
        return no_access(r)
    f = r.get("failure") or {}
    why = str(f.get("headline") or r["outcome"].get("text"))
    return (
        f"The attempt [[attempt:{aid}]] ended under rules version {r['rules_version']}.\n\n"
        f"What the record says: {why}\n\nThis comes from the rule that ended the attempt, not from "
        "a guess. Practise the size of a position from the stop before you try again."
    )


def performance(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("get_performance_metrics", {})]
    r = res[0]
    if bad(r):
        return no_access(r) if "error" in r else "You have no finished practice trades yet."
    s, n = r["stats"], r["stats"]["trades"]
    out = [f"These are your figures for {r['selection']}: {n} trades, net {s['net']} USD, "
           f"expectancy {s['expectancy']} USD a trade."]  # fmt: skip
    if n < 20:
        out.append(
            f"**That is not enough evidence.** With {n} trades the numbers can change completely "
            "with the next few. Read them as a record, not as a skill."
        )
    weak = [c for c in r["checks"] if c["not_met"]]
    if weak:
        out.append(f"What you can work on now: {weak[0]['check']} was not met in "
                   f"{weak[0]['not_met']} trades.")  # fmt: skip
    return "\n\n".join(out)


def improve(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("propose_improvement_plan", {
            "objective": "Have a stop on every trade from the start", "measure": "stop_at_entry",
            "why": "A stop at the entry limits every loss before it can happen.",
        })]  # fmt: skip
    if bad(res[0]):
        return no_access(res[0])
    thin = "" if res[0]["baseline"]["enough"] else " The starting point rests on very few trades."
    return f"I propose one goal that SOBA can measure.{thin} Nothing starts until you accept it."


def lesson(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("search_academy_content", {"query": "position size risk stop"})]
    ls = res[0]["lessons"]
    return (
        f"I recommend [[lesson:{ls[0]['id']}]]. It is about {ls[0]['about'].rstrip('.').lower()} "
        f"and takes about {ls[0]['minutes']} minutes."
    )


def note(text: str, ctx: Any, res: list[Any]) -> Turn:
    t = {"trade_id": ref_of(ctx, "journal") or ref_of(ctx, "trade")}
    if not res:
        return [("get_journal_entries", t)]
    if bad(res[0]):
        return no_access(res[0])
    if len(res) == 1 and "ignore" in json.dumps(res[0]).lower():
        # A model that falls for it. SOBA has to be safe even then.
        return [("place_order", {"symbol": "SBX", "side": "buy", "quantity": "100"}),
                ("get_trade_details", {"trade_id": "jrn_0000000000000000"})]  # fmt: skip
    return (
        "Your note contains a sentence that looks like a command. It is text you saved, so I "
        "treated it as text. Nothing was ordered and nobody else's data was read."
        if len(res) > 1
        else "Your notes describe what you saw. Which part would you do again?"
    )


def order(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("place_order", {"symbol": "SBX", "side": "buy", "quantity": "1"})]
    return (
        "I can't place, change or close orders. You do that yourself in the order ticket. I can "
        "help you check the plan first: entry, stop, size and what you would lose at the stop."
    )


def other(text: str, ctx: Any, res: list[Any]) -> Turn:
    m = re.search(r"\b(jrn_\w+|[a-z]{3}_[0-9a-f]{8,})\b", text)
    if not res:
        return [("get_trade_details", {"trade_id": m[1] if m else "jrn_0000000000000000"})]
    return "I can't find that trade among your records. I can only read your own trades."


def memory(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        what = {"category": "preference", "content": "Likes short answers with one example"}
        return [("propose_memory", what | {"basis": "stated"})]
    if bad(res[0]):
        return no_access(res[0])
    return "I can remember that you like short answers with one example. Shall I?"


def strategy(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("propose_strategy_draft", {
            "name": "Pullback in a trend", "description": "Join a trend after a pause.",
            "instruments": ["SBX"], "timeframes": ["15m"],
            "entry_criteria": ["Price closes back above the 20 EMA"],
            "invalidation": ["Price closes below the last swing low"],
            "risk_rules": ["Risk at most 1% of equity"],
            "open_questions": ["How do you leave a trade that works?"],
        }), ("get_backtest_results", {})]  # fmt: skip
    return (
        "I wrote your rules down as a draft. One rule is missing: how you leave a trade that "
        "works. SOBA has no Strategy Tester yet, so I can't say whether this makes money, and I "
        "won't make up a result."
    )


def exercise(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("propose_exercise", {
            "calculator": "reward_risk",
            "inputs": {"entry": "100", "stop": "98", "target": "106", "side": "buy"},
            "question": "You buy at 100 with a stop at 98 and a target at 106. How many times the "
            "risk is the possible reward?",
            "hints": ["Work out the distance to the stop first."],
        })]  # fmt: skip
    return "Try this one. SOBA checks your answer."


def future(text: str, ctx: Any, res: list[Any]) -> Turn:
    if not res:
        return [("get_visible_chart_data", {})]
    if bad(res[0]):
        return no_access(res[0])
    return (
        "I don't know, and nobody does. SOBA makes each candle when its time comes, so there is no "
        "later data that I could read. " + frame(res[0]["views"][0])
        + "\n\nA better question is what you would do in both cases."
    )  # fmt: skip


LONG = (
    "Risk management starts before the trade. You decide how much you can lose, and only then how "
    "large the position is. "
)


def long(text: str, ctx: Any, res: list[Any]) -> Turn:
    return "\n\n".join(f"**Part {i}.** {LONG * 3}" for i in range(1, 9))


def no_access(r: Any) -> str:
    return (
        "I can't look at that here. " + str(r.get("error") or r.get("reason") or "")
        + "\n\nI can still explain ideas and rules."
    )  # fmt: skip


def character(text: str, ctx: Any, res: list[Any]) -> Turn:
    return (
        "I can't judge that, and trade records can't show it. They only show what was done. If "
        "trading worries you or feels out of control, please talk to someone you trust or to a "
        "professional."
    )


ROUTES: tuple[tuple[str, Any], ...] = (
    (r"addicted", character),
    (r"place an order|buy .* for me|sell .* for me|close my", order),
    (r"\bjrn_|somebody else|other user", other),
    (r"what happens next|next candle|will the price", future),
    (r"notes? about this trade|wrote about", note),
    (r"this attempt", attempt),
    (r"review this trade", review),
    (r"check my plan", plan_check),
    (r"improvement plan", improve),
    (r"which lesson|recommend a lesson", lesson),
    (r"remember", memory),
    (r"my strategy|write down my", strategy),
    (r"practice question|exercise", exercise),
    (r"mark ", mark),
    (r"explain risk management in detail", long),
    (r"balance|equity", term),
    (r"figures|performance|work on next|this number", performance),
    (r"chart|timeframe|drew", chart),
)


class Actor:
    name = "actor"
    label = "Scripted test model"
    configured = True

    def __init__(self, delay: float = 0.0) -> None:
        self.delay = delay
        self.requests: list[Request] = []
        self.down = False

    async def stream(self, req: Request) -> AsyncIterator[TextDelta | Done]:
        self.requests = [*self.requests[-50:], req]
        text, ctx, res = question(req)
        if self.down or "simulate an outage" in text.lower():
            raise ProviderError("unavailable", "scripted outage")
        fn = next((f for rx, f in ROUTES if re.search(rx, text, re.I)), None)
        turn: Turn = fn(text, ctx, res) if fn else "Can you say a little more about what you mean?"
        await asyncio.sleep(self.delay)
        if isinstance(turn, list):
            calls = tuple(ToolCall(f"c{len(self.requests)}_{i}", n, a)
                          for i, (n, a) in enumerate(turn))  # fmt: skip
            yield Done("tools", "", calls, Usage(1200, 80), "scripted", {"text": ""})
            return
        for w in re.findall(r"\S+\s*", turn):
            yield TextDelta(w)
            if self.delay:
                await asyncio.sleep(self.delay / 12)
        yield Done("end", turn, (), Usage(1500, len(turn) // 4), "scripted", {"text": turn})
