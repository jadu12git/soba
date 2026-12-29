"""Writes one answer: ask the model, run the tools it wants, repeat, check, store.

A run belongs to the server, not to the page. It is an asyncio task that keeps going when the page
is reloaded; the page follows its events and can join again at any point. Tools run in a small
thread pool of their own, so a long calculation doesn't hold up the markets.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from soba.coach import grounding, safety, tools
from soba.coach.modes import tools_of
from soba.coach.provider import (
    Done,
    Item,
    ModelTurn,
    ProviderError,
    Request,
    TextDelta,
    ToolCall,
    ToolResult,
    ToolResults,
    Usage,
)
from soba.coach.routing import Route

if TYPE_CHECKING:
    from soba.coach.service import Coach

log = logging.getLogger(__name__)

SAY = {
    "not_configured": "The AI coach isn't set up on this server.",
    "auth": "The AI service refused SOBA's sign-in. The operator of this server has to fix that.",
    "rate_limited": "The AI service is busy. Try again in a minute.",
    "timeout": "The AI service didn't answer in time. Try again.",
    "unavailable": "The AI service can't be reached right now. Try again later.",
    "rejected": "The AI service couldn't use this request. A shorter question or a new "
    "conversation can help.",
    "malformed": "The AI service sent an answer SOBA couldn't read. Try again.",
    "refused": "The model declined this request. Try asking it in another way.",
    "internal": "Something went wrong in SOBA while writing this answer. Try again.",
    "interrupted": "The server was restarted while this answer was being written. Try again.",
}


@dataclass
class Run:
    id: str
    user: str
    conversation: str
    message: str
    events: list[dict[str, Any]] = field(default_factory=list)
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    finished: bool = False
    task: asyncio.Task[None] | None = None

    def emit(self, type_: str, **data: Any) -> None:
        self.events.append({"n": len(self.events) + 1, "type": type_, **data})
        old, self.changed = self.changed, asyncio.Event()
        old.set()

    async def follow(self, after: int = 0, beat: float = 15.0) -> AsyncIterator[dict[str, Any]]:
        """All events after number ``after``, then the new ones as they come."""
        i = max(0, after)
        while True:
            wait = self.changed
            while i < len(self.events):
                yield self.events[i]
                i += 1
            if self.finished:
                return
            try:
                await asyncio.wait_for(wait.wait(), beat)
            except TimeoutError:
                yield {"n": i, "type": "beat"}


@dataclass
class State:
    text: str = ""
    steps: list[dict[str, Any]] = field(default_factory=list)
    used: Usage = field(default_factory=Usage)
    requests: int = 0
    calls: int = 0
    first_ms: int | None = None
    model: str = ""
    cut: bool = False


class Engine:
    def __init__(self, svc: Coach) -> None:
        self.svc = svc

    async def run(
        self, run: Run, ctx: tools.Ctx, route: Route, instructions: str, situation: str,
        items: list[Item], numbers: grounding.Numbers,
    ) -> None:  # fmt: skip
        """Never raises: whatever happens ends in a stored message and a last event."""
        st, t0 = State(), time.monotonic()
        status, error = "done", None
        try:
            error = await self._loop(run, ctx, route, instructions, situation, items, numbers, st)
        except asyncio.CancelledError:
            status = "stopped"
        except ProviderError as e:
            log.warning("AI coach: %s", e)
            error = e.kind
        except Exception:
            log.exception("AI coach: run %s failed", run.id)
            error = "internal"
        if error:
            status = "failed"
        try:
            self._finish(run, ctx, route, numbers, st, status, error, t0)
        except Exception:  # the conversation was deleted meanwhile, for example
            log.exception("AI coach: run %s could not be stored", run.id)
            run.emit("done", message=None)
        run.finished = True
        run.changed.set()

    async def _loop(
        self, run: Run, ctx: tools.Ctx, route: Route, instructions: str, situation: str,
        items: list[Item], numbers: grounding.Numbers, st: State,
    ) -> str | None:  # fmt: skip
        s = self.svc.settings
        names = tools_of(ctx.mode)
        specs = tuple(t.spec for t in tools.available(names, ctx.assistance))
        t0 = time.monotonic()
        while True:
            req = Request(
                route.model, route.effort, instructions, situation, specs, tuple(items),
                route.max_tokens,
            )  # fmt: skip
            done = await self._ask(run, req, st, t0)
            st.used += done.usage
            st.model = done.model or route.model
            if done.stop == "refused":
                return None if st.text.strip() else "refused"
            if done.stop == "length":
                st.cut = True
            if done.stop != "tools":
                return None if st.text.strip() else "malformed"
            results = []
            for c in done.calls:
                results.append(await self._tool(run, ctx, names, c, numbers, st))
            items += [ModelTurn(done.raw, done.text), ToolResults(tuple(results))]
            if st.calls >= s.max_tool_calls + 4:  # it was told to stop, and didn't
                return None if st.text.strip() else "malformed"

    async def _ask(self, run: Run, req: Request, st: State, t0: float) -> Done:
        """One request. A broken answer is asked for once more, if nothing of it was shown yet."""
        for attempt in (1, 2):
            st.requests += 1
            fresh = True
            stream = self.svc.provider.stream(req)
            try:
                while True:
                    try:
                        ev = await asyncio.wait_for(anext(stream), self.svc.settings.timeout_s)
                    except StopAsyncIteration:
                        raise ProviderError("malformed", "the stream ended early") from None
                    except TimeoutError:
                        raise ProviderError("timeout") from None
                    if isinstance(ev, Done):
                        return ev
                    if isinstance(ev, TextDelta) and ev.text:
                        if st.first_ms is None:
                            st.first_ms = int((time.monotonic() - t0) * 1000)
                        text = ev.text
                        if fresh and st.text:
                            text = "\n\n" + text.lstrip()
                        fresh = False
                        st.text += text
                        run.emit("text", text=text)
            except ProviderError as e:
                if e.kind != "malformed" or not fresh or attempt == 2:
                    raise
            finally:
                await stream.aclose()  # type: ignore[attr-defined]
        raise AssertionError("unreachable")

    async def _tool(
        self, run: Run, ctx: tools.Ctx, names: tuple[str, ...], c: ToolCall,
        numbers: grounding.Numbers, st: State,
    ) -> ToolResult:  # fmt: skip
        s = self.svc.settings
        st.calls += 1
        if st.calls > s.max_tool_calls:
            return ToolResult(c.id, "No more tools for this answer. Answer with what you have.",
                              True)  # fmt: skip
        t = tools.REGISTRY.get(c.name)
        step: dict[str, Any] = {
            "tool": c.name[:60],
            "label": t.status if t and c.name in names else "Asked for something unknown",
            "state": "running",
        }
        i = len(st.steps)
        st.steps.append(step)
        run.emit("step", i=i, **step)
        loop = asyncio.get_running_loop()
        try:
            out = await loop.run_in_executor(
                self.svc.pool, tools.call, ctx, names, c.name, c.input
            )  # fmt: skip
        except tools.Denied as e:
            step |= {"state": "refused", "code": e.code, "reason": e.message, **e.extra}
            self.svc.audit(ctx.user, run.id, "denied", {"tool": c.name[:60], "code": e.code})
            run.emit("step", i=i, **step)
            return ToolResult(c.id, f"Not available ({e.code}): {e.message}", True)
        except Exception:
            log.exception("AI coach: tool %s failed", c.name)
            step |= {"state": "failed", "reason": "SOBA couldn't read this right now."}
            run.emit("step", i=i, **step)
            return ToolResult(c.id, "This tool failed. Say that the data is missing.", True)
        text = tools.render(out, s.max_tool_chars)
        if out.checked:
            numbers.add(text)
        self.svc.audit(
            ctx.user, run.id, "tool", {"tool": c.name, "refs": [r["id"] for r in out.refs][:20]}
        )
        step |= {"state": "done", "as_of": out.as_of}
        run.emit("step", i=i, **step)
        if out.card is not None:
            run.emit("card", card=out.card)
        return ToolResult(c.id, text)

    def _finish(
        self, run: Run, ctx: tools.Ctx, route: Route, numbers: grounding.Numbers, st: State,
        status: str, error: str | None, t0: float,
    ) -> None:  # fmt: skip
        for x in st.steps:
            if x["state"] == "running":
                x["state"] = "stopped"
        g = grounding.check(st.text.strip(), ctx.refs, numbers)
        data = {
            "steps": st.steps,
            "refs": g["refs"],
            "known": list(ctx.refs.values())[:80],  # so later answers can cite them again
            "entry_views": ctx.entry_views,
            "checks": {
                "numbers_not_from_soba": g["unknown"],
                "references_removed": g["removed"],
                "signals": safety.signals(g["text"]),
            },
            "as_of": max(ctx.cutoffs.values(), default=None),
            "tier": route.tier,
            "cut": st.cut,
            "ask_for": sorted({x["scope"] for x in st.steps if x.get("scope")}),
            "error": {"code": error, "message": SAY[error]} if error else None,
        }
        self.svc.store_answer(run.message, g["text"], status, data)
        self.svc.meter.record(
            run.id, status, error, st.used, st.requests, st.calls, st.first_ms,
            int((time.monotonic() - t0) * 1000), st.model,
        )  # fmt: skip
        run.emit("done", message=self.svc.message(run.user, run.message))
