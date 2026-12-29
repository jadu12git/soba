"""The only door between the language model and SOBA.

A tool is a plain function with a typed input. Before it runs, ``call()`` checks, in this order: the
tool exists and belongs to the mode; the assistance policy allows its kind right now; the input is
valid. Inside, ``Ctx.need()`` checks your permission, and the existing services check ownership
with your user id. All tools only read. The ones in ``cards.py`` create proposals for you.

A tool answers with ``Out``: data, references to the records it used, and the simulated moment the
data belongs to. A refusal is an answer too: the model is told why, and so are you.
"""

from __future__ import annotations

import inspect
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, ValidationError

from soba.academy.calculators import CalcError
from soba.academy.service import AcademyError
from soba.broker.errors import BrokerError
from soba.coach import policy
from soba.coach.privacy import SCOPES
from soba.coach.provider import ToolSpec
from soba.journal.text import JournalError

if TYPE_CHECKING:
    from soba.coach.service import Coach
    from soba.market.runtime import MarketRuntime


class In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Denied(Exception):
    """``code``: assistance | permission | not_found | unavailable | invalid | entry_first."""

    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


@dataclass
class Out:
    data: dict[str, Any]
    refs: list[dict[str, str]] = field(default_factory=list)
    as_of: int | None = None  # simulated ms
    card: dict[str, Any] | None = None  # a stored proposal, shown under the answer
    checked: bool = True  # False: other people's words, so their numbers aren't SOBA's figures


def ref(kind: str, id_: str, label: str) -> dict[str, str]:
    return {"kind": kind, "id": id_, "label": label}


@dataclass
class Ctx:
    """One run: who asks, in which conversation, and what they allowed."""

    svc: Coach
    user: str
    conversation: str
    message: str
    run: str
    mode: str
    page: dict[str, Any]  # market, symbol, tf, account_id on screen
    attachments: list[dict[str, Any]]
    assistance: policy.Assistance = field(default_factory=policy.Assistance)
    consents: dict[str, bool] = field(default_factory=dict)
    refs: dict[str, dict[str, str]] = field(default_factory=dict)  # "kind:id" -> reference
    cutoffs: dict[str, int] = field(default_factory=dict)
    entry_views: dict[str, str] = field(default_factory=dict)  # trade -> the coach's entry view
    refused: list[dict[str, Any]] = field(default_factory=list)

    def refresh(self) -> None:
        """Policy and permissions as they are now, not as they were when the run started."""
        self.assistance = policy.current(self.svc.store, self.user)
        self.consents = self.svc.privacy.consents(self.user)

    # -------------------------------------------------------------------------------- permission
    def attached(self, kind: str, id_: str | None = None) -> list[dict[str, Any]]:
        return [a for a in self.attachments if a["kind"] == kind and id_ in (None, a["ref"])]

    def allowed(self, scope: str, *grants: tuple[str, str]) -> bool:
        return self.consents.get(scope, False) or any(self.attached(k, i) for k, i in grants)

    def need(self, scope: str, *grants: tuple[str, str]) -> None:
        if not self.allowed(scope, *grants):
            raise Denied(
                "permission",
                f"The user hasn't allowed the coach to read: {SCOPES[scope][0].lower()}. Say so, "
                "and that they can allow it below this answer or attach a record.",
                scope=scope,
            )

    def off_limits(self, what: str) -> Denied:
        return Denied(
            "assistance",
            f"{what} belongs to a challenge or competition that is still running. The coach may "
            "discuss it when it has ended.",
        )

    # ------------------------------------------------------------------------- markets and time
    def market(self, market_id: str) -> MarketRuntime:
        if market_id in self.assistance.markets:
            raise self.off_limits("This market")
        rt = self.svc.registry.get(market_id)
        mine = any(
            st.account.market_id == market_id and st.account.user_id == self.user
            for st in list(self.svc.broker.accounts.values())
        )
        if rt is None or not (market_id in self.svc.public_markets or mine):
            raise Denied("not_found", "This market isn't available.")
        return rt

    def cutoff(self, rt: MarketRuntime) -> int:
        """The moment the user pressed Send, for that market. Later candles don't exist here."""
        return self.cutoffs.setdefault(rt.market_id, rt.sim_now_ms)

    def account(self, account_id: str | None) -> str:
        acc = account_id or self.page.get("account_id")
        if not acc:
            mine = [
                a for a in self.svc.broker.list_accounts(self.user)
                if a["type"] == "practice" and a["status"] == "active"
            ]  # fmt: skip
            if not mine:
                raise Denied("unavailable", "The user has no virtual account yet.")
            acc = mine[0]["id"]
        if acc in self.assistance.accounts:
            raise self.off_limits("This account")
        return str(acc)


Run = Callable[[Ctx, Any], Out]


@dataclass(frozen=True)
class Tool:
    name: str
    kind: str  # what the assistance policy decides about: see content/assistance.json
    status: str  # shown while it runs: what is really being done
    model: type[BaseModel]
    run: Run
    scopes: tuple[str, ...]

    @property
    def spec(self) -> ToolSpec:
        schema = self.model.model_json_schema()
        schema.pop("title", None)
        schema.pop("description", None)
        schema.setdefault("properties", {})
        return ToolSpec(self.name, inspect.cleandoc(self.run.__doc__ or ""), schema)


REGISTRY: dict[str, Tool] = {}


def tool(
    kind: str, status: str, model: type[BaseModel], scopes: tuple[str, ...] = ()
) -> Callable[[Run], Run]:
    """Register a function as a tool. ``scopes`` documents what it reads (the permission matrix in
    the report and the tests are made from it); the function itself calls ``ctx.need``."""

    def add(fn: Run) -> Run:
        name = getattr(fn, "__name__", "")
        REGISTRY[name] = Tool(name, kind, status, model, fn, scopes)
        return fn

    return add


def available(mode_tools: tuple[str, ...], assistance: policy.Assistance) -> list[Tool]:
    return [REGISTRY[n] for n in mode_tools if REGISTRY[n].kind in assistance.tools]


def call(ctx: Ctx, mode_tools: tuple[str, ...], name: str, raw: Any) -> Out:
    """Run one tool call of the model. Raises ``Denied`` for everything that must not happen."""
    ctx.refresh()
    t = REGISTRY.get(name)
    if t is None or name not in mode_tools:
        raise Denied("invalid", f"There is no tool {name[:60]!r} here.")
    if t.kind not in ctx.assistance.tools:
        raise Denied(
            "assistance",
            "A running challenge or competition doesn't allow this: "
            + ctx.assistance.to_json()["text"],
        )
    try:
        args = t.model.model_validate(raw if isinstance(raw, dict) else {})
    except ValidationError as e:
        what = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()[:6])
        raise Denied("invalid", f"Invalid input. {what}") from None
    try:
        out = t.run(ctx, args)
    except (BrokerError, JournalError, AcademyError) as e:
        code = "not_found" if e.status == 404 else "unavailable"
        raise Denied(code, e.message) from None
    except (CalcError, ArithmeticError) as e:
        raise Denied("invalid", str(e) or "This can't be calculated.") from None
    for r in out.refs:
        ctx.refs[f"{r['kind']}:{r['id']}"] = r
    return out


def render(out: Out, limit: int) -> str:
    """What the model reads. Too much is cut from the longest list, and the cut is stated."""
    body: dict[str, Any] = {"simulated": True, "as_of": out.as_of, **out.data}
    if out.refs:
        body["cite"] = [f"[[{r['kind']}:{r['id']}]] = {r['label']}" for r in out.refs[:40]]
    text = json.dumps(body, default=str, ensure_ascii=False)
    while len(text) > limit:
        lists = _lists(body)
        if not lists or len(lists[0]) < 2:
            return json.dumps({"available": False, "reason": "Too much data. Ask for less."})
        longest = lists[0]
        del longest[max(1, len(longest) // 2) :]
        body["shortened"] = "Some lists were cut to fit. Say that you saw only a part."
        text = json.dumps(body, default=str, ensure_ascii=False)
    return text


def _lists(x: Any) -> list[list[Any]]:
    found: list[list[Any]] = []

    def walk(v: Any) -> None:
        if isinstance(v, dict):
            for y in v.values():
                walk(y)
        elif isinstance(v, list):
            found.append(v)
            for y in v:
                walk(y)

    walk(x)
    return sorted(found, key=lambda v: -len(json.dumps(v, default=str)))
