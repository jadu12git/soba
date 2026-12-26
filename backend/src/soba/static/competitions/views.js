// Pieces of HTML used by the sidebar panel and the workspace: cards, standings, score parts, the
// match view, Learning Assist. They only format what the server sent; every name goes through esc().

import { avatarHtml } from "./styles.js";
import { CONSEQUENCE, ruleHtml } from "../challenges/views.js";
import {
  DONE, LIMIT_STATE, divisionMark, duration, esc, explainScore, fmtMoney, fmtSignedMoney, largestGap, left, movement, nextMoment, ordinal, partOf, pct, plural, realDate,
  riskText, score, signed, simSpan, statusOf, tiesText, usd,
} from "./model.js";

const WORDS = { ...CONSEQUENCE, deduct: "Costs compliance points", fail: "Participation ends", fail_phase: "Participation ends" };
const chip = (x) => `<span class="ch-st ${x.tone}"><span aria-hidden="true">${x.icon}</span>${esc(x.label)}</span>`;
export const statusHtml = (s, mode) => chip(mode === "solo" && s === "registration_open" ? { label: "Open", icon: "○", tone: "good" } : statusOf(s));
export const partHtml = (p) => chip(partOf(p));
export const cap = (s) => String(s ?? "").replace(/^./, (c) => c.toUpperCase());
export const provisionalHtml = (t) => (t.provisional ? '<span class="cp-prov"><span aria-hidden="true">≈</span>Provisional</span>' : '<span class="cp-prov final"><span aria-hidden="true">✓</span>Final</span>');
export const traderHtml = (r) => `<span class="cp-name">${avatarHtml(r.avatar)}<button type="button" class="ch-link" data-trader="${esc(r.handle)}">${esc(r.name)}</button>${r.me ? ' <span class="ch-tag">You</span>' : ""}</span>`;
export function divisionHtml(label) {
  if (!label) return "—";
  const [icon, color] = divisionMark(label);
  return `<span class="cp-div"><span aria-hidden="true" style="color:${color}">${icon}</span>${esc(label)}</span>`;
}
export const moveHtml = (move) => { const m = movement(move); return `<span class="cp-mv ${m.tone}" title="${esc(cap(m.text))}"><span aria-hidden="true">${m.icon}${move ? Math.abs(move) : ""}</span><span class="sr">${esc(m.text)}</span></span>`; };
export const stat = (label, value, note = "") => `<div class="cp-stat"><span>${esc(label)}</span><b>${value}</b>${note ? `<small>${note}</small>` : ""}</div>`;
/** A moment that keeps itself up to date (the workspace and the panel refresh [data-left]). */
export const untilHtml = (at, now) => `<span data-left="${at}">${esc(left(at - now))}</span>`;
export function tickTimes(root, now) { for (const el of root.querySelectorAll("[data-left]")) { const t = left(+el.dataset.left - now); if (el.textContent !== t) el.textContent = t; } }

export function whenHtml(c, now) {
  const m = nextMoment(c, now);
  if (!m) return c.starts_at && c.mode !== "solo" ? `Started ${esc(realDate(c.starts_at))}` : "";
  return m.date ? `${m.text} ${esc(realDate(m.at))}` : `${m.text} in ${untilHtml(m.at, now)} <span class="jr-muted">(${esc(realDate(m.at))})</span>`;
}

export function cardHtml(c, now) {
  const people = c.mode === "solo" ? `${plural(c.count, "person", "people")} took it so far` : `${c.count} registered, ${c.capacity.min} to ${c.capacity.max} places`;
  const need = [c.eligibility.min_rating && `rating ${c.eligibility.min_rating}`, c.eligibility.min_finished && plural(c.eligibility.min_finished, "finished competition"), c.eligibility.min_season_results && `${plural(c.eligibility.min_season_results, "result")} this season`].filter(Boolean);
  return `<article class="ch-card" data-card="${esc(c.id)}">
    <div class="ch-row"><h4 class="grow">${esc(c.name)}</h4>${c.mine ? partHtml(c.mine) : statusHtml(c.status, c.mode)}</div>
    <div class="ch-row"><span class="ch-tag">${esc(c.format_name)}</span><span class="ch-tag lv">${esc(cap(c.difficulty))}</span><span class="ch-tag">${c.ranked ? "Ranked" : "Unranked"}</span>${c.private ? '<span class="ch-tag">Private</span>' : ""}</div>
    <p class="sum">${esc(c.summary)}</p><p class="jr-small">${whenHtml(c, now)}</p>
    <dl><dt>Duration</dt><dd>${esc(simSpan(c))}</dd><dt>People</dt><dd>${esc(people)}</dd>
      <dt>Start balance</dt><dd>${esc(usd(c.balance))} virtual</dd><dt>Instruments</dt><dd>${esc(c.instruments.join(", "))}</dd>
      <dt>Limits</dt><dd>${esc(c.rules.join(". ") || "No loss limit")}</dd>
      <dt>Score</dt><dd>${esc(Object.entries(c.weights).filter(([, w]) => w).map(([k, w]) => `${k} ${w}%`).join(", "))}</dd>
      <dt>Counts for</dt><dd>${c.mode === "duel" ? "your rating" : !c.ranked ? "nothing: practice" : `season points, weight ${esc(String(+c.season_weight))}${c.mode === "solo" ? ", and its leaderboard" : ""}`}</dd>
      ${need.length ? `<dt>You need</dt><dd>${esc(need.join(", "))}</dd>` : ""}</dl>
    <div class="foot"><button type="button" class="jr-btn" data-comp="${esc(c.id)}">${DONE.includes(c.status) ? "See results" : "Rules and details"}</button></div></article>`;
}

/** One line per competition, for lists. */
export const compRow = (c, now) => `<button type="button" class="jr-row" data-comp="${esc(c.id)}"><span class="sym">${esc(c.name)}</span>${c.mine ? partHtml(c.mine) : statusHtml(c.status, c.mode)}<span class="meta" style="grid-column:1/-1">${esc(c.format_name)}${c.ranked ? ", ranked" : ", unranked"}. ${whenHtml(c, now)}</span></button>`;
export function resultRow(r) {
  const open = r.status !== "active";
  return `<button type="button" class="jr-row" ${open ? `data-result="${esc(r.participant_id)}"` : `data-comp="${esc(r.competition_id)}"`}><span class="sym">${esc(r.name)}</span>${partHtml(r)}
    <span class="meta">${esc(new Date(r.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }))}, ${esc(r.format_name)}${r.place ? `, ${ordinal(r.place)} of ${r.of}` : ""}</span><span class="meta">${r.score !== null ? `Score ${score(r.score)}` : ""}</span></button>`;
}

/** The score parts with their weights. `rows` are the server's components. */
export function partsHtml(rows) {
  return `<div class="cp-parts">${explainScore(rows).map((r) => `<div class="cp-part"><div class="top"><b>${esc(r.title)}</b><span class="v">${r.score === null ? "no data yet" : `${score(r.score)} of 100`}</span></div>
    <div class="ch-meter brand" role="meter" aria-label="${esc(r.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(r.score ?? 0)}"${r.score === null ? ' aria-valuetext="no data yet"' : ""}><i style="width:${Math.max(0, Math.min(100, r.score ?? 0))}%"></i></div>
    <span class="jr-small jr-muted">Weight ${esc(r.weight)}%${r.points !== null ? `, gives ${score(r.points)} of ${score(r.most)} points` : ": left out until there is enough data"}</span></div>`).join("")}</div>`;
}

/** The standings of one competition. `t` is the server's table, `mine` the learner's handle. */
export function standingsHtml(t, mine, { compact = false, rows = t.rows } = {}) {
  if (!rows.length) return '<p class="ch-empty">No standings yet.</p>';
  const ids = rows[0].components.map((c) => c.id), title = Object.fromEntries(rows[0].components.map((c) => [c.id, c.title]));
  const showMoves = t.provisional && !compact;
  return `<div class="ch-scroll"${compact ? "" : ' tabindex="0" role="region" aria-label="Standings table"'}><table class="jr-table cp-table"><caption class="sr">Standings, ${t.provisional ? "provisional" : "final"}</caption><thead><tr><th scope="col">Place</th>${showMoves ? '<th scope="col"><abbr title="Compared with one minute ago">Move</abbr></th>' : ""}<th scope="col">Trader</th><th scope="col" class="num">Score</th><th scope="col" class="num">Return</th>
    ${compact ? "" : `<th scope="col" class="num">Max drawdown</th>${ids.map((i) => `<th scope="col" class="num opt part">${esc(title[i])} score</th>`).join("")}<th scope="col">Status</th><th scope="col"><span class="sr">Compare</span></th>`}</tr></thead>
    <tbody>${rows.map((r) => { const me = r.me || r.handle === mine; return `<tr class="${me ? "me" : ""}"${me ? ' aria-current="true"' : ""}><td class="rank">${r.place ?? "–"}</td>${showMoves ? `<td>${moveHtml(r.move)}</td>` : ""}<td>${traderHtml({ ...r, me })}</td><td class="num"><b>${r.outcome === "eliminated" ? "–" : score(r.score, 2)}</b></td><td class="num">${pct(r.return_pct)}</td>
      ${compact ? "" : `<td class="num">${pct(r.drawdown_pct, { sign: false })}</td>${ids.map((i) => { const c = r.components.find((x) => x.id === i); return `<td class="num opt">${score(c?.score, 0)}</td>`; }).join("")}<td class="wrap">${partHtml(r)}${r.note ? `<br><span class="jr-small jr-muted">${esc(r.note)}</span>` : ""}</td><td>${me ? "" : `<button type="button" class="ch-link" data-cmp="${esc(r.handle)}">Compare<span class="sr"> with ${esc(r.name)}</span></button>`}</td>`}</tr>`; }).join("")}</tbody></table></div>`;
}
export const updatedHtml = (t) => `<span class="jr-small jr-muted">Updated ${esc(new Date(t.at).toLocaleTimeString())}</span>`;

export function limitsHtml(live) {
  return live.floors.map((f) => { const st = LIMIT_STATE[f.state] ?? LIMIT_STATE.unavailable; return `<div class="ch-limit"><div class="top"><b>${f.type.startsWith("daily") ? "Daily loss limit" : "Loss limit"}</b><span class="ch-st ${st.tone}"><span aria-hidden="true">${st.icon}</span>${st.label}</span></div>
    <div class="ch-row"><span class="left">${esc(fmtMoney(f.remaining))}</span><span class="jr-small jr-muted">left before ${esc(f.measure)} reaches ${esc(fmtMoney(f.threshold))}</span></div>
    <div class="ch-meter ${st.tone === "good" ? "" : st.tone}" role="meter" aria-label="Loss allowance used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${f.used_pct}"><i style="width:${f.used_pct}%"></i></div></div>`; }).join("") || '<p class="jr-muted">This competition has no loss limit.</p>';
}

/** The learner's own live numbers. `acc` is the trading account when it is on screen. */
export function liveHtml(live, acc) {
  const kv = [["Equity", acc ? fmtMoney(acc.equity) : fmtMoney(live.floors[0]?.value ?? +live.initial + +live.net)], ["Realized", fmtSignedMoney(live.net)], ["Net return", pct(live.return_pct)], ["Largest drawdown", pct(live.drawdown_pct, { sign: false })]];
  const broken = Object.values(live.violations ?? {}).reduce((a, b) => a + +b, 0);
  return `<section class="jr-card" aria-label="Your competition account"><h3>Your account <span class="grow"></span><span class="ch-tag">Virtual money</span></h3><dl class="ch-kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}<dt>Rule breaks</dt><dd>${broken || "none"}</dd></dl>
    ${live.missing?.length ? `<p class="jr-small" style="margin-top:7px">Not placed yet: ${esc(live.missing.join(", "))}.</p>` : ""}</section>
    <section class="jr-card" aria-label="Limits"><h3>Limits</h3>${limitsHtml(live)}</section>`;
}

/** Learning Assist beside live or final numbers: what the score is made of, and nothing to trade. */
export function assistHtml({ components, numbers, ranked, final = false, gapText = "" }) {
  const gap = largestGap(components);
  return `<section class="cp-assist" aria-label="Learning Assist"><h3>Learning Assist: your score explained</h3>
    ${gap ? `<p>The part with the most points still open is <b>${esc(gap.title.toLowerCase())}</b>: ${score(gap.points)} of ${score(gap.most)}. ${esc(gap.text)}</p>` : `<p>${components.some((c) => c.score !== null) ? "Every part with data is at its top." : "The score appears once your account has changed."}</p>`}
    ${gapText ? `<p>${esc(gapText)}</p>` : ""}<p>${esc(riskText(numbers))}</p>
    ${final ? "" : `<p class="jr-small jr-muted">${ranked ? "In a ranked competition this explains your own numbers and the rules only." : "This explains numbers and rules."} It never suggests a trade and knows nothing about coming prices.</p>`}</section>`;
}

/** Head-to-head: both sides with public data only. */
export function versusHtml(rows, mine, { balance, division = {}, final = false } = {}) {
  const me = rows.find((r) => r.me || r.handle === mine), you = rows.find((r) => r !== me);
  const side = (r, own) => (r ? `<div class="side ${own ? "me" : ""}">${traderHtml({ ...r, me: own })}<span>${divisionHtml(division[r.handle] ?? "")}</span><span class="cp-big">${score(r.score)} <small>score</small></span>
    <dl class="ch-kv"><dt>Start balance</dt><dd>${esc(usd(balance))}</dd><dt>Net return</dt><dd>${pct(r.return_pct)}</dd><dt>Largest drawdown</dt><dd>${pct(r.drawdown_pct, { sign: false })}</dd><dt>Rule compliance</dt><dd>${score(r.compliance, 0)}</dd><dt>Status</dt><dd>${partHtml(r)}</dd></dl>${r.note ? `<p class="jr-small jr-muted">${esc(r.note)}</p>` : ""}</div>` : '<div class="side"><p class="jr-muted">The opponent has no account yet.</p></div>');
  return `<div class="cp-vs">${side(me, true)}<span class="mid" aria-hidden="true">vs</span>${side(you, false)}</div>
    ${final ? "" : '<p class="jr-small jr-muted">Both sides are published together every 15 seconds. Orders, open positions and notes of the other side are never shown.</p>'}`;
}

/** All rules of a definition, as on the page before registering. */
export function rulesHtml(d) {
  const s = d.scoring;
  return `<div class="jr-ws-cols"><div class="jr-card"><h3>Account and market</h3><dl class="ch-facts"><dt>Start balance</dt><dd>${esc(usd(d.balance))} of virtual money</dd><dt>Leverage</dt><dd>up to 1:${esc(d.leverage)}</dd><dt>Costs</dt><dd>${esc(d.account.costs)}</dd>
      ${d.round_list.map((r) => `<dt>${esc(r.name)}</dt><dd>${esc(r.instruments.map((i) => `${i.symbol} (${i.name})`).join(", "))}. ${esc(r.environment_text)}. ${plural(r.sessions, "simulated day")}, ${esc(duration(r.duration_ms))} of real time.</dd>`).join("")}</dl></div>
    <div class="jr-card"><h3>Score (0 to 100)</h3><ul>${s.components.map((c) => `<li><b>${esc(c.title)}, ${c.weight}%.</b> ${esc(c.text)}</li>`).join("")}</ul><p class="jr-small jr-muted">${esc(s.missing)}</p><p style="margin-top:6px"><b>Ties:</b> ${esc(tiesText(s.ties))}</p><p style="margin-top:6px">${esc(d.participation.text)}</p></div></div>
    <h3 class="sec">Limits and trading rules</h3>${d.rule_list.length ? `<div class="ch-rules">${d.rule_list.map((r) => ruleHtml(r, { words: WORDS })).join("")}</div>` : '<p class="jr-muted">No loss limit in this practice format.</p>'}
    <h3 class="sec">How it is run</h3><div class="jr-card"><dl class="cp-dlg-list">${d.policies.map((p) => `<dt>${esc(p.title)}</dt><dd>${esc(p.text)}</dd>`).join("")}</dl></div>`;
}

export function compareHtml(x) {
  const a = x.a, b = x.b;
  return `${x.text.map((t) => `<p>${esc(t)}</p>`).join("")}<div class="ch-scroll" tabindex="0" role="region" aria-label="Comparison table"><table class="jr-table"><thead><tr><th scope="col"></th><th scope="col" class="num">${esc(a.name)}</th><th scope="col" class="num">${esc(b.name)}</th><th scope="col" class="num">Difference in points</th></tr></thead><tbody>
    <tr><th scope="row">Place</th><td class="num">${a.place ?? "none"}</td><td class="num">${b.place ?? "none"}</td><td></td></tr><tr><th scope="row">Score</th><td class="num">${score(a.score, 2)}</td><td class="num">${score(b.score, 2)}</td><td></td></tr>
    <tr><th scope="row">Net return</th><td class="num">${pct(a.return_pct)}</td><td class="num">${pct(b.return_pct)}</td><td></td></tr><tr><th scope="row">Max drawdown</th><td class="num">${pct(a.drawdown_pct, { sign: false })}</td><td class="num">${pct(b.drawdown_pct, { sign: false })}</td><td></td></tr>
    ${x.components.map((c) => `<tr><th scope="row">${esc(c.title)} <span class="jr-muted">(${c.weight}%)</span></th><td class="num">${score(c.a)}</td><td class="num">${score(c.b)}</td><td class="num">${c.effect === null ? "—" : signed(c.effect)}</td></tr>`).join("")}</tbody></table></div>
    <p class="jr-small jr-muted">Only the published numbers are compared. Trades, orders and notes stay private.</p>`;
}
