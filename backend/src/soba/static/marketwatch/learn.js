// Learning Assist: compare instruments side by side with normalised numbers.
//
// Absolute price changes can't be compared (gold moves dollars when a currency pair moves
// fractions of a cent), so this shows volatility, spread in ticks and as % of price, the minimum
// quantity, and what that minimum quantity means in money: exposure, margin, and how much a 1%
// move gains or loses. Money uses the broker's own formulas (see model.compareRow).
// It never recommends an instrument.

import { compareRow, fmtMoney, fmtVol, isNum } from "./model.js";
import { dialog, esc } from "./ui.js";

const CSS = `
.mw-cmp table { width:100%; border-collapse:collapse; font-size:calc(12px*var(--fs,1)); font-variant-numeric:tabular-nums; margin-top:8px; }
.mw-cmp th, .mw-cmp td { padding:calc(5px*var(--d,1)) calc(8px*var(--d,1)); border-bottom:1px solid var(--bg5); text-align:right; white-space:nowrap; }
.mw-cmp th:first-child, .mw-cmp td:first-child { text-align:left; color:var(--tx3); font-weight:400; }
.mw-cmp thead th { color:var(--tx0); font-weight:600; }
.mw-cmp .pick { display:flex; flex-wrap:wrap; gap:calc(4px*var(--d,1)) calc(10px*var(--d,1)); margin:6px 0; font-size:calc(12px*var(--fs,1)); }
.mw-cmp .pick label { display:flex; align-items:center; gap:calc(4px*var(--d,1)); cursor:pointer; }
.mw-cmp .why { color:var(--tx2); font-size:calc(12px*var(--fs,1)); line-height:1.5; margin-top:10px; }
.mw-cmp .wrap { overflow:auto; }
`;

export function openCompare({ instruments, feed, leverage, initial = [], favorites = [], listSymbols = [] }) {
  if (!document.getElementById("mw-cmp-css")) {
    const s = document.createElement("style"); s.id = "mw-cmp-css"; s.textContent = CSS; document.head.appendChild(s);
  }
  const all = Object.values(instruments());
  let chosen = [...new Set([...initial, ...listSymbols, ...favorites])].filter((s) => instruments()[s]).slice(0, 4);
  if (chosen.length < 2) chosen = [...new Set([...chosen, ...all.map((i) => i.symbol)])].slice(0, 3);
  const releases = new Map();
  const sync = () => {
    for (const [s, r] of releases) if (!chosen.includes(s)) { r(); releases.delete(s); }
    for (const s of chosen) if (!releases.has(s)) releases.set(s, feed.acquire(s));
  };
  sync();

  const back = dialog(`<div class="mw-cmp"><h2>Compare instruments (simulated)</h2>
    <p style="margin:0">Pick up to 5. Numbers update with the live simulated prices.</p>
    <div class="pick" role="group" aria-label="Instruments to compare">${all.map((i) => `<label><input type="checkbox" value="${esc(i.symbol)}" ${chosen.includes(i.symbol) ? "checked" : ""}>${esc(i.symbol)}</label>`).join("")}</div>
    <div class="wrap"><table aria-live="off"></table></div>
    <p class="why"></p></div>`, () => {}, { okLabel: "Close", wide: true, cancel: false });

  const table = back.querySelector("table"), why = back.querySelector(".why");
  function draw() {
    if (!back.isConnected) return;
    const lev = leverage();
    const rows = chosen.map((s) => compareRow(instruments()[s], feed.row(s), lev));
    const line = (label, f, title = "") => `<tr><th scope="row"${title ? ` title="${esc(title)}"` : ""}>${label}</th>${rows.map((r) => `<td>${f(r)}</td>`).join("")}</tr>`;
    table.innerHTML = `<thead><tr><th></th>${rows.map((r) => `<th scope="col">${esc(r.symbol)}</th>`).join("")}</tr></thead><tbody>` +
      line("Category", (r) => esc(r.category)) +
      line("Volatility (24h, annualised)", (r) => fmtVol(r.volatility), "Standard deviation of 1-minute returns over the last 24 simulated hours, scaled to a year.") +
      line("Spread in ticks", (r) => (r.spreadTicks ?? "—")) +
      line("Spread as % of price", (r) => (isNum(r.spreadPct) ? (+r.spreadPct).toFixed(4) + "%" : "—")) +
      line("Minimum quantity", (r) => esc(r.minQty)) +
      line("Contract multiplier", (r) => esc(r.multiplier)) +
      line("Exposure at minimum quantity", (r) => fmtMoney(r.exposure, r.currency), "Price × minimum quantity × multiplier.") +
      line(`Margin at minimum quantity (${lev}x account)`, (r) => fmtMoney(r.margin, r.currency), "Exposure × the larger of the instrument's margin rate and 1 / your account leverage.") +
      line("Gain or loss from a 1% move", (r) => fmtMoney(r.onePct, r.currency), "1% of the exposure at minimum quantity.") +
      `</tbody>`;
    const ok = rows.filter((r) => isNum(r.onePct));
    if (ok.length >= 2) {
      const hi = ok.reduce((a, b) => (+b.onePct > +a.onePct ? b : a));
      const lo = ok.reduce((a, b) => (+b.onePct < +a.onePct ? b : a));
      why.textContent = `Why one "lot" isn't the same risk everywhere: the minimum quantity of ${hi.symbol} moves about ${fmtMoney(hi.onePct, hi.currency)} for a 1% price change, ${lo.symbol} about ${fmtMoney(lo.onePct, lo.currency)}. ` +
        `How often a 1% move happens depends on volatility (${hi.symbol} ${fmtVol(hi.volatility)} vs ${lo.symbol} ${fmtVol(lo.volatility)} a year here). ` +
        "Size each trade by the money you're prepared to lose, not by quantity. No instrument is easier or more profitable by itself: these are Soba's simulation settings, not the real assets.";
    } else why.textContent = "Waiting for live simulated prices…";
  }
  for (const cb of back.querySelectorAll("input[type=checkbox]")) cb.onchange = () => {
    const picked = [...back.querySelectorAll("input[type=checkbox]:checked")].map((x) => x.value);
    if (picked.length > 5) { cb.checked = false; return; }
    chosen = picked; sync(); draw();
  };
  const stop = feed.onChange((changed) => { if (chosen.some((s) => changed.has(s))) draw(); });
  draw();
  // Clean up the shared subscriptions when the dialog closes (any way it closes).
  const obs = new MutationObserver(() => { if (!back.isConnected) { stop(); for (const r of releases.values()) r(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true });
  return back;
}
