"""The nine coaching modes: which tools each may use, how demanding it is, where to start.

A mode narrows what the coach can do. It can never widen it: the assistance policy and your
permissions apply in every mode.
"""

from __future__ import annotations

from dataclasses import dataclass

LEARN = ("search_academy_content", "look_up_term", "get_lesson", "calculate",
         "get_academy_progress", "get_learning_objectives", "propose_exercise",
         "propose_memory")  # fmt: skip
CHART = ("get_current_market_context", "get_visible_chart_data", "get_indicator_values",
         "get_chart_drawings", "propose_chart_notes")  # fmt: skip
TRADE = ("get_trade_details", "get_trade_chart", "get_trade_execution_history", "get_trade_plan",
         "get_journal_entries")  # fmt: skip
STATS = ("list_trades", "get_performance_metrics", "get_risk_metrics", "get_session_review",
         "propose_improvement_plan")  # fmt: skip
COMMUNITY = ("search_community", "get_community_post", "propose_community_draft")


@dataclass(frozen=True)
class Mode:
    id: str
    title: str
    about: str
    tools: tuple[str, ...]
    deep: bool  # starts with the larger model
    ask: tuple[str, ...]  # suggested first questions


MODES: dict[str, Mode] = {
    m.id: m
    for m in (
        Mode(
            "general", "General tutor", "Ideas, terms and how SOBA works.",
            (*LEARN, *CHART, "get_account_summary", "get_risk_events", "check_trade_plan",
             "get_challenge_rules", "get_competition_rules", "list_trades", "get_trade_plan",
             "get_performance_metrics", "propose_improvement_plan", *COMMUNITY),
            False,
            ("What is the difference between balance and equity?",
             "Why can a stop loss fill at a worse price?",
             "How do I choose a position size?"),
        ),
        Mode(
            "chart", "Chart analysis", "What the chart shows, on one or several timeframes.",
            (*CHART, *LEARN),
            True,
            ("Describe the structure of this chart.",
             "Do the higher and the lower timeframe agree?",
             "Review my drawings and my interpretation."),
        ),
        Mode(
            "trade", "Trade review", "One finished trade: the decision first, the result later.",
            (*TRADE, "record_entry_view", "submit_trade_review", "propose_community_draft", *LEARN),
            True,
            ("Review this trade.", "Was my entry well prepared?",
             "What can I learn from how I managed it?"),
        ),
        Mode(
            "performance", "Performance", "Many trades: figures, patterns and their limits.",
            (*STATS, *TRADE, *LEARN),
            True,
            ("Look at my last 20 trades.", "Which documented mistakes repeat?",
             "Do I follow my own rules more in some sessions than in others?"),
        ),
        Mode(
            "risk", "Risk management", "Position size, stops, exposure and what went wrong.",
            ("check_trade_plan", "get_account_summary", "get_risk_events", "get_risk_metrics",
             "get_current_market_context", "propose_improvement_plan", *LEARN),
            False,
            ("How large would this trade be at 1% risk?", "Why was my order rejected?",
             "What does my open position risk now?"),
        ),
        Mode(
            "strategy", "Strategy", "Turn an idea into clear, testable rules.",
            ("get_strategy_definition", "get_backtest_results", "list_trades",
             "get_performance_metrics", "propose_strategy_draft", *COMMUNITY, *LEARN),
            True,
            ("Help me write down my strategy.", "Which of my rules are unclear?",
             "What would a fair test of my strategy need?"),
        ),
        Mode(
            "challenge", "Challenges", "Exact rules, preparation, and reviews afterwards.",
            ("get_challenge_rules", "get_challenge_results", "get_performance_metrics",
             "propose_improvement_plan", *LEARN),
            False,
            ("How does the drawdown limit of this challenge move?", "How should I prepare?",
             "Why did my last attempt fail?"),
        ),
        Mode(
            "competition", "Competitions", "Rules now, your own results when they are final.",
            ("get_competition_rules", "get_competition_results", *LEARN),
            False,
            ("Explain how this competition is scored.", "What decided my last result?"),
        ),
        Mode(
            "development", "Personal development", "Goals, progress and what to practise next.",
            (*STATS, "get_journal_entries", *COMMUNITY, *LEARN),
            True,
            ("What should I work on first?", "How is my plan going?",
             "Suggest a goal I can measure."),
        ),
    )
}  # fmt: skip


def tools_of(mode: str) -> tuple[str, ...]:
    return tuple(dict.fromkeys(MODES[mode].tools))
