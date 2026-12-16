# Market structure and levels: the exact rules (Stage 3)

Ideas like "order block" or "liquidity sweep" come from discretionary trading. Different books and
YouTube channels define them differently. Soba uses **one written rule for each**, so that you can
check every box and label on the chart by hand, and so that two people using the same settings
always see the same thing.

All of them follow Soba's indicator rules:

* They only read the candles (and, for the volume profile, the order flow) that the simulated
  market engine sends. They never make up prices or volume.
* **No look-ahead.** A shape appears only when the candle that completes it has closed. Anything
  drawn from the forming candle is **provisional**: dashed, faded and, for labels, marked with `?`.
  It can still disappear before the candle closes.
* Settings for every rule below are in the indicator's Inputs tab. The (i) button in the library
  shows the same rule.

## Swings (used by most of the others)

A candle is a **swing high** when its high is strictly above the highs of the `left` candles
before it, and at least as high as the highs of the `right` candles after it. A **swing low** is
the same with lows. With two equal highs next to each other, only the first counts.

A swing is only known when the `right` candles after it have closed. So its label appears `right`
candles after the candle it points at. That is a **delay**, not a repaint: once drawn, it never
moves. (The library says "Repainting: delayed" for these indicators.)

Labels compare a swing with the previous swing of the same kind: **HH** higher high, **LH** lower
high, **HL** higher low, **LL** lower low, **EQH / EQL** exactly equal.

## Market Structure (BOS / CHoCH / MSS)

* A level **breaks** when a candle closes above the latest swing high (or below the latest swing
  low). Choose "wick" to count any trade beyond it instead of the close. Each swing breaks once.
* The first break sets the trend.
* **BOS** (break of structure): a break in the trend's direction. The trend continues.
* **CHoCH** (change of character): a break against the trend. The trend flips.
* **MSS** (market structure shift, optional): a CHoCH made by a candle whose body is at least the
  chosen multiple of ATR(14), meaning it was made with displacement.
* The dashed line runs from the broken swing to the candle that broke it.

## Fair Value Gaps (FVG)

* **Bullish:** a candle's low is above the high of the candle two before it. The box covers that
  gap and starts at the first of the three candles.
* **Bearish:** a candle's high is below the low of the candle two before it.
* Optional minimum size: a multiple of ATR(14).
* **Mitigated** when a later candle trades into the gap (touch), through its middle (half), or all
  the way through it (full), whichever you choose. The box then stops at that candle. It is hidden,
  or faded if "Keep mitigated gaps" is on.

## Order Blocks (OB)

* These use the swings and the close-break rule above.
* On a bullish break, look at the candles from the broken swing high up to the break. Find the
  lowest one, then take the **last down-close candle at or before it**. Its range (or its body, if
  you choose) is the bullish order block.
* Bearish blocks are the mirror image.
* A block is marked **tested** once price trades back into it. It ends (**broken**) when a candle
  closes beyond its far side.

## Supply & Demand Zones

* **Departure candle:** its range is at least the departure size × ATR(14), and its body is at
  least half its range.
* **Base:** the run of up to N candles right before the departure whose ranges are each at most
  the base size × ATR.
* **Demand** (departure up): the zone runs from the base's lowest low to the top of its highest
  body.
* **Supply** (departure down): the zone runs from the base's highest high to the bottom of its
  lowest body.
* Each time price comes back into the zone counts as one test. The zone ends when a candle closes
  beyond its far edge.

## Liquidity: pools, sweeps, equal highs/lows

* Every untaken swing high is **buy-side liquidity (BSL)**: stops of short sellers rest above it.
  Every untaken swing low is **sell-side liquidity (SSL)**.
* When a candle trades through a level and **closes back on the other side**, it is a **sweep**
  (a stop run). If it closes beyond the level, the level was simply taken. Either way the level
  ends.
* **EQH / EQL:** a new swing high within the tolerance (× ATR(14)) of an earlier untaken swing high
  is joined to it as equal highs. Equal lows work the same way.

## Premium & Discount

* The range runs from the latest confirmed swing low to the latest confirmed swing high, widened
  if price has since gone beyond either end.
* The middle of the range is **equilibrium**. Above it is **premium**, below it is **discount**.
* Every candle uses only the swings confirmed by its own close.

## Previous Period High & Low, and Pivot Points

* Periods are fixed slices of **simulated UTC time**: 1 hour, 4 hours, 1 day, or 1 week starting
  Monday. Soba's markets trade 24/7, so there are no exchange sessions.
* **Auto** picks a period that fits the chart: 1 hour on 1m, 4 hours on 5m and 15m, 1 day on 30m
  and 1h, 1 week above that.
* The first period in the history is usually cut off, so it is never used as the "previous"
  period (its high and low would be wrong).
* Pivot formulas use the previous period's high H, low L, close C (and open O for DeMark):

| Type | Formulas |
|---|---|
| Classic | P = (H+L+C)/3, R1 = 2P−L, S1 = 2P−H, R2 = P+(H−L), S2 = P−(H−L), R3 = H+2(P−L), S3 = L−2(H−P) |
| Fibonacci | P as classic; R/S = P ± 0.382, 0.618, 1.000 × (H−L) |
| Woodie | P = (H+L+2C)/4, then as classic |
| Camarilla | R/S = C ± (H−L) × 1.1/12, 1.1/6, 1.1/4 |
| DeMark | X = H+2L+C if C<O, 2H+L+C if C>O, else H+L+2C; P = X/4, R1 = X/2−L, S1 = X/2−H |

## Auto Support & Resistance

* Take the latest N confirmed swings and group prices that are within the tolerance (× ATR(14)) of
  each other.
* A group with at least the minimum number of swings becomes a level, drawn at the group's average
  price from its first swing to now.
* The strongest levels are shown: most swings first, then the most recent.
* Levels are rebuilt each time a new swing is confirmed (the library says "Repainting: redraws").

## Auto Fibonacci

* Uses the latest confirmed swing high and swing low.
* If the high came later, the move was up, and level r sits at high − r × (high − low).
* If the low came later, the move was down, and the levels are measured up from the low.
* 0 is the end of the move and 1 is its start. Extensions 1.272 and 1.618 are optional.
* The levels move to the newest move when a new swing is confirmed.

## Anchored VWAP

* Starting at the anchor candle: the running sum of price × volume, divided by the running sum of
  volume. Bands are optional, at a chosen number of volume-weighted standard deviations.
* Anchors:
  * the latest confirmed swing low or swing high;
  * the lowest low or highest high of the last N closed candles;
  * N candles ago.
* Each point uses only candles up to itself. When the anchor changes, the line is redrawn from the
  new anchor.

## Candlestick patterns (21)

Patterns are only reported once their last candle has closed. "After a fall" means the candle
before the pattern closed below its simple moving average (default length 10); "after a rise"
means above it.

Soba's markets trade continuously, so a candle opens where the last one closed. Patterns that
textbooks define with a **gap** use "opens at or beyond the previous close" instead.

| Abbr. | Pattern | Rule |
|---|---|---|
| D | Doji (off by default) | Body ≤ 10% of the range (setting) |
| DD | Dragonfly doji | Doji, upper shadow ≤ 10%, lower shadow ≥ 60% of the range |
| GD | Gravestone doji | Doji, lower shadow ≤ 10%, upper shadow ≥ 60% |
| H | Hammer | After a fall: body ≤ 35% of range, lower shadow ≥ 2 × body, upper ≤ 15% |
| HM | Hanging man | The hammer's shape after a rise |
| IH | Inverted hammer | After a fall: body ≤ 35%, upper shadow ≥ 2 × body, lower ≤ 15% |
| SS | Shooting star | The inverted hammer's shape after a rise |
| BM | Bullish / bearish marubozu | Body ≥ 90% of the range |
| BE | Bullish / bearish engulfing | Opposite candle, opens at or beyond its close, closes beyond its open, bigger body |
| BH | Bullish / bearish harami | Long candle (body ≥ 60% of range), then a body inside it less than half its size |
| PL | Piercing line | Long down candle, then up candle opening at or below its close, closing above its middle but below its open |
| DC | Dark cloud cover | The mirror image of the piercing line |
| TT / TB | Tweezer top / bottom | Up then down candle (or down then up) whose highs (lows) are within 5% of the larger range |
| MS / ES | Morning / evening star | Long candle, small candle (body ≤ 30% of the first), then an opposite candle closing beyond the first body's middle |
| 3WS / 3BC | Three white soldiers / black crows | Three long candles in one direction, each closing further, opening inside the previous body, with short shadows on the closing side |

Hammer, hanging man, inverted hammer and shooting star always need the trend before them (that is
the only thing that tells them apart). For the other reversal patterns the trend can be switched
off. Bullish patterns are marked under the candle, bearish ones above. Patterns describe the past.
In a simulated market they predict nothing about real markets.

## Volume Profile (periodic)

* For each period, the simulated volume traded at each price is added up from the server's
  **order flow** and grouped into about N rows. It is never estimated from candles.
* **POC** (point of control): the row with the most volume.
* **Value area:** start at the POC and keep adding the bigger neighbouring row until it holds the
  chosen share of the volume (70% by default). VAH and VAL are its top and bottom.
* Bars are split into buyer-initiated and seller-initiated volume.
* The current period's profile is provisional until the period ends.
* The server keeps order flow for the latest 1000 candles of the chart's timeframe, so older
  periods have no profile. The oldest period, if it is cut off, is not shown.
