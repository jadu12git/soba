# Platform Settings: rules

## Which value applies

From strongest to weakest:

1. Broker, challenge and competition rules, security
2. Your own enforced risk rules
3. What you do now (type in the ticket, move on the chart)
4. A setting you changed on this device (scope `device`, 13 settings: text size, motion, performance, ...)
5. A setting of your profile (scope `account`, 138 settings)
6. The default in the registry

A workspace or template is not a layer. Using one writes its values into your settings, once. Undo brings back the
arrangement from before. Workspaces hold the look, bars, timeframe, chart type and indicators. They never hold orders,
positions, drawings, permissions or one-click trading.

## Saving and several devices

- A change is on screen at once, waits 0.35 s for others, and goes out as one request with the values it replaced.
- The server saves each setting with a revision. Different settings: both stay. The same setting: the later one wins
  and the person is told. The same **sensitive** setting: the one on the server stays and you decide again.
- Other open devices get a message without content over the WebSocket and read again.
- Without a connection changes wait in the browser, survive a reload, and are sent later. Sensitive ones are refused.
- Documents (workspaces, templates) refuse a save that is based on an older revision.

## Risk rules

Twelve rules per practice account, each *off*, *warn* or *refuse*. The server checks them before it accepts an order
and again when a waiting order fills. **Never blocked:** closing, making a position smaller, cancelling, setting or
moving a stop loss. The page shows for each rule what it measures and its value now.

| Rule | Measured |
|---|---|
| Risk per trade | loss at the stop plus both commissions, share of equity. Without a stop it can't be measured and is refused. |
| Total open risk | the same over all positions and the new order |
| Loss per market day | closed trades, or equity since 00:00 UTC market time |
| Drawdown | from the starting balance, or from the highest equity |
| Positions, trades per day, leverage, exposure per instrument | counted or valued with the new order |
| Stop loss, trade plan, review required | present or not |
| Cooldown | minutes of market time after a loss |

Slippage is not included in planned risk. Accounts of challenges and competitions have fixed rules and can't be
changed, reset, renamed or archived here.

## Practice markets

A scenario or difficulty changes the parameters of the market engine only. Speed changes how fast time passes, never
the prices: the same market gives the same prices and fills at 1x and 600x (tested). A step goes to the close of the
next candle, so the broker sees every price on the way. The page and the API never contain the seed. A market pauses
after 3 minutes with nobody connected. After a restart it returns, paused, when its owner does. Limits: 3 per person,
40 running per server, 4 instruments each.

## Import

The server checks the file (1 MB at most) against the registry and shows what would change before anything does.
Permissions, privacy, security and one-click trading are never imported. Unknown or damaged values are listed and left
out. Names are always shown as text.

## History, export, deletion

History keeps changes of risk rules, permissions, privacy, devices, one-click, resets, imports and account deletion,
and can't be edited. The personal export is a ZIP with JSON and CSV files, without tokens or hashes. Deletion needs a
code from the same device and the word DELETE.
