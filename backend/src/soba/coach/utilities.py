"""What works without a language model: definitions, calculators, explanations, checklists.

None of this is called AI on the page. It is shown when the coach isn't set up, is limited, or
simply because a checklist is the quicker answer.
"""

from __future__ import annotations

from typing import Any

CHECKLISTS: list[dict[str, Any]] = [
    {
        "id": "before",
        "title": "Before a trade",
        "items": [
            "I can say in one sentence why I want this trade.",
            "I know the price that shows my idea is wrong, and my stop is there.",
            "My position size comes from that stop and my risk limit.",
            "I know what the trade loses at the stop, in USD and in percent of my account.",
            "I know how I will leave the trade when it goes well.",
            "The order ticket shows no warning from my own rules.",
        ],
    },
    {
        "id": "during",
        "title": "While a trade is open",
        "items": [
            "My stop only moves toward the price, never farther away.",
            "A change of my plan has a reason that I can write down.",
            "I haven't added size to make up for a loss.",
        ],
    },
    {
        "id": "after",
        "title": "After a trade",
        "items": [
            "I looked at the decision before I looked at the result.",
            "I compared what I planned with what I did.",
            "I wrote down one thing to keep and at most one thing to change.",
        ],
    },
    {
        "id": "day",
        "title": "Ending a practice day",
        "items": [
            "Every closed trade has a review.",
            "I know whether I kept my risk limit today.",
            "I ended because of my plan, not because of the result.",
            "A day without a trade counts as practice when I can say why I waited.",
        ],
    },
]
EXPLAIN: list[dict[str, str]] = [
    {
        "id": "liquidation",
        "title": "Why was my position closed?",
        "text": "When your equity falls below the maintenance margin, SOBA cancels your entry "
        "orders and closes positions, the largest loss first, until the margin is enough again. "
        "Smaller positions and lower leverage keep you farther away from that point.",
        "lesson": "account-risk-limits",
    },
    {
        "id": "slippage",
        "title": "Why did my stop fill at a worse price?",
        "text": "A stop loss becomes a market order when its price is reached. It fills at the "
        "next available price. In a fast market or after a jump that price is worse.",
        "lesson": "stop-loss-take-profit",
    },
    {
        "id": "rejected",
        "title": "Why was my order rejected?",
        "text": "The ticket and the order list show the reason. Common ones: not enough free "
        "margin, a size below the minimum, a stop on the wrong side of the price, or one of "
        "your own hard limits.",
        "lesson": "market-and-limit-orders",
    },
    {
        "id": "equity",
        "title": "Why does my equity change when my balance doesn't?",
        "text": "The balance changes when something is booked: a closed trade or a cost. Equity "
        "is the balance plus the open profit or loss, so it moves with every price.",
        "lesson": "drawdown",
    },
    {
        "id": "drawdown",
        "title": "How does a trailing drawdown move?",
        "text": "The limit follows your highest equity or balance upward and never comes back "
        "down. The exact version of a challenge is in its rules.",
        "lesson": "drawdown",
    },
]


def utilities(lessons: dict[str, Any]) -> dict[str, Any]:
    return {
        "note": "Fixed texts and SOBA's own calculations. No AI is involved.",
        "checklists": CHECKLISTS,
        "explanations": [x | {"lesson_title": lessons[x["lesson"]].title} for x in EXPLAIN],
    }
