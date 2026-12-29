// The full Performance Analytics workspace. It opens on top of the page: the chart, live prices,
// your positions and orders keep running underneath and nothing is re-created or reset. Esc or
// "Back to chart" closes it.
//
// Sections: Overview, Trading performance, Risk, Strategy, Market, Behavioral, Learning progress,
// Reports. One filter bar applies to every section. Every number comes from /v1/analytics (the
// server's single calculation layer, shared with reports); this file only lays it out.

import { shareButton } from "../community/share.js";
import {
  PRESETS, SECTIONS, CARDS, esc, fmtMoney, fmtR, fmtPct, fmtDuration, fmtPractice, fmtSim,
  signedHtml, changeText, valueText, toQuery, activeTradeFilters, scopeText, visibleCards,
  orderedSections, sampleBadge, defaultFilters, cap, timeTick,
  isChallengeScope,
} from "./model.js";
import { lineChart, barList, histogram, scatter, heatmap } from "./charts.js";
import { createDrill } from "./drill.js";
import { qBtn, wireExplain } from "./explain.js";
import { injectAnalyticsCss } from "./styles.js";
import { fillChallengeScopes, openDialog, options, readFields } from "../journal/ui.js";
import { EMOTIONS, monthGrid, shiftMonth } from "../journal/model.js";

const ASSET_CLASSES = ["fx", "index", "crypto", "commodity"];
const EXITS = ["manual", "partial_close", "opposite_order", "stop_loss", "take_profit", "trailing_stop", "liquidation", "account_reset", "market_reset", "market_ended",
  "challenge_breach", "challenge_rule", "challenge_end"];
const DURS = ["under 1 min", "1-5 min", "5-15 min", "15-60 min", "1-4 h", "over 4 h"];
const CONDITIONS = ["volatility:lower", "volatility:moderate", "volatility:elevated", "trend:upward", "trend:downward", "trend:range", "trend:mixed", "spread:tighter", "spread:typical", "spread:wider"];
const REPORT_SECTIONS = [["summary", "Summary"], ["equity", "Equity & drawdown"], ["risk", "Risk"], ["strategy", "Strategies & setups"], ["instruments", "Instruments"],
  ["behavior", "Behavior & process"], ["learning", "Learning progress"], ["definitions", "Metric definitions"], ["trades", "Trade list"],
  ["emotions", "Emotions (private)"], ["reflections", "Written reflections (private)"]];
const FILTER_LABEL = { symbol: "Instrument", asset_class: "Asset class", direction: "Direction", setup_id: "Setup", strategy: "Strategy", session_id: "Session",
  duration: "Holding time", outcome: "Outcome", exit_reason: "Exit", review: "Review", mistake: "Mistake tag", positive: "Positive tag", condition: "Market condition", emotion: "Emotion" };

const stat = (value, label, def, sub = "") =>
  `<div class="jr-stat an-stat"><b>${value}</b><span>${esc(label)}</span>${sub ? `<small>${sub}</small>` : ""}${def ? qBtn(def, label) : ""}</div>`;
const money = (v) => (v == null ? "—" : esc(fmtMoney(v)));
const pctv = (v) => (v == null ? "—" : `${esc(v)}%`);
const rtext = (v) => (v == null ? "—" : esc(fmtR(v)));
const plain = (v) => (v == null ? "—" : esc(String(v)));
const card = (title, html, { def, cls = "", badge = "" } = {}) =>
  `<section class="jr-card ${cls}"><h3>${esc(title)}${def ? " " + qBtn(def, title) : ""}<span class="grow"></span>${badge}</h3>${html}</section>`;

export function createAnalyticsWorkspace(ctx) {
  injectAnalyticsCss();
  const { api } = ctx;
  let prefs = { layout: "beginner", hidden_cards: [], section_order: [], saved_filters: [], emotions_enabled: true, report_sections: [] };
  let filters = defaultFilters();
  let section = "overview", charts = [], before = null, tags = [], setups = [], month = null, compareMode = "trades20", compareCustom = {};
  let simForm = { risk_pcts: "0.5, 1", trades: 100, paths: 500, block: 5 };

  const root = document.createElement("div");
  root.className = "an-ws";
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Performance analytics");
  root.innerHTML = `
    <div class="jr-ws-top"><h1>Performance analytics</h1><span class="jr-pill sim">Simulated practice</span>${shareButton("performance")}
      <label class="jr-small jr-muted">Accounts <select class="scope" aria-label="Which account history">
        <option value="current">This practice period</option><option value="all">All periods of this account</option><option value="everything">All practice accounts</option><optgroup class="chs" label="Challenges" hidden></optgroup><optgroup class="cps" label="Competitions" hidden></optgroup></select></label>
      <span class="grow"></span>
      <div class="an-period" role="group" aria-label="Dashboard layout"><button type="button" data-layout="beginner">Beginner</button><button type="button" data-layout="advanced">Advanced</button></div>
      <button type="button" class="jr-ibtn custom">Customize</button>
      <button type="button" class="jr-btn close">Back to chart</button></div>
    <form class="an-filterbar" role="search" aria-label="Analytics filters"></form>
    <div class="an-chips" aria-label="Active trade filters"></div>
    <div class="jr-ws-main"><nav class="jr-ws-nav" aria-label="Analytics sections"></nav>
      <main class="jr-ws-content" tabindex="-1" aria-live="polite"></main></div>`;
  document.body.appendChild(root);
  const main = root.querySelector("main"), bar = root.querySelector(".an-filterbar"), chips = root.querySelector(".an-chips"), nav = root.querySelector("nav");
  wireExplain(root, api);
  const drill = createDrill({ api, query: () => q(), openTrade: (id) => ctx.openTrade(id) });

  const q = () => toQuery(filters, ctx.accountId());
  const load = (name, extra = {}) => api.view(name, { ...q(), ...extra });
  const go = (params, title) => drill.open(params, title);
  const dimOf = { instruments: "symbol", asset_classes: "asset_class", direction: "direction", setups: "setup", strategies: "strategy", instances: "instance", periods: "period",
    volatility: "volatility", trend: "trend", spread: "spread", duration: "duration", practice_hour: "practice_hour", practice_weekday: "practice_weekday", sim_hour: "sim_hour", sim_weekday: "sim_weekday", session: "session" };

  root.querySelector(".close").onclick = () => close();
  root.querySelector(".scope").onchange = (e) => {
    filters.scope = e.target.value;
    filters.period = e.target.value === "all" || isChallengeScope(e.target.value) ? "all" : "current";
    show(section);
  };
  root.querySelectorAll("[data-layout]").forEach((b) => { b.onclick = () => savePrefs({ layout: b.dataset.layout }).then(() => show(section)); });
  root.querySelector(".custom").onclick = () => customize();
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.querySelector(".jr-dlg-back") && !drill.isOpen && !document.querySelector(".jr-ws:not([hidden])")) { e.preventDefault(); close(); }
  });

  async function savePrefs(change) {
    try { prefs = await api.setPrefs(change); } catch (e) { ctx.say(e.message); }
    paintTop();
  }
  function paintTop() {
    root.querySelectorAll("[data-layout]").forEach((b) => b.setAttribute("aria-pressed", String(prefs.layout === b.dataset.layout)));
    nav.innerHTML = orderedSections(prefs.section_order).map(([id, l]) => `<button type="button" data-sec="${id}"${id === section ? ' aria-current="page"' : ""}>${esc(l)}</button>`).join("");
    nav.querySelectorAll("[data-sec]").forEach((b) => { b.onclick = () => show(b.dataset.sec); });
  }

  // ---- filter bar -------------------------------------------------------------------------------
  function paintFilters() {
    const f = filters;
    const sel = (name, values, label = cap, blank = "Any") => `<select name="${name}">${options(values, Array.isArray(f[name]) ? f[name][0] ?? "" : f[name] ?? "", { blank, label })}</select>`;
    const tagLabel = (id) => tags.find((t) => t.id === id)?.label ?? id;
    bar.innerHTML = `
      <label>Period<select name="preset">${options(PRESETS.map(([k]) => k), f.preset, { blank: null, label: (k) => PRESETS.find(([x]) => x === k)[1] })}</select></label>
      <label${f.preset === "custom" ? "" : " hidden"}>From<input type="date" name="from" value="${esc(f.from ?? "")}"></label>
      <label${f.preset === "custom" ? "" : " hidden"}>To<input type="date" name="to" value="${esc(f.to ?? "")}"></label>
      <label>Dates by<select name="basis">${options(["practice", "sim"], f.basis, { blank: null, label: (k) => (k === "practice" ? "Practice dates (yours)" : "Simulated market time") })}</select></label>
      <label>Instrument<input name="symbol" value="${esc((f.symbol ?? []).join(","))}" size="8" placeholder="any" list="an-syms"></label>
      <label>Direction${sel("direction", ["long", "short"])}</label>
      <label>Outcome${sel("outcome", ["win", "loss", "breakeven"])}</label>
      <details><summary>More filters${activeTradeFilters(f).length ? ` (${activeTradeFilters(f).length})` : ""}</summary><div>
        <label>Asset class${sel("asset_class", ASSET_CLASSES, (x) => ({ fx: "FX", index: "Index", crypto: "Crypto", commodity: "Metals & commodities" })[x])}</label>
        <label>Setup<select name="setup_id">${options(["none", ...setups.map((s) => s.id)], (f.setup_id ?? [])[0] ?? "", { blank: "Any", label: (id) => (id === "none" ? "No setup" : setups.find((s) => s.id === id)?.name ?? id) })}</select></label>
        <label>Strategy<input name="strategy" value="${esc(f.strategy ?? "")}" placeholder="as written in plans"></label>
        <label>Holding time${sel("duration", DURS, (x) => x)}</label>
        <label>Exit${sel("exit_reason", EXITS, (x) => cap(x.replace(/_/g, " ")))}</label>
        <label>Review${sel("review", ["reviewed", "not_reviewed"], (x) => (x === "reviewed" ? "Reviewed" : "Not reviewed"))}</label>
        <label>Mistake tag<select name="mistake">${options(tags.filter((t) => t.kind === "mistake").map((t) => t.id), (f.mistake ?? [])[0] ?? "", { blank: "Any", label: tagLabel })}</select></label>
        <label>Positive tag<select name="positive">${options(tags.filter((t) => t.kind === "positive").map((t) => t.id), (f.positive ?? [])[0] ?? "", { blank: "Any", label: tagLabel })}</select></label>
        <label>Market condition (at entry)${sel("condition", CONDITIONS, (x) => cap(x.replace(":", ": ")))}</label>
        ${prefs.emotions_enabled ? `<label>Emotion (recorded)${sel("emotion", EMOTIONS)}</label>` : ""}
        <label>Practice session<input name="session_id" value="${esc(f.session_id ?? "")}" placeholder="session id"></label>
      </div></details>
      <button type="submit" class="jr-ibtn">Apply</button><button type="button" class="jr-ibtn reset">Reset filters</button>
      ${prefs.saved_filters?.length ? `<label>Saved<select class="saved"><option value="">—</option>${prefs.saved_filters.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join("")}</select></label>` : ""}
      <button type="button" class="jr-ibtn savef">Save filters</button>
      <datalist id="an-syms">${Object.keys(ctx.instruments?.() ?? {}).map((s) => `<option value="${esc(s)}">`).join("")}</datalist>`;
    bar.querySelector("[name=preset]").onchange = (e) => {
      filters.preset = e.target.value;
      bar.querySelectorAll("[name=from], [name=to]").forEach((x) => { x.closest("label").hidden = filters.preset !== "custom"; });
      if (filters.preset !== "custom") apply();
    };
    bar.querySelector("[name=basis]").onchange = () => apply();
    bar.onsubmit = (e) => { e.preventDefault(); apply(); };
    bar.querySelector(".reset").onclick = () => { filters = { ...defaultFilters(prefs), scope: filters.scope, period: filters.period }; paintFilters(); show(section); };
    bar.querySelector(".saved")?.addEventListener("change", (e) => {
      const s = prefs.saved_filters[+e.target.value];
      if (s) { filters = { ...defaultFilters(prefs), ...s.filters, scope: filters.scope, period: filters.period }; paintFilters(); show(section); }
    });
    bar.querySelector(".savef").onclick = () => openDialog("Save these filters", '<label class="f">Name<input name="name" maxlength="60" required></label>', {
      onOk: async (r) => {
        const name = readFields(r).name.trim();
        if (!name) throw new Error("Give the filters a name.");
        const keep = Object.fromEntries(Object.entries(filters).filter(([k]) => !["scope", "period"].includes(k)));
        await savePrefs({ saved_filters: [...(prefs.saved_filters ?? []).filter((s) => s.name !== name), { name, filters: keep }].slice(-20) });
        paintFilters();
      },
    });
    paintChips();
  }
  function apply() {
    const v = readFields(bar);
    const list = (s) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    Object.assign(filters, {
      preset: v.preset, from: v.from || null, to: v.to || null, basis: v.basis,
      symbol: list(v.symbol).map((x) => x.toUpperCase()), direction: v.direction || null, outcome: v.outcome || null,
      asset_class: list(v.asset_class), setup_id: list(v.setup_id), strategy: v.strategy || null, duration: v.duration || null,
      exit_reason: list(v.exit_reason), review: v.review || null, mistake: list(v.mistake), positive: list(v.positive),
      condition: v.condition || null, emotion: v.emotion || null, session_id: v.session_id || null,
    });
    if (filters.preset === "custom" && !filters.from && !filters.to) { ctx.say("Pick a start or end date for a custom range."); return; }
    paintChips();
    show(section);
  }
  function paintChips() {
    chips.innerHTML = activeTradeFilters(filters).map((k) => {
      const v = Array.isArray(filters[k]) ? filters[k].join(", ") : filters[k];
      const shown = k === "mistake" || k === "positive" ? filters[k].map((id) => tags.find((t) => t.id === id)?.label ?? id).join(", ") : v;
      return `<button type="button" data-k="${k}" aria-label="Remove filter ${esc(FILTER_LABEL[k])}: ${esc(shown)}">${esc(FILTER_LABEL[k])}: ${esc(shown)} ✕</button>`;
    }).join("");
    chips.querySelectorAll("[data-k]").forEach((b) => { b.onclick = () => { filters[b.dataset.k] = Array.isArray(filters[b.dataset.k]) ? [] : null; paintFilters(); show(section); }; });
  }

  // ---- open / close / sections ------------------------------------------------------------------
  async function open(sec = "overview", opts = {}) {
    if (root.hidden) before = document.activeElement;
    root.hidden = false;
    try {
      prefs = await api.prefs();
      const [t, s] = await Promise.all([ctx.tags().catch(() => []), ctx.setups().catch(() => [])]);
      tags = t; setups = s;
    } catch (e) { ctx.say(e.message); }
    if (!filters._init) filters = { ...defaultFilters(prefs), scope: "current", _init: true };
    if (opts.preset) filters.preset = opts.preset;
    if (opts.scope) { filters.scope = opts.scope; filters.period = "all"; }
    fillChallengeScopes(root.querySelector(".scope"), await ctx.challengeScopes?.().catch(() => []) ?? [], opts.scope, opts.label);
    root.querySelector(".scope").value = filters.scope ?? "current";
    paintTop(); paintFilters();
    show(sec);
  }
  function close() {
    destroyCharts();
    drill.close();
    root.hidden = true;
    ctx.onClose?.();
    before?.focus?.();
  }
  function destroyCharts() { for (const c of charts) c?.destroy?.(); charts = []; }

  let seq = 0;
  async function show(sec) {
    destroyCharts();
    section = sec;
    paintTop();
    const mine = ++seq;
    main.innerHTML = '<div class="jr-empty">Loading…</div>';
    try {
      const html = await ({ overview, performance, risk, strategy, market, behavior, learning, reports }[sec])();
      if (mine !== seq) return;   // a newer request replaced this one
      if (typeof html === "string") main.innerHTML = html;
      after.splice(0).forEach((fn) => fn());
      // scrollable tables must be reachable by keyboard
      main.querySelectorAll(".an-table-wrap").forEach((el) => {
        if (el.querySelector("button, [tabindex], a, input, select")) return;
        el.tabIndex = 0; el.setAttribute("role", "region"); el.setAttribute("aria-label", el.querySelector("caption")?.textContent || "Table (scrollable)");
      });
    } catch (e) {
      if (mine !== seq) return;
      main.innerHTML = `<div class="jr-warn">${esc(e.message)}</div>`;
    }
    main.scrollTop = 0;
  }
  const after = [];   // DOM wiring to run once a section's HTML is in place
  const then = (fn) => after.push(fn);
  const $ = (s) => main.querySelector(s);

  function header(title, meta, def) {
    const subset = meta.subset ? `<span class="subset"><span aria-hidden="true">⚠</span> ${esc(meta.subset_note ?? "Filtered subset of trades: account balance, equity and drawdown still cover the whole scope.")}</span>` : "";
    return `<div><h2>${esc(title)}${def ? qBtn(def, title) : ""}</h2>
      <div class="an-meta"><span>${esc(scopeText(meta))}</span><span>${meta.trades} of ${meta.trades_in_scope} trades</span>${subset}</div></div>`;
  }
  const learnBox = (key, defs) => {
    if (!ctx.learning() || !defs?.learn?.[key]) return "";
    const d = defs.learn[key];
    return `<div class="jr-learn"><b>${esc(d.title)}.</b> ${esc(d.text)}${d.examples ? `<ul style="margin:4px 0 0">${d.examples.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}${d.note ? `<span class="jr-muted"> ${esc(d.note)}</span>` : ""}</div>`;
  };
  const defs = () => api.definitions().catch(() => null);

  // ---- metric cards (beginner/advanced read the same numbers) -------------------------------------
  function cardsHtml(s, dd) {
    const v = {
      net: [signedHtml(s.net), `${s.trades} trades`],
      win_rate: [fmtPct(s.win_rate), s.win_rate_ci ? `95% range ${s.win_rate_ci.low}–${s.win_rate_ci.high}%` : `${s.wins}W · ${s.losses}L · ${s.breakeven} BE`],
      avg_win: [money(s.avg_win), `${s.wins} winning trades`],
      avg_loss: [money(s.avg_loss), `${s.losses} losing trades`],
      planned_risk: [money(s.avg_planned_risk), `${s.r_trades} of ${s.trades} with a stop`],
      drawdown: [dd ? `${esc(dd.max_pct)}%` : "—", dd ? `${esc(fmtMoney(dd.max))} · current ${esc(dd.current_pct)}%` : "needs history"],
      review_rate: [fmtPct(s.review_rate), `${s.reviewed} of ${s.trades}`],
      profit_factor: [plain(s.profit_factor), s.profit_factor_note ? esc(s.profit_factor_note) : `gross ${esc(fmtMoney(s.gross_profit))} / ${esc(fmtMoney(s.gross_loss))}`],
      expectancy: [signedHtml(s.expectancy), s.expectancy_ci ? `95% range ${esc(fmtMoney(s.expectancy_ci.low))} to ${esc(fmtMoney(s.expectancy_ci.high))}` : "per trade"],
      payoff: [plain(s.payoff), "avg win ÷ avg loss"],
      avg_r: [rtext(s.avg_r), `median ${rtext(s.median_r)} · ${s.r_coverage ?? 0}% coverage`],
      median: [signedHtml(s.median), `largest ${esc(fmtMoney(s.largest_win))} / ${esc(fmtMoney(s.largest_loss))}`],
      streaks: [`${s.longest_win_streak}W / ${s.longest_loss_streak}L`, s.current_streak?.length ? `now ${s.current_streak.length} ${s.current_streak.kind}${s.current_streak.length > 1 ? (s.current_streak.kind === "loss" ? "es" : "s") : ""}` : ""],
      holding: [esc(fmtDuration(s.avg_holding_ms)), s.avg_practice_holding_ms != null ? `simulated · ${esc(fmtDuration(s.avg_practice_holding_ms))} practice` : "simulated time"],
      costs: [money(s.costs), `${esc(fmtMoney(s.avg_cost))} per trade`],
    };
    return `<div class="an-cards">${visibleCards(prefs.layout, prefs.hidden_cards).map((k) => stat(v[k][0], CARDS[k].label, CARDS[k].def, v[k][1])).join("")}</div>`;
  }

  // ---- Overview ---------------------------------------------------------------------------------
  async function overview() {
    const [o, eq, ins, d] = await Promise.all([load("overview"), load("equity"), load("insights"), defs()]);
    const s = o.stats, h = o.history, l = o.live;
    const dd = h?.equity_drawdown ?? h?.balance_drawdown;
    then(() => equityChart($(".eqc"), eq));
    then(() => wireInsights());
    return `${header("Overview", o.meta)}
      ${!s.trades ? `<div class="jr-card"><h3>No completed trades in this view</h3><p style="line-height:1.5">Statistics appear as you close trades. One completed trade = one closed position (partial closes and adds belong to the same trade), the same trades your journal lists.</p>
        <p class="jr-muted">Try “All time” or a wider account scope if you expected trades here.</p></div>` : ""}
      ${ins.focus ? `<div class="an-focus"><b>Focus:</b> ${esc(ins.focus.text)}</div>` : ""}
      ${cardsHtml(s, dd)}
      <div class="an-grid wide">
        ${card(eq.equity?.available ? "Equity over time" : "Balance over time", eq.available ? `<div class="eqc"></div>${eq.equity?.available ? "" : `<p class="jr-small jr-muted">${esc(eq.equity?.reason ?? "")}</p>`}` : `<p class="jr-muted">${esc(eq.reason ?? "Not available for this scope.")}</p>`, { def: eq.equity?.available ? "equity" : "balance" })}
        ${card("Account", l ? `<dl class="jr-kv">
          <dt>Balance</dt><dd>${money(l.balance)}</dd><dt>Equity</dt><dd>${money(l.equity)}</dd><dt>Unrealized P&amp;L</dt><dd>${signedHtml(l.unrealized)}</dd>
          <dt>Return (time-weighted) ${qBtn("account_return", "account return")}</dt><dd>${o.account_return?.value == null ? "—" : `${esc(o.account_return.value)}%`}</dd>
          <dt>Peak equity seen</dt><dd>${money(h?.peak_equity)}</dd><dt>Lowest equity seen</dt><dd>${money(h?.lowest_equity)}</dd>
          <dt>Equity drawdown, max</dt><dd>${h?.equity_drawdown ? `${money(h.equity_drawdown.max)} (${esc(h.equity_drawdown.max_pct)}%)` : "—"}</dd>
          <dt>Balance drawdown, max</dt><dd>${h?.balance_drawdown ? `${money(h.balance_drawdown.max)} (${esc(h.balance_drawdown.max_pct)}%)` : "—"}</dd>
          <dt>Recovery factor ${qBtn("recovery_factor", "recovery factor")}</dt><dd>${plain(o.recovery_factor)}</dd></dl>
          <p class="jr-small jr-muted">${esc(o.cash_flows?.note ?? "")}</p>` : `<p class="jr-muted">Account numbers are per account. Choose one account to see them.</p>`)}
      </div>
      <div class="an-grid">
        ${card("Observations", ins.items.length ? ins.items.map((x) => `<div class="an-insight ${esc(x.category)}"><p style="margin:0">${esc(x.text)}</p>
          <p class="lim">${esc([x.sample != null ? `${x.sample} trades` : "", x.coverage != null ? `coverage ${x.coverage}%` : "", ...(x.limitations ?? [])].filter(Boolean).join(" · "))}</p>
          ${x.refs?.length ? `<button type="button" class="jr-ibtn ins" data-ids="${esc(x.refs.join(","))}" data-t="${esc(x.id)}">Show ${x.refs.length} trade${x.refs.length > 1 ? "s" : ""}</button>` : ""}</div>`).join("") : '<p class="jr-muted">Nothing stands out yet.</p>',
          { badge: `<span class="jr-small jr-muted" style="text-transform:none" title="${esc(ins.engine ?? "")}">rule-based, no AI</span>` })}
        ${card("Practice periods", `<div class="an-table-wrap short"><table class="jr-table"><thead><tr><th>Period</th><th class="num">Start</th><th class="num">End</th><th class="num">Trades</th></tr></thead><tbody>
          ${(o.periods ?? []).map((p) => `<tr class="static"><td>#${p.number}${p.current ? " (current)" : ""}<br><span class="jr-small jr-muted">${esc(fmtPractice(p.started_at))}</span></td><td class="num">${money(p.initial_balance)}</td><td class="num">${p.final_balance ? money(p.final_balance) : "open"}</td><td class="num">${p.trades}</td></tr>`).join("")}</tbody></table></div>
          <p class="jr-small jr-muted">A reset starts a new period. Earlier periods and their trades are kept and never mixed into the current balance.</p>`)}
      </div>
      ${learnBox("win_rate_not_enough", d)}`;
  }
  function wireInsights() {
    main.querySelectorAll(".ins").forEach((b) => { b.onclick = () => go({ ids: b.dataset.ids }, "Trades behind this observation"); });
  }

  function equityChart(el, eq) {
    if (!el || !eq.available) return;
    const xf = (t) => (eq.basis === "sim" ? fmtSim(t) : fmtPractice(t));
    const series = [];
    if (eq.equity?.available) series.push({ name: "Equity (incl. open P&L)", color: "var(--accent)", points: eq.equity.points });
    series.push({ name: "Balance (realized)", color: "var(--info-text)", points: eq.balance.points, dash: true });
    charts.push(lineChart(el, {
      series, markers: eq.markers, height: 240, title: "Equity and balance over time",
      yFmt: (v) => fmtMoney(v), xFmt: xf,
      xTick: (t, w) => timeTick(t, w, eq.basis === "sim"),
      onPick: (_t, lo, hi) => go({ t_from: Math.floor(lo), t_to: Math.ceil(hi) }, "Trades closed around this time"),
    }));
  }

  // ---- Trading performance ----------------------------------------------------------------------
  async function performance() {
    const [p, cal, d] = await Promise.all([load("performance"), load("calendar", month ? { month } : {}), defs()]);
    const s = p.stats;
    month = cal.month;
    const rows = [
      ["Net realized P&L", signedHtml(s.net), "net_pnl"], ["Gross profit", money(s.gross_profit), "gross_profit"], ["Gross loss", money(s.gross_loss), "gross_loss"],
      ["Commission + financing", money(s.costs), "cost_total"], ["Wins / losses / breakeven", `${s.wins} / ${s.losses} / ${s.breakeven}`, "breakeven_rate"],
      ["Win rate", `${fmtPct(s.win_rate)}${s.win_rate_ci ? ` <span class="jr-small jr-muted">(95%: ${s.win_rate_ci.low}–${s.win_rate_ci.high}%)</span>` : ""}`, "win_rate"],
      ["Loss rate", fmtPct(s.loss_rate), "loss_rate"], ["Average win", money(s.avg_win), "avg_win"], ["Average loss", money(s.avg_loss), "avg_loss"],
      ["Payoff ratio", plain(s.payoff), "payoff"], ["Profit factor", `${plain(s.profit_factor)}${s.profit_factor_note ? ` <span class="jr-small jr-muted">${esc(s.profit_factor_note)}</span>` : ""}`, "profit_factor"],
      ["Expectancy per trade", `${signedHtml(s.expectancy)} <span class="jr-small jr-muted">check: ${esc(fmtMoney(s.expectancy_check))}</span>`, "expectancy"],
      ["Median trade", signedHtml(s.median), "median_trade"], ["Largest win / loss", `${money(s.largest_win)} / ${money(s.largest_loss)}`, "largest_win"],
      ["Longest win / loss streak", `${s.longest_win_streak} / ${s.longest_loss_streak}`, "streaks"],
      ["Average holding", `${esc(fmtDuration(s.avg_holding_ms))} simulated · ${esc(fmtDuration(s.avg_practice_holding_ms))} practice`, "holding"],
    ];
    then(() => {
      const cum = p.cumulative ?? [];
      const xf = (t) => (p.meta.basis === "sim" ? fmtSim(t) : fmtPractice(t));
      if (cum.length) {
        charts.push(lineChart($(".cum"), {
          title: "Cumulative realized P&L", zero: true, height: 220, yFmt: (v) => fmtMoney(v), xFmt: xf,
          xTick: (t, w) => timeTick(t, w, p.meta.basis === "sim"),
          series: [
            { name: "Net (after costs)", color: "var(--accent)", points: cum.map((c) => ({ t: c.t, v: c.net, label: `${c.symbol} ${fmtMoney(c.trade_net)}` })) },
            { name: "Gross (before commission/financing)", color: "var(--info-text)", dash: true, points: cum.map((c) => ({ t: c.t, v: c.gross })) },
            { name: "Cumulative costs", color: "var(--violet)", dash: true, points: cum.map((c) => ({ t: c.t, v: -c.costs })) },
          ],
          onPick: (_t, lo, hi) => go({ t_from: Math.floor(lo), t_to: Math.ceil(hi) }, "Trades closed around this time"),
        }));
      }
      periodic("day");
      histogram($(".dist"), p.distribution.histogram, { fmt: (v) => fmtMoney(v), signed: true, title: "Distribution of trade results" });
      calendarGrid(cal);
      main.querySelectorAll("[data-per]").forEach((b) => { b.onclick = () => periodic(b.dataset.per); });
      main.querySelectorAll(".top [data-id]").forEach((b) => { b.onclick = () => ctx.openTrade(b.dataset.id); });
    });
    function periodic(unit) {
      main.querySelectorAll("[data-per]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.per === unit)));
      barList($(".per"), (p.periodic[unit] ?? []).slice(-40).map((r) => ({ key: r.key, label: r.key, value: +r.net, text: `${signedHtml(r.net)} <span class="jr-muted jr-small">${r.trades}</span>`, plain: `${fmtMoney(r.net)}, ${r.trades} trades` })),
        { title: `Net P&L per ${unit}`, onClick: unit === "day" ? (r) => go({ day: r.key }, `Trades on ${r.key}`) : null });
    }
    const c = p.costs, k = p.concentration, ra = p.risk_adjusted;
    const top = (list) => list.map((t) => `<li><button type="button" class="jr-row" data-id="${esc(t.entry_id)}"><span class="sym">${esc(t.symbol)} <span class="jr-small jr-muted">${t.direction === "long" ? "Long" : "Short"} · ${esc(t.practice_day)}</span></span>${signedHtml(t.net)}</button></li>`).join("");
    return `${header("Trading performance", p.meta)}
      <div class="an-grid wide">
        ${card("All trade statistics", `<table class="jr-table"><tbody>${rows.map(([l, v, def]) => `<tr class="static"><th scope="row" style="position:static">${esc(l)} ${qBtn(def, l)}</th><td class="num">${v}</td></tr>`).join("")}</tbody></table>`, { badge: sampleBadge(s.sample) })}
        ${card("Cumulative realized P&L", s.trades ? '<div class="cum"></div><p class="jr-small jr-muted">Realized results only, in closing order: not an equity curve (open positions are left out).</p>' : '<p class="jr-muted">No trades yet.</p>', { def: "net_pnl" })}
      </div>
      <div class="an-grid">
        ${card("Net P&L by period", `<div class="an-period" role="group" aria-label="Group by">${["day", "week", "month"].map((u) => `<button type="button" data-per="${u}">${cap(u)}</button>`).join("")}</div><div class="per" style="margin-top:6px"></div><p class="jr-small jr-muted">Click a day to see its trades.</p>`)}
        ${card("Distribution of trade results", `<div class="dist"></div><dl class="jr-kv" style="margin-top:8px"><dt>Mean</dt><dd>${money(p.distribution.mean)}</dd><dt>Median</dt><dd>${money(p.distribution.median)}</dd>
          ${Object.entries(p.distribution.percentiles ?? {}).map(([q2, v]) => `<dt>${q2}th percentile</dt><dd>${money(v)}</dd>`).join("")}</dl>${p.distribution.shape?.text ? `<p class="jr-small">${esc(p.distribution.shape.text)}</p>` : ""}`, { def: "median_trade" })}
        ${card("Largest results", `<h4 class="jr-small jr-muted" style="margin:0 0 4px">Gains</h4><ul class="jr-list top">${top(p.distribution.top_gains) || '<li class="jr-muted">None</li>'}</ul>
          <h4 class="jr-small jr-muted" style="margin:8px 0 4px">Losses</h4><ul class="jr-list top">${top(p.distribution.top_losses) || '<li class="jr-muted">None</li>'}</ul>`)}
        ${card("Concentration: how much depends on a few trades?", `<dl class="jr-kv">
          <dt>Net P&amp;L</dt><dd>${signedHtml(k.net)}</dd><dt>Without the largest win</dt><dd>${signedHtml(k.net_without_largest_win)}</dd>
          <dt>Without the 5 largest wins</dt><dd>${signedHtml(k.net_without_top5_wins)}</dd><dt>Without the largest loss</dt><dd>${signedHtml(k.net_without_largest_loss)}</dd>
          <dt>Without the largest win and loss</dt><dd>${signedHtml(k.net_without_both_extremes)}</dd>
          <dt>5 largest wins, share of gross profit</dt><dd>${pctv(k.top5_wins_share_of_gross_profit)}</dd></dl>
          <p class="jr-small jr-muted">A sensitivity check: these are not alternative results, just how much the total leans on its extremes.</p>`, { def: "concentration" })}
        ${card("Costs", `<dl class="jr-kv"><dt>Commission</dt><dd>${money(c.explicit.commission)}</dd><dt>Financing</dt><dd>${money(c.explicit.financing)}</dd><dt>Total booked</dt><dd>${money(c.explicit.total)}</dd>
          <dt>Per trade</dt><dd>${money(c.explicit.avg_per_trade)}</dd><dt>Costs vs gross profit</dt><dd>${pctv(c.cost_to_gross_profit_pct)}</dd><dt>Costs vs traded value</dt><dd>${c.cost_to_notional_bps == null ? "—" : `${esc(c.cost_to_notional_bps)} bps`}</dd></dl>
          <p class="jr-small"><b>Estimates (already inside your fill prices, not subtracted again):</b> spread ≈ ${money(c.implicit_estimates.spread)} over ${c.implicit_estimates.spread_trades} trades · slippage vs. quote ≈ ${money(c.implicit_estimates.slippage)}.</p>
          <p class="jr-small jr-muted">${esc(c.hypothetical_without_explicit_costs.label)}: ${esc(fmtMoney(c.hypothetical_without_explicit_costs.net))}</p>
          ${ctx.learning() ? `<p class="jr-learn">${esc(c.learn)}</p>` : ""}`, { def: "cost_total" })}
        ${card("Risk-adjusted measures", `${ra.reason && ra.sharpe == null ? `<p class="jr-muted">${esc(ra.reason)}</p><dl class="jr-kv"><dt>Return</dt><dd>${ra.return_pct == null ? "—" : `${esc(ra.return_pct)}%`}</dd><dt>Return ÷ max drawdown</dt><dd>${plain(ra.return_to_drawdown)}</dd></dl>` :
          `<dl class="jr-kv"><dt>Observations</dt><dd>${ra.observations} (${esc(ra.frequency)})</dd><dt>Mean return</dt><dd>${pctv(ra.mean_return_pct)}</dd><dt>Volatility</dt><dd>${pctv(ra.volatility_pct)}</dd>
          <dt>Sharpe-style ratio ${qBtn("sharpe", "Sharpe")}</dt><dd>${plain(ra.sharpe)}</dd><dt>Sortino-style ratio ${qBtn("sortino", "Sortino")}</dt><dd>${plain(ra.sortino)}</dd><dt>Return ÷ max drawdown ${qBtn("return_to_drawdown", "return to drawdown")}</dt><dd>${plain(ra.return_to_drawdown)}</dd></dl>`}
          <p class="jr-small jr-muted">Per ${esc(ra.frequency ?? "period")}, not annualised. Source: ${esc(ra.source ?? "")}.</p>`)}
      </div>
      ${card("Calendar", '<div class="cal"></div>')}
      ${learnBox("profit_vs_risk", d)}`;
  }
  function calendarGrid(cal) {
    const el = $(".cal");
    if (!el) return;
    const byDay = Object.fromEntries(cal.days.map((d) => [d.day, d]));
    const weeks = monthGrid(cal.month, []);
    el.innerHTML = `<div class="an-row" style="margin-bottom:6px"><button type="button" class="jr-ibtn pm" aria-label="Previous month">‹</button><b>${esc(new Date(cal.month + "-01T00:00:00Z").toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" }))}</b><button type="button" class="jr-ibtn nm" aria-label="Next month">›</button>
      <span class="grow"></span><span class="jr-small">Month: ${cal.month_total.trades} trades · ${signedHtml(cal.month_total.net)}</span></div>
      <div class="jr-cal">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((x) => `<div class="dow">${x}</div>`).join("")}
      ${weeks.flat().map((c) => {
        if (!c) return '<div class="blank"></div>';
        const d = byDay[c.day];
        const n = d ? +d.net : 0;
        return d ? `<button type="button" data-day="${c.day}" class="${n > 0 ? "profit" : n < 0 ? "loss" : ""}" aria-label="${c.day}: ${d.trades} trades, net ${esc(fmtMoney(d.net))}, ${d.reviewed} reviewed">
          <span class="d">${+c.day.slice(8)}</span><span class="s">${signedHtml(d.net)}</span><span class="s">${d.trades} trade${d.trades > 1 ? "s" : ""}${d.reviewed ? ` · ${d.reviewed}✓` : ""}</span>${d.adherence_of ? `<span class="s">rules ${d.adherence}/${d.adherence_of}</span>` : ""}</button>`
          : `<div class="blank" style="border:1px solid var(--bg3);border-radius:8px;padding:5px 6px;color:var(--tx4);font-size:calc(12px*var(--fs,1))">${+c.day.slice(8)}</div>`;
      }).join("")}</div>
      <div class="an-row jr-small" style="margin-top:6px">${cal.weeks.map((w) => `<span class="jr-pill">${esc(w.week)}: ${w.trades} · ${esc(fmtMoney(w.net))}</span>`).join("")}</div>
      <p class="jr-small jr-muted">${esc(cal.note ?? "")}</p>`;
    el.querySelector(".pm").onclick = async () => { month = shiftMonth(cal.month, -1); calendarGrid(await load("calendar", { month })); };
    el.querySelector(".nm").onclick = async () => { month = shiftMonth(cal.month, 1); calendarGrid(await load("calendar", { month })); };
    el.querySelectorAll("[data-day]").forEach((b) => { b.onclick = () => go({ day: b.dataset.day }, `Trades on ${b.dataset.day}`); });
  }

  // ---- Risk -------------------------------------------------------------------------------------
  async function risk() {
    const [r, eq] = await Promise.all([load("risk"), load("equity")]);
    const P = r.planned, st = r.stops, R = r.r, ex = r.excursions, l = r.live, sz = r.sizing, ra = r.risk_adjusted;
    const ddKind = eq.equity?.available ? "equity" : "balance";
    const DD = eq.available ? eq.drawdown?.[ddKind] : null;
    then(() => {
      if (DD?.series?.length) {
        charts.push(lineChart($(".uw"), {
          title: `Underwater chart (${ddKind} drawdown, %)`, height: 180, zero: true,
          yFmt: (v) => `${(+v).toFixed(2)}%`, xFmt: (t) => (eq.basis === "sim" ? fmtSim(t) : fmtPractice(t)),
          xTick: (t, w) => timeTick(t, w, eq.basis === "sim"),
          series: [{ name: "Drawdown from peak", color: "var(--bad)", area: true, points: DD.series.map((x) => ({ t: x.t, v: -x.pct })) }],
          markers: eq.markers.filter((m) => m.kind !== "peak"),
        }));
      }
      histogram($(".rb"), R.buckets.map((b) => ({ ...b, label: b.label })), { title: "R-multiple distribution", onClick: (_b, i) => go({ r_bucket: i }, `Trades with R ${R.buckets[i].label}`) });
      if (R.cumulative_series.length) {
        charts.push(lineChart($(".rcum"), {
          title: "Cumulative R by trade number", height: 170, zero: true, yFmt: (v) => `${(+v).toFixed(2)}R`, xFmt: (i) => `Trade ${i}`, xTick: (i) => String(Math.round(i)),
          series: [{ name: "Cumulative R", color: "var(--accent)", points: R.cumulative_series.map((x) => ({ t: x.i, v: x.r })) }],
        }));
      }
      scatter($(".size"), sz.points.map((x) => ({ x: x.risk_pct, y: x.net, id: x.entry_id, label: x.symbol })), { xLabel: "Planned risk, % of equity", yLabel: "Net P&L", xFmt: (v) => `${(+v).toFixed(1)}%`, yFmt: (v) => fmtMoney(v), onPick: (p2) => ctx.openTrade(p2.id), title: "Position risk vs result" });
      scatter($(".mfe"), ex.points.map((x) => ({ x: x.mae_r ?? x.mae, y: x.mfe_r ?? x.mfe, id: x.entry_id, label: `${x.symbol} ${fmtMoney(x.net)}`, color: +x.net > 0 ? "var(--good)" : +x.net < 0 ? "var(--bad)" : "var(--tx1)" })),
        { xLabel: ex.avg_mae_r != null ? "Worst point (MAE, R)" : "Worst point (MAE, $)", yLabel: ex.avg_mfe_r != null ? "Best point (MFE, R)" : "Best point (MFE, $)", xFmt: (v) => (+v).toFixed(2), yFmt: (v) => (+v).toFixed(2), onPick: (p2) => ctx.openTrade(p2.id), title: "Maximum favorable vs adverse excursion" });
      barList($(".exits"), st.exit_reasons.map((x) => ({ key: x.reason, label: cap(x.reason.replace(/_/g, " ")), value: x.count, text: `${x.count} · ${signedHtml(x.net)}`, plain: `${x.count} trades, ${fmtMoney(x.net)}` })),
        { neutral: true, title: "Exit reasons", onClick: (row) => go({ group: `exit_reason:${row.key}` }, `Exit: ${row.label}`) });
      main.querySelectorAll("[data-refs]").forEach((b) => { b.onclick = () => go({ ids: b.dataset.refs }, b.dataset.t); });
      main.querySelectorAll("[data-grp]").forEach((b) => { b.onclick = () => go({ group: b.dataset.grp }, b.dataset.t); });
      main.querySelectorAll("[data-ttf]").forEach((b) => { b.onclick = () => go({ t_from: b.dataset.ttf, t_to: b.dataset.ttt }, "Trades closed during this drawdown"); });
      wireSim();
    });
    const refBtn = (ids, t) => (ids?.length ? ` <button type="button" class="jr-ibtn" data-refs="${esc(ids.join(","))}" data-t="${esc(t)}">Show</button>` : "");
    const rTable = (rows, dim, title) => `<h4 class="jr-small jr-muted" style="margin:8px 0 2px">${title}</h4><table class="jr-table"><tbody>${rows.map((x) => `<tr data-grp="${dim}:${esc(x.key)}" data-t="${esc(title)}: ${esc(x.label)}"><td>${esc(x.label)}</td><td class="num">${x.trades}</td><td class="num">${rtext(x.avg_r)} avg</td><td class="num">${rtext(x.sum_r)} total</td></tr>`).join("")}</tbody></table>`;
    return `${header("Risk analysis", r.meta, "risk_pct")}
      ${l ? card("Right now", `<div class="jr-stats">
        ${stat(money(l.at_risk_to_stops), "loss if every stop fills", "", `${esc(l.at_risk_pct ?? "—")}% of equity`)}
        ${stat(String(l.unprotected_positions), "positions without a stop", "", l.unprotected_positions ? "no defined maximum loss" : "")}
        ${stat(`${esc(l.margin_utilization ?? "—")}%`, "margin in use", "", `${money(l.used_margin)} of ${money(l.equity)}`)}
        ${stat(money(l.exposure), "gross exposure", "", `${esc(l.exposure_to_equity ?? "—")}x equity`)}
        ${stat(String(l.open_positions), "open positions", "", `${l.working_orders} working orders`)}</div><p class="jr-small jr-muted">${esc(l.at_risk_note)}</p>`) : ""}
      <div class="an-grid wide">
        ${card("Drawdown", DD ? `<div class="uw"></div><dl class="jr-kv"><dt>Max</dt><dd>${money(DD.max)} (${esc(DD.max_pct)}%)</dd><dt>Current</dt><dd>${money(DD.current)} (${esc(DD.current_pct)}%)</dd>
          <dt>Average</dt><dd>${pctv(DD.avg_pct)}</dd><dt>Time below a previous peak</dt><dd>${pctv(DD.underwater_pct)}</dd><dt>Longest</dt><dd>${esc(fmtDuration(DD.longest_ms))}</dd></dl>
          <div class="an-table-wrap short"><table class="jr-table"><thead><tr><th>Started</th><th class="num">Depth</th><th class="num">Length</th><th>Recovered</th></tr></thead><tbody>
          ${DD.periods.slice(0, 50).map((x) => `<tr data-ttf="${x.start}" data-ttt="${x.end ?? x.trough}"><td class="jr-small">${esc(eq.basis === "sim" ? fmtSim(x.start) : fmtPractice(x.start))}</td><td class="num">${esc(x.depth_pct)}%</td><td class="num">${esc(fmtDuration(x.duration_ms))}</td><td>${x.recovered ? `yes, in ${esc(fmtDuration(x.recovery_ms))}` : "not yet"}</td></tr>`).join("")}</tbody></table></div>
          <p class="jr-small jr-muted">${esc(DD.sampling ?? "")}</p>` : `<p class="jr-muted">${esc(eq.reason ?? "Not available for this scope.")}</p>`, { def: "drawdown" })}
        ${card("Planned risk per trade", `<dl class="jr-kv"><dt>Trades with a planned risk</dt><dd>${P.trades_with_risk} (${pctv(P.coverage)})</dd><dt>Average</dt><dd>${money(P.avg)} · ${pctv(P.avg_pct)}</dd><dt>Median</dt><dd>${money(P.median)} · ${pctv(P.median_pct)}</dd><dt>Largest</dt><dd>${money(P.max)} · ${pctv(P.max_pct)}</dd>
          <dt>Consistency (lower = steadier)</dt><dd>${plain(P.consistency_cv)}</dd></dl><p class="jr-small jr-muted">${esc(P.note ?? P.consistency_note ?? "")}</p>
          <div class="size" style="margin-top:8px"></div>
          <table class="jr-table" style="margin-top:6px"><thead><tr><th>Risk % of equity</th><th class="num">Trades</th><th class="num">Avg net</th><th class="num">Largest loss</th></tr></thead><tbody>${sz.by_risk_pct.map((b) => `<tr class="static"><td>${esc(b.label)}</td><td class="num">${b.trades}</td><td class="num">${signedHtml(b.avg_net)}</td><td class="num">${money(b.largest_loss)}</td></tr>`).join("")}</tbody></table>`, { def: "risk_pct" })}
      </div>
      <div class="an-grid">
        ${card("R-multiples", `<dl class="jr-kv"><dt>Coverage</dt><dd>${R.trades_with_r} of ${R.of} (${pctv(R.coverage)})</dd><dt>Average / median</dt><dd>${rtext(R.avg)} / ${rtext(R.median)}</dd><dt>Total</dt><dd>${rtext(R.cumulative)}</dd><dt>Best / worst</dt><dd>${rtext(R.best)} / ${rtext(R.worst)}</dd></dl>
          <div class="rb" style="margin-top:8px"></div><p class="jr-small jr-muted">${esc(R.bucket_rule)} Click a bar for its trades.</p><div class="rcum"></div>
          ${rTable(R.by_setup, "setup", "By setup")}${rTable(R.by_instrument, "symbol", "By instrument")}<p class="jr-small jr-muted">${esc(R.note ?? "")}</p>`, { def: "r_multiple" })}
        ${card("Stops and targets", `<dl class="jr-kv"><dt>Stop at entry</dt><dd>${st.with_stop_at_entry} of ${st.of}</dd><dt>Stop added later</dt><dd>${st.stop_added_later}</dd>
          <dt>Never had a stop</dt><dd>${st.never_stop}${refBtn(st.refs?.no_stop, "Trades without a stop")}</dd><dt>Stop moved</dt><dd>${st.stop_moved}</dd>
          <dt>Stop moved farther away</dt><dd>${st.stop_widened}${refBtn(st.refs?.widened, "Trades with a widened stop")}</dd><dt>Stop removed</dt><dd>${st.stop_removed}</dd><dt>Target moved</dt><dd>${st.target_moved}</dd>
          <dt>Position increased after entry</dt><dd>${st.position_increased}</dd></dl><h4 class="jr-small jr-muted" style="margin:8px 0 2px">How trades ended</h4><div class="exits"></div><p class="jr-small jr-muted">${esc(st.note ?? "")}</p>`)}
        ${card("Best and worst points (MFE / MAE)", `<dl class="jr-kv"><dt>Trades measured</dt><dd>${ex.trades} of ${ex.of}</dd><dt>Average best point</dt><dd>${money(ex.avg_mfe)}${ex.avg_mfe_r != null ? ` · ${rtext(ex.avg_mfe_r)}` : ""}</dd><dt>Average worst point</dt><dd>${money(ex.avg_mae)}${ex.avg_mae_r != null ? ` · ${rtext(ex.avg_mae_r)}` : ""}</dd></dl>
          <div class="mfe" style="margin-top:6px"></div><p class="jr-small jr-muted">${esc(ex.note ?? "")}</p>`, { def: "mfe_mae" })}
        ${card("Exposure and margin", `<dl class="jr-kv"><dt>Largest long exposure seen</dt><dd>${money(r.exposure.historical?.max_long)}</dd><dt>Largest short exposure seen</dt><dd>${money(r.exposure.historical?.max_short)}</dd>
          <dt>Most positions at once</dt><dd>${plain(r.exposure.historical?.max_simultaneous_positions)}</dd><dt>Highest margin use</dt><dd>${pctv(r.margin_history.max_utilization_pct)}</dd><dt>Average margin use</dt><dd>${pctv(r.margin_history.avg_utilization_pct)}</dd></dl>
          <p class="jr-small jr-muted">From ${r.margin_history.observations} recorded account observations. ${esc(r.margin_history.note ?? r.exposure.note ?? "")}</p>`)}
        ${card("Practice-rule warnings", `<p>${r.violations.trades_with_rule_warnings} of ${r.violations.recorded} trades had a practice-rule warning when sent.${refBtn(r.violations.refs, "Trades with rule warnings")}</p>
          ${Object.entries(r.violations.codes ?? {}).map(([k2, n]) => `<span class="jr-pill">${esc(k2.replace(/_/g, " "))}: ${n}</span>`).join(" ")}
          <dl class="jr-kv" style="margin-top:6px"><dt>Largest loss</dt><dd>${money(r.losses.largest)}</dd><dt>Longest losing streak</dt><dd>${plain(r.losses.longest_losing_streak)}</dd></dl>`)}
        ${card("Educational outcome simulation", '<div class="sim"></div>')}
      </div>`;
  }
  function wireSim() {
    const el = $(".sim");
    if (!el) return;
    el.innerHTML = `<p class="jr-small" style="line-height:1.5">Hypothetical sequences built by re-sampling your own recorded R-multiples. Not a forecast, and nothing here changes your account or settings.</p>
      <div class="jr-grid2"><label class="f jr-small">Risk per trade, % (up to 3, 0.1–2)<input name="risk_pcts" value="${esc(simForm.risk_pcts)}"></label>
      <label class="f jr-small">Trades per sequence<input name="trades" type="number" min="10" max="500" value="${simForm.trades}"></label>
      <label class="f jr-small">Sequences<input name="paths" type="number" min="100" max="2000" value="${simForm.paths}"></label>
      <label class="f jr-small">Block length<input name="block" type="number" min="1" max="20" value="${simForm.block}"></label></div>
      <button type="button" class="jr-btn run">Run simulation</button><div class="out" aria-live="polite" style="margin-top:8px"></div>`;
    el.querySelector(".run").onclick = async () => {
      const v = readFields(el);
      simForm = v;
      const out = el.querySelector(".out");
      out.innerHTML = '<div class="jr-empty">Running…</div>';
      try {
        const filt = Object.fromEntries(Object.entries(q()).map(([a, b]) => [a, String(b)]));
        const r = await api.simulate({ filters: filt, risk_pcts: String(v.risk_pcts).split(",").map((x) => +x.trim()).filter((x) => x > 0), trades: +v.trades, paths: +v.paths, block: +v.block });
        const pc = (o) => `${o.p5} / ${o.p50} / ${o.p95}`;
        out.innerHTML = `<p class="jr-warn">${esc(r.label)}</p>` + (r.available ? r.runs.map((x) => `<div class="jr-card" style="margin-top:6px"><h3>${x.risk_pct}% risk per trade</h3><dl class="jr-kv">
            <dt>Final return, % (5th / median / 95th)</dt><dd>${esc(pc(x.final_return_pct))}</dd><dt>Max drawdown, % (5th / median / 95th)</dt><dd>${esc(pc(x.max_drawdown_pct))}</dd>
            <dt>Longest losing streak (5th / median / 95th)</dt><dd>${esc(pc(x.longest_losing_streak))}</dd><dt>Sequences ending below the start</dt><dd>${x.share_paths_losing_pct}%</dd></dl></div>`).join("") +
            `<p class="jr-small jr-muted">From ${r.samples} recorded R-multiples, ${r.paths} sequences of ${r.trades} trades.</p>` : `<p>${esc(r.reason)}</p>`) +
          `<details><summary class="jr-small">Assumptions</summary><ul class="jr-small">${r.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></details>`;
      } catch (e) { out.innerHTML = `<div class="jr-warn">${esc(e.message)}</div>`; }
    };
  }

  // ---- grouped tables (strategy, market) ----------------------------------------------------------
  function groupTable(rows, dim, title, { extra } = {}) {
    if (!rows?.length) return '<p class="jr-muted">No trades.</p>';
    return `<div class="an-table-wrap"><table class="jr-table"><caption class="sr">${esc(title)}</caption><thead><tr><th scope="col">${esc(title)}</th><th scope="col" class="num">Trades</th><th scope="col" class="num">Net</th>
      <th scope="col" class="num">Win rate</th><th scope="col" class="num">Profit factor</th><th scope="col" class="num">Expectancy</th><th scope="col" class="num">Avg R</th>${prefs.layout === "advanced" ? '<th scope="col" class="num">Max loss</th><th scope="col" class="num">Reviewed</th>' : ""}${extra ? `<th scope="col">${esc(extra[0])}</th>` : ""}</tr></thead><tbody>
      ${rows.map((x) => `<tr data-grp="${esc(dim)}:${esc(x.key)}" data-t="${esc(title)}: ${esc(x.label)}" tabindex="0"><td>${esc(x.label)}</td><td class="num">${x.sample?.level === "ok" ? x.trades : sampleBadge(x.sample)}</td><td class="num">${signedHtml(x.net)}</td>
        <td class="num">${fmtPct(x.win_rate)}${x.win_rate_ci && prefs.layout === "advanced" ? `<br><span class="jr-small jr-muted">${x.win_rate_ci.low}–${x.win_rate_ci.high}%</span>` : ""}</td><td class="num">${plain(x.profit_factor)}</td><td class="num">${signedHtml(x.expectancy)}</td><td class="num">${rtext(x.avg_r)}</td>
        ${prefs.layout === "advanced" ? `<td class="num">${money(x.largest_loss)}</td><td class="num">${fmtPct(x.review_rate)}</td>` : ""}${extra ? `<td class="jr-small">${extra[1](x)}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
  }
  function wireGroups() {
    main.querySelectorAll("[data-grp]").forEach((tr) => {
      const open2 = () => go({ group: tr.dataset.grp }, tr.dataset.t);
      tr.onclick = open2;
      tr.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open2(); } };
    });
  }
  const netBars = (sel, rows, dim, title) => barList($(sel), rows.map((x) => ({ key: x.key, label: x.label, sub: `${x.trades}`, value: +x.net, text: signedHtml(x.net), plain: `${fmtMoney(x.net)} over ${x.trades} trades` })),
    { title, onClick: (row) => go({ group: `${dim}:${row.key}` }, `${title}: ${row.label}`) });

  async function strategy() {
    const [s, d] = await Promise.all([load("strategy"), defs()]);
    then(() => { netBars(".sb", s.setups, "setup", "Setup"); wireGroups(); });
    return `${header("Strategy analysis", s.meta)}
      ${card("Net P&L by setup", '<div class="sb"></div><p class="jr-small jr-muted">Each setup version is separate: a changed setup is a different setup. Click a bar for its trades.</p>')}
      ${card("Setups (from your playbook)", groupTable(s.setups, "setup", "Setup", { extra: ["Followed the setup?", (x) => (x.adherence ? `${x.adherence.followed} yes · ${x.adherence.not_followed} no · ${x.adherence.unknown} unknown` : "")] }))}
      <div class="an-grid">
        ${card("Strategies (as written in your plans)", groupTable(s.strategies, "strategy", "Strategy"))}
        ${card("Long vs short", groupTable(s.direction, "direction", "Direction"))}
      </div>
      ${card("Robustness: does it hold across market instances and practice periods?", `${groupTable(s.robustness.instances, "instance", "Market instance")}${groupTable(s.robustness.periods, "period", "Practice period")}<p class="jr-small jr-muted">${esc(s.robustness.note ?? "")}</p>`)}
      ${card("Strategy Tester comparison", `<p class="jr-muted">${esc(s.tester.reason)}</p>`)}
      ${learnBox("uncertainty", d)}`;
  }

  async function market() {
    const m = await load("market");
    const basis = m.meta.basis;
    const hourDim = basis === "sim" ? "sim_hour" : "practice_hour", dayDim = basis === "sim" ? "sim_weekday" : "practice_weekday";
    then(() => {
      netBars(".ib", m.instruments, "symbol", "Instrument");
      netBars(".hb", m.time[hourDim], hourDim, "Hour");
      netBars(".db", m.time[dayDim], dayDim, "Weekday");
      netBars(".durb", m.time.duration, "duration", "Holding time");
      heatmap($(".heat"), basis === "sim" ? m.time.heatmap_sim : m.time.heatmap_practice, { fmt: (v) => fmtMoney(v), title: "Net P&L by weekday and hour" });
      wireGroups();
    });
    const cond = m.conditions;
    return `${header("Market analysis", m.meta)}
      <div class="an-grid">
        ${card("Net P&L by instrument", '<div class="ib"></div>')}
        ${card("By holding time (simulated)", '<div class="durb"></div>')}
      </div>
      ${card("Instruments", groupTable(m.instruments, "symbol", "Instrument"))}
      <div class="an-grid">${card("Asset classes", groupTable(m.asset_classes, "asset_class", "Asset class"))}${card("Long vs short", groupTable(m.direction, "direction", "Direction"))}</div>
      ${card("Market conditions when you entered", `<p class="jr-small">${cond.classified} trades classified, ${cond.unclassified} unclassified (opened before conditions were recorded).</p>
        <div class="an-grid">${groupTable(cond.volatility, "volatility", "Volatility")}${groupTable(cond.trend, "trend", "Trend")}${groupTable(cond.spread, "spread", "Spread")}</div>
        <p class="jr-small jr-muted">${esc(cond.method)}</p>`)}
      <div class="an-grid">
        ${card(`By hour (${basis === "sim" ? "simulated UTC" : "your practice time"})`, '<div class="hb"></div>')}
        ${card(`By weekday (${basis === "sim" ? "simulated" : "practice"})`, '<div class="db"></div>')}
      </div>
      ${card("Weekday × hour", '<div class="heat"></div>')}
      ${card("Practice sessions", groupTable(m.time.session, "session", "Session"))}
      <p class="jr-small jr-muted">${esc(m.time.note ?? "")}</p>`;
  }

  // ---- Behavioral -------------------------------------------------------------------------------
  async function behavior() {
    const [b, d] = await Promise.all([load("behavior"), defs()]);
    then(() => {
      main.querySelectorAll("[data-tag]").forEach((x) => { x.onclick = () => go({ tag: x.dataset.tag }, `Tagged: ${x.dataset.t}`); });
      main.querySelectorAll("[data-check]").forEach((x) => { x.onclick = () => go({ check: x.dataset.check }, `Not met: ${x.dataset.t}`); });
      main.querySelectorAll("[data-cell]").forEach((x) => { x.onclick = () => go({ cell: x.dataset.cell }, x.dataset.t); });
      main.querySelectorAll("[data-open]").forEach((x) => { x.onclick = () => ctx.openTrade(x.dataset.open); });
      main.querySelector(".emo-off")?.addEventListener("click", () => savePrefs({ emotions_enabled: !prefs.emotions_enabled }).then(() => { paintFilters(); show("behavior"); }));
    });
    const tagRows = (rows, kind) => (rows.length ? `<div class="an-table-wrap"><table class="jr-table"><thead><tr><th>Tag</th><th class="num">Trades</th><th class="num">Combined net</th><th class="num">Avg net (with / without)</th><th class="num">Avg R (with / without)</th><th class="num">Earlier → recent</th></tr></thead><tbody>
      ${rows.map((x) => `<tr data-tag="${esc(x.tag_id)}" data-t="${esc(x.label)}" tabindex="0"><td>${esc(x.label)}<br><span class="jr-small jr-muted">${esc(x.category)}</span></td><td class="num">${x.count} of ${x.of} (${pctv(x.frequency)})</td><td class="num">${signedHtml(x.combined_net)}</td>
        <td class="num">${money(x.avg_net)} / ${money(x.without.avg_net)}</td><td class="num">${rtext(x.avg_r)} / ${rtext(x.without.avg_r)}</td><td class="num">${x.change.earlier.count}/${x.change.earlier.of} → ${x.change.recent.count}/${x.change.recent.of}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="jr-muted">No ${kind} tags recorded in reviewed trades yet.</p>`);
    const M = Object.fromEntries(b.matrix.cells.map((c) => [c.key, c]));
    const cell = (k) => { const c = M[k]; return `<button type="button" data-cell="${k}" data-t="${esc(c.label)}"><span class="jr-small jr-muted">${esc(c.label)}</span><b>${c.trades}</b><span class="jr-small">${signedHtml(c.net)} · ${pctv(c.share)}</span></button>`; };
    const E = b.emotions;
    return `${header("Behavioral analysis", b.meta, "process")}
      <div class="jr-learn">${b.notes.map((n) => esc(n)).join(" ")}</div>
      <div class="an-grid wide">
        ${card("Process vs outcome", `<div class="an-matrix"><span></span><span class="h">Profitable</span><span class="h">Not profitable</span>
          <span class="h side">Disciplined process</span>${cell("disciplined_profit")}${cell("disciplined_loss")}
          <span class="h side">Documented rule broken</span>${cell("violation_profit")}${cell("violation_loss")}</div>
          <div class="an-cellwide">${cell("insufficient")}</div>
          <details><summary class="jr-small">How trades are placed</summary><pre class="jr-small" style="white-space:pre-wrap">${esc(b.matrix.rules)}</pre></details>
          ${ctx.learning() ? `<p class="jr-learn">${esc(b.matrix.learn)}</p>` : ""}`)}
        ${card("Process checks", `${b.process.objective.map((x) => `<div style="margin-bottom:7px"><div class="an-row"><span>${esc(x.label)} <span class="jr-pill">${x.kind === "documentation" ? "documentation" : "behaviour"}</span></span><span class="grow"></span><b>${x.rate == null ? "—" : `${esc(x.rate)}%`}</b></div>
            <div class="an-meter" role="img" aria-label="${esc(x.label)}: ${x.met} of ${x.met + x.not_met}"><i class="${+x.rate < 50 ? "bad" : +x.rate < 80 ? "warn" : ""}" style="width:${+x.rate || 0}%"></i></div>
            <span class="jr-small jr-muted">${x.met} of ${x.met + x.not_met} scored · ${x.unavailable} unavailable (coverage ${pctv(x.coverage)})</span></div>`).join("")}
          <p class="jr-small">${esc(b.process.self_assessed.label)}: ${b.process.self_assessed.followed} of ${b.process.self_assessed.of} answered (${pctv(b.process.self_assessed.rate)})</p>
          <p class="jr-small jr-muted">${esc(b.process.rubric)}</p>`)}
      </div>
      ${card("Mistakes you tagged", `${tagRows(b.mistakes, "mistake")}<p class="jr-small">Any mistake tag: ${b.any_mistake.count} of ${b.any_mistake.of} reviewed trades, ${signedHtml(b.any_mistake.combined_net)} combined. <span class="jr-muted">${esc(b.any_mistake.note)}</span></p>`, { badge: sampleBadge(b.review_sample) })}
      ${card("Strengths you tagged", tagRows(b.positives, "positive"))}
      <div class="an-grid">
        ${card("Rule checks from the broker's records", `<table class="jr-table"><thead><tr><th>Check</th><th class="num">Not met</th><th class="num">Combined net</th></tr></thead><tbody>
          ${b.objective.map((x) => `<tr${x.not_met ? ` data-check="${esc(x.key)}" data-t="${esc(x.label)}" tabindex="0"` : ' class="static"'}><td>${esc(x.label)}<br><span class="jr-small jr-muted">${x.unavailable} unavailable</span></td><td class="num">${x.not_met} of ${x.of}</td><td class="num">${x.combined_net == null ? "—" : signedHtml(x.combined_net)}</td></tr>`).join("")}</tbody></table>`)}
        ${card("Questions for you", b.system_questions.length ? `<ul class="jr-list">${b.system_questions.map((x) => `<li class="jr-small"><span>${esc(x.question)}</span> <button type="button" class="jr-ibtn" data-open="${esc(x.entry_id)}">Open trade</button></li>`).join("")}</ul><p class="jr-small jr-muted">Patterns the system noticed. Only you know why; nothing is labelled for you.</p>` : '<p class="jr-muted">Nothing to ask about.</p>')}
      </div>
      ${card("Emotions you recorded (private)", E.enabled ? `${E.phases.map((ph) => `<h4 class="jr-small jr-muted" style="margin:8px 0 2px">${esc(ph.label)}</h4>${ph.rows.length ? `<table class="jr-table"><thead><tr><th>Emotion</th><th class="num">Trades</th><th class="num">Avg net</th><th class="num">Avg planned risk</th><th class="num">Followed plan</th></tr></thead><tbody>${ph.rows.map((x) => `<tr class="static"><td>${esc(cap(x.emotion))}</td><td class="num">${x.trades}</td><td class="num">${money(x.avg_net)}</td><td class="num">${money(x.avg_planned_risk)}</td><td class="num">${x.followed_plan}</td></tr>`).join("")}</tbody></table>` : '<p class="jr-small jr-muted">None recorded.</p>'}`).join("")}
        <p class="jr-small jr-muted">${esc(E.note)}</p><button type="button" class="jr-ibtn emo-off">Turn emotion analytics off</button>`
        : `<p class="jr-muted">${esc(E.note)}</p><button type="button" class="jr-ibtn emo-off">Turn emotion analytics on</button>`)}
      ${learnBox("process_vs_outcome", d)}`;
  }

  // ---- Learning progress ------------------------------------------------------------------------
  async function learning() {
    const extra = { mode: compareMode, ...(compareMode === "custom" ? compareCustom : {}) };
    const [L, d] = await Promise.all([load("learning", compareMode === "custom" && !compareCustom.a_from ? { mode: "trades20" } : extra), defs()]);
    const C = L.comparison;
    then(() => {
      $(".cmode").onchange = (e) => { compareMode = e.target.value; if (compareMode !== "custom") show("learning"); else $(".cust").hidden = false; };
      $(".cust").onsubmit = (e) => { e.preventDefault(); compareCustom = readFields(e.target); show("learning"); };
      if (L.trend.length > 1) {
        charts.push(lineChart($(".trend"), {
          title: "Process rates by block of 10 trades", height: 180, yFmt: (v) => `${(+v).toFixed(0)}%`, xFmt: (i) => `Trades ${L.trend.find((x) => x.to === i)?.from ?? ""}–${i}`, xTick: (i) => String(Math.round(i)),
          series: [
            { name: "Reviewed", color: "var(--accent)", points: L.trend.filter((x) => x.review_rate != null).map((x) => ({ t: x.to, v: x.review_rate })) },
            { name: "Stop at entry", color: "var(--info-text)", points: L.trend.filter((x) => x.stop_rate != null).map((x) => ({ t: x.to, v: x.stop_rate })) },
            { name: "Risk within limit (scored)", color: "var(--good)", dash: true, points: L.trend.filter((x) => x.risk_adherence != null).map((x) => ({ t: x.to, v: x.risk_adherence })) },
          ],
        }));
      }
      main.querySelectorAll("[data-refs]").forEach((b2) => { b2.onclick = () => go({ ids: b2.dataset.refs }, b2.dataset.t); });
    });
    return `${header("Learning progress", L.meta)}
      ${card("Then vs now", `<div class="an-row"><label class="jr-small jr-muted">Compare <select class="cmode" style="width:auto">${[["trades20", "Latest 20 trades vs the 20 before"], ["days30", "Last 30 days vs the 30 before"], ["periods", "First vs latest practice period"], ["custom", "Two date ranges"]].map(([k, l]) => `<option value="${k}"${k === compareMode ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
        <form class="cust an-row" ${compareMode === "custom" ? "" : "hidden"} style="margin-top:6px"><label class="jr-small">A from<input type="date" name="a_from" value="${esc(compareCustom.a_from ?? "")}" required></label><label class="jr-small">A to<input type="date" name="a_to" value="${esc(compareCustom.a_to ?? "")}" required></label>
          <label class="jr-small">B from<input type="date" name="b_from" value="${esc(compareCustom.b_from ?? "")}" required></label><label class="jr-small">B to<input type="date" name="b_to" value="${esc(compareCustom.b_to ?? "")}" required></label><button class="jr-ibtn">Compare</button></form>
        <div class="an-table-wrap" style="margin-top:8px"><table class="jr-table"><thead><tr><th>Measure</th><th class="num">${esc(C.previous_label)} ${sampleBadge(C.previous.sample)}</th><th class="num">${esc(C.current_label)} ${sampleBadge(C.current.sample)}</th><th class="num">Change</th></tr></thead><tbody>
        ${C.rows.map((x) => `<tr class="static"><td>${esc(x.label)}</td><td class="num">${esc(valueText(x.previous, x.unit))}${x.n_previous != null ? ` <span class="jr-small jr-muted">n=${x.n_previous}</span>` : ""}</td><td class="num">${esc(valueText(x.current, x.unit))}${x.n_current != null ? ` <span class="jr-small jr-muted">n=${x.n_current}</span>` : ""}</td><td class="num">${esc(changeText(x))}</td></tr>`).join("")}</tbody></table></div>
        <p class="jr-small jr-muted">${esc(C.note ?? "")} Rates change in percentage points (pp); relative change is left out when the earlier value is zero or the sign flips.</p>`)}
      <div class="an-grid">
        ${card("Objectives", L.objectives.length ? L.objectives.map((o) => `<div class="jr-card" style="margin-bottom:6px"><b>${esc(o.description)}</b>${o.current ? ' <span class="jr-pill sim">current</span>' : ""} <span class="jr-pill">${esc(o.status)}</span>
          ${o.measurable ? `<p class="jr-small">${esc(o.text)}</p><div class="an-row jr-small"><span>Before: ${pctv(o.baseline.rate)}</span><span>Since: ${pctv(o.current_period.rate)}</span>${o.refs?.length ? `<button type="button" class="jr-ibtn" data-refs="${esc(o.refs.join(","))}" data-t="${esc(o.tag)} since the objective">Show trades</button>` : ""}</div>
            ${o.history?.length ? `<p class="jr-small jr-muted">Weekly: ${o.history.map((h) => `${esc(h.week)} ${h.count}/${h.of}`).join(" · ")}</p>` : ""}<p class="jr-small jr-muted">${esc(o.measurement)} ${esc(o.note)}</p>` : `<p class="jr-small jr-muted">${esc(o.note)}</p>`}</div>`).join("") : '<p class="jr-muted">No objectives yet. Set one in the journal (Progress).</p>')}
        ${card("Process over time", `${L.trend.length > 1 ? '<div class="trend"></div>' : '<p class="jr-muted">Needs at least 11 trades (two blocks of 10).</p>'}<p class="jr-small jr-muted">${esc(L.documentation_vs_behavior)}</p>
          <p class="jr-small">Practice sessions: ${L.sessions.started} started, ${L.sessions.completed} finished.</p>`)}
      </div>
      ${learnBox("uncertainty", d)}`;
  }

  // ---- Reports ----------------------------------------------------------------------------------
  async function reports() {
    const sel = new Set(prefs.report_sections?.length ? prefs.report_sections : ["summary", "equity", "risk", "strategy", "instruments", "behavior", "learning", "definitions"]);
    then(() => {
      const chosen = () => [...main.querySelectorAll("[name=sec]:checked")].map((x) => x.value);
      main.querySelectorAll("[data-fmt]").forEach((b) => {
        b.onclick = async () => {
          b.disabled = true;
          try { await savePrefs({ report_sections: chosen() }); await api.download(b.dataset.fmt, q(), chosen()); ctx.say("Report downloaded."); }
          catch (e) { ctx.say(e.message); } finally { b.disabled = false; }
        };
      });
      $(".print").onclick = async () => { try { await api.print(q(), chosen()); } catch (e) { ctx.say(e.message); } };
    });
    return `<div><h2>Reports</h2><div class="an-meta">Uses the filters above. Every report says it's simulated practice and lists the scope, filters and definitions version.</div></div>
      ${card("What to include", `<div class="an-grid" style="gap:4px">${REPORT_SECTIONS.map(([k, l]) => `<label class="jr-small" style="flex-direction:row;gap:6px;align-items:center"><input type="checkbox" name="sec" value="${k}"${sel.has(k) && !["emotions", "reflections"].includes(k) ? " checked" : ""}> ${esc(l)}</label>`).join("")}</div>
        <p class="jr-small jr-muted">Private sections (emotions, written reflections) are never included unless you tick them here, for this report.</p>`)}
      ${card("Download", `<div class="an-row"><button type="button" class="jr-btn" data-fmt="html">Web page (HTML)</button><button type="button" class="jr-ibtn print">Print / Save as PDF</button>
        <button type="button" class="jr-ibtn" data-fmt="csv">Spreadsheet (CSV)</button><button type="button" class="jr-ibtn" data-fmt="json">Data (JSON)</button><button type="button" class="jr-ibtn" data-fmt="md">Markdown</button></div>
        <p class="jr-small jr-muted">PDF: choose “Save as PDF” in the print dialog. CSV cells that look like formulas are made safe for spreadsheets.</p>`)}`;
  }

  // ---- customize --------------------------------------------------------------------------------
  function customize() {
    const order = orderedSections(prefs.section_order);
    const cards = Object.entries(CARDS).filter(([, c]) => prefs.layout === "advanced" || c.beginner);
    const dlg = openDialog("Customize analytics", `
      <label class="f">Default period<select name="default_preset">${options(PRESETS.filter(([k]) => k !== "custom").map(([k]) => k), prefs.default_preset, { blank: null, label: (k) => PRESETS.find(([x]) => x === k)[1] })}</select></label>
      <label class="f">Dates by<select name="basis">${options(["practice", "sim"], prefs.basis, { blank: null, label: (k) => (k === "practice" ? "Practice dates (yours)" : "Simulated market time") })}</select></label>
      <fieldset style="border:1px solid var(--bg6);border-radius:8px;margin:0 0 8px"><legend class="jr-small">Cards on the overview (${prefs.layout} layout)</legend>
        ${cards.map(([k, c]) => `<label class="jr-small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" name="card_${k}"${prefs.hidden_cards.includes(k) ? "" : " checked"}> ${esc(c.label)}</label>`).join("")}</fieldset>
      <fieldset style="border:1px solid var(--bg6);border-radius:8px;margin:0"><legend class="jr-small">Section order</legend><ol class="ord" style="margin:0;padding-left:18px">${order.map(([id, l]) => `<li data-id="${id}" class="jr-small" style="display:flex;gap:6px;align-items:center;padding:2px 0"><span style="flex:1">${esc(l)}</span><button type="button" class="jr-ibtn up" aria-label="Move ${esc(l)} up">↑</button><button type="button" class="jr-ibtn dn" aria-label="Move ${esc(l)} down">↓</button></li>`).join("")}</ol></fieldset>
      <label class="f" style="margin-top:8px;flex-direction:row;gap:6px;align-items:center"><input type="checkbox" name="emotions_enabled"${prefs.emotions_enabled ? " checked" : ""}> Show emotion analytics</label>`, {
      onOk: async (r) => {
        const f = readFields(r);
        await savePrefs({
          default_preset: f.default_preset, basis: f.basis, emotions_enabled: f.emotions_enabled,
          hidden_cards: [...prefs.hidden_cards.filter((k) => !cards.some(([c]) => c === k)), ...cards.filter(([k]) => !f[`card_${k}`]).map(([k]) => k)],
          section_order: [...r.querySelectorAll(".ord li")].map((li) => li.dataset.id),
        });
        paintFilters(); show(section);
      },
    });
    dlg.root.querySelector(".ord").addEventListener("click", (e) => {
      const li = e.target.closest("li");
      if (!li) return;
      if (e.target.classList.contains("up") && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
      if (e.target.classList.contains("dn") && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
      e.target.focus();
    });
  }

  return {
    open, close,
    refresh() { if (!root.hidden && !document.querySelector(".jr-dlg-back")) show(section); },
    get isOpen() { return !root.hidden; },
    get section() { return section; },
    get filters() { return filters; },
  };
}
