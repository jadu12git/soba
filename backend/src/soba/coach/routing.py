"""Which of the two configured models answers.

Money and statistics are always calculated by SOBA, so the smaller model can't make them wrong;
the larger one is for weighing many facts. Both see the same limited data.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from soba.coach.modes import MODES
from soba.coach.settings import CoachSettings

HEAVY = frozenset({"trade", "performance", "strategy", "session"})
LONG = 700


@dataclass(frozen=True)
class Route:
    tier: str  # light | deep
    model: str
    effort: str
    max_tokens: int
    reason: str


def choose(
    s: CoachSettings,
    mode: str,
    text: str,
    attachments: list[dict[str, Any]],
    level: str,
    deep_used: int,
) -> Route:
    heavy = [a["kind"] for a in attachments if a["kind"] in HEAVY]
    if level != "full":
        tier, why = "light", "only ideas and rules are allowed now"
    elif deep_used >= s.daily_user_deep:
        tier, why = "light", "today's answers by the larger model are used up"
    elif MODES[mode].deep:
        tier, why = "deep", f"mode {mode}"
    elif heavy:
        tier, why = "deep", f"attached {heavy[0]}"
    elif len(text) > LONG:
        tier, why = "deep", "long question"
    else:
        tier, why = "light", "short question"
    if tier == "deep":
        return Route(tier, s.model_deep, s.effort_deep, s.max_output_deep, why)
    return Route(tier, s.model_light, s.effort_light, s.max_output_light, why)
