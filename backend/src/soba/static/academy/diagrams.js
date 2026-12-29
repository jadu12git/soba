// Static teaching diagrams (SVG). Each has a text description in the lesson content for screen
// readers; colours are paired with labels so nothing depends on colour alone.

const G = "var(--up)", R = "var(--down)", O = "var(--accent)", T = "var(--tx1)", M = "var(--tx3)";
const txt = (x, y, s, o = {}) => `<text x="${x}" y="${y}" fill="${o.c ?? T}" font-size="${o.s ?? 12}" text-anchor="${o.a ?? "start"}">${s}</text>`;
const ln = (x1, y1, x2, y2, c = M, w = 1.5, d = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="${w}"${d ? ` stroke-dasharray="${d}"` : ""}/>`;
const svg = (w, h, body) => `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">${body}</svg>`;

function candle(x, o, h, l, c, label) {
  const col = c >= o ? G : R;
  const top = Math.min(o, c), bot = Math.max(o, c);
  return ln(x, h, x, l, col, 2) + `<rect x="${x - 16}" y="${top}" width="32" height="${Math.max(2, bot - top)}" fill="${col}" rx="2"/>` + (label ? txt(x, 192, label, { a: "middle", c: col }) : "");
}

export const DIAGRAMS = {
  candle: () => svg(460, 200,
    candle(110, 140, 30, 175, 60, "Bullish") + txt(140, 34, "High") + txt(140, 64, "Close") + txt(140, 144, "Open") + txt(140, 178, "Low") +
    candle(320, 60, 25, 170, 140, "Bearish") + txt(350, 29, "High") + txt(350, 64, "Open") + txt(350, 144, "Close") + txt(350, 174, "Low") +
    txt(230, 100, "wick", { a: "middle", c: M, s: 11 }) + txt(230, 116, "body", { a: "middle", c: M, s: 11 })),
  bid_ask: () => svg(460, 170,
    ln(40, 50, 420, 50, G, 2) + txt(48, 42, "Ask 100.05 · you BUY here", { c: G }) +
    ln(40, 110, 420, 110, R, 2) + txt(48, 130, "Bid 100.00 · you SELL here", { c: R }) +
    ln(300, 54, 300, 106, O, 2, "4 3") + txt(310, 84, "spread 0.05", { c: O }) + txt(48, 160, "The chart line is drawn from the mid price between them.", { c: M, s: 11 })),
  long_short: () => svg(460, 190,
    `<polyline points="30,150 120,120 210,90 300,60" fill="none" stroke="${G}" stroke-width="3"/>` + txt(30, 30, "Long: buy first, sell later", { c: G }) + txt(30, 175, "profits when price rises", { c: M, s: 11 }) +
    `<polyline points="250,60 330,90 400,120 450,150" fill="none" stroke="${R}" stroke-width="3"/>` + txt(250, 30, "Short: sell first, buy back", { c: R }) + txt(270, 175, "profits when price falls", { c: M, s: 11 })),
  order_types: () => svg(460, 220,
    ln(30, 110, 430, 110, T, 2) + txt(436, 114, "now", { s: 11 }) +
    ln(30, 50, 430, 50, O, 1.5, "5 4") + txt(34, 44, "Buy stop: buys if price RISES to it") +
    ln(30, 170, 430, 170, G, 1.5, "5 4") + txt(34, 164, "Buy limit: buys if price FALLS to it (or better)") +
    txt(34, 104, "Market order: fills now at the ask", { c: M }) + txt(34, 210, "Sell orders mirror this: sell limit above, sell stop below.", { c: M, s: 11 })),
  stop_gap: () => svg(460, 200,
    candle(120, 60, 40, 100, 90) + candle(260, 150, 120, 175, 165) + ln(40, 110, 430, 110, R, 1.5, "5 4") + txt(300, 104, "your stop", { c: R }) +
    ln(260, 110, 260, 150, O, 2, "3 3") + txt(275, 140, "fill at the next price: slippage", { c: O, s: 11 })),
  timeframes: () => svg(460, 190,
    [0, 1, 2, 3, 4].map((i) => candle(40 + i * 40, [120, 110, 100, 95, 85][i], [100, 90, 85, 80, 70][i], [135, 125, 118, 110, 100][i], [110, 100, 95, 85, 80][i])).join("") +
    txt(120, 30, "five 1-minute candles", { a: "middle", c: M, s: 11 }) + `<path d="M260 105 L300 105" stroke="${O}" stroke-width="2" marker-end="url(#a)"/>` +
    `<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="${O}"/></marker></defs>` +
    candle(370, 120, 70, 135, 80) + txt(370, 30, "one 5-minute candle", { a: "middle", c: M, s: 11 })),
  swings: () => svg(460, 200,
    `<polyline points="20,160 70,110 110,135 170,70 210,100 270,40 310,75 370,20 430,60" fill="none" stroke="${T}" stroke-width="2"/>` +
    [[70, 110], [170, 70], [270, 40], [370, 20]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="${R}"/>`).join("") +
    [[110, 135], [210, 100], [310, 75]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="${G}"/>`).join("") +
    txt(20, 192, "Higher highs (red dots) and higher lows (green dots): an uptrend", { c: M, s: 11 })),
  support_resistance: () => svg(460, 200,
    `<rect x="20" y="40" width="420" height="22" fill="color-mix(in srgb, var(--down) 15%, transparent)"/>` + txt(26, 34, "Resistance zone (sellers appeared)", { c: R }) +
    `<rect x="20" y="140" width="420" height="22" fill="color-mix(in srgb, var(--up) 15%, transparent)"/>` + txt(26, 182, "Support zone (buyers appeared)", { c: G }) +
    `<polyline points="20,150 80,52 140,148 200,48 260,152 320,55 380,145 430,90" fill="none" stroke="${T}" stroke-width="2"/>`),
  reward_risk: () => svg(460, 200,
    `<rect x="60" y="30" width="200" height="80" fill="color-mix(in srgb, var(--up) 18%, transparent)"/>` + `<rect x="60" y="110" width="200" height="40" fill="color-mix(in srgb, var(--down) 18%, transparent)"/>` +
    ln(60, 110, 300, 110, T, 2) + txt(306, 114, "Entry") + txt(306, 34, "Target (+2.0 = reward)", { c: G }) + txt(306, 154, "Stop (-1.0 = risk)", { c: R }) +
    txt(60, 185, "Reward-to-risk = 2.0 / 1.0 = 2 : 1", { c: O })),
  drawdown: () => svg(460, 200,
    `<polyline points="20,150 80,110 130,70 180,120 230,140 280,100 330,60 380,40 440,55" fill="none" stroke="${O}" stroke-width="2.5"/>` +
    ln(130, 70, 330, 70, M, 1, "4 4") + ln(230, 70, 230, 140, R, 2, "3 3") + txt(238, 112, "max drawdown", { c: R }) +
    txt(118, 60, "peak", { c: M, s: 11 }) + txt(20, 190, "Drawdown = fall from the highest equity so far", { c: M, s: 11 })),
};

export function diagram(name) {
  return (DIAGRAMS[name] ?? (() => ""))();
}
