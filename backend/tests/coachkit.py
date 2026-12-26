"""A scripted stand-in for the language model, and the real app around it.

``Script`` implements the provider interface without a network: the test says what the "model"
answers, and reads what SOBA would have sent. Everything behind it is real: tools, records, market,
checks, database. It lives in the tests only; the server has no setting that turns it on.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable, Iterator
from typing import Any

import pytest

from soba.coach.provider import (
    Done,
    ProviderError,
    Request,
    TextDelta,
    ToolCall,
    ToolResults,
    Usage,
)
from soba.coach.service import Coach
from soba.main import create_app
from tests.conftest import FakeWall
from tests.test_api import make_settings
from tests.test_broker_api import MARKET, App, new_account

V = "/v1/coach"
Say = str | tuple[str, dict[str, Any]] | list[Any] | Exception | Callable[[Request], Any]


class Script:
    """Each turn: a text, ``("tool", {input})``, a list of both, an error, or a function of the
    request that returns one of those. When the script is over it answers "Done."."""

    name = "script"
    label = "Scripted test model"
    configured = True

    def __init__(self, *turns: Say) -> None:
        self.turns: list[Say] = list(turns)
        self.requests: list[Request] = []
        self.gate: asyncio.Event | None = None  # when set, waits here after the first word
        self.n = 0

    def play(self, *turns: Say) -> None:
        self.turns = list(turns)
        self.requests = []

    async def stream(self, req: Request) -> AsyncIterator[TextDelta | Done]:
        self.requests.append(req)
        turn: Any = self.turns.pop(0) if self.turns else "Done."
        if callable(turn):
            turn = turn(req)
        if isinstance(turn, Exception):
            raise turn
        if isinstance(turn, Done):
            yield turn
            return
        parts = turn if isinstance(turn, list) else [turn]
        text, calls = "", []
        for p in parts:
            if isinstance(p, str):
                for w in re.findall(r"\S+\s*", p):
                    yield TextDelta(w)
                    if self.gate is not None:
                        await self.gate.wait()
                text += p
            else:
                self.n += 1
                calls.append(ToolCall(f"call_{self.n}", p[0], p[1]))
        yield Done(
            "tools" if calls else "end", text, tuple(calls),
            Usage(1000, 50 + len(text) // 4), "script-1", {"text": text},
        )  # fmt: skip

    # ------------------------------------------------------------------------ what was sent
    def results(self) -> list[Any]:
        """Every tool result the model received, parsed when it is JSON."""
        out: list[Any] = []
        for x in self.requests[-1].items if self.requests else ():
            if isinstance(x, ToolResults):
                for r in x.results:
                    try:
                        out.append(json.loads(r.content))
                    except ValueError:
                        out.append(r.content)
        return out

    def everything(self) -> str:
        """All bytes that left SOBA."""
        return "\n".join(
            r.instructions + r.situation + repr(r.items) + repr(r.tools) for r in self.requests
        )


class Student:
    """One person at the coach, over REST."""

    def __init__(self, app: App, script: Script, notice: bool = True) -> None:
        self.app, self.script = app, script
        self.client = app.client
        body = app.client.post("/v1/auth/guest").json()
        self.id: str = body["user_id"]
        self.h = {"Authorization": f"Bearer {body['token']}"}
        self.page: dict[str, Any] = {"market": MARKET, "symbol": "SBX", "tf": "1m"}
        if notice:
            self.req("POST", "/notice")

    def raw(self, method: str, path: str, body: Any = None) -> Any:
        url = path if path.startswith("/v1") else V + path
        return self.client.request(method, url, json=body, headers=self.h)

    def req(self, method: str, path: str, body: Any = None, status: int | None = None) -> Any:
        r = self.raw(method, path, body)
        assert r.status_code == status if status else r.status_code < 300, r.text
        return r.json()

    def allow(self, *scopes: str) -> None:
        self.req("PATCH", "/consents", {"changes": {s: True for s in scopes}})

    def open(self, mode: str = "general") -> str:
        cid: str = self.req("POST", "/conversations", {"mode": mode})["id"]
        return cid

    def send(self, cid: str, text: str, *files: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = self.req(
            "POST", f"/conversations/{cid}/messages",
            {"text": text, "attachments": list(files), "page": self.page},
        )  # fmt: skip
        return out

    def events(self, run: str, after: int = 0) -> list[dict[str, Any]]:
        r = self.client.get(f"{V}/runs/{run}/events?after={after}", headers=self.h)
        assert r.status_code == 200, r.text
        assert r.headers["content-type"].startswith("text/event-stream")
        return [json.loads(x[6:]) for x in r.text.split("\n\n") if x.startswith("data: ")]

    def ask(self, text: str, *files: dict[str, Any], mode: str = "general", cid: str = "") -> Any:
        """Ask and wait for the finished answer."""
        got = self.send(cid or self.open(mode), text, *files)
        self.log = self.events(got["run"])
        return self.log[-1]["message"]

    # ------------------------------------------------------------------------------ trading
    def account(self) -> str:
        acc: str = self.req("POST", "/v1/accounts", {"market": MARKET})["account"]["id"]
        self.page["account_id"] = acc
        return acc

    def quote(self) -> dict[str, Any]:
        out: dict[str, Any] = self.req("GET", f"/v1/markets/{MARKET}/instruments/SBX/quote")
        return dict(out["quote"])

    def trade(
        self, acc: str, plan: dict[str, Any] | None = None, stop: float | None = 30,
        hold: int = 5000, quantity: str = "1",
    ) -> str:  # fmt: skip
        """Buys SBX, waits, closes by hand. Returns the journal entry."""
        body: dict[str, Any] = {"symbol": "SBX", "side": "buy", "type": "market",
                                "quantity": quantity}  # fmt: skip
        if stop is not None:
            body["stop_loss"] = f"{float(self.quote()['bid']) - stop:.1f}"
        if plan is not None:
            p = self.req("POST", "/v1/journal/plans", {"account_id": acc, "symbol": "SBX",
                                                       "side": "buy", "plan": plan})  # fmt: skip
            body["plan"] = {"journal_plan_id": p["id"]}
        self.req("POST", f"/v1/accounts/{acc}/orders", body)
        self.app.advance()
        (pos,) = self.req("GET", f"/v1/accounts/{acc}")["positions"]
        self.app.advance(hold)
        self.req("POST", f"/v1/accounts/{acc}/positions/{pos['id']}/close", {})
        self.app.advance()
        rows = self.req("GET", f"/v1/journal/entries?account_id={acc}")["entries"]
        return next(str(e["id"]) for e in rows if e["facts"]["position_id"] == pos["id"])


def trade_file(eid: str) -> dict[str, Any]:
    return {"kind": "trade", "ref": eid}


def chart_file(**kw: Any) -> dict[str, Any]:
    data = {"market": MARKET, "symbol": "SBX", "tf": "1m", "indicators": [], "drawings": []}
    return {"kind": "chart", "data": data | kw}


class World:
    def __init__(self, app: App, script: Script) -> None:
        self.app, self.script = app, script
        self.coach: Coach = app.client.app.state.coach  # type: ignore[attr-defined]

    def student(self, notice: bool = True) -> Student:
        return Student(self.app, self.script, notice)


def build(fake_wall: FakeWall, script: Script, **settings: Any) -> Iterator[World]:
    from fastapi.testclient import TestClient

    application = create_app(make_settings(**settings), wall=fake_wall, coach_provider=script)
    with TestClient(application) as client:
        a = App(client, fake_wall)
        a.advance()
        yield World(a, script)


@pytest.fixture
def world(fake_wall: FakeWall) -> Iterator[World]:
    yield from build(fake_wall, Script())


__all__ = ["MARKET", "ProviderError", "Script", "Student", "World", "new_account", "world"]
