"""Suggested content for the journal: tags, emotions, checklists, templates and prompts.

Everything here is a starting point the user can rename, hide or replace. Templates describe
ways of thinking about a setup; they are not trading signals and make no promise of profit.
"""

from __future__ import annotations

from typing import Any

# ---------------------------------------------------------------------------------- tags
# (key, category, label). Keys never change, so analysis survives a rename.
MISTAKE_TAGS: tuple[tuple[str, str, str], ...] = (
    ("early_entry", "Entry", "Entered too early"),
    ("late_entry", "Entry", "Entered too late"),
    ("chased", "Entry", "Chased price"),
    ("no_confirmation", "Entry", "Entered without confirmation"),
    ("no_setup", "Entry", "Entered without a defined setup"),
    ("ignored_plan", "Entry", "Ignored the trading plan"),
    ("excess_risk", "Risk", "Excessive planned risk"),
    ("oversized", "Risk", "Oversized position"),
    ("no_stop", "Risk", "Missing stop loss"),
    ("added_risk", "Risk", "Increased risk after entry"),
    ("widened_stop", "Risk", "Moved stop loss farther away without a reason"),
    ("session_limit", "Risk", "Exceeded my session risk limit"),
    ("concentration", "Risk", "Excessive concentration"),
    ("early_exit", "Exit", "Exited prematurely"),
    ("ignored_exit", "Exit", "Ignored planned exit conditions"),
    ("no_management", "Exit", "Didn't follow the management plan"),
    ("moved_target", "Exit", "Changed the target impulsively"),
    ("fomo", "Behavior", "FOMO"),
    ("revenge", "Behavior", "Revenge trading"),
    ("overtrading", "Behavior", "Overtrading"),
    ("impatience", "Behavior", "Impatience"),
    ("emotional", "Behavior", "Emotional decision-making"),
    ("recover_losses", "Behavior", "Trying to recover losses"),
    ("off_strategy", "Behavior", "Trading outside my strategy"),
)

POSITIVE_TAGS: tuple[tuple[str, str, str], ...] = (
    ("followed_plan", "Process", "Followed the trading plan"),
    ("waited_confirmation", "Process", "Waited for confirmation"),
    ("planned_size", "Risk", "Used planned position sizing"),
    ("respected_stop", "Risk", "Respected stop loss"),
    ("accepted_loss", "Risk", "Accepted a planned loss"),
    ("avoided_setup", "Discipline", "Avoided an unsuitable setup"),
    ("followed_exit", "Process", "Followed exit rules"),
    ("discipline", "Discipline", "Maintained discipline"),
    ("stopped_at_limit", "Discipline", "Stopped after reaching my limit"),
    ("good_review", "Learning", "Completed a meaningful review"),
)

EMOTIONS: tuple[str, ...] = (
    "calm",
    "focused",
    "confident",
    "uncertain",
    "anxious",
    "impatient",
    "frustrated",
    "excited",
    "fatigued",
    "fearful",
    "other",
)

PLAN_ADHERENCE = ("followed", "partly", "broke", "no_plan")

DEFAULT_CHECKLIST: tuple[str, ...] = (
    "I can explain why I am entering this trade.",
    "I have identified my invalidation level.",
    "I understand my planned position size.",
    "I understand my potential loss.",
    "This trade follows my selected strategy.",
    "I am not entering only because I want to recover a previous loss.",
)

# Questions offered when you don't know what to write. Never answered for you.
REFLECTION_PROMPTS: dict[str, tuple[str, ...]] = {
    "entry": (
        "What information supported your entry?",
        "What would have invalidated your setup?",
        "Did the setup match your plan or playbook?",
    ),
    "management": (
        "Did your original reason for entering remain valid?",
        "Did you change your risk after opening the position? Why?",
    ),
    "exit": (
        "Why did the trade end where it did?",
        "Did you follow your exit conditions?",
    ),
    "lesson": (
        "What would you do differently under equivalent conditions?",
        "Would you take the same setup again? Why?",
    ),
    "loss": (
        "Was this a planned loss (the stop you chose) or an unplanned one?",
        "Did you respect the risk you planned?",
    ),
}

# ----------------------------------------------------------------------------- templates
_DISCLAIMER = (
    "An educational framework for practising on simulated markets. Following it does not make a "
    "trade profitable; it helps you act consistently and review what you did."
)


def _setup(
    key: str,
    name: str,
    description: str,
    conditions: str,
    entry: list[str],
    invalidation: list[str],
    risk: list[str],
    exits: list[str],
    mistakes: list[str],
    timeframes: list[str],
    indicators: list[str],
) -> dict[str, Any]:
    return {
        "key": key,
        "name": name,
        "description": description,
        "market_conditions": conditions,
        "instruments": [],
        "timeframes": timeframes,
        "indicators": indicators,
        "entry_criteria": entry,
        "confirmation": [],
        "invalidation": invalidation,
        "risk_rules": risk,
        "exit_criteria": exits,
        "common_mistakes": mistakes,
        "checklist": [],
        "observations": "",
        "note": _DISCLAIMER,
    }


STARTER_SETUPS: tuple[dict[str, Any], ...] = (
    _setup(
        "breakout_retest",
        "Breakout and Retest",
        "Price breaks a level many traders watch, then comes back to test it from the other side.",
        "A clear support or resistance level that price has reacted to before.",
        [
            "Identify an established support or resistance level.",
            "Observe a confirmed breakout (a candle closes beyond the level).",
            "Wait for a potential retest of the level.",
            "Enter only if the retest holds according to your rules.",
        ],
        ["Price closes back on the original side of the level."],
        [
            "Define the invalidation level before entering.",
            "Calculate position size from the planned risk.",
        ],
        ["A target at the next level, or a trailing stop you defined in advance."],
        ["Entering on the first breakout candle", "No invalidation level"],
        ["5m", "15m", "1h"],
        [],
    ),
    _setup(
        "trend_pullback",
        "Trend Pullback",
        "In an established trend, wait for price to pull back before joining the trend.",
        "Higher highs and higher lows (or the reverse for a downtrend).",
        [
            "Confirm the trend on a higher timeframe.",
            "Wait for a pullback toward a level or average you chose in advance.",
            "Look for the pullback to stall before entering.",
        ],
        ["The pullback breaks the last swing low (uptrend) or swing high (downtrend)."],
        ["Stop beyond the last swing.", "Size from the planned risk."],
        ["At the previous trend extreme or a planned multiple of risk."],
        ["Calling every dip a pullback", "Entering against a weakening trend"],
        ["15m", "1h", "4h"],
        ["EMA"],
    ),
    _setup(
        "sr_reversal",
        "Support and Resistance Reversal",
        "Price reaches a level where it reversed before, and shows signs of reversing again.",
        "A level with several earlier reactions; no strong trend straight through it.",
        [
            "Mark the level before price reaches it.",
            "Wait for price to react at the level (e.g. a rejection candle).",
        ],
        ["Price closes clearly through the level."],
        ["Stop just beyond the level.", "Size from the planned risk."],
        ["Toward the middle or the other side of the range."],
        ["Fading a strong trend", "Moving the stop when the level breaks"],
        ["5m", "15m", "1h"],
        [],
    ),
    _setup(
        "range",
        "Range Trading",
        "Price moves sideways between a ceiling and a floor; trade from one edge toward the other.",
        "At least two touches of both the top and the bottom of the range.",
        ["Buy near the floor or sell near the ceiling, after a reaction."],
        ["A close outside the range ends the idea."],
        ["Stop outside the range.", "Size from the planned risk."],
        ["Near the opposite edge of the range."],
        ["Trading the middle of the range", "Ignoring a breakout"],
        ["5m", "15m"],
        [],
    ),
    _setup(
        "ma_trend",
        "Moving Average Trend Following",
        "Follow the direction of a moving average and stay in while price respects it.",
        "Price on one side of a rising (or falling) moving average.",
        [
            "Trade only in the direction of the average's slope.",
            "Enter after price returns toward the average and moves away again.",
        ],
        ["A close on the other side of the average."],
        ["Stop beyond the average or the last swing.", "Size from the planned risk."],
        ["Exit when price closes across the average, or trail the stop."],
        ["Trading flat, choppy averages", "Entering far from the average"],
        ["15m", "1h", "4h"],
        ["EMA", "SMA"],
    ),
)

# A trading plan template is a setup with a pre-trade checklist.
STARTER_PLAN_TEMPLATES: tuple[dict[str, Any], ...] = tuple(
    {
        "key": s["key"],
        "name": s["name"],
        "strategy": s["name"],
        "instruments": [],
        "timeframes": s["timeframes"],
        "entry_conditions": s["entry_criteria"],
        "confirmation": [],
        "invalidation": s["invalidation"],
        "risk_rules": s["risk_rules"],
        "exit_conditions": s["exit_criteria"],
        "checklist": [*DEFAULT_CHECKLIST],
        "note": _DISCLAIMER,
    }
    for s in STARTER_SETUPS
)

DEFAULT_PREFS: dict[str, Any] = {
    "timezone": "UTC",
    "checklist_mode": "plan",  # off | plan (in the plan form) | prompt (before sending an order)
    "checklist_required": False,  # practice restriction: an order waits for the checklist
    "checklist": [*DEFAULT_CHECKLIST],
    "max_risk_pct": None,  # your own per-trade risk limit (% of equity), used by the checks
    "hidden_templates": [],  # starter templates you turned off
    "objective_id": None,
    "auto_screenshots": True,
    "first_review_done": False,
    "filters": {},
    "legacy_imported": False,
}
