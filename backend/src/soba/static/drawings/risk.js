// Position planning maths for the Long and Short position tools. Pure functions, no DOM, tested
// in backend/tests/js/drawings-stage3.test.mjs.
//
// Everything is an ESTIMATE of a simulated trade. Real simulated fills can differ: the spread
// changes, orders can slip, and a stop is filled at the next available price, not exactly at the
// line. Nothing here places an order.
//
// The instrument's trading spec comes from the server (/v1/markets/{id}/instruments, "trading"):
//   multiplier         money per 1.0 move in price, per 1 unit of quantity
//   qtyStep, minQty    quantity increments and the smallest size
//   commissionPerUnit  money per unit, each side;  commissionRate  fraction of traded value, each side
//   marginRate         fraction of the position's value set aside as margin
//
// Worked example (SBX, multiplier 10, commission 2 per contract each side, spread 1.0):
//   long, entry 4800, stop 4790, target 4830 -> 10 points risk, 30 points reward, R:R 3
//   per contract: price risk 10 x 10 = 100, spread 1.0 x 10 = 10, commission 2 x 2 = 4 -> 114
//   risking 1% of 10,000 = 100 ... is less than 114, so the size rounds down to 0 contracts:
//   the planner says so instead of quietly showing a trade you can't size.

/** Turn the server's "trading" strings into numbers (defaults for anything missing). */
export function tradingSpec(raw = {}) {
  const n = (v, d) => (v === undefined || v === null || !Number.isFinite(+v) ? d : +v);
  return {
    multiplier: n(raw.contract_multiplier, 1),
    qtyStep: n(raw.quantity_step, 1),
    minQty: n(raw.min_quantity, n(raw.quantity_step, 1)),
    unit: raw.quantity_unit ?? "unit",
    commissionPerUnit: n(raw.commission_per_unit, 0),
    commissionRate: n(raw.commission_rate, 0),
    marginRate: n(raw.margin_rate, 1),
    currency: raw.currency ?? "USD",
  };
}

/** Round a quantity DOWN to the instrument's step (never risk more than asked). */
export function roundQty(qty, step) {
  if (!(qty > 0) || !(step > 0)) return 0;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return +(Math.floor(qty / step + 1e-9) * step).toFixed(Math.min(decimals, 12));
}

/** Estimated costs of opening and closing `qty` (commission both sides + crossing the spread once). */
export function tradeCosts(qty, entry, exit, spec, spread = 0) {
  const commission = 2 * spec.commissionPerUnit * qty + spec.commissionRate * (entry + exit) * qty * spec.multiplier;
  const spreadCost = Math.max(0, spread) * qty * spec.multiplier;
  return { commission, spread: spreadCost, total: commission + spreadCost };
}

/**
 * Plan a position.
 *   side      "long" | "short"
 *   entry, stop, target   prices
 *   spec      tradingSpec(...)
 *   tick      tick size (for tick distances)
 *   spread    current ask - bid (an estimate: it changes)
 *   balance   practice account balance (virtual money)
 *   sizing    { mode: "risk%" | "risk$" | "qty", value }
 *   riskLimit practice risk limit in % of balance (a warning above it)
 * Returns every number the tool shows, plus `problems` (invalid plan) and `warnings`.
 */
export function planPosition({ side, entry, stop, target, spec, tick, spread = 0, balance = 0, sizing = { mode: "risk%", value: 1 }, riskLimit = 2 }) {
  const long = side === "long";
  const problems = [], warnings = [];
  const stopDist = long ? entry - stop : stop - entry;       // price distance to the stop (positive when valid)
  const targetDist = long ? target - entry : entry - target;
  if (!(stopDist > 0)) problems.push(long ? "The stop loss must be below the entry for a long position." : "The stop loss must be above the entry for a short position.");
  if (!(targetDist > 0)) problems.push(long ? "The take profit must be above the entry for a long position." : "The take profit must be below the entry for a short position.");

  // Risk of ONE unit if the stop is hit: the price move, crossing the spread, and commission.
  const unitCosts = tradeCosts(1, entry, stop, spec, spread).total;
  const unitRisk = Math.max(0, stopDist) * spec.multiplier + unitCosts;

  let qtyRaw = 0, budget = null;
  if (sizing.mode === "qty") qtyRaw = Math.max(0, +sizing.value || 0);
  else {
    budget = sizing.mode === "risk$" ? Math.max(0, +sizing.value || 0) : (balance * Math.max(0, +sizing.value || 0)) / 100;
    qtyRaw = unitRisk > 0 ? budget / unitRisk : 0;
  }
  let qty = roundQty(qtyRaw, spec.qtyStep);
  if (qty > 0 && qty < spec.minQty) qty = 0;
  if (!problems.length && qty === 0) {
    warnings.push(sizing.mode === "qty"
      ? `The quantity must be at least ${spec.minQty} ${spec.unit}${spec.minQty === 1 ? "" : "s"}.`
      : `Risking ${fmtMoney(budget, spec.currency)} isn't enough for even the smallest size (${spec.minQty} ${spec.unit}) with this stop distance. A closer stop or a bigger risk amount would allow a position.`);
  }

  const costsAtStop = tradeCosts(qty, entry, stop, spec, spread);
  const costsAtTarget = tradeCosts(qty, entry, target, spec, spread);
  const loss = Math.max(0, stopDist) * qty * spec.multiplier + costsAtStop.total;
  const profit = Math.max(0, targetDist) * qty * spec.multiplier - costsAtTarget.total;
  const notional = entry * qty * spec.multiplier;
  const margin = notional * spec.marginRate;
  const riskPct = balance > 0 ? (loss / balance) * 100 : null;

  if (!problems.length && qty > 0) {
    if (balance > 0 && margin > balance) warnings.push(`Not enough practice money: this position needs about ${fmtMoney(margin, spec.currency)} of margin, but the balance is ${fmtMoney(balance, spec.currency)}.`);
    if (riskPct !== null && riskPct > riskLimit) warnings.push(`This plan risks ${riskPct.toFixed(1)}% of your practice balance, above your ${riskLimit}% practice limit. Think about how a few losses in a row of this size would add up.`);
    if (profit <= 0) warnings.push("After estimated costs, reaching the target would not make money.");
  }

  return {
    side, qty, qtyRaw, budget, unitRisk,
    stopDist, targetDist,
    stopTicks: tick > 0 ? Math.round(stopDist / tick) : null,
    targetTicks: tick > 0 ? Math.round(targetDist / tick) : null,
    stopPct: entry ? (stopDist / entry) * 100 : 0,
    targetPct: entry ? (targetDist / entry) * 100 : 0,
    rr: stopDist > 0 && targetDist > 0 ? targetDist / stopDist : null,
    loss, profit, costsAtStop, costsAtTarget, notional, margin, riskPct,
    valid: problems.length === 0,
    problems, warnings,
  };
}

/** 1234.5 -> "$1,234.50" (USD) or "1,234.50 XYZ". */
export function fmtMoney(x, currency = "USD") {
  if (x === null || x === undefined || !Number.isFinite(x)) return "?";
  const s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (x < 0 ? "-" : "") + (currency === "USD" ? `$${s}` : `${s} ${currency}`);
}

/** Quantity with as many decimals as the step needs: 0.125 coin, 3 contracts, 12,000 units. */
export function fmtQty(q, step) {
  const d = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return q.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
