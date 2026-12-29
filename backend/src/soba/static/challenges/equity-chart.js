// The equity and threshold chart of a challenge phase (its own SVG, no price chart library).
//
// Equity is a line. Balance, the equity peak and every breach threshold are STEP functions: they
// hold a value until the moment the server changed it, so a trailing threshold is never drawn as a
// slope it didn't have. Thresholds share one colour and differ by dash pattern and by the name
// written at their right end. Each line can be switched off; the crosshair (mouse, touch or arrow
// keys) lists every value at that moment; the Table button shows the same numbers as text.

import { niceTicks, scale, nearest, panWindow, zoomWindow } from "../analytics/model.js";
import { describeEquity, esc, linePath, simDate, spread, stepPath, usd } from "./model.js";

const NS = "http://www.w3.org/2000/svg";
const COLOR = { equity: "#e8690f", balance: "#4a90e2", floor: "var(--pink)", quiet: "var(--tx3)" };
const DASH = ["7 4", "2 3", "10 3 2 3", "4 2"];
let uid = 0;

/** data: GET /attempts/{id}/phases/{n}/equity. Returns { update(data), destroy() }. */
export function equityChart(host, data, { height = 260, onPick } = {}) {
  const id = `chq${++uid}`;
  const H = height, PAD = { l: 66, r: 128, t: 14, b: 26 };
  let series = [], hidden = new Set(["peak"]), full = [0, 1], win = null, cursor = null, tableOn = false, W = 600, X, Y;

  host.classList.add("ch-eq");
  host.innerHTML = `
    <div class="ch-eq-tools" role="group" aria-label="Lines to show"></div>
    <div class="ch-eq-plot"><svg role="img" tabindex="0" height="${H}" aria-label="Equity and breach thresholds" aria-describedby="${id}-d"></svg><div class="ch-eq-tip" hidden></div></div>
    <div class="ch-eq-table" hidden tabindex="0" aria-label="Equity table"></div>
    <p class="jr-small jr-muted ch-eq-desc" id="${id}-d"></p>`;
  const svg = host.querySelector("svg"), tip = host.querySelector(".ch-eq-tip"), tools = host.querySelector(".ch-eq-tools"), table = host.querySelector(".ch-eq-table");

  function load(d) {
    data = d;
    const one = d.points.length === 1 ? [d.points[0], { ...d.points[0], t: d.points[0].t + 60_000 }] : d.points;   // a single point is drawn as a level
    const col = (f) => one.map((p) => ({ t: p.t, v: f(p) }));
    series = [
      { id: "equity", name: "Equity", color: COLOR.equity, pts: col((p) => p.equity) },
      { id: "balance", name: "Balance", color: COLOR.balance, step: true, pts: col((p) => p.balance) },
      { id: "peak", name: "Highest equity", color: COLOR.quiet, step: true, dash: "1 3", pts: col((p) => p.peak) },
      ...d.rules.map((r, i) => ({ id: r.id, name: r.title, color: COLOR.floor, step: true, dash: DASH[i % DASH.length], floor: true, pts: col((p) => p.floors[r.id] ?? null) })),
    ];
    if (d.target) series.push({ id: "target", name: "Profit target", color: COLOR.quiet, dash: "8 6", step: true, pts: col(() => d.target) });
    const ts = d.points.map((p) => p.t);
    const was = win && win[0] === full[0] && win[1] === full[1];
    full = ts.length ? [ts[0], Math.max(ts[ts.length - 1], ts[0] + 60_000)] : [0, 1];
    if (!win || was) win = [...full];
    host.querySelector(`#${id}-d`).textContent = describeEquity(d);
    drawTools(); draw(); if (tableOn) drawTable();
  }

  function drawTools() {
    const focus = tools.contains(document.activeElement) ? document.activeElement.dataset.s ?? document.activeElement.dataset.z : null;
    tools.innerHTML = series.map((s) => `<button type="button" class="ch-key" data-s="${esc(s.id)}" aria-pressed="${!hidden.has(s.id)}"><svg width="22" height="8" aria-hidden="true"><line x1="0" x2="22" y1="4" y2="4" stroke="${s.color}" stroke-width="2"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/></svg>${esc(s.name)}</button>`).join("") +
      `<span class="grow"></span><button type="button" class="jr-ibtn" data-z="in" aria-label="Zoom in">+</button><button type="button" class="jr-ibtn" data-z="out" aria-label="Zoom out">−</button><button type="button" class="jr-ibtn" data-z="all">All</button><button type="button" class="jr-ibtn" data-z="table" aria-pressed="${tableOn}">Table</button>`;
    tools.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { const k = b.dataset.s; if (hidden.has(k)) hidden.delete(k); else hidden.add(k); drawTools(); draw(); }));
    tools.querySelectorAll("[data-z]").forEach((b) => (b.onclick = () => {
      if (b.dataset.z === "table") { tableOn = !tableOn; table.hidden = !tableOn; if (tableOn) drawTable(); drawTools(); return; }
      if (b.dataset.z === "all") win = [...full]; else zoom(b.dataset.z === "in" ? 0.5 : 2);
      draw();
    }));
    if (focus) tools.querySelector(`[data-s="${focus}"],[data-z="${focus}"]`)?.focus();
  }
  const zoom = (k, at = (win[0] + win[1]) / 2) => { win = zoomWindow(win, at, k, full); };

  /** Points in the window plus the one before it, so a step entering from the left is drawn. */
  function visible(pts) {
    let a = 0, b = pts.length;
    while (a + 1 < pts.length && pts[a + 1].t <= win[0]) a++;
    while (b > 1 && pts[b - 1].t > win[1]) b--;
    return pts.slice(a, Math.min(pts.length, b + 1));
  }

  function draw() {
    W = Math.max(300, svg.parentElement.clientWidth || 600);
    const right = W < 520 ? 12 : PAD.r;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("width", String(W));
    if (!data.points.length) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No equity recorded yet</text>`; return; }
    const on = series.filter((s) => !hidden.has(s.id)).map((s) => ({ ...s, vis: visible(s.pts).filter((p) => p.v !== null && p.v !== undefined) }));
    const vals = on.flatMap((s) => s.vis.map((p) => +p.v));
    if (!hidden.has("equity")) for (const p of data.points) if (p.t >= win[0] && p.t <= win[1]) vals.push(+p.low, +p.high);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (!vals.length) { lo = 0; hi = 1; }
    const m = Math.max((hi - lo) * 0.08, 1); lo -= m; hi += m;
    X = scale(win[0], win[1], PAD.l, W - right); Y = scale(lo, hi, H - PAD.b, PAD.t);
    let g = "";
    for (const v of niceTicks(lo, hi, 5)) g += `<line class="grid" x1="${PAD.l}" x2="${W - right}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${PAD.l - 6}" y="${Y(v) + 4}" text-anchor="end">${esc(usd(v))}</text>`;
    for (const s of data.sessions) if (s.end > win[0] && s.end < win[1]) g += `<line class="sess" x1="${X(s.end)}" x2="${X(s.end)}" y1="${PAD.t}" y2="${H - PAD.b}"><title>End of session ${s.n}</title></line>`;
    const n = W < 520 ? 3 : 5;
    for (let i = 0; i < n; i++) { const t = win[0] + ((win[1] - win[0]) * i) / (n - 1); g += `<text x="${X(t)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${esc(tick(t))}</text>`; }
    g += `<clipPath id="${id}-c"><rect x="${PAD.l}" y="0" width="${W - right - PAD.l}" height="${H}"/></clipPath><g clip-path="url(#${id}-c)">`;
    if (!hidden.has("equity")) {
      const v = data.points.filter((p) => p.t >= win[0] && p.t <= win[1] && p.low !== p.high);
      g += v.map((p) => `<line class="range" x1="${X(p.t)}" x2="${X(p.t)}" y1="${Y(+p.low)}" y2="${Y(+p.high)}"/>`).join("");
    }
    for (const s of [...on].reverse()) g += `<path fill="none" stroke="${s.color}" stroke-width="2"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""} d="${s.step ? stepPath(s.vis, X, Y) : linePath(s.vis, X, Y)}"/>`;
    for (const b of data.breaches) if (b.t >= win[0] && b.t <= win[1]) g += `<g class="breach" transform="translate(${X(b.t)},${Y(+b.equity)})"><circle r="8"/><path d="M-3.5-3.5 3.5 3.5M3.5-3.5-3.5 3.5"/><title>${esc(`${b.title} broken: equity ${usd(b.equity)}`)}</title></g>`;
    g += "</g>";
    if (right > 60) {
      const labels = on.filter((s) => s.vis.length).map((s) => ({ s, y: Y(+s.vis[s.vis.length - 1].v) }));
      for (const l of spread(labels, 13, PAD.t + 4, H - PAD.b)) g += `<line x1="${W - right + 3}" x2="${W - right + 13}" y1="${l.at}" y2="${l.at}" stroke="${l.s.color}" stroke-width="2"${l.s.dash ? ' stroke-dasharray="3 2"' : ""}/><text x="${W - right + 17}" y="${l.at + 4}">${esc(l.s.name.length > 18 ? `${l.s.name.slice(0, 17)}…` : l.s.name)}</text>`;
    }
    if (cursor !== null) g += `<line class="cross" x1="${X(cursor)}" x2="${X(cursor)}" y1="${PAD.t}" y2="${H - PAD.b}"/>`;
    svg.innerHTML = g;
  }
  const tick = (t) => { const s = new Date(t).toISOString(); return win[1] - win[0] > 2 * 86_400_000 ? s.slice(5, 10) : s.slice(11, 16); };

  function showAt(t, x) {
    const i = nearest(data.points.map((p) => p.t), t);
    const p = data.points[i];
    if (!p) return;
    cursor = p.t;
    draw();
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(simDate(p.t))}</b>` + series.filter((s) => !hidden.has(s.id)).map((s) => `<div><i style="background:${s.color}"></i><span>${esc(s.name)}</span><b>${esc(usd(s.pts[i].v))}</b></div>`).join("") +
      (p.low !== p.high ? `<div><i></i><span>Low to high here</span><b>${esc(usd(p.low))} to ${esc(usd(p.high))}</b></div>` : "");
    const px = x ?? X(p.t);
    tip.style.left = `${Math.max(4, Math.min(W - tip.offsetWidth - 4, px > W / 2 ? px - tip.offsetWidth - 14 : px + 14))}px`;
    tip.style.top = "8px";
  }
  function hide() { cursor = null; tip.hidden = true; draw(); }

  let drag = null;
  svg.addEventListener("pointermove", (e) => {
    const px = e.clientX - svg.getBoundingClientRect().left;
    if (drag) {
      win = panWindow(drag.win, ((drag.x - px) / (X(win[1]) - X(win[0]))) * (win[1] - win[0]), full);
      drag.moved ||= Math.abs(px - drag.x) > 3; draw();
    } else if (data.points.length) showAt(win[0] + ((px - PAD.l) / (X(win[1]) - X(win[0]))) * (win[1] - win[0]), px);
  });
  svg.addEventListener("pointerdown", (e) => { svg.setPointerCapture(e.pointerId); drag = { x: e.clientX - svg.getBoundingClientRect().left, win: [...win], moved: false }; });
  svg.addEventListener("pointerup", () => { if (drag && !drag.moved && cursor !== null) onPick?.(cursor); drag = null; });
  svg.addEventListener("pointerleave", () => { if (!drag) hide(); });
  svg.addEventListener("wheel", (e) => {
    if (document.activeElement !== svg) return;      // the page scrolls until you click the chart
    e.preventDefault();
    const px = e.clientX - svg.getBoundingClientRect().left;
    zoom(e.deltaY > 0 ? 1.25 : 0.8, win[0] + ((px - PAD.l) / (X(win[1]) - X(win[0]))) * (win[1] - win[0])); draw();
  }, { passive: false });
  svg.addEventListener("keydown", (e) => {
    const ts = data.points.map((p) => p.t);
    if (!ts.length) return;
    const i = cursor === null ? -1 : nearest(ts, cursor);
    const step = e.shiftKey ? Math.max(1, Math.round(ts.length / 20)) : 1;
    if (e.key === "ArrowRight") showAt(ts[Math.min(ts.length - 1, i + step)]);
    else if (e.key === "ArrowLeft") showAt(ts[Math.max(0, i < 0 ? ts.length - 1 : i - step)]);
    else if (e.key === "+" || e.key === "=") { zoom(0.5, cursor ?? undefined); draw(); }
    else if (e.key === "-") { zoom(2, cursor ?? undefined); draw(); }
    else if (e.key === "0") { win = [...full]; draw(); }
    else if (e.key === "Escape" && cursor !== null) { e.stopPropagation(); hide(); }
    else if (e.key === "Enter" && cursor !== null) onPick?.(cursor);
    else return;
    e.preventDefault();
  });

  function drawTable() {
    // Every threshold change, breach and session, plus evenly spaced rows: at most about 300.
    const keep = Math.max(1, Math.ceil(data.points.length / 200));
    const rows = data.points.filter((p, i, a) => i % keep === 0 || i === a.length - 1 || JSON.stringify(p.floors) !== JSON.stringify(a[i - 1].floors)).slice(-400);
    table.innerHTML = `<table class="jr-table"><thead><tr><th scope="col">Simulated time</th><th scope="col" class="num">Equity</th><th scope="col" class="num">Balance</th><th scope="col" class="num">Highest equity</th>${data.rules.map((r) => `<th scope="col" class="num">${esc(r.title)}</th>`).join("")}</tr></thead><tbody>` +
      rows.map((p) => `<tr><td>${esc(simDate(p.t))}</td><td class="num">${esc(usd(p.equity))}</td><td class="num">${esc(usd(p.balance))}</td><td class="num">${esc(usd(p.peak))}</td>${data.rules.map((r) => `<td class="num">${esc(usd(p.floors[r.id]))}</td>`).join("")}</tr>`).join("") + "</tbody></table>";
  }

  const ro = new ResizeObserver(() => draw());
  ro.observe(svg.parentElement);
  load(data);
  return { update: load, destroy() { ro.disconnect(); host.replaceChildren(); } };
}
