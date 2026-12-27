"""What SOBA needs from a language model, whoever makes it.

The engine speaks only these types. A provider turns a ``Request`` into a stream of ``TextDelta``
followed by one ``Done``, and every failure into a ``ProviderError`` with one of the ``KINDS``.
Adding another provider means writing one class; nothing else in SOBA changes.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

KINDS = (
    "not_configured", "auth", "rate_limited", "timeout", "unavailable", "rejected", "malformed",
)  # fmt: skip
Kind = Literal[
    "not_configured", "auth", "rate_limited", "timeout", "unavailable", "rejected", "malformed"
]


class ProviderError(Exception):
    """``detail`` is for the server log only: it can hold the provider's own words."""

    def __init__(self, kind: Kind, detail: str = "") -> None:
        super().__init__(f"{kind}: {detail}" if detail else kind)
        self.kind = kind
        self.detail = detail

    @property
    def retryable(self) -> bool:
        return self.kind in ("rate_limited", "timeout", "unavailable", "malformed")


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    schema: dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    input: Any


@dataclass(frozen=True)
class ToolResult:
    id: str
    content: str
    is_error: bool = False


@dataclass(frozen=True)
class UserText:
    text: str


@dataclass(frozen=True)
class CoachText:
    """An earlier answer, as stored (text only)."""

    text: str


@dataclass(frozen=True)
class ModelTurn:
    """What the model just said in this run, in the provider's own form (``raw``), so it can be
    handed back unchanged together with the tool results."""

    raw: Any
    text: str


@dataclass(frozen=True)
class ToolResults:
    results: tuple[ToolResult, ...]


Item = UserText | CoachText | ModelTurn | ToolResults


@dataclass(frozen=True)
class Usage:
    input: int = 0
    output: int = 0
    cache_read: int = 0
    cache_write: int = 0

    def __add__(self, o: Usage) -> Usage:
        return Usage(
            self.input + o.input,
            self.output + o.output,
            self.cache_read + o.cache_read,
            self.cache_write + o.cache_write,
        )

    @property
    def total(self) -> int:
        return self.input + self.output + self.cache_read + self.cache_write


@dataclass(frozen=True)
class Request:
    model: str
    effort: str
    instructions: str  # the same for every user: cacheable
    situation: str  # mode, level, preferences, memory, the time
    tools: tuple[ToolSpec, ...]
    items: tuple[Item, ...]
    max_tokens: int


@dataclass(frozen=True)
class TextDelta:
    text: str


@dataclass(frozen=True)
class Done:
    """``stop``: end | tools | length | refused."""

    stop: Literal["end", "tools", "length", "refused"]
    text: str
    calls: tuple[ToolCall, ...] = ()
    usage: Usage = field(default_factory=Usage)
    model: str = ""
    raw: Any = None


class Provider(Protocol):
    name: str
    label: str  # shown to the user: who receives what they send

    @property
    def configured(self) -> bool: ...

    def stream(self, req: Request) -> AsyncIterator[TextDelta | Done]: ...


class NoProvider:
    """The default: the coach is off, and says so."""

    name = "none"
    label = "none"
    configured = False

    async def stream(self, req: Request) -> AsyncIterator[TextDelta | Done]:
        raise ProviderError("not_configured")
        yield  # pragma: no cover
