# Soba

Soba is a gamified trading simulator. Every market, price and balance in it is
**simulated**: prices come from Soba's own seeded market engine, never from a
real exchange, data vendor or historical replay, and there is no real money.

This repository currently contains **Phase 1**: the synthetic market engine,
multi-timeframe candle aggregation from a single tick stream, and real-time
WebSocket streaming, written in Python with FastAPI.

## Getting started (step by step, macOS + VS Code)

You need **Python 3.12 or newer** (3.15 is fine), **Git** and **VS Code** with
the **Python** extension (by Microsoft). Check Python in the Terminal app:

```bash
python3.15 --version
```

If that prints `Python 3.15.x`, you're good. Always use `python3.15` (not plain
`python3`) when creating the virtual environment below: on a Mac, plain
`python3` can point at an older Apple-provided Python that is too old.

### 1. Clone the repository in VS Code

1. Open VS Code. Press `Cmd+Shift+P`, type **Git: Clone**, press Enter.
2. Paste `https://github.com/jadu12git/soba.git` and press Enter.
3. Pick a folder (for example `~/code`), then click **Open** when VS Code asks.

You now have the whole project in the left sidebar (the Explorer).

### 2. Open a terminal inside VS Code

Menu **Terminal > New Terminal** (or `` Ctrl+` ``). It opens in the project
folder. Every command below is typed there.

### 3. Create a virtual environment and install

A *virtual environment* (venv) is a private folder of Python packages just for
this project, so nothing gets installed into your system Python.

```bash
cd backend
python3.15 -m venv .venv          # create the venv (only once)
source .venv/bin/activate         # turn it on; your prompt now starts with (.venv)
python -m pip install --upgrade pip
pip install -e ".[dev]"           # install Soba + its tools (takes a minute)
```

`-e` means "editable": when you change a file in `src/`, the change is used
right away without reinstalling. `[dev]` adds the testing and linting tools.

Then tell VS Code to use this venv: `Cmd+Shift+P` > **Python: Select
Interpreter** > choose the one that shows `backend/.venv`. (The repo's
`.vscode/settings.json` already points there, so it may be picked for you.)

> **`uvicorn: command not found`?** The venv isn't active in this terminal.
> Run `source .venv/bin/activate` from the `backend` folder. You need to do
> this in every new terminal window.

### 4. Run the server

```bash
./run.sh
```

`run.sh` (in `backend/`) does the setup for you: it uses the venv, creates a
master secret once in `backend/.soba-secret` (every simulated price is derived
from it, and keeping the same one means prices stay the same across restarts),
and starts the server. Open the file to see each step explained.

Wait for `Application startup complete` (it first generates 48 simulated hours
of price history, about 5 seconds). Then open in your browser:

* http://127.0.0.1:8000/demo : a live candlestick chart. Switch the market to
  "Practice demo at 60x" to watch a simulated hour pass every minute.
* http://127.0.0.1:8000/docs : the interactive REST API docs.

**Keep that terminal open** while you use the page: the page gets all its
data from the server. Stop the server with `Ctrl+C`.

#### If something goes wrong

* **Page says "Failed to load" or "can't reach the Soba server"**: the server
  stopped. Look at the terminal running `./run.sh` for an error, then start it
  again.
* **`No module named 'soba'`** when running `uvicorn` yourself: newer Python
  on macOS can skip the editable-install link file. `./run.sh` already works
  around this with `--app-dir src`; if you start uvicorn by hand, add
  `--app-dir src` too.
* **`address already in use`**: another server is still running on port 8000.
  Stop it with `Ctrl+C` in its terminal, or run `./run.sh 8001`.
* **Starting it by hand** (what `run.sh` does):
  ```bash
  source .venv/bin/activate
  export SOBA_MASTER_SECRET=$(python -c "import secrets; print(secrets.token_hex(32))")
  uvicorn --factory soba.main:app_factory --app-dir src --port 8000
  ```

### 5. Run the tests

Open a second terminal (the `+` button in the terminal panel), then:

```bash
cd backend
source .venv/bin/activate
pytest                 # 146 tests, about 45 s; includes statistical realism checks
pytest -m "not slow"   # quicker: skips the statistical and benchmark tests
```

You can also use the **Testing** panel (the flask icon in VS Code's left bar)
to run and debug single tests with a click.

Code style and type checks (CI runs these on every push and pull request):

```bash
ruff check src tests && ruff format --check src tests
mypy                   # strict type checking
```

### Your daily loop

After a pull request is merged, one command gets it running:

```bash
cd backend && ./update.sh         # pull main, install packages, restart the server
```

Then refresh the demo page. (The server tells the browser to re-check the chart files on
every load, so you won't see an old cached version.)

Or step by step:

```bash
git pull                          # get the latest merged work
cd backend && source .venv/bin/activate
pip install -e ".[dev]"           # only if pyproject.toml changed
pytest -m "not slow"
./run.sh                          # start the server
```

### With Docker (optional)

```bash
export SOBA_MASTER_SECRET=$(python3 -c "import secrets; print(secrets.token_hex(32))")
docker compose up --build
```

## How the code is organized

```
soba/
  README.md               this guide
  docker-compose.yml      run everything in containers (optional)
  .github/workflows/ci.yml  checks GitHub runs on every push and PR
  backend/
    pyproject.toml        package definition, dependencies, tool settings
    src/soba/
      main.py             creates the FastAPI app and starts the markets
      config.py           settings read from SOBA_* environment variables
      core/prices.py      exact tick <-> decimal string formatting
      market/             the simulated market
        instruments.py    fictional instruments: SBX, ARCZEN, KITE, OREX
        params.py         process parameters (server-only)
        seeding.py        HMAC seed derivation, commit and reveal
        engine.py         the price process (the heart of the simulator)
        candles.py        timeframes (1m ... 1d) and candle aggregation
        clock.py          simulated clock with speed and pause
        runtime.py        runs one market and publishes updates
        registry.py       keeps track of running markets
      streaming/          real-time data over WebSockets
        hub.py            pub/sub with coalescing mailboxes
        protocol.py       message shapes
        gateway.py        the /v1/stream WebSocket endpoint
      broker/             the simulated brokerage (virtual money only)
        money.py          rounding rules for money and quantities (Decimal, never float)
        instruments.py    trading specs: units, tick value, margin, currency
        quotes.py         latest bid / ask per instrument from the market's ticks
        models.py         orders, fills, positions, trades, ledger entries; the order state machine
        calc.py           P&L, commission, margin and risk-sizing formulas (pure, tested by hand)
        service.py        accounts, orders, execution, positions, margin calls, liquidation, ledger
        store.py          SQLite tables and constraints (one transaction per operation)
        auth.py           guest sign-in tokens and rate limiting
      api/broker.py       REST brokerage endpoints (/v1/accounts/...)
      api/markets.py      REST market-data endpoints
      api/problems.py     standard JSON error responses
      static/demo.html    live demo chart (TradingView Lightweight Charts)
      static/chart-view-controls.js  zoom / scroll / reset buttons for the chart
      static/indicators/  the Indicators button, library, legends and indicator panes
        math.js           streaming SMA / EMA / RMA / WMA / stdev (push = candle closed, peek = forming)
        registry.js       what an indicator definition contains, settings checks, search
        trend.js, momentum.js, volatility.js, volume.js   the standard indicator definitions
        swings.js         swing highs/lows (with confirmation time) and BOS / CHoCH structure
        structure.js, levels.js, patterns.js, profile.js   stage 3: market structure, S/R levels,
                          candlestick patterns, volume profile (62 indicators so far)
        objects-layer.js  draws boxes, levels and labels (shapes) on the price chart
        engine.js         candles in, indicator values out (shares the chart's candle messages)
        mtf.js            multi-timeframe: line up higher-timeframe values with no look-ahead
        state.js          applied indicators, panes, favorites, templates (saved in the browser)
        renderer.js, library-panel.js, settings-dialog.js, index.js   drawing and dialogs
      static/drawings/    the drawing toolbar on the left of the chart and everything you draw
      static/trading/     order ticket, Buy/Sell bar, position lines and the bottom trading panel
        coords.js         time + price <-> screen pixels (drawings never store pixels)
        geometry.js       line, channel, measurement and magnet maths
        registry.js       the tool list and toolbar groups; tools-*.js define the tools
        tools-structure.js, tools-patterns.js, tools-shapes.js, tools-notes.js   structure labels and zones,
                          chart patterns, shapes and freehand brushes, notes and labels
        fib.js, risk.js   Fibonacci level maths and Long / Short position sizing (risk, costs, margin)
        settings-panel.js the settings panel of a drawing (Fibonacci levels, position sizing)
        store.js, prefs.js  drawings, undo / redo and preferences (saved in the browser)
        layer.js          paints drawings inside the chart (a Lightweight Charts primitive)
        controller.js     clicks and drags -> drawings; selecting, moving, reshaping
        toolbar.js, context-toolbar.js, index.js   the toolbars and wiring
        object-tree.js, favorites-bar.js, shortcuts-dialog.js   managing drawings, favorites, shortcuts
        manage.js         layer order, groups, timeframe visibility and shortcut rules (no DOM, tested)
        learning.js, learning-ui.js   Learning Assist: tool guides, step hints, Review my analysis
        tools-advanced.js Fib channel and time zones, regression trend, Gann box and fan
    tests/js/             JavaScript tests for static/ (run with node --test)
    tests/                pytest tests, one file per module
```

The indicator roadmap (what is built in each stage and what is blocked) is in
[`docs/indicators/PLAN.md`](docs/indicators/PLAN.md), and the exact rules of the market structure
indicators (swings, BOS/CHoCH, fair value gaps, order blocks...) are in
[`docs/indicators/STRUCTURE.md`](docs/indicators/STRUCTURE.md). The drawing tools roadmap is in
[`docs/drawings/PLAN.md`](docs/drawings/PLAN.md). The broker and execution engine (every
trading rule: fills, margin, liquidation, the ledger) is described in
[`docs/broker/PLAN.md`](docs/broker/PLAN.md). Trading Challenges (the rules, how each limit is
calculated, and what was tested) are in [`docs/challenges/METHOD.md`](docs/challenges/METHOD.md) and
[`docs/challenges/REPORT.md`](docs/challenges/REPORT.md). Leaderboard & Competition (scores, ties,
ratings, seasons, what was tested) is in [`docs/competitions/METHOD.md`](docs/competitions/METHOD.md)
and [`docs/competitions/REPORT.md`](docs/competitions/REPORT.md). The AI coach (what it may
read, how its answers are checked, how to test it) is in [`docs/coach/METHOD.md`](docs/coach/METHOD.md),
[`docs/coach/EVALUATION.md`](docs/coach/EVALUATION.md) and
[`docs/coach/REPORT.md`](docs/coach/REPORT.md). Social & Community (who can see what, how posts are
ordered, moderation) is in [`docs/community/METHOD.md`](docs/community/METHOD.md) and
[`docs/community/REPORT.md`](docs/community/REPORT.md). Platform Settings (which value
applies, sync, risk rules, practice markets) is in [`docs/settings/METHOD.md`](docs/settings/METHOD.md) and
[`docs/settings/REPORT.md`](docs/settings/REPORT.md).

A good reading order for learning: `core/prices.py` > `market/candles.py` >
`market/clock.py` > `market/engine.py` > `market/runtime.py` >
`streaming/hub.py` > `main.py`. Each has a matching test file in `tests/`
that shows how it's used.

## How we work

New work arrives as small **pull requests** (PRs). Each PR explains what
changed, why, and has a "What you'll learn" section. Review it on GitHub, pull
the branch to try it locally if you like (`git fetch && git checkout
<branch>`), ask questions in the PR comments, then merge. `main` always
passes CI.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `SOBA_MASTER_SECRET` | random per process (warning) | 32+ bytes (hex) from which every market seed is derived. Keep secret. |
| `SOBA_PREROLL_HOURS` | 48 | Simulated history generated at startup |
| `SOBA_GENESIS_MS` | start of UTC day before pre-roll | Fixed genesis for the shared market, for reproducible restarts |
| `SOBA_DEMO_MARKETS` | true | Also run the `practice-demo` market |
| `SOBA_DEMO_SPEED` | 60 | Speed of the demo market (max 600) |
| `SOBA_COALESCE_MS` | 100 | Minimum interval between streamed updates per subscription |
| `SOBA_HEARTBEAT_S` | 15 | Server heartbeat interval on idle WebSocket connections |
| `SOBA_MAX_SUBSCRIPTIONS` | 50 | Per WebSocket connection |
| `SOBA_ENGINE_INTERVAL_MS` | 50 | How often each market catches up to its clock |
| `SOBA_CORS_ORIGINS` | none | Comma-separated origins allowed to call the REST API |
| `SOBA_BROKER_DB` | `data/soba-broker.db` | SQLite file with accounts, orders and the ledger (relative to `backend/`) |
| `SOBA_ADMIN_USERS` | none | Comma-separated user ids that may review integrity questions and appeals in competitions |
| `SOBA_COMMUNITY_DB` | `data/soba-community.db` | SQLite file of the community, separate from trading |
| `SOBA_COMMUNITY_MODERATORS` | none | Comma-separated user ids that may read reports and decide. Needed before others use the community |
| `SOBA_COMMUNITY_RATE_FACTOR` | 1 | Multiplies the community's speed limits (for tests) |
| `SOBA_AI_PROVIDER` | none | `anthropic` turns the AI coach on, see below |

### Turning the AI coach on (optional)

SOBA works completely without it. The coach's calculators, checklists, reviews and improvement plans
don't need AI either. For written answers it needs a language model, which is a **paid service with
your own account**. Nothing in SOBA includes free AI.

1. Sign in on the machine that runs the server:

   ```bash
   ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
   ```

   If you use a key, put `ANTHROPIC_API_KEY=...` in `backend/.env`. That file is in `.gitignore`.
2. Add `SOBA_AI_PROVIDER=anthropic` to `backend/.env` and start `./run.sh` again.
3. Set a spending limit in your provider's console before you let other people use it.

Good to know before you do:

- Questions, the records you attach or allow, and earlier messages of that conversation go to
  Anthropic. The coach shows this before the first question, and Coach Settings show every permission.
- The default larger model, Claude Opus 5.6, needs an account with 30-day data retention. With zero
  data retention, set `SOBA_AI_MODEL_DEEP=claude-opus-5-5`.
- If the larger model declines a question for safety reasons, the provider may answer it with
  another of its models (its "fallback" option is on).

| Variable | Default | Meaning |
| --- | --- | --- |
| `SOBA_AI_MODEL_LIGHT` / `_DEEP` | `claude-haiku-5-5` / `claude-opus-5-6` | Simple questions / reviews and analysis |
| `SOBA_AI_EFFORT_LIGHT` / `_DEEP` | low / medium | How much the model thinks before it answers |
| `SOBA_AI_DAILY_USER_TOKENS` | 400000 | One person's allowance a day |
| `SOBA_AI_DAILY_USER_DEEP` | 60 | Answers by the larger model a day, then the smaller one takes over |
| `SOBA_AI_MONTHLY_TOKENS` | 20000000 | The whole platform; then the coach pauses until next month |
| `SOBA_AI_PER_MINUTE` / `_CONCURRENT` | 8 / 4 | Questions a minute per person / answers at the same time |
| `SOBA_AI_PRICES` | empty | JSON with your prices per million tokens, for the cost line of the admin report |

All other limits (sizes, tools, timeout) are in `backend/src/soba/coach/settings.py`.

## How the engine works

`backend/src/soba/market/engine.py` advances each instrument in 1-second
simulated steps on the log of the mid price:

* **Regimes**: a hidden Markov chain over range, trend up, trend down and
  turbulent states. Ranges pull price towards their centre; trends move an
  anchor line that price follows with noise, which produces pullbacks.
* **False breakouts**: when a young trend ends, there is a chance the market
  returns to the range it broke out of.
* **Volatility clustering**: a slow log-volatility factor (hours) times a fast
  standardised GARCH(1,1) component (minutes), with Student-t innovations.
* **Shocks**: Poisson news events release a decaying price impulse, boost
  volatility, drain liquidity and often switch the market to turbulent.
* **Liquidity**: a mean-reverting factor plus an intraday activity curve sets
  spreads and volume.

Output is quantised to integer ticks; bid and ask sit symmetrically around the
mid. Random numbers are drawn in fixed blocks in a fixed per-step layout, so
the same seed and start time always produce the same ticks however the engine
is stepped, paused or restored from a snapshot. Golden hashes in
`tests/test_engine.py` pin the output; if they change, bump
`soba.ENGINE_VERSION`.

All seven timeframes (1m, 5m, 15m, 30m, 1h, 4h, 1d) are folded from the same
tick stream in `market/candles.py`, aligned to UTC in simulated time.

Seeds are derived as HMAC-SHA256(master secret, market id), then per
instrument. Markets publish SHA-256 of their seed (`seed_commitment`) so a
competition can reveal the seed afterwards and anyone can verify the prices.

## Streaming protocol (summary)

Connect to `/v1/stream` and send JSON:

```json
{"op": "subscribe", "channel": "candles", "id": "c1", "market": "global", "symbol": "SBX", "tf": "5m", "history": 300}
{"op": "subscribe", "channel": "quotes", "id": "q1", "market": "global", "symbol": "SBX"}
{"op": "unsubscribe", "id": "c1"}
{"op": "ping"}
```

Each subscription gets `subscribed`, then a `snapshot` with `seq` 0, then
updates with `seq` rising by exactly 1. Forming candles and quotes are
coalesced (at most one per 100 ms); closed candles arrive exactly once with
`final: true`. Slow consumers are closed with code 4008 and should reconnect.
