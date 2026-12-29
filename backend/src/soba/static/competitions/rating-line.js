// The rating after every match: a line with its uncertainty band (own small SVG). The same
// numbers follow as a sentence for screen readers, and every point has a title.

import { niceTicks, scale } from "../analytics/model.js";
import { esc, plural, ratingPoints, signed } from "./model.js";

export function ratingLine(host, history) {
  const pts = ratingPoints(history);
  host.classList.add("cp-line");
  if (!pts.length) { host.innerHTML = '<p class="jr-muted" style="margin-bottom:10px">No ranked match yet. A rating starts with your first finished match and is provisional for five.</p>'; return; }
  const W = 720, H = 200, P = { l: 46, r: 14, t: 12, b: 24 };
  const lo = Math.min(...pts.map((p) => p.v - p.rd)), hi = Math.max(...pts.map((p) => p.v + p.rd));
  const X = scale(pts[0].n, Math.max(pts[pts.length - 1].n, pts[0].n + 1), P.l, W - P.r), Y = scale(lo, hi, H - P.b, P.t);
  const band = [...pts.map((p) => `${X(p.n)},${Y(p.v + p.rd)}`), ...[...pts].reverse().map((p) => `${X(p.n)},${Y(p.v - p.rd)}`)].join(" ");
  const last = pts[pts.length - 1];
  const text = `Rating after ${plural(last.n, "match", "matches")}: ${Math.round(last.v)}, plus or minus ${Math.round(last.rd)}. It started at ${Math.round(pts[0].v)}, was as high as ${Math.round(Math.max(...pts.map((p) => p.v)))} and as low as ${Math.round(Math.min(...pts.map((p) => p.v)))}.`;
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="max-width:900px" role="img" aria-label="${esc(text)}">
    ${niceTicks(lo, hi, 4).map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--bg4)"/><text x="${P.l - 6}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`).join("")}
    <polygon points="${band}" fill="var(--accent)" opacity=".13"/><polyline points="${pts.map((p) => `${X(p.n)},${Y(p.v)}`).join(" ")}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    ${pts.map((p) => `<circle cx="${X(p.n)}" cy="${Y(p.v)}" r="3.5" fill="var(--bg0)" stroke="var(--accent)" stroke-width="2"><title>${esc(p.r ? `Match ${p.n}, ${p.r.outcome} against ${p.r.opponent.name}: ${Math.round(p.v)} (${signed(p.r.change)})` : `Before the first match: ${Math.round(p.v)}`)}</title></circle>`).join("")}
    <text x="${P.l}" y="${H - 7}">${pts[0].n ? `match ${pts[0].n}` : "start"}</text><text x="${W - P.r}" y="${H - 7}" text-anchor="end">match ${last.n}</text></svg><p class="jr-small jr-muted" style="margin:6px 0 10px">${esc(text)} The band is the uncertainty of the rating; it narrows with every match.</p>`;
}
