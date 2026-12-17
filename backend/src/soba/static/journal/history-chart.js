// A closed trade on its own read-only chart, from the SAME simulated market instance it was
// traded on (the server refuses to draw it on another one). It never touches the live chart,
// cannot place orders and is clearly labelled as reconstructed from simulated data.
//
// Replay steps through the trade bar by bar. A bar only appears once it has completely
// happened at the replay cursor, and fills, stop moves and notes appear once their simulated
// time has passed, so you only ever see what was knowable at that moment. Checkpoints stop just
// BEFORE each decision so you can write down what you'd have done.

import { checkpoints, esc, fmtSim, replayFrames, replayStart, tfMs, visibleAt } from "./model.js";

const UP = "#26a69a", DOWN = "#ef5350";

function toBars(candles) {
  return candles.map((c) => ({ time: Math.floor(c.t / 1000), open: +c.o, high: +c.h, low: +c.l, close: +c.c }));
}
function toMarkers(v, step) {
  const bar = (t) => Math.floor((t - (t % step)) / 1000);
  const out = v.markers.map((m) => ({
    time: bar(m.sim_t),
    position: m.side === "buy" ? "belowBar" : "aboveBar",
    shape: m.side === "buy" ? "arrowUp" : "arrowDown",
    color: m.side === "buy" ? UP : DOWN,
    text: `${m.kind === "entry" ? "Entry" : m.kind === "exit" ? "Exit" : m.kind} ${m.side === "buy" ? "buy" : "sell"} ${m.quantity} @ ${m.price}`,
  }));
  for (const n of v.notes) out.push({ time: bar(n.sim_t), position: "aboveBar", shape: "square", color: "#ff7a1a", text: "Note" });
  return out.sort((a, b) => a.time - b.time);
}
/** The stop and target in force at the cursor (the last change before it). */
export function levelsAt(protection, cursor) {
  const cur = {};
  for (const p of protection) {
    if (p.sim_t >= cursor) continue;
    cur[p.role] = p.action === "removed" ? null : p.price;
  }
  return cur;
}

/**
 * mountHistoryChart(el, { LC, data (GET /entries/:id/chart), onReflect(checkpoint, text) })
 * Returns { destroy() }.
 */
export function mountHistoryChart(el, { LC, data, onReflect }) {
  if (!data.available) {
    el.innerHTML = `<div class="jr-warn">${esc(data.reason ?? "The chart for this trade isn't available.")}</div>`;
    return { destroy() {} };
  }
  if (!LC) { el.innerHTML = '<div class="jr-warn">The charting library didn\'t load.</div>'; return { destroy() {} }; }
  const step = tfMs(data.tf);
  const frames = replayFrames(data);
  const cps = checkpoints(data);
  el.innerHTML = `
    <div class="jr-chart"><span class="lbl">${esc(data.label ?? "Reconstructed from simulated market data")} · ${esc(data.tf)} · read-only</span><div class="host" style="position:absolute;inset:0"></div></div>
    <div class="jr-replay" role="group" aria-label="Trade replay">
      <button type="button" class="jr-ibtn all">Whole trade</button>
      <button type="button" class="jr-ibtn restart" aria-label="Restart replay">⏮ Replay</button>
      <button type="button" class="jr-ibtn back" aria-label="Back one bar">◀</button>
      <button type="button" class="jr-ibtn play" aria-label="Play">▶</button>
      <button type="button" class="jr-ibtn fwd" aria-label="Forward one bar">▶|</button>
      <label class="jr-small jr-muted">Speed <select class="speed" style="width:auto">${[1, 2, 4, 8].map((s) => `<option value="${s}"${s === 2 ? " selected" : ""}>${s} bars/s</option>`).join("")}</select></label>
      <input type="range" class="pos" min="0" max="${Math.max(0, frames.length - 1)}" value="${frames.length - 1}" aria-label="Replay position">
      <span class="jr-small jr-muted when" aria-live="polite"></span>
    </div>
    ${cps.length ? `<div class="jr-chips" aria-label="Decision checkpoints">${cps.map((c, i) => `<button type="button" class="jr-chip cp" data-i="${i}">${esc({ entry: "Entry", stop_moved: "Stop moved", target_moved: "Target moved", partial: "Partial exit", exit: "Exit" }[c.kind] ?? c.kind)}</button>`).join("")}</div>` : ""}
    <div class="cpbox"></div>
    ${data.complete === false ? '<div class="jr-small jr-muted">Part of the history before this trade had already left the server\'s memory, so the chart starts later.</div>' : ""}
    <div class="jr-small jr-muted">Bars are the market's own simulated candles. The bar that contains the exit may include price movement after the exit inside that bar.</div>`;
  const host = el.querySelector(".host");
  const chart = LC.createChart(host, {
    autoSize: true,
    layout: { background: { color: "#12151b" }, textColor: "#c9ced6", attributionLogo: false },
    grid: { vertLines: { color: "#1b1f27" }, horzLines: { color: "#1b1f27" } },
    timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#2a303c" },
    rightPriceScale: { borderColor: "#2a303c" },
    handleScroll: true, handleScale: true,
  });
  const series = chart.addSeries(LC.CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
  const markers = LC.createSeriesMarkers ? LC.createSeriesMarkers(series, []) : null;
  let lines = [];
  let idx = frames.length - 1, timer = null;

  function draw(cursor, fit = false) {
    const v = visibleAt(data, cursor);
    series.setData(toBars(v.candles));
    markers?.setMarkers(toMarkers(v, step));
    for (const l of lines) series.removePriceLine(l);
    lines = [];
    const lv = levelsAt(data.protection ?? [], cursor);
    const entry = v.markers.find((m) => m.kind === "entry");
    const lastExit = (data.markers ?? []).filter((x) => x.kind === "exit").at(-1);
    const closed = lastExit && lastExit.sim_t < cursor;
    if (entry && (!closed || idx === frames.length - 1)) {
      // While the trade is open in the replay (and on the whole-trade view): entry, stop, target.
      lines.push(series.createPriceLine({ price: +entry.price, color: "#c9ced6", lineStyle: 2, lineWidth: 1, title: "Entry" }));
      if (lv.stop_loss) lines.push(series.createPriceLine({ price: +lv.stop_loss, color: DOWN, lineStyle: 2, lineWidth: 1, title: "Stop" }));
      if (lv.take_profit) lines.push(series.createPriceLine({ price: +lv.take_profit, color: UP, lineStyle: 2, lineWidth: 1, title: "Target" }));
    }
    el.querySelector(".when").textContent = `Cursor ${fmtSim(cursor)}`;
    el.querySelector(".pos").value = String(idx);
    if (fit) chart.timeScale().fitContent();
    else if (v.candles.length) chart.timeScale().scrollToRealTime();
  }
  const stop = () => { clearInterval(timer); timer = null; el.querySelector(".play").textContent = "▶"; el.querySelector(".play").setAttribute("aria-label", "Play"); };
  const go = (i, fit) => { idx = Math.max(0, Math.min(frames.length - 1, i)); draw(frames[idx], fit); };

  function showCheckpoint(c) {
    stop();
    go(c.index);
    const box = el.querySelector(".cpbox");
    box.innerHTML = `<div class="jr-learn"><b>Pause and think.</b> ${esc(c.prompt)}<br><span class="jr-small">The chart shows only what was visible just before this moment.</span>
      <textarea rows="2" maxlength="2000" aria-label="Your reflection" style="margin-top:6px"></textarea>
      <div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="jr-ibtn save">Save reflection</button><button type="button" class="jr-ibtn reveal">Continue</button><span class="jr-small st"></span></div></div>`;
    box.querySelector(".reveal").onclick = () => { box.innerHTML = ""; play(); };
    box.querySelector(".save").onclick = async () => {
      const t = box.querySelector("textarea").value.trim();
      if (!t) return;
      try { await onReflect?.(c, t); box.querySelector(".st").textContent = "Saved to this trade's notes."; }
      catch (e) { box.querySelector(".st").textContent = e.message; }
    };
  }
  function play() {
    if (timer) { stop(); return; }
    if (idx >= frames.length - 1) idx = replayStart(data).index;
    el.querySelector(".play").textContent = "⏸"; el.querySelector(".play").setAttribute("aria-label", "Pause");
    const speed = +el.querySelector(".speed").value;
    timer = setInterval(() => {
      if (idx >= frames.length - 1) { stop(); return; }
      const next = cps.find((c) => c.index === idx + 1 && !c.seen);
      if (next) { next.seen = true; showCheckpoint(next); return; }
      go(idx + 1);
    }, 1000 / speed);
  }

  el.querySelector(".all").onclick = () => { stop(); el.querySelector(".cpbox").innerHTML = ""; go(frames.length - 1, true); };
  el.querySelector(".restart").onclick = () => { stop(); cps.forEach((c) => { c.seen = false; }); el.querySelector(".cpbox").innerHTML = ""; go(replayStart(data).index, true); play(); };
  el.querySelector(".back").onclick = () => { stop(); go(idx - 1); };
  el.querySelector(".fwd").onclick = () => { stop(); go(idx + 1); };
  el.querySelector(".play").onclick = () => play();
  el.querySelector(".speed").onchange = () => { if (timer) { stop(); play(); } };
  el.querySelector(".pos").oninput = (e) => { stop(); go(+e.target.value); };
  el.querySelectorAll(".cp").forEach((b) => { b.onclick = () => showCheckpoint(cps[+b.dataset.i]); });
  go(frames.length - 1, true);

  return { destroy() { stop(); chart.remove(); } };
}
