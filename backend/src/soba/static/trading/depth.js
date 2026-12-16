// The order book ladder: the simulated depth behind the current quote, shown in the order ticket.
//
// The server builds the book from the market's seed for every tick (docs/broker/PLAN.md, stage 7)
// and the broker fills orders against these same levels, so what you see here is what a market
// order would walk through. Asks sit on top (cheapest last, next to the spread), bids below.
// When the ticket's preview says an order would use N levels, those rows are highlighted.
//
// ladderModel() is pure (tested in tests/js/trading.test.mjs); createDepthLadder() is the DOM part.

/**
 * Turn a depth answer into rows for the ladder.
 * @param {{bids: {price: string, size: string}[], asks: {price: string, size: string}[]}} depth
 * @param {number} rows  levels to show on each side
 * @returns {{asks: object[], bids: object[], spread: number|null}} each row: price, size, cum (running
 *   total from the touch outwards), pct (size as % of the biggest shown level, for the bar), level
 */
export function ladderModel(depth, rows = 5) {
  if (!depth) return { asks: [], bids: [], spread: null };
  const side = (levels) => {
    let cum = 0;
    return levels.slice(0, rows).map((lv, level) => {
      const size = Number(lv.size);
      cum += size;
      return { price: lv.price, size: lv.size, cum: round(cum), level };
    });
  };
  const asks = side(depth.asks ?? []), bids = side(depth.bids ?? []);
  const biggest = Math.max(1e-12, ...asks.map((r) => +r.size), ...bids.map((r) => +r.size));
  for (const r of [...asks, ...bids]) r.pct = Math.round((+r.size / biggest) * 100);
  const spread = asks.length && bids.length ? +asks[0].price - +bids[0].price : null;
  return { asks: asks.reverse(), bids, spread };
}

const round = (x) => Math.round(x * 1e8) / 1e8;
const fmtSize = (x) => {
  const n = Number(x);
  if (n >= 1e6) return `${round(n / 1e6)}M`;
  if (n >= 1e4) return `${round(n / 1e3)}k`;
  return String(round(n));
};

/**
 * @param {HTMLElement} host  where the ladder goes (inside the ticket)
 * @param {{load: () => Promise<{depth: object|null}>, minGapMs?: number}} ctx
 */
export function createDepthLadder(host, ctx) {
  const el = document.createElement("details");
  el.className = "trd-book";
  el.innerHTML = `<summary>Order book <small>(simulated)</small></summary>
    <table aria-label="Order book: asks above, bids below">
      <thead><tr><th scope="col">Price</th><th scope="col">Size</th><th scope="col">Total</th></tr></thead>
      <tbody></tbody>
    </table>
    <p class="note">Sizes are in the instrument's units. A big order walks down the book and gets a worse average price.</p>`;
  host.appendChild(el);
  const gap = ctx.minGapMs ?? 1000;
  let last = 0, timer = 0, busy = false, model = null, mark = { side: null, levels: 0 };

  function render() {
    const body = el.querySelector("tbody");
    if (!model || (!model.asks.length && !model.bids.length)) {
      body.innerHTML = `<tr><td colspan="3" class="empty">No book yet</td></tr>`;
      return;
    }
    const row = (r, side) => {
      const used = mark.side === side && r.level < mark.levels;
      return `<tr class="${side}${used ? " used" : ""}" style="--w:${r.pct}%"${used ? ' title="Your order would fill here"' : ""}>`
        + `<td>${r.price}</td><td>${fmtSize(r.size)}</td><td>${fmtSize(r.cum)}</td></tr>`;
    };
    body.innerHTML = model.asks.map((r) => row(r, "ask")).join("")
      + `<tr class="mid"><td colspan="3">spread</td></tr>`
      + model.bids.map((r) => row(r, "bid")).join("");
  }

  async function fetchNow() {
    if (busy) return;
    busy = true; last = Date.now();
    try {
      const r = await ctx.load();
      model = ladderModel(r?.depth ?? null);
    } catch { model = null; }
    finally { busy = false; }
    render();
  }

  /** Called on every quote; asks the server at most once per `minGapMs`, and only while open. */
  function onQuote() {
    if (!el.open || !host.isConnected) return;
    const wait = gap - (Date.now() - last);
    if (wait <= 0) { fetchNow(); return; }
    if (!timer) timer = setTimeout(() => { timer = 0; fetchNow(); }, wait);
  }
  el.addEventListener("toggle", () => { if (el.open) fetchNow(); });
  render();

  return {
    el, onQuote, model: () => model,
    /** Highlight the levels an order would use: buys take asks, sells take bids. */
    markUse(side, levels) {
      mark = { side: side === "buy" ? "ask" : side === "sell" ? "bid" : null, levels: levels | 0 };
      render();
    },
    clear() { model = null; mark = { side: null, levels: 0 }; render(); },
  };
}
