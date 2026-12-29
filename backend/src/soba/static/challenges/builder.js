// The Custom Challenge Builder: eight short steps, each with plain explanations, the money value
// next to every percentage, and a preview of how the breach thresholds move.
//
// The page only collects settings. The server checks every change (POST /validate) with the same
// schema and the same threshold functions that will run the challenge, so what the preview shows
// is what would be enforced, and an impossible or contradictory setup is explained next to the
// field it's about.

import { equityChart } from "./equity-chart.js";
import { STEPS, equivalent, esc, getPath, plural, previewPaths, setPath, stepOf, usd } from "./model.js";
import { objectivesHtml, ruleHtml } from "./views.js";

const cap = (s) => String(s).replace(/^./, (c) => c.toUpperCase()).replaceAll("_", " ");
const LIMITS = [
  ["daily_loss", "Daily loss limit", "How much the account may lose in one simulated session, open losses included."],
  ["static_drawdown", "Static maximum drawdown", "A fixed floor below the starting balance. It never moves."],
  ["trailing_drawdown", "Intraday trailing drawdown", "A floor that follows the highest equity at every moment, also while a trade is open."],
  ["eod_trailing_drawdown", "End-of-day trailing drawdown", "A floor that only moves up when a simulated session ends, but is enforced at every moment."],
];
const REFS = {
  daily_loss: [["session_higher", "Higher of balance and equity at the session start"], ["session_balance", "Balance at the session start"], ["session_equity", "Equity at the session start"], ["initial", "Starting balance"]],
  eod_trailing_drawdown: [["balance", "Balance at each session end"], ["equity", "Equity at each session end"], ["higher", "Higher of the two"]],
};
const CONS = {
  daily_loss: [["fail", "The challenge fails"], ["lock_session", "Positions close and trading is locked until the next session"], ["restrict", "No new trades until the next session"], ["warn", "Only a warning is recorded"]],
  other: [["fail", "The challenge fails"], ["warn", "Only a warning is recorded"]],
};
const ORDER_TYPES = [["market", "Market"], ["limit", "Limit"], ["stop", "Stop"], ["stop_limit", "Stop limit"]];

export function createBuilder(ctx, start, { editing, base, official }) {
  const { main, api } = ctx, o = start.options;
  let cfg = structuredClone(start.config), step = 0, result = null, seq = 0, timer = 0, dead = false, chart = null, story = "rise", dirty = false;

  // ------------------------------------------------------------------------------ field pieces
  let uid = 0;
  const err = (path) => result?.errors.filter((e) => e.path === path || e.path.startsWith(`${path}.`)) ?? [];
  const errHtml = (path, id) => { const l = err(path); return `<span class="err" id="${id}-e">${l.map((e) => `✕ ${esc(e.message)}`).join("<br>")}</span>`; };
  const wrap = (path, label, help, control) => { const id = `chb${++uid}`; return `<div class="ch-f" data-f="${esc(path)}"><label for="${id}">${esc(label)}</label>${control(id)}${help ? `<span class="help" id="${id}-h">${esc(help)}</span>` : ""}${errHtml(path, id)}</div>`; };
  const aria = (path, id) => `id="${id}" data-p="${esc(path)}" aria-describedby="${id}-e"${err(path).length ? ' aria-invalid="true"' : ""}`;
  const text = (path, label, help = "", attrs = "") => wrap(path, label, help, (id) => `<input type="text" ${aria(path, id)} value="${esc(getPath(cfg, path) ?? "")}" ${attrs}>`);
  const area = (path, label, help = "") => wrap(path, label, help, (id) => `<textarea rows="2" maxlength="1500" ${aria(path, id)}>${esc(getPath(cfg, path) ?? "")}</textarea>`);
  const number = (path, label, help = "", ph = "no limit", kind = "int") => wrap(path, label, help, (id) => `<input type="text" inputmode="decimal" data-k="${kind}" ${aria(path, id)} value="${esc(getPath(cfg, path) ?? "")}" placeholder="${esc(ph)}">`);
  const select = (path, label, rows, help = "", def = "", kind = "") => wrap(path, label, help, (id) => `<select ${aria(path, id)}${kind ? ` data-k="${kind}"` : ""}>${rows.map(([v, l]) => `<option value="${esc(v)}"${String(getPath(cfg, path) ?? def) === String(v) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`);
  const check = (path, label, help = "", def = false) => `<div class="ch-f" data-f="${esc(path)}"><label class="ch-check"><input type="checkbox" data-p="${esc(path)}" data-k="bool"${getPath(cfg, path) ?? def ? " checked" : ""}><span>${esc(label)}</span></label>${help ? `<span class="help">${esc(help)}</span>` : ""}${errHtml(path, `chb${++uid}`)}</div>`;
  const amount = (path, label, help = "", { base: of = "the starting balance", optional = true } = {}) => {
    const v = getPath(cfg, path);
    return wrap(path, label, help, (id) => `<div class="amt"><input type="text" inputmode="decimal" data-amt="${esc(path)}" data-opt="${optional}" ${aria(path, id).replace(/data-p="[^"]*"/, "")} value="${esc(v?.value ?? "")}" placeholder="${optional ? "none" : ""}"><select data-unit="${esc(path)}" aria-label="${esc(label)}: unit"><option value="pct"${v?.unit !== "amount" ? " selected" : ""}>%</option><option value="amount"${v?.unit === "amount" ? " selected" : ""}>$</option></select></div><span class="eqv" data-eqv="${esc(path)}" data-of="${esc(of)}"></span>`);
  };

  // ------------------------------------------------------------------------------------- steps
  const steps = [
    () => `<div class="ch-form">${text("name", "Name", "Between 3 and 60 characters.", 'maxlength="60"')}${select("difficulty", "Difficulty", [["beginner", "Beginner"], ["intermediate", "Intermediate"], ["advanced", "Advanced"]], "Only a label for yourself.", "beginner")}${wrap("description", "What do you want to practise?", "Optional. Shown on the challenge's page.", (id) => `<textarea rows="3" maxlength="1000" ${aria("description", id)}>${esc(cfg.description ?? "")}</textarea>`)}</div>
      ${editing ? "" : `<fieldset class="ch-fs"><legend>Start from</legend><p class="help jr-muted">Take an official challenge's settings as a private copy. The original never changes.</p><div class="ch-row"><select class="base" aria-label="Start from" style="width:auto"><option value="">SOBA's suggested settings</option>${official.map((c) => `<option value="${esc(c.id)}"${c.id === base ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select><button type="button" class="jr-ibtn use">Use these settings</button></div></fieldset>`}`,
    () => `<div class="ch-form">${wrap("account.balance", "Starting virtual balance (USD)", `Between ${usd(o.balance_min)} and ${usd(o.balance_max)}. Virtual money; SOBA accounts are in US dollars.`, (id) => `<input type="text" inputmode="decimal" list="chb-bal" ${aria("account.balance", id)} value="${esc(cfg.account.balance)}"><datalist id="chb-bal">${o.balances.map((b) => `<option value="${b}">`).join("")}</datalist>`)}
      ${select("account.leverage", "Leverage", o.leverage.map((l) => [l, `up to ${l}x`]), "Higher leverage needs less margin per trade. It makes larger positions possible, so losses can also grow faster.", 20, "int")}
      ${select("account.costs", "Commissions", [["standard", "Each instrument's normal commission"], ["none", "No commission"], ["double", "Twice the normal commission"]], "The spread always applies. Costs count towards every loss limit.", "standard")}
      ${number("risk.max_leverage", "Highest leverage actually used", "Compares all positions with your equity. Leave empty to allow the account's leverage.", "no extra limit", "dec")}
      ${number("risk.max_margin_pct", "Most margin in use, % of equity", "Keeps part of the account free, away from a margin close-out.", "no extra limit", "dec")}</div>`,
    () => `<fieldset class="ch-fs" data-f="market.instruments"><legend>Instruments (up to ${o.max_instruments})</legend><div class="ch-form" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr))">${o.instruments.map((i) => `<label class="ch-check"><input type="checkbox" data-sym="${esc(i.symbol)}"${cfg.market.instruments.includes(i.symbol) ? " checked" : ""}><span><b>${esc(i.symbol)}</b> <span class="jr-muted">${esc(i.name)}</span></span></label>`).join("")}</div>${errHtml("market.instruments", "chb-inst")}</fieldset>
      <div class="ch-form">${select("market.environment", "Kind of market", Object.entries(o.environments).map(([k, l]) => [k, l]), "This sets how the price generator tends to behave. You never see or choose the price path itself.", "mixed")}
        ${check("market.hidden", "Keep the kind of market hidden until a phase is over", "Then you have to judge the conditions from the chart.")}</div>
      <fieldset class="ch-fs"><legend>Largest position</legend><p class="help jr-muted">Optional, per instrument, in its own unit.</p><div class="ch-form">${cfg.market.instruments.map((s) => { const i = o.instruments.find((x) => x.symbol === s); return number(`risk.max_quantity.${s}`, `${s} (${i?.unit ?? "unit"}s)`, i ? `Smallest order: ${i.min_quantity}` : "", "no limit", "dec"); }).join("")}</div></fieldset>`,
    () => `<p class="jr-learn">A stop loss belongs to one trade. These limits belong to the whole account and count every open and closed trade together, so they can end a trade before its own stop is reached.</p>
      ${LIMITS.map(([k, title, help]) => { const on = !!getPath(cfg, `risk.${k}`); return `<fieldset class="ch-fs" data-f="risk.${k}"><legend><label class="ch-check"><input type="checkbox" data-limit="${k}"${on ? " checked" : ""}><span>${title}</span></label></legend><span class="help jr-muted">${help}</span>${on ? `<div class="ch-form">${amount(`risk.${k}.limit`, "Allowance", "", { optional: false })}
          ${REFS[k] ? select(`risk.${k}.reference`, k === "daily_loss" ? "Measured from" : "Follows", REFS[k], "", REFS[k][0][0]) : ""}
          ${k.includes("trailing") ? select(`risk.${k}.cap.kind`, "Stops rising", [["none", "Never"], ["initial", "At the starting balance"], ["offset", "At the starting balance plus an amount"]], "With a cap, the threshold stops moving once it gets there.", "none") : ""}
          ${k.includes("trailing") && getPath(cfg, `risk.${k}.cap.kind`) === "offset" ? number(`risk.${k}.cap.offset`, "Amount above the start ($)", "", "0", "dec") : ""}
          ${select(`risk.${k}.consequence`, "When it breaks", CONS[k] ?? CONS.other, "", "fail")}</div>` : ""}${err(`risk.${k}`).length && !on ? errHtml(`risk.${k}`, `x${k}`) : ""}</fieldset>`; }).join("")}
      <section class="jr-card preview" aria-label="Threshold preview"><h3>See how the thresholds move</h3><p class="jr-muted">A made-up equity path. The thresholds come from the server's own rule engine.</p><div class="ch-btns" style="margin:8px 0" role="group" aria-label="Example path">${Object.entries(previewPaths(1)).map(([k, p]) => `<button type="button" class="jr-chip" data-story="${k}" aria-pressed="${k === story}">${esc(p.label)}</button>`).join("")}</div><div class="pv"></div><p class="pvt" role="status" style="margin-top:6px"></p></section>
      <h3 class="sec">Risk per trade</h3><div class="ch-form">${amount("risk.risk_per_trade", "Most one trade may plan to lose", "The loss at the stop plus commissions. An order above it is refused.", { base: "the account" })}${amount("risk.max_open_risk", "Most all open trades may plan to lose together", "Adds up the planned loss of every position and waiting entry.", { base: "the account" })}
        ${amount("risk.max_exposure", "Largest total position value", "For example 200% means twice your equity.", { base: "the account" })}${number("risk.max_positions", "Most positions at the same time")}
        ${check("risk.require_stop", "Every entry needs a stop loss", "The stop can be tightened, not removed.")}${cfg.risk?.require_stop ? check("risk.allow_widen_stop", "Allow moving a stop further away") : ""}</div>`,
    () => `<p class="jr-learn">A challenge without a profit target is a good way to practise process: finish sessions, stay within risk, write reviews.</p><div class="ch-form">
      ${amount("objectives.profit_target", "Profit target", "Leave empty for a challenge about risk or discipline.")}
      ${cfg.objectives.profit_target ? select("objectives.profit_basis", "Profit counts as", [["realized_net", "Closed trades after costs, with nothing open"], ["equity", "Equity, open profit included"]], "", "realized_net") : ""}
      ${number("objectives.trading_days", "Minimum trading days", "Simulated sessions with at least one filled entry.", "none")}${number("objectives.sessions", "Sessions to finish without failing", "Trading or not.", "none")}
      ${number("objectives.min_trades", "Minimum closed trades", "", "none")}${number("objectives.consistency_pct", "Consistency: most one session may contribute, %", "For example 40: no single session makes more than 40% of the total profit.", "none", "dec")}
      ${number("objectives.risk_compliance_pct", "Entries within the risk limit, %", "Needs a risk per trade limit.", "none", "dec")}${number("objectives.session_reviews", "Written session reviews", "", "none")}${check("objectives.reflection", "Finish with a short written reflection")}</div>
      <fieldset class="ch-fs"><legend>More phases (up to 2 more)</legend><p class="help jr-muted">Each phase starts with a new account and market, with the same rules.</p>${(cfg.extra_phases ?? []).map((p, i) => `<fieldset class="ch-fs"><legend>Phase ${i + 2}</legend><div class="ch-form">${text(`extra_phases.${i}.name`, "Name")}${amount(`extra_phases.${i}.profit_target`, "Profit target")}${number(`extra_phases.${i}.trading_days`, "Minimum trading days", "", "none")}${number(`extra_phases.${i}.max_days`, "Longest duration, sessions", "", "10")}</div><button type="button" class="jr-ibtn" data-rmphase="${i}">Remove phase ${i + 2}</button></fieldset>`).join("")}${(cfg.extra_phases ?? []).length < 2 ? '<div><button type="button" class="jr-ibtn addphase">Add a phase</button></div>' : ""}</fieldset>`,
    () => `<div class="ch-form"><fieldset class="ch-fs" data-f="trading.order_types"><legend>Allowed order types</legend>${ORDER_TYPES.map(([k, l]) => `<label class="ch-check"><input type="checkbox" data-ot="${k}"${!cfg.trading?.order_types || cfg.trading.order_types.includes(k) ? " checked" : ""}><span>${l}</span></label>`).join("")}<span class="help">Closing and protecting a position is always allowed.</span>${errHtml("trading.order_types", "chb-ot")}</fieldset>
      ${number("trading.max_trades_per_session", "Most entries per session")}${number("trading.max_consecutive_losses", "Stop after this many losses in a row", "No new trades until the next session.")}${number("trading.min_reward_risk", "Smallest planned reward for each unit of risk", "For example 1.5. Needs a stop and a target on each entry.", "no minimum", "dec")}
      ${text("trading.window_start", "New trades from (simulated UTC)", "24-hour time, for example 08:00. Leave both empty for the whole day.", 'placeholder="any time" data-k="opt"')}${text("trading.window_end", "New trades until (simulated UTC)", "", 'placeholder="any time" data-k="opt"')}
      ${number("trading.max_holding_minutes", "Longest time to hold a position, simulated minutes", "It is closed at the current price after that.")}${check("trading.no_overnight", "Close every position when a session ends")}</div>`,
    () => `<div class="ch-form">${number("max_days", "Longest duration, simulated sessions", `Up to ${o.max_days}. The attempt expires after that; it isn't counted as a broken rule.`, "10")}
      ${select("session_start_hour", "Sessions start at (simulated UTC)", Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, "0")}:00`]), "Daily limits reset then. Your own clock is never used.", 0, "int")}
      <fieldset class="ch-fs" data-f="speeds"><legend>Speeds you may use</legend>${[1, 10, 60, 120, 300, 600].map((s) => `<label class="ch-check"><input type="checkbox" data-speed="${s}"${(cfg.speeds ?? [60, 120, 300]).includes(s) ? " checked" : ""}><span>${s}x${s === 60 ? " (one simulated hour per minute)" : ""}</span></label>`).join("")}${errHtml("speeds", "chb-sp")}</fieldset>
      ${select("suspend", "Pausing", [["anytime", "At any time"], ["flat_only", "Only with nothing open"], ["never", "Never"]], "Paused means everything stands still, prices included.", "anytime")}
      ${select("offline", "When you close SOBA", [["pause_when_flat", "Pause if nothing is open; otherwise keep running"], ["continue", "Keep running"]], "The rules are enforced on the server for as long as the market runs, also while you're away.", "pause_when_flat")}</div>`,
    () => review(),
  ];

  function review() {
    if (!result?.valid) return `<p class="jr-warn">A few settings need attention before this can be saved:</p><ul>${(result?.errors ?? []).map((e) => `<li><button type="button" class="ch-link" data-step="${stepOf(e.path)}">${esc(STEPS[stepOf(e.path)])}</button>: ${esc(e.message)}</li>`).join("")}</ul>`;
    const d = result.detail;
    return `<p>This is what the server will enforce. ${editing ? "Saving makes a new version; earlier attempts keep theirs." : ""}</p>${result.warnings.map((w) => `<p class="jr-warn">${esc(w.message)}</p>`).join("")}
      ${d.phase_list.map((p, i) => `<h3 class="sec">${d.phase_list.length > 1 ? `Phase ${i + 1}: ` : ""}${esc(p.name)}</h3><div class="jr-ws-cols"><div class="jr-card"><h3>Account and market</h3><dl class="ch-facts"><dt>Balance</dt><dd>${esc(usd(p.balance))}</dd><dt>Leverage</dt><dd>up to ${p.leverage}x</dd><dt>Instruments</dt><dd>${esc(p.instruments.join(", "))}</dd><dt>Market</dt><dd>${esc(p.environment_text)}</dd><dt>Duration</dt><dd>${plural(p.max_days, "simulated session")} at most</dd></dl></div><div class="jr-card"><h3>Objectives</h3>${objectivesHtml(p.objectives)}</div></div><div class="ch-rules" style="margin-top:8px">${p.rules.map((r) => ruleHtml(r)).join("") || "<p>No restrictions.</p>"}</div>`).join("")}`;
  }

  // ------------------------------------------------------------------------------------ drawing
  function draw(focus = null) {
    chart?.destroy(); chart = null; uid = 0;
    const bad = new Set((result?.errors ?? []).map((e) => stepOf(e.path)));
    main.innerHTML = `<div class="ch-row"><h2 class="grow">${editing ? `Edit ${esc(cfg.name || "challenge")}` : "Create Custom Challenge"}</h2><button type="button" class="ch-link cancel">Cancel</button></div>
      ${start.not_copied?.length ? `<p class="jr-warn">Not carried over from the original, because the builder doesn't offer it: ${esc(start.not_copied.join("; "))}.</p>` : ""}
      <ol class="ch-steps" aria-label="Steps">${STEPS.map((s, i) => `<li><button type="button" data-step="${i}"${i === step ? ' aria-current="step"' : ""} class="${bad.has(i) ? "err" : ""}">${i + 1}. ${s}${bad.has(i) ? '<span class="sr"> (needs attention)</span> ✕' : ""}</button></li>`).join("")}</ol>
      <h3 class="sec stepname" tabindex="-1">Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}</h3><div class="stepbox" style="display:flex;flex-direction:column;gap:12px">${steps[step]()}</div>
      <p class="saveerr jr-small" role="alert" style="color:var(--bad-text)"></p>
      <div class="ch-row"><button type="button" class="jr-ibtn prev"${step ? "" : " disabled"}>Back</button><span class="grow jr-small jr-muted stat" role="status"></span>${step < STEPS.length - 1 ? '<button type="button" class="jr-btn next">Next</button>' : `<button type="button" class="jr-btn save"${result?.valid ? "" : " disabled"}>${editing ? "Save new version" : "Save challenge"}</button>`}</div>`;
    bind(); equivalents(); status();
    if (step === 3) drawPreview();
    if (focus) main.querySelector(focus)?.focus();
  }
  function status() {
    const n = result?.errors.length ?? 0;
    const el = main.querySelector(".stat");
    if (el) el.textContent = result === null ? "Checking…" : n ? `${plural(n, "setting")} to fix` : "All settings are valid";
  }
  function equivalents() {
    for (const el of main.querySelectorAll("[data-eqv]")) {
      const v = getPath(cfg, el.dataset.eqv);
      const e = v ? equivalent(v, cfg.account.balance) : "";
      el.textContent = e ? `= ${e} of ${el.dataset.of}${el.dataset.of === "the account" ? " at the start" : ""} (${usd(cfg.account.balance)})` : "";
    }
  }
  function goto(i) { step = Math.max(0, Math.min(STEPS.length - 1, i)); draw(".stepname"); main.scrollTop = 0; }

  function read(el) {
    const raw = el.value.trim(), k = el.dataset.k;
    if (k === "bool") return el.checked;
    if (raw === "" && el.tagName !== "SELECT" && (k || el.placeholder)) return null;
    if (k === "int") return /^-?\d+$/.test(raw) ? +raw : raw;
    return k === "dec" ? raw.replaceAll(",", "") : el.dataset.p === "account.balance" ? raw.replaceAll(",", "") : raw;
  }
  // Array items ("extra_phases.0.name") are rebuilt as arrays: setPath works on objects.
  const put = (path, value) => {
    const m = /^extra_phases\.(\d+)\.(.+)$/.exec(path);
    if (m) cfg = { ...cfg, extra_phases: cfg.extra_phases.map((p, i) => (i === +m[1] ? setPath(p, m[2], value) : p)) };
    else cfg = setPath(cfg, path, value);
    dirty = true;
  };
  const changed = (redraw = false) => { check_(redraw); equivalents(); };

  function bind() {
    const on = (s, ev, fn) => main.querySelectorAll(s).forEach((el) => el.addEventListener(ev, (e) => fn(el, e)));
    on("[data-step]", "click", (el) => goto(+el.dataset.step));
    on(".prev", "click", () => goto(step - 1)); on(".next", "click", () => goto(step + 1));
    on(".cancel", "click", () => ctx.show("custom"));
    on(".save", "click", save);
    on("[data-p]", "input", (el) => { if (el.type !== "checkbox" && el.tagName !== "SELECT") { put(el.dataset.p, read(el)); changed(); } });
    on("[data-p]", "change", (el) => { if (el.type === "checkbox" || el.tagName === "SELECT") { put(el.dataset.p, read(el)); redrawKeep(el); } });
    const amt = (path) => {
      const i = main.querySelector(`[data-amt="${CSS.escape(path)}"]`), u = main.querySelector(`[data-unit="${CSS.escape(path)}"]`), v = i.value.trim().replaceAll(",", "");
      const was = getPath(cfg, path);
      put(path, v === "" && i.dataset.opt === "true" ? null : { unit: u.value, value: v });
      return !was !== !getPath(cfg, path);
    };
    on("[data-amt]", "input", (el) => { amt(el.dataset.amt); changed(); });
    on("[data-amt]", "change", (el) => { if (el.dataset.amt === "objectives.profit_target") redrawKeep(el); });
    on("[data-unit]", "change", (el) => { amt(el.dataset.unit); changed(); });
    on("[data-limit]", "change", (el) => { put(`risk.${el.dataset.limit}`, el.checked ? { limit: { unit: "pct", value: el.dataset.limit === "daily_loss" ? "2" : "5" } } : null); redrawKeep(el, `[data-limit="${el.dataset.limit}"]`); });
    on("[data-sym]", "change", (el) => {
      const l = cfg.market.instruments.filter((s) => s !== el.dataset.sym);
      put("market.instruments", el.checked ? [...l, el.dataset.sym] : l);
      if (!el.checked && getPath(cfg, `risk.max_quantity.${el.dataset.sym}`)) put(`risk.max_quantity.${el.dataset.sym}`, null);
      redrawKeep(el, `[data-sym="${el.dataset.sym}"]`);
    });
    on("[data-ot]", "change", () => { const l = [...main.querySelectorAll("[data-ot]:checked")].map((x) => x.dataset.ot); put("trading.order_types", l.length === ORDER_TYPES.length ? null : l); changed(); });
    on("[data-speed]", "change", () => { put("speeds", [...main.querySelectorAll("[data-speed]:checked")].map((x) => +x.dataset.speed)); changed(); });
    on("[data-story]", "click", (el) => { story = el.dataset.story; main.querySelectorAll("[data-story]").forEach((b) => b.setAttribute("aria-pressed", String(b === el))); check_(); });
    on(".addphase", "click", () => { put("extra_phases", [...(cfg.extra_phases ?? []), { name: `Phase ${(cfg.extra_phases ?? []).length + 2}`, max_days: 10, ...(cfg.objectives.profit_target ? { profit_target: cfg.objectives.profit_target } : {}), trading_days: cfg.objectives.trading_days ?? 2 }]); check_(true); draw(); });
    on("[data-rmphase]", "click", (el) => { put("extra_phases", cfg.extra_phases.filter((_, i) => i !== +el.dataset.rmphase)); check_(true); draw(); });
    on(".use", "click", async () => {
      try { const b = await api.builder(main.querySelector(".base").value); if (dead) return; const name = cfg.name; cfg = structuredClone(b.config); if (dirty && name) cfg.name = name; start.not_copied = b.not_copied; result = null; draw(); check_(); }
      catch (e) { ctx.say(e.message, "warn"); }
    });
  }
  /** Redraw the step (fields appear or disappear) and put the focus back where it was. */
  function redrawKeep(el, sel) {
    const s = sel ?? (el.dataset.p ? `[data-p="${CSS.escape(el.dataset.p)}"]` : `[data-amt="${CSS.escape(el.dataset.amt)}"]`);
    draw(s); check_();
  }

  // --------------------------------------------------------------------------------- checking
  function check_(redraw = false) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const bal = /^\d+(\.\d+)?$/.test(cfg.account.balance) ? cfg.account.balance : "0";
        const r = await api.validate(cfg, previewPaths(bal)[story].path);
        if (dead || my !== seq) return;
        result = r;
        if (redraw || step === STEPS.length - 1) draw(); else marks();
        if (step === 3) drawPreview();
      } catch (e) { if (!dead && my === seq) main.querySelector(".stat").textContent = e.message; }
    }, 250);
  }
  /** Update messages in place, so typing isn't interrupted. */
  function marks() {
    for (const f of main.querySelectorAll("[data-f]")) {
      const l = err(f.dataset.f), e = f.querySelector(":scope > .err");
      if (e) e.innerHTML = l.map((x) => `✕ ${esc(x.message)}`).join("<br>");
      f.querySelector("[data-p], [data-amt]")?.toggleAttribute?.("aria-invalid", !!l.length && !f.matches("fieldset"));
      const inp = f.matches("fieldset") ? null : f.querySelector("[data-p], [data-amt]");
      if (inp) { if (l.length) inp.setAttribute("aria-invalid", "true"); else inp.removeAttribute("aria-invalid"); }
    }
    const bad = new Set(result.errors.map((e) => stepOf(e.path)));
    main.querySelectorAll(".ch-steps button").forEach((b) => b.classList.toggle("err", bad.has(+b.dataset.step)));
    // An error that belongs to no visible field still has to be said on this step.
    const here = result.errors.filter((e) => stepOf(e.path) === step && ![...main.querySelectorAll("[data-f]")].some((f) => e.path === f.dataset.f || e.path.startsWith(`${f.dataset.f}.`)));
    main.querySelector(".saveerr").textContent = here.map((e) => e.message).join(". ");
    status();
  }

  function drawPreview() {
    const box = main.querySelector(".pv"), txt = main.querySelector(".pvt");
    if (!box) return;
    if (!result?.simulation) { box.innerHTML = '<p class="jr-muted">The preview appears when the settings are valid.</p>'; chart = null; txt.textContent = ""; return; }
    const sim = result.simulation, H = 3_600_000, rules = result.detail.phase_list[0].rules.filter((r) => sim[0].floors[r.id] !== undefined);
    const data = {
      points: sim.map((p, i) => ({ t: i * H, equity: p.equity, low: p.equity, high: p.equity, balance: p.equity, peak: p.equity, floors: p.floors })), rules, target: null,
      sessions: sim.flatMap((p, i) => (p.boundary ? [{ n: 1, start: 0, end: i * H }] : [])),
      breaches: [...new Map(sim.flatMap((p, i) => p.breached.map((id) => [id, { t: i * H, rule_id: id, title: rules.find((r) => r.id === id)?.title ?? id, equity: p.equity, threshold: p.floors[id] }])).reverse()).values()],
    };
    if (!rules.length) { box.innerHTML = '<p class="jr-muted">Switch on an account limit to see its threshold.</p>'; chart = null; txt.textContent = ""; return; }
    box.innerHTML = "";
    chart?.destroy();
    chart = equityChart(box, data, { height: 220 });
    box.querySelectorAll('[data-s="balance"],[data-s="peak"]').forEach((b) => { if (b.getAttribute("aria-pressed") === "true") b.click(); });
    const last = sim.at(-1);
    txt.textContent = rules.map((r) => { const b = data.breaches.find((x) => x.rule_id === r.id); return `${r.title}: starts at ${usd(sim[0].floors[r.id])}, ends at ${usd(last.floors[r.id])}${b ? `. On this path it breaks when equity is ${usd(b.equity)}` : ". Not broken on this path"}.`; }).join(" ");
  }

  async function save() {
    const b = main.querySelector(".save");
    b.disabled = true;
    try { const t = editing ? await api.updateTemplate(editing, cfg) : await api.createTemplate(cfg); ctx.show("challenge", t.id); }
    catch (e) { if (e.errors) { result = { ...result, valid: false, errors: e.errors }; draw(); } main.querySelector(".saveerr").textContent = e.message; b.disabled = false; }
  }

  draw(); check_();
  return { destroy() { dead = true; clearTimeout(timer); chart?.destroy(); } };
}
