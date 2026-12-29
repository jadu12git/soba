// Long and Short position planners. These are PLANNING tools: they never place an order.
//
// Anchors (chart coordinates):
//   0  { t: start time, p: entry price }
//   1  { t: end time,   p: stop-loss price }
//   2  { t: (unused),   p: take-profit price }
// Handles: the entry (moves entry and start), the stop and target lines (price only) and the
// right edge (end time only). Every number is recomputed from these on each repaint.

import { C } from "../theme.js";
import { registerTool, labelBox, withAlpha } from "./registry.js";
import { planPosition, fmtMoney, fmtQty } from "./risk.js";
import { signed } from "./geometry.js";
import { roundToTick } from "./coords.js";

const GREEN = "#26a69a", RED = "#ef5350", AMBER = "#f5b942";
const ICON = {
  long: '<rect x="5" y="4" width="18" height="10" rx="1" fill="currentColor" fill-opacity=".25"/><rect x="5" y="14" width="18" height="9" rx="1"/><path d="M5 14h18"/><path d="M14 11V6M11.5 8.5 14 6l2.5 2.5"/>',
  short: '<rect x="5" y="5" width="18" height="9" rx="1"/><rect x="5" y="14" width="18" height="10" rx="1" fill="currentColor" fill-opacity=".25"/><path d="M5 14h18"/><path d="M14 17v5M11.5 19.5 14 22l2.5-2.5"/>',
};

/** The plan for a drawing, with the page's instrument spec, spread and practice settings. */
export function planFor(d, api) {
  const s = d.settings;
  return planPosition({
    side: d.type === "longPosition" ? "long" : "short",
    entry: d.anchors[0].p, stop: d.anchors[1]?.p, target: d.anchors[2]?.p,
    spec: api.trading, tick: api.tick, spread: api.spread ?? 0,
    balance: s.balance, sizing: { mode: s.sizing, value: s.sizing === "qty" ? s.qty : s.sizing === "risk$" ? s.riskAmount : s.riskPercent },
    riskLimit: s.riskLimit,
  });
}

function geometry(d, g) {
  const [e, st, tg] = g.pts;
  if (!e || !st || !tg) return null;
  const x1 = Math.min(e.x, st.x), x2 = Math.max(e.x, st.x, e.x + 10);
  return { x1, x2, yE: e.y, yS: st.y, yT: tg.y };
}

function position(side) {
  const long = side === "long";
  registerTool({
    id: `${side}Position`, name: long ? "Long position" : "Short position", group: "positions",
    icon: long ? ICON.long : ICON.short, anchors: 1,
    shortcut: { code: long ? "KeyL" : "KeyS", alt: true, shift: true },
    caps: { noStyle: true },
    style: { width: 1 },
    settings: { balance: 10000, sizing: "risk%", riskPercent: 1, riskAmount: 100, qty: 1, riskLimit: 2, compact: false },
    /** New positions start from your practice balance and risk settings. */
    init(d, prefs) {
      return { ...d, settings: { ...d.settings, balance: prefs.practiceBalance, riskPercent: prefs.practiceRisk, riskLimit: prefs.riskLimit } };
    },
    /** One click = entry. Stop and target start 60 and 120 px away (R:R 2), the box 20 bars wide. */
    expand([a], ctx) {
      const y = ctx.priceToY(a.p);
      const off = (px) => roundToTick(ctx.yToPrice(y + (long ? px : -px)), ctx.tick);
      return [a, { t: ctx.shiftBars(a.t, 20), p: off(60) }, { t: ctx.shiftBars(a.t, 20), p: off(-120) }];
    },
    fields: (d) => [
      { type: "info", text: "Planning only: nothing is bought or sold. All amounts are estimates in practice money." },
      { key: "settings.balance", type: "number", label: "Practice balance", min: 0, step: 100 },
      { key: "settings.sizing", type: "select", label: "Size the position by", options: [["risk%", "Risk as % of balance"], ["risk$", "Risk as an amount"], ["qty", "A fixed quantity"]] },
      d.settings.sizing === "risk%" ? { key: "settings.riskPercent", type: "number", label: "Risk (% of balance)", min: 0, step: 0.25 } : null,
      d.settings.sizing === "risk$" ? { key: "settings.riskAmount", type: "number", label: "Risk amount", min: 0, step: 10 } : null,
      d.settings.sizing === "qty" ? { key: "settings.qty", type: "number", label: "Quantity", min: 0, step: "spec" } : null,
      { key: "settings.riskLimit", type: "number", label: "Practice risk limit (% of balance)", min: 0, step: 0.5 },
      { key: "anchors.0.p", type: "number", label: "Entry price", step: "tick" },
      { key: "anchors.1.p", type: "number", label: "Stop loss price", step: "tick" },
      { key: "anchors.2.p", type: "number", label: "Take profit price", step: "tick" },
      { key: "settings.compact", type: "checkbox", label: "Compact labels" },
      { type: "plan" },
    ].filter(Boolean),
    bounded: () => true,
    draw(ctx, d, g, api) {
      const G = geometry(d, g);
      if (!G) return;
      const { x1, x2, yE, yS, yT } = G;
      const w = x2 - x1;
      ctx.fillStyle = withAlpha(GREEN, 0.22); ctx.fillRect(x1, Math.min(yE, yT), w, Math.abs(yT - yE));
      ctx.fillStyle = withAlpha(RED, 0.3); ctx.fillRect(x1, Math.min(yE, yS), w, Math.abs(yS - yE));
      ctx.setLineDash([]); ctx.lineWidth = 1;
      ctx.strokeStyle = GREEN; ctx.beginPath(); ctx.moveTo(x1, yT); ctx.lineTo(x2, yT); ctx.stroke();
      ctx.strokeStyle = RED; ctx.beginPath(); ctx.moveTo(x1, yS); ctx.lineTo(x2, yS); ctx.stroke();
      ctx.strokeStyle = C.tx0; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x1, yE); ctx.lineTo(x2, yE); ctx.stroke();

      const plan = planFor(d, api), cur = api.trading.currency, P = api.fmtPrice, s = d.settings;
      const mid = (x1 + x2) / 2;
      const tgtLines = [`Target ${P(d.anchors[2].p)}  ${signed(long ? plan.targetDist : -plan.targetDist, api.precision)} (${plan.targetPct.toFixed(2)}%), ${plan.targetTicks} ticks`];
      const stpLines = [`Stop ${P(d.anchors[1].p)}  ${signed(long ? -plan.stopDist : plan.stopDist, api.precision)} (${plan.stopPct.toFixed(2)}%), ${plan.stopTicks} ticks`];
      if (plan.qty > 0) { tgtLines.push(`Est. profit ${fmtMoney(plan.profit, cur)}`); stpLines.push(`Est. loss ${fmtMoney(-plan.loss, cur)}`); }
      const above = (y) => y - (s.compact ? 22 : 38), below = (y) => y + 4;
      const tgtY = long ? above(Math.min(yT, yE)) : below(Math.max(yT, yE));
      const stpY = long ? below(Math.max(yS, yE)) : above(Math.min(yS, yE));
      labelBox(ctx, s.compact ? tgtLines.slice(0, 1) : tgtLines, mid, tgtY, { bg: GREEN, color: "#fff", align: "center", size: 11, weight: 600, clampWidth: g.box.width });
      labelBox(ctx, s.compact ? stpLines.slice(0, 1) : stpLines, mid, stpY, { bg: RED, color: "#fff", align: "center", size: 11, weight: 600, clampWidth: g.box.width });
      const center = [`${long ? "Long" : "Short"} ${plan.qty > 0 ? `${fmtQty(plan.qty, api.trading.qtyStep)} ${api.trading.unit}${plan.qty === 1 ? "" : "s"}` : "(size 0)"}, R:R ${plan.rr ? plan.rr.toFixed(2) : "-"}`];
      if (!s.compact && plan.riskPct !== null && plan.qty > 0) center.push(`Risk ${plan.riskPct.toFixed(2)}% of ${fmtMoney(s.balance, cur)} practice`);
      const box = labelBox(ctx, center, mid, yE + (long ? 4 : -4 - (center.length * 15 + 8)), { align: "center", size: 11, weight: 600, clampWidth: g.box.width });
      const issue = plan.problems[0] ?? plan.warnings[0];
      if (issue) {
        const short = issue.length > 64 ? issue.slice(0, 62) + "…" : issue;
        labelBox(ctx, [`⚠ ${short}`], mid, long ? box.y + box.h + 3 : box.y - 22, { bg: AMBER, color: "#1b1b1b", align: "center", size: 11, weight: 600, clampWidth: g.box.width });
      }
      api.boxes.set(d.id, { x: x1, y: Math.min(yE, yS, yT), w, h: Math.max(yE, yS, yT) - Math.min(yE, yS, yT) });
    },
    hit(d, g, x, y, tol) {
      const G = geometry(d, g);
      if (!G) return false;
      return x >= G.x1 - tol && x <= G.x2 + tol && y >= Math.min(G.yE, G.yS, G.yT) - tol && y <= Math.max(G.yE, G.yS, G.yT) + tol;
    },
    handles(d, g) {
      const G = geometry(d, g);
      if (!G) return [];
      const mid = (G.x1 + G.x2) / 2;
      return [
        { x: G.x1, y: G.yE, set: { t: 0, p: 0 } },
        { x: mid, y: G.yS, set: { t: null, p: 1 } },
        { x: mid, y: G.yT, set: { t: null, p: 2 } },
        { x: G.x2, y: G.yE, set: { t: 1, p: null } },
      ];
    },
    axis(d, api) {
      return { price: [
        { p: d.anchors[0].p, text: api.fmtPrice(d.anchors[0].p), color: "#5b6170" },
        { p: d.anchors[1].p, text: api.fmtPrice(d.anchors[1].p), color: RED },
        { p: d.anchors[2].p, text: api.fmtPrice(d.anchors[2].p), color: GREEN },
      ] };
    },
    priceLabels: false,
    timeLabels: false,
    guide: {
      what: `Plans a ${side} trade: entry, stop loss and take profit, with the estimated loss, profit and position size.`,
      why: "Deciding where you're wrong (the stop) and how much you can lose BEFORE entering is the core of risk management.",
      how: "Click your entry. Then drag the stop and target lines, and the right edge for how long you expect the trade to take.",
      mistake: "Picking the size first and the stop second. Set the stop where the idea is proven wrong, then let the risk decide the size.",
    },
  });
}
position("long");
position("short");
