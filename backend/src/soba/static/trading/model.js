// Trading model: pure functions, no DOM, no network. Tested in backend/tests/js/trading.test.mjs.
//
// The SERVER is the source of truth for every number about money: fill prices, balances, P&L and
// margin. This file only formats what the server sent, keeps the page's copy of the account in
// step with the server's events, and works out where things go on the chart.

import { chartTime, num } from "../format.js";

/** "1234.5" -> "$1,234.50" (always two decimals; the server already rounded). */
export function fmtMoney(v, currency = "USD") {
  if (v === null || v === undefined || v === "") return "–";
  const x = Number(v);
  if (!Number.isFinite(x)) return "–";
  const s = num(Math.abs(x), 2);
  return (x < 0 ? "-" : "") + (currency === "USD" ? `$${s}` : `${s} ${currency}`);
}

/** Signed money with an explicit + so profit and loss never rely on colour alone. */
export function fmtSigned(v, currency = "USD") {
  const x = Number(v);
  if (!Number.isFinite(x)) return "–";
  return (x > 0 ? "+" : "") + fmtMoney(v, currency);
}

/** "profit" / "loss" / "flat" for styling AND for a text label. */
export function pnlTone(v) {
  const x = Number(v);
  return !Number.isFinite(x) || x === 0 ? "flat" : x > 0 ? "profit" : "loss";
}

/** Price string on the instrument's grid: 4800 with tick 0.1 -> "4800.0". */
export function fmtPrice(p, precision) {
  if (p === null || p === undefined || p === "") return "–";
  return Number(p).toFixed(precision);
}

/** Snap a dragged price to the tick grid and format it the way the server expects. */
export function snapPrice(price, tick, precision) {
  if (!(tick > 0) || !Number.isFinite(price)) return null;
  const n = Math.round(price / tick);
  return (n * tick).toFixed(precision);
}

/** Sim ms -> "2026-12-16 09:41:05 UTC". */
export function fmtSimTime(ms) {
  if (!Number.isFinite(ms)) return "–";
  return chartTime(ms, "exact");
}

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const TYPE_NAMES = { market: "market", limit: "limit", stop: "stop", stop_limit: "stop-limit" };
const TYPE_LABELS = { market: "Market", limit: "Limit", stop: "Stop", stop_limit: "Stop limit" };

/** "Buy 2 SBX limit @ 4795.0" (plain words for notifications, tables and screen readers). */
export function describeOrder(o) {
  const side = o.side === "buy" ? "Buy" : "Sell";
  const role = o.role === "stop_loss" ? "Stop loss" : o.role === "take_profit" ? "Take profit" : o.role === "close" ? "Close" : null;
  const price = o.type === "limit" ? o.limit_price : o.type === "stop" ? o.stop_price : o.type === "stop_limit" ? `${o.stop_price} → ${o.limit_price}` : null;
  const head = role ? `${role}: ${side.toLowerCase()} ${o.quantity} ${o.symbol}` : `${side} ${o.quantity} ${o.symbol} ${TYPE_NAMES[o.type] ?? o.type}`;
  return price ? `${head} @ ${price}` : head;
}

/** A new idempotency key for one click on a submit button. */
export function newKey(rand = Math.random) {
  return "k" + Date.now().toString(36) + Math.floor(rand() * 1e12).toString(36);
}

// ---- The page's copy of the account ----------------------------------------------------------

export function emptyAccount() {
  return { account: null, positions: [], orders: [], eventSeq: 0, stale: true };
}

/** A snapshot from the server replaces everything: it is the authoritative state. */
export function applySnapshot(_state, snap) {
  return {
    account: snap.account ?? null,
    positions: snap.positions ?? [],
    orders: snap.orders ?? [],
    eventSeq: snap.event_seq ?? snap.account?.event_seq ?? 0,
    stale: false,
  };
}

/**
 * Note an event. Events carry the account's gap-free sequence number: a duplicate (seq already
 * seen) is ignored, and a gap means something was missed, so the caller must fetch a fresh
 * snapshot. Returns { state, gap, duplicate }.
 */
export function noteEvent(state, ev) {
  if (ev.seq <= state.eventSeq) return { state, gap: false, duplicate: true };
  if (ev.seq !== state.eventSeq + 1) return { state: { ...state, stale: true }, gap: true, duplicate: false };
  return { state: { ...state, eventSeq: ev.seq }, gap: false, duplicate: false };
}

// ---- Chart objects ----------------------------------------------------------------------------

/**
 * Which horizontal lines to draw for the selected instrument. Positions, protective orders and
 * pending orders come only from the server's state, never from drawings or strategies.
 * Each line: { key, kind, price, label, draggable, ref }.
 */
export function tradingLines(state, symbol) {
  const out = [];
  for (const p of state.positions) {
    if (p.symbol !== symbol) continue;
    const dir = p.direction === "long" ? "Long" : "Short";
    out.push({ key: `pos:${p.id}`, kind: "position", price: +p.avg_entry_price, label: `${dir} ${p.quantity} · ${fmtSigned(p.unrealized_pnl)}`, draggable: false, ref: p, tone: pnlTone(p.unrealized_pnl),
      pill: { badge: dir, badgeTone: p.direction === "long" ? "buy" : "sell", qty: p.quantity, money: fmtSigned(p.unrealized_pnl), moneyTone: pnlTone(p.unrealized_pnl), cancel: "Close this position" } });
  }
  for (const o of state.orders) {
    if (o.symbol !== symbol) continue;
    const pos = state.positions.find((p) => p.id === o.position_id);
    // The server's estimate of closing the whole position at this level, after the exit commission.
    const at = (v) => (v === null || v === undefined ? "" : ` · ${fmtSigned(v)}`);
    if (o.role === "stop_loss") {
      out.push({ key: `ord:${o.id}`, kind: "stop_loss", price: +o.stop_price, label: `${o.trailing ? "Trailing stop" : "Stop loss"} ${o.quantity}${at(pos?.pnl_at_stop_loss)}`, draggable: !o.trailing, ref: o,
        pill: { tag: o.trailing ? "TS" : "SL", qty: o.quantity, money: pos?.pnl_at_stop_loss == null ? "" : fmtSigned(pos.pnl_at_stop_loss), moneyTone: pnlTone(pos?.pnl_at_stop_loss), cancel: "Remove the stop loss" } });
    } else if (o.role === "take_profit") {
      out.push({ key: `ord:${o.id}`, kind: "take_profit", price: +o.limit_price, label: `Take profit ${o.quantity}${at(pos?.pnl_at_take_profit)}`, draggable: true, ref: o,
        pill: { tag: "TP", qty: o.quantity, money: pos?.pnl_at_take_profit == null ? "" : fmtSigned(pos.pnl_at_take_profit), moneyTone: pnlTone(pos?.pnl_at_take_profit), cancel: "Remove the take profit" } });
    } else if (o.role === "entry" && o.type !== "market") {
      const priceField = o.type === "stop" ? "stop_price" : o.type === "stop_limit" && o.status !== "triggered" ? "stop_price" : "limit_price";
      const side = o.side === "buy" ? "Buy" : "Sell";
      out.push({ key: `ord:${o.id}`, kind: "pending", price: +o[priceField], label: `${side} ${TYPE_NAMES[o.type]} ${o.remaining_quantity}`, draggable: true, ref: o, field: priceField,
        pill: { badge: side, badgeTone: o.side, qty: o.remaining_quantity, text: TYPE_LABELS[o.type], cancel: "Cancel this order" } });
    }
  }
  return out;
}

/** The line under the pointer (within `tol` pixels), preferring draggable lines. */
export function lineAt(lines, y, priceToY, tol = 6) {
  let best = null, bestD = Infinity;
  for (const l of lines) {
    const ly = priceToY(l.price);
    if (ly === null || ly === undefined) continue;
    const d = Math.abs(ly - y) - (l.draggable ? 0.5 : 0);
    if (d <= tol && d < bestD) { best = l; bestD = d; }
  }
  return best;
}

/** What a finished drag asks the server to do. */
/**
 * Lines for the order you're preparing in the ticket (nothing is sent until you press the button).
 * `draft`: { side, type, quantity, entry, entryField, stop_loss, take_profit } from the ticket;
 * `p`: the server's preview of exactly that order (or null while it's being checked).
 * The money on the SL and TP lines is the server's estimate, after commissions.
 */
export function draftLines(draft, p) {
  if (!draft) return [];
  const out = [];
  const ok = p?.valid ? p : null;
  const side = draft.side === "buy" ? "Buy" : "Sell";
  const qty = ok?.quantity ?? draft.quantity ?? "";
  const has = (v) => v !== "" && v !== null && v !== undefined && Number.isFinite(+v);
  // The Buy / Sell badge on the entry pill places the order (action "submit").
  const entryPill = { badge: side, badgeTone: draft.side, action: "submit", actionTitle: `Place this order: ${side.toLowerCase()} ${qty} ${TYPE_NAMES[draft.type] ?? draft.type}`,
    qty, text: TYPE_LABELS[draft.type] ?? draft.type, cancel: "Close the ticket (nothing was sent)" };
  // Every entry line can be dragged ("entry"): a market order's sits at the current ask (buy) or
  // bid (sell); drag it away and it becomes a limit or stop order at that price.
  if (draft.entryField && has(draft.entry)) {
    out.push({ key: "draft:entry", kind: "draft_entry", price: +draft.entry, field: "entry", draggable: true,
      label: `${side} ${TYPE_NAMES[draft.type] ?? draft.type} ${qty} (not sent)`.replace(/\s+/g, " "), pill: entryPill });
  } else if (!draft.entryField && has(draft.marketPrice)) {
    out.push({ key: "draft:entry", kind: "draft_entry", price: +draft.marketPrice, field: "entry", draggable: true,
      label: `${side} market ${qty} (not sent)`.replace(/\s+/g, " "), pill: entryPill });
  }
  if (has(draft.stop_loss)) {
    const money = ok?.loss_at_stop ? fmtSigned(-ok.loss_at_stop) : "…";
    const pct = ok?.risk_pct_of_equity ? ` · ${ok.risk_pct_of_equity}%` : "";
    out.push({ key: "draft:sl", kind: "draft_sl", price: +draft.stop_loss, field: "stop_loss", draggable: true, label: `SL ${money}${pct}`,
      pill: { tag: "SL", qty, money, moneyTone: "loss", extra: ok?.risk_pct_of_equity ? `${ok.risk_pct_of_equity}% of equity` : "", cancel: "Remove the stop loss" } });
  }
  if (has(draft.take_profit)) {
    const money = ok?.reward_at_target ? fmtSigned(ok.reward_at_target) : "…";
    const rr = ok?.risk_reward ? ` · ${ok.risk_reward}R` : "";
    out.push({ key: "draft:tp", kind: "draft_tp", price: +draft.take_profit, field: "take_profit", draggable: true, label: `TP ${money}${rr}`,
      pill: { tag: "TP", qty, money, moneyTone: "profit", extra: ok?.risk_reward ? `${ok.risk_reward}R` : "", cancel: "Remove the take profit" } });
  }
  return out;
}

/**
 * A starting stop loss and take profit for a chart order, so there is something to drag.
 * A buy gets its target ABOVE the entry and its stop BELOW; a sell the other way round.
 * Distance: 1.5x the typical bar range of the chart you're looking at (`range`), and never less
 * than 3 spreads or 5 ticks, so it's visible on the chart and clear of the bid/ask. Without bars,
 * max(20 spreads, 0.3% of the price). The target is twice as far as the stop (2R).
 * Returns strings snapped to the tick, or null without a usable price.
 */
export function defaultBracket(side, entry, { tick, precision, spread = 0, range = null }) {
  const e = +entry;
  if (!Number.isFinite(e) || e <= 0 || !(+tick > 0)) return null;
  const dist = +range > 0
    ? Math.max(1.5 * +range, 3 * +spread, 5 * +tick)
    : Math.max(20 * +spread, e * 0.003, 2 * +tick);
  const dir = side === "buy" ? 1 : -1;
  const sl = snapPrice(e - dir * dist, +tick, precision);
  const tp = snapPrice(e + dir * 2 * dist, +tick, precision);
  return sl && tp && +sl > 0 && +tp > 0 ? { stop_loss: sl, take_profit: tp } : null;
}

/** The average high-low range of the last `n` bars (bars without a high/low are skipped), or null. */
export function barRange(bars, n = 14) {
  const ok = (bars ?? []).filter((b) => Number.isFinite(b?.high) && Number.isFinite(b?.low));
  const last = ok.slice(-n);
  if (!last.length) return null;
  const avg = last.reduce((a, b) => a + (b.high - b.low), 0) / last.length;
  return avg > 0 ? avg : null;
}

/**
 * Keep a dragged stop loss / take profit on the right side of the entry: for a buy the stop stays
 * at least one tick below and the target one tick above; for a sell the other way round.
 * Returns the (possibly moved) price as a number.
 */
export function keepSide(field, side, entry, price, tick) {
  const e = +entry, t = +tick, p = +price;
  if (!Number.isFinite(e) || !Number.isFinite(p) || !(t > 0)) return p;
  const below = (field === "stop_loss") === (side === "buy");   // buy SL / sell TP sit below
  return below ? Math.min(p, e - t) : Math.max(p, e + t);
}

/**
 * The order type for an entry dragged to `price`: at the current price it's a market order; a buy
 * below the ask (or a sell above the bid) waits for a better price, which is a LIMIT order; a buy
 * above the ask (or a sell below the bid) waits for the market to get there first, a STOP order.
 */
export function entryTypeFor(side, price, bid, ask) {
  const p = +price;
  if (side === "buy") return p === +ask ? "market" : p < +ask ? "limit" : "stop";
  return p === +bid ? "market" : p > +bid ? "limit" : "stop";
}

/** Is this SL / TP on the wrong side of the entry (or missing a usable number)? */
export function wrongSide(field, side, entry, price) {
  if (price === "" || price === null || price === undefined || !Number.isFinite(+entry)) return false;
  const below = (field === "stop_loss") === (side === "buy");
  return below ? +price >= +entry : +price <= +entry;
}

export function dragRequest(line, price) {
  if (line.kind.startsWith("draft_")) return { kind: "draft", field: line.field, price };
  if (line.kind === "stop_loss") return { kind: "protection", positionId: line.ref.position_id, body: { stop_loss: price } };
  if (line.kind === "take_profit") return { kind: "protection", positionId: line.ref.position_id, body: { take_profit: price } };
  if (line.kind === "pending") return { kind: "order", orderId: line.ref.id, body: { [line.field]: price } };
  return null;
}

const TF_MS = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "30m": 1800e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3 };

/**
 * Chart markers for actual simulated fills, placed on the bar that contains each fill. Lightweight
 * Charts wants them sorted by time. Text says what happened so colour isn't the only signal.
 */
export function fillMarkers(executions, symbol, tf, colors = { buy: "#26a69a", sell: "#ef5350" }) {
  const ms = TF_MS[tf] ?? 60e3;
  return executions
    .filter((e) => e.symbol === symbol)
    .map((e) => {
      const buy = e.side === "buy";
      const exit = e.reason !== "entry";
      return {
        time: Math.floor(e.sim_t / ms) * ms / 1000,
        position: buy ? "belowBar" : "aboveBar",
        shape: buy ? "arrowUp" : "arrowDown",
        color: buy ? colors.buy : colors.sell,
        text: `${exit ? "Close" : buy ? "Buy" : "Sell"} ${e.quantity} @ ${e.price}`,
        id: e.id,
      };
    })
    .sort((a, b) => a.time - b.time);
}

// ---- Tables -----------------------------------------------------------------------------------

/** Sort rows by a column; numbers compare as numbers, everything else as text. */
export function sortRows(rows, key, dir = "asc") {
  const sign = dir === "desc" ? -1 : 1;
  const val = (r) => {
    const v = r[key];
    const n = typeof v === "number" ? v : v !== null && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : null;
    return n ?? (v ?? "");
  };
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (typeof x === "number" && typeof y === "number") return (x - y) * sign;
    return String(x).localeCompare(String(y)) * sign;
  });
}

/** Keep rows where any of `keys` contains the search text (case-insensitive). */
export function filterRows(rows, query, keys) {
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => keys.some((k) => String(r[k] ?? "").toLowerCase().includes(q)));
}

/** Plain-words notification for a trading event (null = not worth a notification). */
export function eventMessage(ev) {
  const d = ev.data ?? {};
  switch (ev.type) {
    case "order":
      if (d.to === "rejected") return { level: "warn", always: true, text: `Order rejected: ${d.reason ?? d.reject_code}` };
      if (d.to === "triggered") return { level: "info", text: `${d.symbol} ${d.side} stop triggered at ${d.trigger_price}` };
      if (d.to === "cancelled" && d.reason && !["user", "oco_sibling_filled", "position_closed", "protection_removed"].includes(d.reason)) return { level: "info", text: `${d.symbol} order cancelled: ${d.reason.replaceAll("_", " ")}` };
      if (d.to === "expired") return { level: "info", text: `${d.symbol} order expired` };
      return null;
    case "execution": {
      const what = d.reason === "entry" ? "Filled" : d.reason === "stop_loss" ? "Stop loss filled" : d.reason === "take_profit" ? "Take profit filled" : d.reason === "trailing_stop" ? "Trailing stop filled" : d.reason === "liquidation" ? "Liquidated" : "Closed";
      return { level: d.reason === "liquidation" ? "warn" : "info", ...(d.reason === "liquidation" ? { always: true } : {}), text: `${what}: ${d.side} ${d.quantity} ${d.symbol} @ ${d.price}` };
    }
    case "trade.closed":
      return { level: "info", text: `${d.symbol} trade closed: ${fmtSigned(d.net_pnl)} net` };
    case "margin.warning":
      return { level: "warn", always: true, text: d.message ?? "Margin call" };
    case "liquidation":
      return { level: "warn", always: true, text: `Positions closed by the margin policy. Equity now ${fmtMoney(d.equity_after)}.` };
    default:
      return null;
  }
}

/**
 * What happened while the page wasn't listening (after a reconnect or a gap): the events between
 * the last sequence number the page saw and the new snapshot. Returns the few messages worth
 * showing (most important first, at most `max`) and how many more there were.
 */
export function catchUp(events, max = 3, message = eventMessage) {
  const msgs = events.map(message).filter(Boolean);
  const rank = (m) => (m.level === "warn" ? 0 : 1);
  const sorted = msgs.map((m, i) => [m, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([m]) => m);
  const fills = events.filter((e) => e.type === "execution").length;
  return { messages: sorted.slice(0, max), more: Math.max(0, sorted.length - max), fills, total: events.length };
}

/** Label for an account period in the period picker. */
export function periodLabel(p, currentId) {
  if (p.id === currentId) return `Period ${p.number} (current)`;
  const why = p.end_reason ? ` · ${String(p.end_reason).replaceAll("_", " ")}` : "";
  return `Period ${p.number}${why}`;
}

/**
 * SVG path for a balance curve [{sim_t, balance}] scaled into w x h (y grows downwards).
 * Points are spaced by trade number, not time, so a burst of trades stays readable.
 * Returns { d, min, max, baseY } where baseY is the y of the starting balance.
 */
export function curvePath(curve, w, h, pad = 4) {
  if (!curve?.length) return { d: "", min: 0, max: 0, baseY: h / 2 };
  const vals = curve.map((c) => +c.balance);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (max === min) { max += 1; min -= 1; }
  const x = (i) => pad + (curve.length === 1 ? 0 : (i * (w - 2 * pad)) / (curve.length - 1));
  const y = (v) => pad + ((max - v) * (h - 2 * pad)) / (max - min);
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return { d, min, max, baseY: y(vals[0]) };
}
