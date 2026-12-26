// Read-only replay of a finished phase: the candles, your fills, the breach and the equity, moved
// through time with a slider. It has its own small chart, so the trading chart isn't touched, and
// it can't place an order. Nothing after the chosen moment is drawn, and the data ends where the
// phase ended: later prices were never generated for it.

import { UP, DOWN } from "../chart-types.js";
import { esc, groupFills, replayAt, simDate, usd } from "./model.js";

const TFS = [["1m", 60], ["5m", 300], ["15m", 900], ["1h", 3600]];

/** data: { attempt, phase, symbols, equity, fills }. Returns { jump(simMs, symbol), destroy() }. */
export function createReplay(host, LC, api, data) {
  const { attempt, phase, equity, fills } = data;
  const start = equity.points[0]?.t ?? phase.sim_start, end = equity.points.at(-1)?.t ?? start;
  let symbol = fills.at(-1)?.symbol ?? data.symbols[0], tf = "5m", candles = [], t = end, timer = 0, dead = false, seq = 0;
  host.innerHTML = `<div class="ch-row" style="margin-bottom:8px"><label class="jr-small">Instrument <select class="sy" style="width:auto">${data.symbols.map((s) => `<option${s === symbol ? " selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
      <label class="jr-small">Timeframe <select class="tf" style="width:auto">${TFS.map(([k]) => `<option${k === tf ? " selected" : ""}>${k}</option>`).join("")}</select></label><span class="ch-tag">Review only: orders can't be placed here</span></div>
    <div class="ch-chart" role="img" aria-label="Candles of the finished phase with your fills"></div>
    <div class="ch-scrub" style="margin-top:8px"><button type="button" class="jr-ibtn back" aria-label="One candle back">◀</button><button type="button" class="jr-ibtn play">Play</button><button type="button" class="jr-ibtn fwd" aria-label="One candle forward">▶</button>
      <input type="range" min="0" max="1000" value="1000" aria-label="Moment in the phase"><span class="when num"></span></div>
    <p class="now" role="status" style="margin-top:6px"></p>`;
  const $ = (s) => host.querySelector(s);
  const chart = LC.createChart($(".ch-chart"), {
    autoSize: true, layout: { background: { color: "#12151b" }, textColor: "#c9ced6", attributionLogo: false },
    grid: { vertLines: { color: "#1b1f27" }, horzLines: { color: "#1b1f27" } }, timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#2a303c" }, rightPriceScale: { borderColor: "#2a303c" },
  });
  const series = chart.addSeries(LC.CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
  const markers = LC.createSeriesMarkers ? LC.createSeriesMarkers(series, []) : null;
  const sec = () => TFS.find(([k]) => k === tf)[1];

  async function load() {
    const my = ++seq;
    try {
      const r = await api.candles(attempt.id, phase.n, symbol, tf);
      if (dead || my !== seq) return;
      candles = r.candles;
      series.applyOptions({ priceFormat: { type: "price", precision: r.decimals, minMove: 10 ** -r.decimals } });
      draw(true);
    } catch (e) { if (!dead && my === seq) { candles = []; draw(); $(".now").textContent = `No saved chart: ${e.message}`; } }
  }
  function draw(fit = false) {
    const s = replayAt({ candles, tfSec: sec(), fills: fills.filter((f) => f.symbol === symbol), points: equity.points }, t);
    series.setData(s.candles.map((c) => ({ time: c.time, open: +c.open, high: +c.high, low: +c.low, close: +c.close })));
    const slot = (ms) => Math.floor(ms / 1000 / sec()) * sec();
    const known = new Set(s.candles.map((c) => c.time));
    const m = groupFills(s.fills, sec() * 1000).map((f) => ({ time: f.slot / 1000, position: f.side === "buy" ? "belowBar" : "aboveBar", shape: f.side === "buy" ? "arrowUp" : "arrowDown", color: f.side === "buy" ? "#4a90e2" : "#e8690f", text: `${f.entry ? "In" : "Out"} ${f.side} ${f.quantity}` }));
    for (const b of equity.breaches) if (b.t <= t) m.push({ time: slot(b.t), position: "aboveBar", shape: "square", color: "#d9557f", text: `✕ ${b.title}` });
    const last = s.candles.at(-1)?.time;
    markers?.setMarkers(m.map((x) => (known.has(x.time) ? x : { ...x, time: last })).filter((x) => x.time !== undefined).sort((a, b) => a.time - b.time));
    if (fit) chart.timeScale().setVisibleLogicalRange({ from: Math.max(-2, s.candles.length - 110), to: s.candles.length + 4 });
    $("input").value = String(end > start ? Math.round((1000 * (t - start)) / (end - start)) : 1000);
    $(".when").textContent = simDate(t);
    const p = s.point;
    if (p) $(".now").textContent = `Equity ${usd(p.equity)}, balance ${usd(p.balance)}. ${equity.rules.map((r) => `${r.title} breaks at ${usd(p.floors[r.id])}`).join("; ")}. ${s.fills.length} fills in ${symbol} so far.${equity.breaches.filter((b) => b.t <= t).map((b) => ` ${b.title} was broken.`).join("")}`;
  }
  const go = (x, fit) => { t = Math.max(start, Math.min(end, x)); draw(fit); };
  const stop = () => { clearInterval(timer); timer = 0; $(".play").textContent = "Play"; };
  $(".sy").onchange = (e) => { symbol = e.target.value; load(); };
  $(".tf").onchange = (e) => { tf = e.target.value; load(); };
  $("input").oninput = (e) => { stop(); go(start + ((end - start) * +e.target.value) / 1000); };
  $(".back").onclick = () => { stop(); go(t - sec() * 1000); };
  $(".fwd").onclick = () => { stop(); go(t + sec() * 1000); };
  $(".play").onclick = () => {
    if (timer) return stop();
    if (t >= end) go(start, true);
    $(".play").textContent = "Stop";
    timer = setInterval(() => { go(t + sec() * 1000); if (t >= end) stop(); }, 250);
  };
  load();
  return {
    jump(ms, sym) { stop(); t = Math.max(start, Math.min(end, ms)); if (sym && sym !== symbol && data.symbols.includes(sym)) { symbol = sym; $(".sy").value = sym; load(); } else draw(true); },
    destroy() { dead = true; clearInterval(timer); chart.remove(); },
  };
}
