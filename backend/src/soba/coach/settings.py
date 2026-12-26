"""Settings of the AI coach, from ``SOBA_AI_*`` environment variables.

Off by default: without ``SOBA_AI_PROVIDER`` nothing is ever sent to a language model. Credentials
are not settings: the provider's own library reads them from the server's environment, so they can't
end up in a log line, an API answer or the page.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class CoachSettings:
    provider: str = "none"  # none | anthropic
    model_light: str = "claude-haiku-5-5"
    model_deep: str = "claude-opus-5-6"
    effort_light: str = "low"
    effort_deep: str = "medium"
    timeout_s: float = 120.0  # without a single event from the provider
    # size of one answer
    max_input_chars: int = 4000
    max_context_chars: int = 48_000  # older messages beyond this become a short outline
    max_output_light: int = 4000  # tokens, the model's thinking included
    max_output_deep: int = 12_000
    max_tool_calls: int = 14
    max_tool_chars: int = 16_000
    # who may use how much
    per_minute: int = 8
    concurrent: int = 4  # answers being written at once, all users together
    daily_user_tokens: int = 400_000
    daily_user_deep: int = 60  # answers by the larger model; then the smaller one takes over
    monthly_tokens: int = 20_000_000  # the whole platform
    # {"model": {"input": per million, "output": ..., "cache_read": ..., "cache_write": ...}}
    # Empty = usage is reported in tokens only. SOBA ships no prices, because they change.
    prices: dict[str, dict[str, float]] = field(default_factory=dict)

    @classmethod
    def from_env(cls) -> CoachSettings:
        d = cls()
        provider = os.environ.get("SOBA_AI_PROVIDER", "none").strip().lower() or "none"
        if provider not in ("none", "anthropic"):
            raise ValueError("SOBA_AI_PROVIDER must be none or anthropic")

        def num(name: str, default: Any) -> Any:
            v = os.environ.get(f"SOBA_AI_{name}")
            if not v:
                return default
            out = type(default)(v)
            if out <= 0:
                raise ValueError(f"SOBA_AI_{name} must be above 0")
            return out

        raw = os.environ.get("SOBA_AI_PRICES", "")
        return cls(
            provider=provider,
            model_light=os.environ.get("SOBA_AI_MODEL_LIGHT") or d.model_light,
            model_deep=os.environ.get("SOBA_AI_MODEL_DEEP") or d.model_deep,
            effort_light=os.environ.get("SOBA_AI_EFFORT_LIGHT") or d.effort_light,
            effort_deep=os.environ.get("SOBA_AI_EFFORT_DEEP") or d.effort_deep,
            timeout_s=num("TIMEOUT_S", d.timeout_s),
            max_input_chars=num("MAX_INPUT_CHARS", d.max_input_chars),
            max_context_chars=num("MAX_CONTEXT_CHARS", d.max_context_chars),
            max_output_light=num("MAX_OUTPUT_LIGHT", d.max_output_light),
            max_output_deep=num("MAX_OUTPUT_DEEP", d.max_output_deep),
            max_tool_calls=num("MAX_TOOL_CALLS", d.max_tool_calls),
            max_tool_chars=num("MAX_TOOL_CHARS", d.max_tool_chars),
            per_minute=num("PER_MINUTE", d.per_minute),
            concurrent=num("CONCURRENT", d.concurrent),
            daily_user_tokens=num("DAILY_USER_TOKENS", d.daily_user_tokens),
            daily_user_deep=num("DAILY_USER_DEEP", d.daily_user_deep),
            monthly_tokens=num("MONTHLY_TOKENS", d.monthly_tokens),
            prices=json.loads(raw) if raw else {},
        )
