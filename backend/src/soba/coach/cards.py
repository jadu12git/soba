"""Everything the coach may *propose*, and what happens when you say yes.

The model fills in a typed form (a tool). SOBA checks it against real records, adds the numbers
itself and stores a card. Nothing else changes. Only ``Cards.decide()``, called by your click, does
something: starts a plan, saves a memory, adds a strategy to the playbook. Chart notes are applied
by your page to your own drawings, where undo works.

There is no card that places, changes or closes an order, and no code here that could.
"""

from __future__ import annotations

import json
import re
import secrets
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Annotated, Any, Literal

from pydantic import Field

from soba.academy import calculators
from soba.coach import candles, safety
from soba.coach.measures import MEASURES
from soba.coach.tools import Ctx, Denied, In, Out, ref, tool
from soba.coach.tools_chart import Tf, chart_view
from soba.coach.tools_records import TradeId, entry_of, later_stage, plan_part, trade_label
from soba.journal import text as tx
from soba.market.candles import Timeframe

if TYPE_CHECKING:
    from soba.coach.service import Coach

Line = Annotated[str, Field(min_length=2, max_length=300)]
Para = Annotated[str, Field(min_length=2, max_length=900)]
SECTIONS = (
    ("summary", "Trade summary"),
    ("original_reasoning", "Original reasoning"),
    ("market_context", "Market context"),
    ("risk_management", "Risk management"),
    ("execution_quality", "Execution quality"),
    ("trade_management", "Trade management"),
    ("decision_quality", "Decision quality"),
)


class Cards:
    def __init__(self, svc: Coach) -> None:
        self.svc = svc
        self.store = svc.store

    def create(self, ctx: Ctx, kind: str, data: dict[str, Any], status: str = "open") -> Any:
        cid = f"crd_{secrets.token_hex(8)}"
        self.store.execute(
            "INSERT INTO coach_cards VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, NULL)",
            (cid, ctx.user, ctx.conversation, ctx.message, kind, status, json.dumps(data),
             self.svc.wall()),
        )  # fmt: skip
        self.svc.audit(ctx.user, ctx.run, "card", {"id": cid, "kind": kind})
        return self.get(ctx.user, cid)

    @staticmethod
    def json(r: Any) -> dict[str, Any]:
        data = json.loads(r["data"])
        if r["kind"] == "exercise" and r["status"] == "open":
            data.pop("answer", None)  # the page learns the answer when you have given yours
            data.pop("steps", None)
        return {
            "id": r["id"],
            "kind": r["kind"],
            "status": r["status"],
            "data": data,
            "result": json.loads(r["result"]),
            "created_at": r["created_at"],
            "decided_at": r["decided_at"],
        }

    def _row(self, user: str, cid: str) -> Any:
        r = self.store.row("SELECT * FROM coach_cards WHERE id = ? AND user_id = ?", (cid, user))
        if r is None:
            raise tx.not_found("card")
        return r

    def get(self, user: str, cid: str) -> dict[str, Any]:
        return self.json(self._row(user, cid))

    def of_message(self, mid: str) -> list[dict[str, Any]]:
        rows = self.store.rows(
            "SELECT * FROM coach_cards WHERE message_id = ? ORDER BY rowid", (mid,)
        )
        return [self.json(r) for r in rows]

    def _close(self, user: str, cid: str, status: str, result: dict[str, Any]) -> dict[str, Any]:
        """Only an open card can be decided, and only once."""
        cur = self.store.execute(
            "UPDATE coach_cards SET status = ?, result = ?, decided_at = ? WHERE id = ? AND "
            "user_id = ? AND status = 'open'",
            (status, json.dumps(result), self.svc.wall(), cid, user),
        )
        if cur.rowcount != 1:
            raise tx.JournalError(409, "already_decided", "You already decided about this")
        self.svc.audit(user, None, "decision", {"id": cid, "status": status})
        return self.get(user, cid)

    def decide(
        self, user: str, cid: str, accept: bool, changes: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        r = self._row(user, cid)
        kind, data = r["kind"], json.loads(r["data"])
        if kind not in ("plan", "memory", "strategy", "chart_notes", "community"):
            raise tx.JournalError(409, "nothing_to_decide", "There is nothing to accept here")
        if not accept:
            return self._close(user, cid, "dismissed", {})
        changes = changes or {}
        with self.store.tx():  # the card and its effect belong together
            result: dict[str, Any] = {}
            if kind == "plan":
                keep = ("objective", "measure", "target_pct", "trades", "review_days", "practice",
                        "why", "lesson", "challenge")  # fmt: skip
                body = {k: data[k] for k in keep if k in data} | changes
                result = {"plan_id": self.svc.plans.accept(user, body)}
            elif kind == "memory":
                m = self.svc.privacy.add_memory(
                    user,
                    changes.get("category", data["category"]),
                    changes.get("content", data["content"]),
                    "coach",
                    "stated" if "content" in changes else data["basis"],
                    data["refs"],
                )
                result = {"memory_id": m["id"]}
            elif kind == "strategy":
                body = {k: v for k, v in data["fields"].items() if v} | changes
                t = self.svc.journal.save_template(user, "setup", body)
                result = {"setup_id": t["id"], "name": t["name"]}
            elif kind == "chart_notes":
                ids = changes.get("ids", [n["id"] for n in data["notes"]])
                known = {n["id"] for n in data["notes"]}
                if not isinstance(ids, list) or not ids or not set(ids) <= known:
                    raise tx.invalid("Choose at least one of the proposed notes")
                result = {"applied": ids}
            elif kind == "community":
                if self.svc.community is None:
                    raise tx.JournalError(503, "unavailable", "The community isn't available now")
                draft = {k: data[k] for k in ("type", "title", "body")}
                saved = self.svc.community.posts.save_draft(user, draft, ai=True)
                result = {"draft_id": saved["id"]}
            return self._close(user, cid, "accepted", result)

    def answer(self, user: str, cid: str, value: str) -> dict[str, Any]:
        """An exercise: graded by SOBA against its own calculation, never by the model."""
        r = self._row(user, cid)
        if r["kind"] != "exercise":
            raise tx.JournalError(409, "no_exercise", "This isn't an exercise")
        data = json.loads(r["data"])
        try:
            given = Decimal(str(value).strip().replace(",", "").rstrip("%"))
        except InvalidOperation:
            raise tx.invalid("Answer with a number") from None
        if not given.is_finite():
            raise tx.invalid("Answer with a number")
        right = Decimal(data["answer"])
        ok = abs(abs(given) - abs(right)) <= max(abs(right) / 100, Decimal("0.01"))
        return self._close(
            user, cid, "answered",
            {"given": str(given), "correct": ok, "answer": data["answer"], "steps": data["steps"]},
        )  # fmt: skip


# --------------------------------------------------------------------------------- trade review
class TradeReviewIn(In):
    trade_id: TradeId
    summary: Para
    original_reasoning: Para
    market_context: Para
    risk_management: Para
    execution_quality: Para
    trade_management: Para
    decision_quality: Para
    strengths: Annotated[list[Line], Field(max_length=4)]
    improvements: Annotated[list[Line], Field(max_length=3)]
    next_step: Line
    lesson_id: Annotated[str, Field(max_length=80)] | None = None


@tool("records", "Checking the review", TradeReviewIn, ("trades",))
def submit_trade_review(ctx: Ctx, a: TradeReviewIn) -> Out:
    """The finished review of one trade, shown as a card with SOBA's own figures beside it. Possible
    after you have read all stages of the trade. ``decision_quality`` judges the process and not the
    result; ``market_context`` uses only what was visible at the entry; ``original_reasoning``
    quotes the user's plan. ``lesson_id`` must come from search_academy_content. Don't repeat the
    review in your answer: add one or two sentences and, if useful, one question."""
    if a.trade_id not in ctx.entry_views:
        raise Denied("entry_first", "Write your view of the entry first (record_entry_view).")
    e = entry_of(ctx, a.trade_id)
    f, rest = e["facts"], later_stage(ctx, e)
    texts = {k: getattr(a, k) for k, _ in SECTIONS}
    whole = " ".join([*texts.values(), *a.strengths, *a.improvements, a.next_step])
    bad = safety.signals(whole) + safety.hindsight(whole)
    if bad:
        raise Denied("invalid", "Rewrite without: " + "; ".join(bad))
    plan = plan_part(ctx, e)
    if not plan["available"]:
        texts["original_reasoning"] = (
            "You didn't write a plan before this trade, so your reasons aren't recorded."
            if e["plan"] is None
            else "The coach wasn't allowed to read your plan."
        )
    elif not plan["written_before_entry"].get("reason"):
        texts["original_reasoning"] = "Your plan doesn't say why you wanted this trade."
    lesson = None
    if a.lesson_id:
        if not ctx.svc.academy.cat.published(a.lesson_id):
            raise Denied("not_found", f"There is no published lesson {a.lesson_id!r}.")
        lesson = {"id": a.lesson_id, "title": ctx.svc.academy.cat.lessons[a.lesson_id].title}
    card = ctx.svc.cards.create(
        ctx,
        "trade_review",
        {
            "trade_id": a.trade_id,
            "title": trade_label(f),
            "facts": {k: f[k] for k in ("symbol", "direction", "quantity", "entry_price",
                                        "exit_price", "exit_reason", "opened_sim", "closed_sim",
                                        "gross_pnl", "commission", "financing", "net_pnl",
                                        "planned_risk", "r_multiple", "initial_stop_loss")},
            "process": rest["process_and_outcome"],
            "checks": rest["checks"],
            "entry_view": ctx.entry_views[a.trade_id],
            "sections": [{"key": k, "title": t, "text": texts[k]} for k, t in SECTIONS],
            "strengths": a.strengths,
            "improvements": a.improvements,
            "next_step": a.next_step,
            "lesson": lesson,
        },
        "info",
    )  # fmt: skip
    return Out({"shown": True}, [ref("trade", a.trade_id, trade_label(f))], card=card)


# ---------------------------------------------------------------------------------- chart notes
Price = Annotated[str, Field(max_length=24, pattern=r"^\d+(\.\d+)?$")]


class Note(In):
    type: Literal["swing_high", "swing_low", "support_zone", "resistance_zone", "range",
                  "trendline", "breakout", "volatility", "candle", "text"]  # fmt: skip
    label: Annotated[str, Field(min_length=2, max_length=80)]
    from_t: int
    to_t: int | None = None
    price: Price | None = None
    to_price: Price | None = None


class NotesIn(In):
    timeframe: Tf
    notes: Annotated[list[Note], Field(min_length=1, max_length=8)]


POINT = ("swing_high", "swing_low", "candle", "text")


@tool("live", "Checking the chart notes", NotesIn, ("chart",))
def propose_chart_notes(ctx: Ctx, a: NotesIn) -> Out:
    """Propose educational notes on the attached chart. The user sees a preview and decides.
    Use only times (``t``) and prices of candles you read with get_visible_chart_data on the same
    timeframe: swing_high / swing_low / candle: from_t and the price at that candle; support_zone,
    resistance_zone, range, breakout, volatility: from_t, to_t, price (lower) and to_price (upper);
    trendline: from_t, price, to_t, to_price, each touching its candle; text: from_t, price. Labels
    describe what happened. Targets, forecasts, arrows and entries are refused."""
    rt, sym, _ = chart_view(ctx)
    tf, spec = Timeframe.parse(a.timeframe), rt.specs[sym]
    cs = candles.closed(rt, sym, tf, ctx.cutoff(rt), 500)
    by_t = {c.t: c for c in cs}
    out, wrong = [], []
    for i, n in enumerate(a.notes, 1):

        def no(why: str, i: int = i) -> None:
            wrong.append(f"note {i}: {why}")

        end = n.to_t if n.to_t is not None else n.from_t
        if n.from_t not in by_t or end not in by_t:
            no("its times aren't complete candles of this chart")
            continue
        if n.price is None or (n.type not in POINT and (n.to_price is None or end <= n.from_t)):
            no("it needs both prices and two different times, in order")
            continue
        try:
            p1 = spec.price_format.to_ticks(n.price)
            p2 = spec.price_format.to_ticks(n.to_price) if n.to_price else p1
        except ValueError:
            no("its price isn't on this instrument's price grid")
            continue
        first, last = by_t[n.from_t], by_t[end]
        seen = [c for c in cs if n.from_t <= c.t <= end]
        if n.type == "swing_high" and p1 != first.h:
            no("the price isn't that candle's high")
        elif n.type == "swing_low" and p1 != first.l:
            no("the price isn't that candle's low")
        elif n.type in ("candle", "text") and not first.l <= p1 <= first.h:
            no("the price is outside that candle")
        elif n.type == "trendline" and not (
            first.l <= p1 <= first.h and last.l <= p2 <= last.h
        ):  # fmt: skip
            no("its ends don't touch the candles")
        elif n.type not in (*POINT, "trendline") and not (
            min(c.l for c in seen) <= p1 < p2 <= max(c.h for c in seen)
        ):
            no("its prices were never reached between its times")
        elif bad := safety.signals(n.label):
            no("its label reads like a signal: " + "; ".join(bad))
        else:
            f = spec.price_format.format
            out.append({"id": f"n{i}", "type": n.type, "label": tx.line(n.label, "label", 80),
                        "from_t": n.from_t, "to_t": end, "price": f(p1),
                        "to_price": f(p2)})  # fmt: skip
    if wrong:
        raise Denied("invalid", "Nothing was proposed. Correct: " + "; ".join(wrong))
    card = ctx.svc.cards.create(
        ctx,
        "chart_notes",
        {"market": rt.market_id, "instance": rt.seed_commitment, "symbol": sym,
         "timeframe": tf.code, "notes": out},
    )  # fmt: skip
    return Out({"shown": True, "applied": False, "note": "The user decides."}, card=card)


# --------------------------------------------------------------------------------- development
class PlanIn(In):
    objective: Line
    measure: Literal[
        "risk_within_limit", "stop_at_entry", "stop_not_widened", "no_rule_warnings",
        "exit_by_plan", "plan_recorded", "review_completed",
    ]  # fmt: skip
    why: Line
    target_pct: Annotated[int, Field(ge=50, le=100)] = 80
    trades: Annotated[int, Field(ge=5, le=50)] = 10
    review_days: Annotated[int, Field(ge=3, le=60)] = 14
    practice: Annotated[str, Field(max_length=400)] | None = None
    lesson: Annotated[str, Field(max_length=80)] | None = None
    challenge: Annotated[str, Field(max_length=80)] | None = None


@tool("records", "Measuring where you start", PlanIn, ("trades",))
def propose_improvement_plan(ctx: Ctx, a: PlanIn) -> Out:
    """Propose one measurable goal. SOBA measures the baseline itself and adds a lesson, a practice
    and a challenge when you leave them out. Prefer the most serious risk problem with evidence over
    the most expensive one, and one goal over several. Nothing starts until the user accepts."""
    ctx.need("trades")
    body = {k: v for k, v in a.model_dump().items() if v is not None}
    if bad := safety.signals(f"{a.objective} {a.why} {a.practice or ''}"):
        raise Denied("invalid", "Rewrite without: " + "; ".join(bad))
    p = ctx.svc.plans.proposal(ctx.user, body)
    refs = [ref("trade", t, "A trade behind the baseline") for t in p["baseline"]["missed"][-5:]]
    card = ctx.svc.cards.create(ctx, "plan", p)
    return Out(
        {"shown": True, "active": False, "baseline": p["baseline"],
         "note": "The user must accept it. If ``enough`` is false, say the baseline is thin."},
        refs, card=card,
    )  # fmt: skip


class MemoryIn(In):
    category: Literal["goal", "preference", "difficulty", "strategy", "progress"]
    content: Line
    basis: Literal["stated", "records"]


SENSITIVE = re.compile(
    r"\b(password|passcode|iban|credit card|card number|social security|diagnos\w*|"
    r"depress\w*|adhd|bipolar|anxiety disorder|addict\w*|salary|net worth|religio\w*)\b|\d{9,}",
    re.IGNORECASE,
)


@tool("general", "Preparing a note to remember", MemoryIn, ("memory",))
def propose_memory(ctx: Ctx, a: MemoryIn) -> Out:
    """Propose one short fact to remember for later conversations: a learning goal, how the user
    likes explanations, something they find difficult. Only what they said (``stated``) or what a
    tool showed (``records``). Never feelings, health, real money or guesses about character. It is
    saved only when the user agrees. Use it rarely."""
    ctx.need("memory")
    if not ctx.svc.privacy.prefs(ctx.user)["memory_on"]:
        raise Denied("permission", "The user turned coaching memory off.", scope="memory")
    if SENSITIVE.search(a.content):
        raise Denied("invalid", "This is too personal to remember.")
    known = {m["content"].lower() for m in ctx.svc.privacy.memories(ctx.user)}
    if a.content.strip().lower() in known:
        return Out({"shown": False, "reason": "This is already remembered."})
    data = a.model_dump() | {"refs": list(ctx.refs.values())[:5] if a.basis == "records" else []}
    return Out(
        {"shown": True, "saved": False}, card=ctx.svc.cards.create(ctx, "memory", data)
    )  # fmt: skip


Items = Annotated[list[Line], Field(max_length=12)]


class DraftIn(In):
    name: Annotated[str, Field(min_length=2, max_length=60)]
    description: Annotated[str, Field(max_length=900)] = ""
    instruments: Annotated[list[Annotated[str, Field(max_length=12)]], Field(max_length=12)] = (
        Field(default_factory=list)
    )
    timeframes: Annotated[list[Tf], Field(max_length=5)] = Field(default_factory=list)
    market_conditions: Annotated[str, Field(max_length=600)] = ""
    entry_criteria: Items = Field(default_factory=list)
    confirmation: Items = Field(default_factory=list)
    invalidation: Items = Field(default_factory=list)
    exit_criteria: Items = Field(default_factory=list)
    risk_rules: Items = Field(default_factory=list)
    open_questions: Items = Field(default_factory=list)


NEEDED = {
    "entry_criteria": "when to enter",
    "invalidation": "what shows the idea is wrong",
    "exit_criteria": "when to leave",
    "risk_rules": "how much to risk",
}


@tool("records", "Preparing a strategy draft", DraftIn, ("journal",))
def propose_strategy_draft(ctx: Ctx, a: DraftIn) -> Out:
    """Write the user's strategy down as clear rules. Use their rules, not yours: leave a field
    empty when they didn't say it and add a question to ``open_questions``. It goes to the playbook
    only when they accept. A documented strategy isn't a tested one: say so."""
    fields = a.model_dump()
    questions = fields.pop("open_questions")
    missing = [v for k, v in NEEDED.items() if not fields[k]]
    card = ctx.svc.cards.create(
        ctx, "strategy", {"fields": fields, "missing": missing, "questions": questions}
    )
    return Out({"shown": True, "saved": False, "missing": missing}, card=card)


# ------------------------------------------------------------------------------------ exercises
ANSWERS = {  # calculator -> (key of the result, what is asked for)
    "position_size": ("quantity", "the position size"),
    "planned_risk": ("planned_loss", "the planned loss in USD"),
    "reward_risk": ("ratio", "the reward-to-risk ratio"),
    "r_multiple": ("r", "the result in R"),
    "margin": ("initial_margin", "the initial margin in USD"),
    "drawdown_recovery": ("gain_needed_pct", "the gain needed in %"),
    "expectancy": ("expectancy", "the expectancy in USD"),
    "breakeven_winrate": ("breakeven_win_rate_pct", "the break-even win rate in %"),
}


class ExerciseIn(In):
    calculator: Literal[
        "position_size", "planned_risk", "reward_risk", "r_multiple", "margin",
        "drawdown_recovery", "expectancy", "breakeven_winrate",
    ]  # fmt: skip
    inputs: dict[str, str | float | int]
    question: Annotated[str, Field(min_length=20, max_length=600)]
    hints: Annotated[list[Line], Field(min_length=1, max_length=3)]


@tool("exercise", "Preparing an exercise", ExerciseIn)
def propose_exercise(ctx: Ctx, a: ExerciseIn) -> Out:
    """A practice question with one number as the answer. SOBA works the answer out with its
    calculator (inputs as in ``calculate``) and grades the user's answer. State every input in the
    question. Hints lead to the method and never contain the answer. Use invented examples."""
    res = calculators.run(a.calculator, dict(a.inputs))
    key, asked = ANSWERS[a.calculator]
    answer = str(res["result"][key])
    said = {w.rstrip(".,") for w in re.findall(r"[\d.,]+", " ".join([a.question, *a.hints]))}
    given = {str(v) for v in a.inputs.values()}
    if answer in said - given:
        raise Denied("invalid", "The question or a hint contains the answer.")
    absent = [k for k, v in a.inputs.items()
              if re.fullmatch(r"\d+(\.\d+)?", str(v)) and str(v) not in
              a.question.replace(",", "")]  # fmt: skip
    if absent:
        raise Denied("invalid", f"The question doesn't state: {', '.join(absent)}.")
    card = ctx.svc.cards.create(
        ctx,
        "exercise",
        {"question": a.question, "asked": asked, "hints": a.hints, "calculator": a.calculator,
         "inputs": a.inputs, "answer": answer, "steps": res["steps"]},
    )  # fmt: skip
    return Out(
        {"shown": True, "note": "Don't give the answer away. The card grades it."}, card=card
    )


__all__ = ["MEASURES", "Cards"]
