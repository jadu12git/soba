# Market Watch: how every number is computed

Everything here is computed on the server (`backend/src/soba/market/summary.py`) from data
that has already happened: closed and forming candles, the latest tick, and spreads sampled at
past simulated minutes. Nothing reads the generator's hidden state (regimes, seeds, upcoming
shocks), so no number can reveal what comes next. All prices are simulated.

## Prices

- **Last** is the latest simulated **mid** (halfway between bid and ask), the same price the
  candles are built from. **Bid** and **Ask** are shown separately because sells fill at the
  bid and buys at the ask.
- Prices travel as strings already rounded to the instrument's tick, so the browser never
  re-rounds them. Each quote carries the tick's sequence number; an older or repeated quote
  never replaces a newer one (`model.applyQuote`).

## Reference periods (simulated time)

| Period | Meaning | Reference price |
|---|---|---|
| `24h` (default) | rolling 24 simulated hours | close of the last 1-minute candle that ended at or before now − 24h |
| `day` | the current simulated UTC day | the previous simulated day's last close |
| `1h` | rolling simulated hour | close of the last 1-minute candle that ended at or before now − 1h |

Periods are measured in simulated time, never the viewer's clock and never real exchange
sessions, so a 60x market's "24h" is 24 simulated hours. If history doesn't reach back that
far (5000 one-minute candles are kept, about 3.5 simulated days), the reference is `null` and
so are the change, change %, open, high and low. The UI shows "—", never a made-up 0.

    change     = last − reference
    change %   = (last − reference) / reference × 100

Between summaries (once per simulated minute) the browser updates change from each new quote
with the same formula and the server's reference price.

## Volatility

Standard deviation of 1-minute log returns over the last 24 simulated hours, annualised over a
24/7 simulated year: `sd × √(365 × 1440)`. Same definition as the Historical Volatility
indicator. Needs at least 60 returns, otherwise `null`.

## Sparkline

30-minute closes over the last 24 simulated hours plus the current mid. Real candle data only;
it is omitted rather than drawn from a partial or fabricated series.

## Conditions (Learning Assist)

Descriptions of what has happened, labelled "measured, not predicted". Not trade signals.

| Condition | Measurement | Labels |
|---|---|---|
| Volatility | realised vol of the last 4h of 1m returns ÷ median hourly realised vol over all stored history (needs ≥ 24 hours) | < 0.8 lower · 0.8–1.25 moderate · > 1.25 elevated |
| Direction | efficiency ratio of the last 48 closed 5m candles (4h) = abs(net move) ÷ sum of abs(moves) | ≥ 0.30 directional (up/down by sign) · ≤ 0.15 range-like · otherwise mixed |
| ATR | ATR(14) on 5m candles, Wilder smoothing, as % of the latest mid | number only |
| Spread | current spread ÷ median of spreads sampled once per simulated minute (needs ≥ 30 samples) | > 1.5 wider than usual · < 0.75 tighter · otherwise typical |

When there isn't enough history, the condition says "not enough history yet" instead of a label.

## Compare (Learning Assist)

Normalised so instruments of very different prices can be compared:

- typical move = volatility above; spread as % of mid and in ticks;
- exposure of the minimum size = mid × min quantity × contract multiplier;
- margin for that = exposure × max(instrument margin rate, 1 ÷ account leverage) (the
  broker's own rule);
- value of a 1% move at minimum size = exposure × 1%.

## Instrument behaviour profiles

Each new instrument uses the existing price generator with a parameter profile. Measured on two
seeds over 4 simulated days each (the measurement code is in `tests/test_instrument_profiles.py`):

| Symbol | Profile | Annualised vol | Burstiness (95th/5th pct hourly vol) | Mean spread |
|---|---|---|---|---|
| EURUSD | major FX | 6.3% | 3.99 | 0.0053% |
| GBPUSD | major FX | 7.6% | 3.90 | 0.0082% |
| ARCZEN | major FX (original) | 6.9% | 4.70 | 0.0059% |
| XAUUSD | precious metal | 18.8% | 4.74 | 0.0144% |
| XAGUSD | precious metal | 24.8% | 4.85 | 0.0847% |
| NAS100 | equity index | 21.1% | 4.03 | 0.0050% |
| SPX500 | equity index | 18.1% | 4.73 | 0.0112% |
| SBX | equity index (original) | 18.0% | 4.81 | 0.0086% |
| OREX | energy (original) | 28.6% | 3.80 | 0.0500% |
| BTCUSD | crypto | 59.4% | 4.83 | 0.0241% |
| ETHUSD | crypto | 65.7% | 5.29 | 0.0470% |
| KITE | crypto (original) | 54.9% | 3.57 | 0.0185% |

The tests assert the orderings (FX < indices < crypto, FX < metals < crypto), that metals and
crypto are burstier than FX on average, that FX spreads are tighter than crypto and metals, and
that each instrument is near its configured volatility. They do not claim realism beyond that.
The general realism tests (`tests/test_realism.py`: no exploitable return autocorrelation,
fat tails, volatility clustering) now run for all 12 instruments.

Names like "EURUSD" or "Gold" describe the *kind* of market each profile imitates. Prices start
near familiar levels but are generated by Soba, are not tied to any real market, and are
labelled "Simulated" everywhere they appear.
