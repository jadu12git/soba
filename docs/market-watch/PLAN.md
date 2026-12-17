# Market Watch, watchlists & instruments: implementation plan

Step 6 of Soba. Goal: a right-hand sidebar with a Market Watch panel where you find simulated
instruments, keep them in watchlists, watch live prices and switch the chart, without ever
restarting a market, touching a trade or inventing a number.

## What already existed (inspected first)

- One `InstrumentSpec` registry (`market/instruments.py`) used by the engine, candles, broker
  and the instruments API. Four Soba originals: SBX, ARCZEN, KITE, OREX.
- `MarketRuntime` per market (global, practice-demo at 60x), one tick stream per symbol, all
  timeframes aggregated from it, 5000 candles kept per timeframe.
- One WebSocket per page with per-subscription sequence numbers (`streaming/gateway.py`).
- Broker with SQLite store, guest bearer tokens, account WebSocket channel.
- `demo.html` page with chart, drawings toolbar (left), trading panel (bottom), shortcut dialog.

## Stages (each one a commit in the PR)

1. **Instruments.** Add 8 instruments in 4 categories (Forex, Commodities, Indices, Crypto)
   with behaviour profiles built from the existing generator's parameters (no new RNG, the
   four originals' series unchanged). Categories, descriptions, profile labels in the API.
   Statistical tests that the profiles really differ (volatility ordering, bursts, spreads).
2. **Market data for Market Watch.** Server-side summaries (change over documented simulated
   reference periods, range, volatility, sparkline from real closes), measured conditions for
   Learning Assist, instrument search, and a single `watch` WebSocket subscription that carries
   quotes for every watched symbol plus refreshed summaries once per simulated minute.
3. **Watchlists on the server.** Watchlists, sections, items, favorites, recents and
   preferences in SQLite (schema v3), owned by the guest user, with limits, validation and a
   default list created once. REST API under `/v1/watchlists` and `/v1/market-prefs`.
4. **Frontend.** `static/marketwatch/`: pure model, shared subscription manager (refcounted,
   one server subscription), REST client with debounced preference saves, extensible right
   sidebar, Market Watch panel (table, sections, sorting, filters, drag and drop with keyboard
   alternatives, context menu, details, Learning Assist), search dialog, compare dialog. The
   chart header becomes an instrument button that opens search; the chart's own quote comes from
   the same shared feed.
5. **Verification.** Unit tests (Python and JS), the 9 browser scenarios from the spec,
   accessibility scan, rendering benchmark for 10/50/100 rows, final report (`REPORT.md`).

Methodology for every computed number: `METHOD.md`.
