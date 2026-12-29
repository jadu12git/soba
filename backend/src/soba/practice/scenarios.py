"""What the scenarios and difficulties of a practice market change.

They change parameters of the ordinary market engine (how long phases last, how strong volatility
is, how often a breakout fails). They never write a price path, and nobody, SOBA included, knows
what the market will do next.
"""

from __future__ import annotations

import dataclasses

from soba.challenges.markets import environment
from soba.market.params import ProcessParams

SCENARIOS: dict[str, tuple[str, str]] = {
    "balanced": ("Balanced", "The normal engine: ranges, trends and turbulent phases take turns."),
    "trending": ("Trending", "Trends last longer and move further; ranges are short."),
    "ranging": ("Moving sideways", "Long ranges, weak trends, more breakouts that fail."),
    "breakout": ("Breakouts", "Short ranges that often end in a trend; fewer breakouts fail."),
    "reversal": ("Reversals", "A trend is often followed by one in the other direction."),
    "high_volatility": ("High volatility", "About 1.7 times the normal volatility, more shocks."),
    "low_volatility": ("Low volatility", "About 0.6 times the normal volatility, fewer shocks."),
    "changing_volatility": ("Changing volatility", "Quiet and hectic phases change faster."),
    "news_shocks": ("Simulated news", "Sudden jumps at least four times per market day."),
}
DIFFICULTIES: dict[str, tuple[str, str]] = {
    "beginner": ("Beginner", "Phases last 1.6 times as long, 40% fewer failed breakouts, 60% fewer "
                 "shocks."),
    "intermediate": ("Intermediate", "The scenario as it is."),
    "advanced": ("Advanced", "Phases last 0.6 times as long, 30% more failed breakouts, volatility "
                 "changes 40% more."),
}  # fmt: skip


def scenario_params(p: ProcessParams, scenario: str) -> ProcessParams:
    r = dataclasses.replace
    if scenario == "breakout":
        return r(
            p,
            mean_duration_s=(4500.0, 2.5 * 3600, 2.5 * 3600, 1200.0),
            transitions=(
                (0.0, 0.47, 0.47, 0.06),
                (0.80, 0.0, 0.08, 0.12),
                (0.80, 0.08, 0.0, 0.12),
                (0.40, 0.30, 0.30, 0.0),
            ),
            trend_drift_sigma=p.trend_drift_sigma * 1.3,
            false_breakout_prob=p.false_breakout_prob * 0.6,
        )
    if scenario == "reversal":
        return r(
            p,
            mean_duration_s=(3600.0, 2 * 3600.0, 2 * 3600.0, 1200.0),
            transitions=(
                (0.0, 0.45, 0.45, 0.10),
                (0.20, 0.0, 0.70, 0.10),
                (0.20, 0.70, 0.0, 0.10),
                (0.30, 0.35, 0.35, 0.0),
            ),
            trend_drift_sigma=p.trend_drift_sigma * 1.2,
        )
    return environment(p, scenario)


def difficulty_params(p: ProcessParams, difficulty: str) -> ProcessParams:
    r = dataclasses.replace
    a, b, c, d = p.mean_duration_s
    if difficulty == "beginner":
        return r(
            p,
            mean_duration_s=(a * 1.6, b * 1.6, c * 1.6, d * 1.6),
            false_breakout_prob=p.false_breakout_prob * 0.6,
            shock_rate_per_day=p.shock_rate_per_day * 0.4,
        )
    if difficulty == "advanced":
        return r(
            p,
            mean_duration_s=(a * 0.6, b * 0.6, c * 0.6, d * 0.6),
            false_breakout_prob=min(0.9, p.false_breakout_prob * 1.3),
            slow_vol_sd=min(1.0, p.slow_vol_sd * 1.4),
        )
    return p


def params(p: ProcessParams, scenario: str, difficulty: str) -> ProcessParams:
    return difficulty_params(scenario_params(p, scenario), difficulty)
