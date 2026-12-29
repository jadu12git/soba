// Small SVG/HTML charts for Performance Analytics. No chart library: these are statistics
// charts (equity, drawdown, bars, histograms, scatter, heat maps), not price charts, and they must
// be keyboard- and screen-reader-friendly. Every chart has a "Table" button that shows the same
// numbers as a table, and an aria description of what it shows.
//
// Line chart controls: drag to pan, wheel (once the chart is focused) or +/- to zoom, arrow keys
// to pan, 0 to reset, click a point to see the trades behind it (when the view supports it).

import { downsample, esc, extent, nearest, niceTicks, panWindow, scale, zoomWindow, describeSeries, heatColor } from "./model.js";

const NS = "http://www.w3.org/2000/svg";
let uid = 0;

export const MARKER_STYLE = {
  period_start: { color: "var(--accent)", sym: "▶", label: "Practice period start" },
  reset: { color: "var(--accent)", sym: "↺", label: "Account reset" },
  cash_flow: { color: "var(--violet)", sym: "$", label: "Balance adjustment" },
  session: { color: "var(--info-text)", sym: "S", label: "Practice session" },
  peak: { color: "var(--good)", sym: "▲", label: "Equity peak" },
};

/**
 * Line chart. opts: { series: [{ name, color, points: [{t, v}], dash, area }], markers: [{t, kind, label}],
 * yFmt(v), xFmt(t), height, title, zero (draw y=0), onPick(t, from, to) }.
 * Returns { destroy() }.
 */
export function lineChart(host, opts) {
  const id = `anc${++uid}`;
  const yFmt = opts.yFmt ?? ((v) => String(v));
  const xFmt = opts.xFmt ?? ((t) => new Date(t).toLocaleString());
  const H = opts.height ?? 220, PAD = { l: 64, r: 12, t: 10, b: 24 };
  const series = opts.series.filter((s) => s.points?.length).map((s) => ({
    ...s, pts: s.points.map((p) => ({ t: +p.t, v: +p.v, raw: p })),
  }));
  for (const s of series) s.xs = s.pts.map((p) => p.t);
  const all = series.flatMap((s) => s.xs);
  const full = all.length ? [Math.min(...all), Math.max(...all)] : [0, 1];
  if (full[0] === full[1]) { full[0] -= 60_000; full[1] += 60_000; }
  let win = [...full], tableOn = false, drag = null, hover = null;

  host.classList.add("an-chart");
  const legend = series.map((s) => `<span><i class="${s.dash ? "dash" : ""}" style="background:${s.color};color:${s.color}"></i>${esc(s.name)}</span>`).join("") +
    [...new Set((opts.markers ?? []).map((m) => m.kind))].map((k) => `<span><b style="color:${MARKER_STYLE[k]?.color ?? "var(--tx2)"}" aria-hidden="true">${MARKER_STYLE[k]?.sym ?? "|"}</b> ${esc(MARKER_STYLE[k]?.label ?? k)}</span>`).join("");
  host.innerHTML = `<div class="an-tools"><div class="an-legend">${legend}</div><span class="grow"></span>
    ${opts.compact ? "" : '<button type="button" class="jr-ibtn zin" aria-label="Zoom in">+</button><button type="button" class="jr-ibtn zout" aria-label="Zoom out">−</button><button type="button" class="jr-ibtn zreset">Reset</button>'}
    <button type="button" class="jr-ibtn ztable" aria-pressed="false">Table</button></div>
    <div class="plot" style="position:relative"></div><div class="tbl" hidden></div>
    <p class="sr" id="${id}-d"></p>`;
  const plot = host.querySelector(".plot"), tbl = host.querySelector(".tbl");
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("height", String(H));
  svg.setAttribute("role", "img");
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("aria-label", opts.title ?? "Chart");
  svg.setAttribute("aria-describedby", `${id}-d`);
  plot.appendChild(svg);
  const tip = document.createElement("div");
  tip.className = "an-tip"; tip.hidden = true;
  plot.appendChild(tip);
  host.querySelector(`#${id}-d`).textContent = series.map((s) => describeSeries(s.name, s.pts, yFmt)).join(" ") +
    " Use the Table button for every value. Arrow keys pan, plus and minus zoom, 0 resets.";

  const width = () => Math.max(220, plot.clientWidth || host.clientWidth || 600);
  let geo = null;

  function draw() {
    const W = width();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", String(W));
    const vis = series.map((s) => {
      const i0 = Math.max(0, nearest(s.xs, win[0]) - 1), i1 = Math.min(s.pts.length - 1, nearest(s.xs, win[1]) + 1);
      return { s, pts: downsample(s.pts.slice(i0, i1 + 1), Math.max(60, W * 1.5)) };
    });
    const vals = vis.flatMap((x) => x.pts.map((p) => p.v));
    if (opts.zero) vals.push(0);
    const [lo, hi] = extent(vals);
    const pad = (hi - lo) * 0.06;
    const y0 = lo - pad, y1 = hi + pad;
    const X = scale(win[0], win[1], PAD.l, W - PAD.r), Y = scale(y0, y1, H - PAD.b, PAD.t);
    geo = { X, Y, W };
    let out = '<g class="grid axis">';
    for (const v of niceTicks(y0, y1, 4)) out += `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${PAD.l - 6}" y="${Y(v) + 3}" text-anchor="end">${esc(yFmt(v))}</text>`;
    const xt = niceTicks(win[0], win[1], Math.max(2, Math.floor(W / 140)));
    for (const t of xt) out += `<text x="${X(t)}" y="${H - 6}" text-anchor="middle">${esc(opts.xTick ? opts.xTick(t, win) : xFmt(t))}</text>`;
    out += "</g>";
    if (opts.zero && y0 < 0 && y1 > 0) out += `<line class="zero" x1="${PAD.l}" x2="${W - PAD.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    out += `<clipPath id="${id}-c"><rect x="${PAD.l}" y="0" width="${W - PAD.l - PAD.r}" height="${H}"/></clipPath><g clip-path="url(#${id}-c)">`;
    for (const { s, pts } of vis) {
      if (!pts.length) continue;
      const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join("");
      if (s.area) {
        const base = Y(Math.max(y0, Math.min(y1, 0)));
        out += `<path d="${d}L${X(pts[pts.length - 1].t).toFixed(1)},${base}L${X(pts[0].t).toFixed(1)},${base}Z" fill="${s.color}" opacity=".18"/>`;
      }
      out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.7"${s.dash ? ' stroke-dasharray="5 4"' : ""}/>`;
    }
    for (const m of opts.markers ?? []) {
      if (m.t < win[0] || m.t > win[1]) continue;
      const st = MARKER_STYLE[m.kind] ?? { color: "var(--tx2)", sym: "|" };
      out += `<g class="mk"><title>${esc(m.label)}</title><line x1="${X(m.t)}" x2="${X(m.t)}" y1="${PAD.t}" y2="${H - PAD.b}" stroke="${st.color}" opacity=".55"/><text x="${X(m.t) + 2}" y="${PAD.t + 9}" fill="${st.color}">${st.sym}</text></g>`;
    }
    out += "</g>";
    if (hover !== null) out += `<line class="xh" x1="${X(hover)}" x2="${X(hover)}" y1="${PAD.t}" y2="${H - PAD.b}"/>`;
    svg.innerHTML = out;
  }

  function valuesAt(t) {
    return series.map((s) => {
      const i = nearest(s.xs, t);
      return i < 0 ? null : { name: s.name, color: s.color, t: s.pts[i].t, v: s.pts[i].v, raw: s.pts[i].raw };
    }).filter(Boolean);
  }
  function showTip(px) {
    if (!geo || !series.length) return;
    const t = win[0] + ((px - PAD.l) / (geo.W - PAD.l - PAD.r)) * (win[1] - win[0]);
    if (t < win[0] || t > win[1]) { hideTip(); return; }
    const vs = valuesAt(t);
    if (!vs.length) return;
    hover = vs[0].t;
    draw();
    const mk = (opts.markers ?? []).filter((m) => Math.abs(geo.X(m.t) - px) < 5);
    tip.innerHTML = `<div class="jr-muted">${esc(xFmt(vs[0].t))}</div>` + vs.map((x) => `<div><span style="color:${x.color}">●</span> ${esc(x.name)}: <b>${esc(yFmt(x.v))}</b>${x.raw?.label ? ` <span class="jr-muted">${esc(x.raw.label)}</span>` : ""}</div>`).join("") +
      mk.map((m) => `<div class="jr-muted">${esc(m.label)}</div>`).join("") + (opts.onPick ? '<div class="jr-muted">Click: trades around here</div>' : "");
    tip.hidden = false;
    const x = geo.X(hover);
    tip.style.left = `${Math.min(geo.W - tip.offsetWidth - 4, Math.max(0, x + 10))}px`;
    tip.style.top = "4px";
  }
  function hideTip() { hover = null; tip.hidden = true; draw(); }
  const pxToT = (px) => win[0] + ((px - PAD.l) / (geo.W - PAD.l - PAD.r)) * (win[1] - win[0]);

  svg.addEventListener("pointermove", (e) => {
    const px = e.offsetX;
    if (drag) {
      const dt = ((drag.x - px) / (geo.W - PAD.l - PAD.r)) * (drag.win[1] - drag.win[0]);
      if (Math.abs(drag.x - px) > 3) drag.moved = true;
      win = panWindow(drag.win, dt, full);
      draw();
      return;
    }
    showTip(px);
  });
  svg.addEventListener("pointerleave", () => { if (!drag) hideTip(); });
  svg.addEventListener("pointerdown", (e) => { svg.focus({ preventScroll: true }); drag = { x: e.offsetX, win: [...win], moved: false }; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener("pointerup", (e) => {
    const d = drag; drag = null;
    if (d && !d.moved && opts.onPick && geo) {
      const t = pxToT(e.offsetX);
      const span = (win[1] - win[0]) / 40;
      opts.onPick(t, t - span, t + span);
    }
  });
  svg.addEventListener("wheel", (e) => {
    if (document.activeElement !== svg && !e.ctrlKey) return;   // never hijack page scrolling
    e.preventDefault();
    win = zoomWindow(win, pxToT(e.offsetX), e.deltaY > 0 ? 1.2 : 1 / 1.2, full);
    draw();
  }, { passive: false });
  svg.addEventListener("keydown", (e) => {
    const span = win[1] - win[0];
    const mid = (win[0] + win[1]) / 2;
    if (e.key === "ArrowLeft") win = panWindow(win, -span / 8, full);
    else if (e.key === "ArrowRight") win = panWindow(win, span / 8, full);
    else if (e.key === "+" || e.key === "=") win = zoomWindow(win, mid, 1 / 1.4, full);
    else if (e.key === "-") win = zoomWindow(win, mid, 1.4, full);
    else if (e.key === "0" || e.key === "Home") win = [...full];
    else return;
    e.preventDefault();
    draw();
  });
  if (!opts.compact) {
    host.querySelector(".zin").onclick = () => { win = zoomWindow(win, (win[0] + win[1]) / 2, 1 / 1.5, full); draw(); };
    host.querySelector(".zout").onclick = () => { win = zoomWindow(win, (win[0] + win[1]) / 2, 1.5, full); draw(); };
    host.querySelector(".zreset").onclick = () => { win = [...full]; draw(); };
  }
  host.querySelector(".ztable").onclick = (e) => {
    tableOn = !tableOn;
    e.currentTarget.setAttribute("aria-pressed", String(tableOn));
    tbl.hidden = !tableOn;
    if (tableOn) tbl.innerHTML = seriesTable(series, xFmt, yFmt);
  };

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw()) : null;
  ro?.observe(plot);
  draw();
  return { destroy() { ro?.disconnect(); }, get window() { return [...win]; } };
}

function seriesTable(series, xFmt, yFmt) {
  const times = [...new Set(series.flatMap((s) => s.xs))].sort((a, b) => a - b);
  const pick = times.length > 300 ? times.filter((_, i) => i % Math.ceil(times.length / 300) === 0 || i === times.length - 1) : times;
  const val = (s, t) => { const i = s.xs.indexOf(t); return i < 0 ? "" : esc(yFmt(s.pts[i].v)); };
  return `<div class="an-table-wrap short"><table class="jr-table"><caption class="sr">Chart values</caption><thead><tr><th scope="col">Time</th>${series.map((s) => `<th scope="col" class="num">${esc(s.name)}</th>`).join("")}</tr></thead><tbody>` +
    pick.map((t) => `<tr class="static"><td>${esc(xFmt(t))}</td>${series.map((s) => `<td class="num">${val(s, t)}</td>`).join("")}</tr>`).join("") +
    `</tbody></table>${pick.length < times.length ? `<p class="jr-small jr-muted">Showing ${pick.length} of ${times.length} points (every ${Math.ceil(times.length / 300)}th). Reports and exports include all of them.</p>` : ""}</div>`;
}

/**
 * Horizontal bars (diverging around 0 when values can be negative). rows: [{ label, value, text,
 * sub, key }]. onClick(row) makes each bar a button that opens the trades behind it.
 */
export function barList(host, rows, { onClick, title = "Bar chart", neutral = false } = {}) {
  if (!rows.length) { host.innerHTML = '<p class="jr-empty">No data in this view.</p>'; return; }
  const vals = rows.map((r) => +r.value || 0);
  const max = Math.max(...vals.map(Math.abs), 1e-9);
  const hasNeg = vals.some((v) => v < 0);
  host.innerHTML = `<ul class="an-bars" aria-label="${esc(title)}">` + rows.map((r, i) => {
    const v = vals[i];
    const w = (Math.abs(v) / max) * (hasNeg ? 50 : 100);
    const left = hasNeg ? (v < 0 ? 50 - w : 50) : 0;
    const cls = neutral ? "neu" : v > 0 ? "pos" : v < 0 ? "neg" : "neu";
    const inner = `<span class="lab" title="${esc(r.label)}">${esc(r.label)}${r.sub ? ` <span class="jr-muted jr-small">${esc(r.sub)}</span>` : ""}</span>
      <span class="track" aria-hidden="true">${hasNeg ? '<span class="mid" style="left:50%"></span>' : ""}<i class="${cls}" style="left:${left}%;width:${Math.max(w, v ? 0.8 : 0)}%"></i></span>
      <span class="val">${r.text ?? esc(String(r.value))}</span>`;
    return `<li>${onClick ? `<button type="button" data-i="${i}" aria-label="${esc(r.label)}: ${esc(r.aria ?? r.plain ?? String(r.value))}. Show trades">${inner}</button>` : `<div>${inner}</div>`}</li>`;
  }).join("") + "</ul>";
  if (onClick) host.querySelectorAll("[data-i]").forEach((b) => { b.onclick = () => onClick(rows[+b.dataset.i]); });
}

/** Histogram. bins: [{ from, to, count, label? }]. signed: colour bins by their sign. */
export function histogram(host, bins, { fmt = (v) => v, onClick, signed = false, title = "Distribution" } = {}) {
  if (!bins.length || !bins.some((b) => b.count)) { host.innerHTML = '<p class="jr-empty">No data in this view.</p>'; return; }
  const max = Math.max(...bins.map((b) => b.count), 1);
  host.innerHTML = `<div class="an-hist" role="list" aria-label="${esc(title)}">` + bins.map((b, i) => {
    const lab = b.label ?? `${fmt(b.from)} to ${fmt(b.to)}`;
    const cls = !b.count ? "empty" : signed ? (+b.to <= 0 ? "neg" : +b.from >= 0 ? "pos" : "") : "";
    return `<button type="button" role="listitem" class="${cls}" data-i="${i}" style="height:${Math.max(2, (b.count / max) * 100)}%" title="${esc(lab)}: ${b.count}" aria-label="${esc(lab)}: ${b.count} trade${b.count === 1 ? "" : "s"}"${!b.count || !onClick ? " disabled" : ""}></button>`;
  }).join("") + `</div><div class="an-hist-x"><span>${esc(bins[0].label ?? fmt(bins[0].from))}</span><span>${esc(bins[bins.length - 1].label ?? fmt(bins[bins.length - 1].to))}</span></div>`;
  if (onClick) host.querySelectorAll("[data-i]").forEach((b) => { b.onclick = () => onClick(bins[+b.dataset.i], +b.dataset.i); });
}

/** Scatter plot. points: [{ x, y, id, label }]; onPick(point). */
export function scatter(host, points, { xLabel, yLabel, xFmt = (v) => v, yFmt = (v) => v, onPick, height = 220, title = "Scatter plot" } = {}) {
  const pts = points.filter((p) => p.x !== null && p.x !== undefined && p.y !== null && p.y !== undefined).map((p) => ({ ...p, x: +p.x, y: +p.y }));
  if (!pts.length) { host.innerHTML = '<p class="jr-empty">No data in this view.</p>'; return; }
  host.classList.add("an-chart");
  host.innerHTML = `<div class="an-tools"><span class="an-legend">${esc(yLabel)} (up) vs ${esc(xLabel)} (across)</span><span class="grow"></span><button type="button" class="jr-ibtn ztable" aria-pressed="false">Table</button></div><div class="plot" style="position:relative"></div><div class="tbl" hidden></div>`;
  const plot = host.querySelector(".plot");
  const W = Math.max(260, plot.clientWidth || 480), H = height, P = { l: 52, r: 10, t: 8, b: 26 };
  const [x0, x1] = extent(pts.map((p) => p.x).concat(0)), [y0, y1] = extent(pts.map((p) => p.y).concat(0));
  const X = scale(x0, x1, P.l, W - P.r), Y = scale(y0, y1, H - P.b, P.t);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(title)}: ${pts.length} points"><g class="grid axis">`;
  for (const v of niceTicks(y0, y1, 4)) s += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${P.l - 5}" y="${Y(v) + 3}" text-anchor="end">${esc(yFmt(v))}</text>`;
  for (const v of niceTicks(x0, x1, 4)) s += `<text x="${X(v)}" y="${H - 8}" text-anchor="middle">${esc(xFmt(v))}</text>`;
  s += `</g><line class="zero" x1="${X(0)}" x2="${X(0)}" y1="${P.t}" y2="${H - P.b}"/><line class="zero" x1="${P.l}" x2="${W - P.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  s += pts.map((p, i) => `<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="4" fill="${p.color ?? (p.y > 0 ? "var(--good)" : p.y < 0 ? "var(--bad)" : "var(--tx1)")}" fill-opacity=".8" data-i="${i}" style="cursor:${onPick ? "pointer" : "default"}"><title>${esc(p.label ?? "")}: ${esc(xFmt(p.x))}, ${esc(yFmt(p.y))}</title></circle>`).join("");
  plot.innerHTML = s + "</svg>";
  if (onPick) plot.querySelectorAll("circle").forEach((c) => { c.onclick = () => onPick(pts[+c.dataset.i]); });
  const tbl = host.querySelector(".tbl");
  host.querySelector(".ztable").onclick = (e) => {
    const on = tbl.hidden;
    tbl.hidden = !on; e.currentTarget.setAttribute("aria-pressed", String(on));
    if (on) {
      tbl.innerHTML = `<div class="an-table-wrap short"><table class="jr-table"><thead><tr><th>Trade</th><th class="num">${esc(xLabel)}</th><th class="num">${esc(yLabel)}</th></tr></thead><tbody>` +
        pts.map((p, i) => `<tr data-i="${i}"${onPick ? "" : ' class="static"'}><td>${esc(p.label ?? "")}</td><td class="num">${esc(xFmt(p.x))}</td><td class="num">${esc(yFmt(p.y))}</td></tr>`).join("") + "</tbody></table></div>";
      if (onPick) tbl.querySelectorAll("tr[data-i]").forEach((r) => { r.onclick = () => onPick(pts[+r.dataset.i]); });
    }
  };
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Weekday x hour heat map of net P&L. cells: [{ weekday 1-7, hour 0-23, trades, net }]. */
export function heatmap(host, cells, { fmt = (v) => v, onClick, title = "Heat map" } = {}) {
  if (!cells.length) { host.innerHTML = '<p class="jr-empty">No data in this view.</p>'; return; }
  const by = new Map(cells.map((c) => [`${c.weekday}:${c.hour}`, c]));
  const m = Math.max(...cells.map((c) => Math.abs(+c.net)), 1e-9);
  let h = `<div class="an-heat" role="grid" aria-label="${esc(title)}" style="grid-template-columns:34px repeat(24, minmax(14px, 1fr))"><div role="row" style="display:contents"><span></span>`;
  for (let hr = 0; hr < 24; hr++) h += `<span class="h" role="columnheader">${hr % 3 === 0 ? hr : ""}<span class="sr">${hr}:00</span></span>`;
  h += "</div>";
  for (let d = 1; d <= 7; d++) {
    h += `<div role="row" style="display:contents"><span class="h" role="rowheader">${DAYS[d - 1]}</span>`;
    for (let hr = 0; hr < 24; hr++) {
      const c = by.get(`${d}:${hr}`);
      h += c
        ? `<button type="button" role="gridcell" data-k="${d}:${hr}" style="background:${heatColor(+c.net, m)}" aria-label="${DAYS[d - 1]} ${hr}:00: ${c.trades} trades, net ${esc(fmt(c.net))}" title="${DAYS[d - 1]} ${hr}:00 · ${c.trades} trades · ${esc(fmt(c.net))}">${c.trades}</button>`
        : `<button type="button" role="gridcell" class="none" disabled aria-label="${DAYS[d - 1]} ${hr}:00: no trades"></button>`;
    }
    h += "</div>";
  }
  host.innerHTML = h + '</div><p class="jr-small jr-muted">Number = trades; green = net gain, red = net loss, stronger = larger. Cells with few trades say little.</p>';
  if (onClick) host.querySelectorAll("[data-k]").forEach((b) => { b.onclick = () => onClick(by.get(b.dataset.k)); });
}
