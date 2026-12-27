"""Anthropic (Claude) through the official SDK.

Credentials come from the server's environment (``ANTHROPIC_API_KEY``) or from a signed-in ``ant``
profile; the SDK finds them itself and SOBA never reads or stores them.

Two choices worth knowing:

* **Refusal fallback is on.** When the model's safety system declines a request, the API tries once
  more with the model it recommends for that case, inside the same call. The smallest models don't
  offer it.
* **Thinking stays private.** The model's reasoning is never shown or stored. During one answer its
  turns are handed back exactly as received, which the API requires between tool calls. Earlier
  answers of a conversation are sent as plain text.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator
from typing import Any

import anthropic

from soba.coach.provider import (
    CoachText,
    Done,
    Item,
    ModelTurn,
    ProviderError,
    Request,
    TextDelta,
    ToolCall,
    ToolResults,
    Usage,
    UserText,
)

log = logging.getLogger(__name__)
FALLBACK_BETA = "server-side-fallback-2026-07-01"
CACHE: Any = {"type": "ephemeral"}


def to_messages(items: tuple[Item, ...]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for x in items:
        if isinstance(x, UserText):
            out.append({"role": "user", "content": x.text})
        elif isinstance(x, CoachText):
            out.append({"role": "assistant", "content": x.text})
        elif isinstance(x, ModelTurn):
            out.append({"role": "assistant", "content": x.raw})
        elif isinstance(x, ToolResults):
            blocks = [
                {
                    "type": "tool_result",
                    "tool_use_id": r.id,
                    "content": r.content,
                    "is_error": r.is_error,
                }
                for r in x.results
            ]
            out.append({"role": "user", "content": blocks})
    return out


def to_params(req: Request) -> dict[str, Any]:
    """The request body. Separate from the network so tests can read it."""
    p: dict[str, Any] = {
        "model": req.model,
        "max_tokens": req.max_tokens,
        "system": [
            {"type": "text", "text": req.instructions, "cache_control": CACHE},
            {"type": "text", "text": req.situation},
        ],
        "messages": to_messages(req.items),
        "output_config": {"effort": req.effort},
        "cache_control": CACHE,
    }
    if req.tools:
        p["tools"] = [
            {
                "name": t.name,
                "description": t.description,
                "input_schema": t.schema,
                "eager_input_streaming": True,  # inputs are validated by the engine
            }
            for t in req.tools
        ]
    if "haiku" not in req.model:
        p["betas"] = [FALLBACK_BETA]
        p["fallbacks"] = "default"
    return p


class AnthropicProvider:
    name = "anthropic"
    label = "Anthropic (Claude)"

    def __init__(self, timeout_s: float, client: Any = None) -> None:
        self._client = client
        if client is None:
            c = anthropic.AsyncAnthropic(timeout=timeout_s, max_retries=2)
            if c.api_key or c.auth_token or c.credentials:
                self._client = c
            else:
                log.warning("AI coach: SOBA_AI_PROVIDER is anthropic, but no credentials found")

    @property
    def configured(self) -> bool:
        return self._client is not None

    async def stream(self, req: Request) -> AsyncIterator[TextDelta | Done]:
        if self._client is None:
            raise ProviderError("not_configured")
        try:
            async with self._client.beta.messages.stream(**to_params(req)) as s:
                async for ev in s:
                    if ev.type == "text":
                        yield TextDelta(ev.text)
                m = await s.get_final_message()
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as e:
            raise ProviderError("auth", type(e).__name__) from None
        except anthropic.RateLimitError:
            raise ProviderError("rate_limited") from None
        except anthropic.APITimeoutError:
            raise ProviderError("timeout") from None
        except anthropic.APIConnectionError as e:
            raise ProviderError("unavailable", type(e).__name__) from None
        except anthropic.APIStatusError as e:
            kind: Any = "unavailable" if e.status_code >= 500 else "rejected"
            raise ProviderError(kind, f"HTTP {e.status_code}") from None
        except (json.JSONDecodeError, ValueError) as e:  # a tool input that isn't JSON
            raise ProviderError("malformed", type(e).__name__) from None
        except (anthropic.AnthropicError, TypeError) as e:  # no credentials at the first request
            raise ProviderError("not_configured", type(e).__name__) from None
        yield to_done(m)


def to_done(m: Any) -> Done:
    u = m.usage
    usage = Usage(
        u.input_tokens,
        u.output_tokens,
        u.cache_read_input_tokens or 0,
        u.cache_creation_input_tokens or 0,
    )
    text = "".join(b.text for b in m.content if b.type == "text")
    if m.stop_reason == "tool_use":
        calls = tuple(ToolCall(b.id, b.name, b.input) for b in m.content if b.type == "tool_use")
        return Done("tools", text, calls, usage, m.model, m.content)
    if m.stop_reason == "refusal":
        return Done("refused", "", (), usage, m.model)
    if m.stop_reason == "schema_enforcement_failed":
        raise ProviderError("malformed", "schema_enforcement_failed")
    stop: Any = "length" if m.stop_reason == "max_tokens" else "end"
    return Done(stop, text, (), usage, m.model)
