"""Every metric's published definition: what it measures, how it's calculated, why it matters
and its limits. Served at /v1/analytics/definitions and used by Learning Assist ("Explain this
metric"). The texts are fixed; the page adds the user's own numbers as an example."""

from __future__ import annotations

from typing import Any

VERSION = "analytics-1.0"  # bump when any definition below changes meaning

UNIT_TRADE = (
    "One completed trade = one closed position, the same unit as the Trading Journal: adds, "
    "partial closes and every fill of the position belong to it; a reversal is two trades."
)

DEFS: dict[str, dict[str, str]] = {
    "net_pnl": {
        "label": "Net realized P&L",
        "kind": "fact",
        "unit": "money",
        "what": "What your completed trades made or lost after costs.",
        "how": "Sum of each trade's net result: gross P&L - commission - financing, exactly as "
        "the broker booked them. Spread and slippage are already inside the fill prices, so "
        "they are not subtracted again.",
        "why": "It's the financial result of the trades in the selected scope.",
        "limits": "It says nothing about how much risk was taken to get it.",
    },
    "gross_profit": {
        "label": "Gross profit",
        "kind": "calculated",
        "unit": "money",
        "what": "The total of your winning trades.",
        "how": "Sum of net results (after costs) of trades with net > 0.",
        "why": "With gross loss it shows the two sides of your results.",
        "limits": "Uses NET trade results (the convention here), so a trade whose costs turned "
        "a small gain into a loss counts as a loss.",
    },
    "gross_loss": {
        "label": "Gross loss",
        "kind": "calculated",
        "unit": "money",
        "what": "The total of your losing trades, as a positive number.",
        "how": "Sum of |net result| of trades with net < 0.",
        "why": "Compared with gross profit it gives the profit factor.",
        "limits": "Same net-of-costs convention as gross profit.",
    },
    "win_rate": {
        "label": "Win rate",
        "kind": "calculated",
        "unit": "%",
        "what": "The share of completed trades that ended with a net profit.",
        "how": "Winning trades ÷ all completed trades x 100. A break-even trade (net exactly "
        "0.00 at the broker's cent precision) is in the denominator but isn't a win. Win, "
        "loss and break-even rates add up to 100%. The range shown is a 95% Wilson interval.",
        "why": "It tells you how often you're right, not how much you make.",
        "limits": "A high win rate can still lose money if the losses are larger than the "
        "wins. Look at it together with the average win and loss.",
    },
    "loss_rate": {
        "label": "Loss rate",
        "kind": "calculated",
        "unit": "%",
        "what": "The share of completed trades with a net loss.",
        "how": "Losing trades ÷ all completed trades x 100.",
        "why": "The other side of the win rate.",
        "limits": "Same as win rate.",
    },
    "breakeven_rate": {
        "label": "Break-even rate",
        "kind": "calculated",
        "unit": "%",
        "what": "The share of trades whose net result was exactly 0.00.",
        "how": "Break-even trades ÷ all completed trades x 100 (cent precision).",
        "why": "Shows how many trades ended flat after costs.",
        "limits": "Rare after costs, since commission usually makes a flat price a small loss.",
    },
    "avg_win": {
        "label": "Average winning trade",
        "kind": "calculated",
        "unit": "money",
        "what": "How much a winning trade made on average.",
        "how": "Gross profit ÷ number of winning trades.",
        "why": "Together with the average loss it shows whether wins pay for losses.",
        "limits": "One very large win can lift it a lot; compare with the median.",
    },
    "avg_loss": {
        "label": "Average losing trade",
        "kind": "calculated",
        "unit": "money",
        "what": "How much a losing trade lost on average (shown as a positive amount).",
        "how": "Gross loss ÷ number of losing trades.",
        "why": "If it is bigger than the average win, you need a higher win rate to break even.",
        "limits": "Sensitive to a few large losses.",
    },
    "payoff": {
        "label": "Payoff ratio",
        "kind": "calculated",
        "unit": "ratio",
        "what": "How big wins are compared with losses.",
        "how": "Average winning trade ÷ average losing trade.",
        "why": "A payoff above 1 means wins are larger than losses on average.",
        "limits": "Unavailable without at least one win and one loss.",
    },
    "profit_factor": {
        "label": "Profit factor",
        "kind": "calculated",
        "unit": "ratio",
        "what": "How many dollars of winning trades there were for each dollar of losing trades.",
        "how": "Gross profit ÷ gross loss (both net of costs).",
        "why": "Above 1 the winners outweighed the losers in this sample.",
        "limits": "With no losing trade it is unavailable rather than 'infinite'. With few "
        "trades it changes a lot from one trade to the next.",
    },
    "expectancy": {
        "label": "Expectancy",
        "kind": "calculated",
        "unit": "money",
        "what": "The average observed net result per completed trade.",
        "how": "Net realized P&L ÷ completed trades. It equals win rate x average win - loss "
        "rate x average loss (break-evens add 0); both are shown and always agree.",
        "why": "It combines how often you win with how much you win and lose.",
        "limits": "It describes the past sample, not what the next trade will do.",
    },
    "median_trade": {
        "label": "Median trade",
        "kind": "calculated",
        "unit": "money",
        "what": "The middle trade result when all results are sorted.",
        "how": "Middle value (average of the two middle values for an even count).",
        "why": "Compared with the average it shows whether a few big trades drive the results.",
        "limits": "Ignores how large the extremes are.",
    },
    "largest_win": {
        "label": "Largest winning trade",
        "kind": "fact",
        "unit": "money",
        "what": "The single best net trade result.",
        "how": "Largest net result above 0.",
        "why": "Shows the best case you have recorded.",
        "limits": "One trade; see concentration to judge how much results depend on it.",
    },
    "largest_loss": {
        "label": "Largest losing trade",
        "kind": "fact",
        "unit": "money",
        "what": "The single worst net trade result.",
        "how": "Most negative net result.",
        "why": "Large single losses can undo many small wins.",
        "limits": "One trade.",
    },
    "streaks": {
        "label": "Winning and losing streaks",
        "kind": "calculated",
        "unit": "trades",
        "what": "The longest runs of consecutive wins and losses.",
        "how": "Trades in close order (simulated close time). A break-even ends both kinds of "
        "streak.",
        "why": "Losing streaks happen even with a sound approach; knowing yours helps size risk.",
        "limits": "Depends on order; a longer sample usually has longer streaks.",
    },
    "holding": {
        "label": "Average holding time",
        "kind": "calculated",
        "unit": "duration",
        "what": "How long trades stayed open.",
        "how": "Simulated time from the opening fill to the final close, averaged. Practice "
        "(real) time is shown separately: at 60x speed one simulated hour is one real minute.",
        "why": "Holding time and simulation speed together shape how many decisions you make.",
        "limits": "Simulated and practice durations are never mixed in one number.",
    },
    "recovery_factor": {
        "label": "Recovery factor",
        "kind": "calculated",
        "unit": "ratio",
        "what": "Net profit compared with the deepest drawdown.",
        "how": "Net realized P&L ÷ maximum monetary drawdown of the equity curve.",
        "why": "Shows how much was earned per dollar of the worst decline.",
        "limits": "Unavailable without a drawdown or with account-level history missing.",
    },
    "balance": {
        "label": "Balance",
        "kind": "fact",
        "unit": "money",
        "what": "Settled account value from the broker's ledger.",
        "how": "Initial virtual capital + realized P&L - commissions - financing ± adjustments.",
        "why": "It changes only when trades close or costs are charged.",
        "limits": "It ignores open positions.",
    },
    "equity": {
        "label": "Equity",
        "kind": "fact",
        "unit": "money",
        "what": "Account value including open positions.",
        "how": "Balance + unrealized P&L of open positions at the latest executable prices.",
        "why": "It's what the account is worth right now.",
        "limits": "Historical equity exists only from observations recorded since analytics "
        "was installed (plus exact points at period start and reset).",
    },
    "account_return": {
        "label": "Account return",
        "kind": "calculated",
        "unit": "%",
        "what": "How much the account grew or shrank.",
        "how": "Time-weighted: each practice period's return (end equity ÷ starting capital - "
        "1, cash flows removed) chained across periods. A reset's fresh virtual capital is not "
        "a profit.",
        "why": "Compares results independent of how much virtual money you started with.",
        "limits": "Not annualised: simulated time runs at different speeds.",
    },
    "drawdown": {
        "label": "Drawdown",
        "kind": "calculated",
        "unit": "money / %",
        "what": "The decline in account value from a previously observed peak.",
        "how": "Running peak = highest value so far; drawdown = peak - value; drawdown % = "
        "drawdown ÷ peak x 100. With several periods or cash flows the % comes from a "
        "cash-flow-adjusted return index, so a reset can't erase an earlier drawdown.",
        "why": "Two accounts with the same return can have gone through very different declines.",
        "limits": "Measured only at recorded observations: a dip between two observations can "
        "be missed. Equity drawdown and balance (realized) drawdown are shown separately.",
    },
    "underwater": {
        "label": "Time below peak",
        "kind": "calculated",
        "unit": "%",
        "what": "Share of the time the account spent below its previous high.",
        "how": "Each observation's value is assumed to hold until the next one (step rule); "
        "time that starts below the running peak ÷ total observed time.",
        "why": "Long underwater periods are hard to sit through.",
        "limits": "Depends on how often observations were recorded.",
    },
    "r_multiple": {
        "label": "R-multiple",
        "kind": "calculated",
        "unit": "R",
        "what": "A trade's result in units of the risk you planned to take.",
        "how": "Net result ÷ original planned risk (distance from entry to the stop that was on "
        "the position when it opened, x quantity x contract size). A later stop move never "
        "changes it. Trades without a stop have no R and are left out, never set to 0.",
        "why": "It lets you compare trades of different sizes and instruments.",
        "limits": "Only as good as the stop you recorded. Planned risk isn't a guaranteed "
        "maximum loss: a stop can fill at a worse price.",
    },
    "sharpe": {
        "label": "Sharpe ratio (per day)",
        "kind": "calculated",
        "unit": "ratio",
        "what": "Average return compared with how much returns varied.",
        "how": "Mean daily return ÷ standard deviation of daily returns. Daily = each practice "
        "day from the first to the last day in scope, return of the balance (realized) "
        "index; minimum acceptable return 0; at least 20 days. NOT annualised.",
        "why": "Higher means steadier returns for the same average.",
        "limits": "Small samples make it unreliable; accelerated simulation makes annualising "
        "meaningless, so it isn't.",
    },
    "sortino": {
        "label": "Sortino ratio (per day)",
        "kind": "calculated",
        "unit": "ratio",
        "what": "Like Sharpe, but only counts downside variation.",
        "how": "Mean daily return ÷ downside deviation, where downside deviation = √(mean of "
        "min(0, r)²) over all days. At least 20 days. NOT annualised.",
        "why": "Upside swings aren't treated as risk.",
        "limits": "Unavailable when no day lost money.",
    },
    "return_to_drawdown": {
        "label": "Return-to-drawdown",
        "kind": "calculated",
        "unit": "ratio",
        "what": "Account return compared with the deepest percentage drawdown (a Calmar-style "
        "ratio without annualising).",
        "how": "Time-weighted account return % ÷ maximum drawdown %.",
        "why": "Two equal returns with different drawdowns took different amounts of risk.",
        "limits": "Unavailable without a drawdown.",
    },
    "cost_total": {
        "label": "Trading costs",
        "kind": "fact",
        "unit": "money",
        "what": "Explicit charges booked by the broker.",
        "how": "Commission + financing from the ledger. Spread and slippage are shown "
        "separately as ESTIMATES: they are already inside the fill prices and are never "
        "subtracted twice.",
        "why": "Frequent trading pays costs on every round trip.",
        "limits": "Spread estimate = the spread quoted when the order was sent x quantity; it "
        "assumes the exit paid a similar spread.",
    },
    "review_rate": {
        "label": "Review completion",
        "kind": "journal",
        "unit": "%",
        "what": "How many completed trades you reviewed in the journal.",
        "how": "Reviewed trades ÷ completed trades x 100.",
        "why": "Reviews are where most of the learning happens.",
        "limits": "Measures documentation, not the quality of the review.",
    },
    "process": {
        "label": "Process checks",
        "kind": "journal",
        "unit": "checks",
        "what": "Soba's objective checks of each trade (the journal's rubric).",
        "how": "Each check is met, not met or unavailable from records; unavailable checks are "
        "left out of the count. Same rules as the trade detail page.",
        "why": "Separates the quality of the decision from the result.",
        "limits": "Only what records can show; your own assessment is shown separately.",
    },
    "risk_pct": {
        "label": "Planned risk % of equity",
        "kind": "fact",
        "unit": "%",
        "what": "The loss at your stop as a share of equity when the order was sent.",
        "how": "Recorded by the broker with each order (stop distance x quantity x contract "
        "size + estimated commission) ÷ equity.",
        "why": "Consistent risk per trade keeps one loss from dominating results.",
        "limits": "Unavailable for orders without a stop.",
    },
    "mfe_mae": {
        "label": "MFE / MAE",
        "kind": "fact",
        "unit": "money / R / %",
        "what": "The best (MFE) and worst (MAE) unrealized result while the trade was open.",
        "how": "Measured by the broker on every simulated tick at the price you could have "
        "closed at, from entry to exit only. Money at the closed quantity (approximate for "
        "scaled positions); in R when a planned risk exists.",
        "why": "Shows how much room trades needed and how much they gave back.",
        "limits": "Hindsight: not knowable during the trade. Capturing all of the MFE is not a "
        "realistic goal.",
    },
    "concentration": {
        "label": "Profit concentration",
        "kind": "sensitivity",
        "unit": "%",
        "what": "How much of the net result came from a few trades.",
        "how": "Largest win (and top five wins) ÷ net P&L; net P&L without them is a "
        "sensitivity calculation. No trade is removed from any official figure.",
        "why": "Results that depend on one trade are fragile evidence.",
        "limits": "Concentration doesn't prove a strategy is invalid: some approaches rely on "
        "rare large wins by design.",
    },
    "wilson": {
        "label": "95% interval",
        "kind": "calculated",
        "unit": "%",
        "what": "A range of win rates consistent with your sample.",
        "how": "Wilson score interval at 95% confidence.",
        "why": "Small samples give wide ranges: 3 wins in 5 trades is consistent with win "
        "rates from about 23% to 88%.",
        "limits": "Assumes trades are independent, and says nothing certain about future trades.",
    },
}

LEARN: dict[str, dict[str, Any]] = {
    "win_rate_not_enough": {
        "title": "Why win rate is not enough",
        "text": "Win rate only counts how often you won. Expectancy = win rate x average win - "
        "loss rate x average loss. Two examples with the same costs:",
        "examples": [
            "A: wins 80% of trades, average win $20, average loss $100 → 0.8 x 20 - 0.2 x 100 "
            "= -$4 per trade.",
            "B: wins 40% of trades, average win $150, average loss $50 → 0.4 x 150 - 0.6 x 50 "
            "= +$30 per trade.",
        ],
        "note": "This compares numbers; it isn't a recommendation of any strategy.",
    },
    "profit_vs_risk": {
        "title": "Profitability versus risk",
        "text": "Two accounts can both return 10%: one that never fell more than 3% and one "
        "that fell 25% on the way. The second took far more risk for the same result. Look "
        "at return together with drawdown and planned risk per trade.",
    },
    "uncertainty": {
        "title": "Small samples",
        "text": "With few trades, results swing a lot from one trade to the next. A strong or "
        "weak start isn't representative yet. Keep practising deliberately; there's no need "
        "to trade more just to grow the sample.",
    },
    "process_vs_outcome": {
        "title": "Decisions and results",
        "text": "A good outcome doesn't validate a poor decision, a losing trade isn't "
        "necessarily poor execution, and following a plan doesn't prove the plan has a "
        "positive expectancy.",
    },
}

SIMULATED_NOTE = (
    "Simulated practice on synthetic markets. Not real money and not verified brokerage "
    "performance; results in synthetic markets don't show how a strategy would do in real "
    "markets."
)


def catalog() -> dict[str, Any]:
    return {
        "version": VERSION,
        "unit": UNIT_TRADE,
        "metrics": DEFS,
        "learn": LEARN,
        "simulated": SIMULATED_NOTE,
    }
