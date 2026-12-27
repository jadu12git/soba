# AI Trading Coach: plan (Stage 12)

The coach is the 7th icon in the right sidebar. It explains, asks and reviews. It never trades,
never predicts and never says buy or sell.

## The idea in one picture

```
 page (static/coach)  --message + attached context-->  api/coach.py
                                                          |
                                                    coach/engine.py   one run = one answer
                                                    |            |
                              coach/providers  <----+            +---->  coach/tools_*.py
                              (the language model)                       (read-only, checked)
                                                                                |
                      broker · journal · analytics · academy · challenges · competitions
```

The model only ever sees what a tool returned, and a tool only returns what four checks allow:

1. **Assistance policy** (`policy.py`): what a running challenge or competition permits. Worked out
   on the server from your open entries, for every run and again for every tool call.
2. **Consent** (`privacy.py`): which kinds of records you let the coach read. Everything starts off.
   Attaching one record allows that record for that conversation.
3. **Ownership**: every tool asks the existing service with *your* user id; another user's record
   looks like a missing one.
4. **Time**: candles end at the moment you pressed Send; the entry stage of a trade review ends at
   the entry.

## What is reused, not rebuilt

| Need | Existing source |
| --- | --- |
| Money, margin, risk of an order | `Broker.summary`, `Broker.preview` |
| Trade facts, plans, checks, timeline | `Journal.entry`, `Journal.chart` |
| Metrics, samples, process/outcome cells, patterns | `Analytics` |
| Lessons, glossary, calculators, mastery | `Academy`, `academy.calculators` |
| Rules, breaches, reports | `Challenges`, `Competitions` |
| Candles | `MarketRuntime.closed_candles` |
| Drawings and undo | `static/drawings` |

The coach's own tables (`coach_*`, schema v9) hold conversations, consents, memory, plans, proposals,
usage and an audit. They store references to trades, never copies of the money.

## Decisions

- **One provider to start, behind an interface.** `Provider.stream()` is the whole contract. The
  first real one is Anthropic (official SDK). Tests use a scripted provider. No key: the coach says
  it isn't set up and the tools that need no AI keep working. It never invents an answer.
- **Two model tiers**, chosen by fixed rules in `routing.py`. Names come from settings.
- **Everything the model may "do" is a proposal card**: a review, an exercise, chart notes, a plan,
  a memory, a strategy draft. The server validates it, you decide, and only then something is saved.
- **Numbers are checked.** After each answer SOBA looks up every number in it. Numbers that match no
  record, calculation or message of yours are listed under the answer.
- **Trade reviews are written in two steps.** The coach must write its view of the entry from what
  was known at the entry. Only then does the server hand over the rest of the trade.
- **An answer belongs to the server, not to the page.** Closing the page or reloading doesn't lose
  it; the page picks the stream up again.

## Stages

12.1 foundation · 12.2 context and learning tools · 12.3 trading intelligence · 12.4 performance
reviews · 12.5 memory, plans, exercises · 12.6 drawings, strategies, challenges, competitions ·
12.7 security, costs, evaluation. Method details: `METHOD.md`. Results and limits: `REPORT.md`.

## Known before starting

- The Strategy Tester doesn't exist in SOBA, so there are no backtest results to interpret.
- Drawings and indicators live in the browser. The page sends them along with the chart you attach;
  the coach labels them as sent by your page.
