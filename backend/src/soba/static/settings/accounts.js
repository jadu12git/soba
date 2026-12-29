// Virtual accounts and the risk rules of each one. Both live in the broker on the server, which
// checks every change; this only shows them, asks, and says what will happen first.

import { esc } from "../marketwatch/ui.js";
import { openDialog } from "../journal/ui.js";
import { realTime } from "../format.js";

export const money = (x) => { const n = +x; return `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
export const TYPE = { practice: "Practice", challenge: "Challenge", competition: "Competition", lab: "Academy lab" };
const kind = (a) => (a.market?.startsWith("prc-") ? "Practice market" : TYPE[a.type] ?? a.type);
const LEVERAGES = [1, 2, 5, 10, 20, 30, 50, 100];

export async function accountsPanel(el, env) {
  const { app, req, say } = env, tc = app.trading.client;
  let list = [], showOld = false;
  const load = async () => { list = (await req("GET", "/v1/accounts")).accounts; draw(); };
  const own = (a) => a.type === "practice";
  function draw() {
    if (!el.isConnected) return;
    const live = list.filter((a) => a.status === "active"), old = list.filter((a) => a.status !== "active");
    const row = (a) => {
      const now = a.id === app.trading.accountId, can = own(a) && !a.market.startsWith("prc-");
      return `<div class="st-item${now ? " now" : ""}" data-id="${esc(a.id)}"><div class="grow"><b>${esc(a.name)}</b> <span class="st-tag">${esc(kind(a))}</span>${now ? ' <span class="st-tag">On screen</span>' : ""}<br>
        <small>Equity ${money(a.equity)}, balance ${money(a.balance)}, leverage 1:${a.leverage}${a.open_positions ? `, ${a.open_positions} open` : ""}. ${app.state.markets[a.market] ? `${esc(app.state.markets[a.market].name)}. ` : ""}Made on ${esc(realTime(a.created_at, "day"))}</small></div>
        ${a.status === "active" ? `${can && !now ? '<button type="button" class="jr-btn" data-a="use">Use</button>' : ""}${own(a) ? `<button type="button" class="jr-ibtn" data-a="risk">Risk rules</button><button type="button" class="jr-ibtn" data-a="name">Rename</button>${can ? '<button type="button" class="jr-ibtn" data-a="reset">Reset</button><button type="button" class="jr-ibtn" data-a="archive">Archive</button>' : ""}` : '<small class="st-small">Has its own rules</small>'}` : can && a.status === "archived" ? '<button type="button" class="jr-ibtn" data-a="unarchive">Bring back</button>' : ""}
        <button type="button" class="jr-ibtn" data-a="csv">Trades (CSV)</button></div>`;
    };
    el.innerHTML = `<div class="st-list">${live.map(row).join("") || '<p class="ch-empty">No account yet. It is made when you open the chart.</p>'}</div>
      <div class="st-btns"><button type="button" class="jr-btn" data-a="new">New practice account</button>${old.length ? `<button type="button" class="jr-ibtn" data-a="old" aria-expanded="${showOld}">${showOld ? "Hide" : "Show"} archived and finished (${old.length})</button>` : ""}</div>
      ${showOld ? `<div class="st-list">${old.map(row).join("")}</div>` : ""}
      <p class="st-small">All money here is virtual. Challenge and competition accounts can't be reset, renamed or given other rules: everybody has the same conditions there.</p>`;
  }
  el.onclick = async (e) => {
    const b = e.target.closest("button[data-a]"), a = list.find((x) => x.id === b?.closest("[data-id]")?.dataset.id), act = b?.dataset.a;
    if (!act) return;
    try {
      if (act === "new") return createDialog(env, load);
      if (act === "old") { showOld = !showOld; return draw(); }
      if (act === "risk") return env.go({ panel: "risk", arg: a.id });
      if (act === "reset") return resetAccount(env, a, load);
      if (act === "csv") return await env.download(`/v1/accounts/${a.id}/trades.csv`, "GET", `soba-trades-${a.id}.csv`);
      if (act === "name") return openDialog("Rename the account", `<label class="f">Name<input type="text" name="n" maxlength="60" value="${esc(a.name)}"></label>`, { async onOk(r) { await req("PUT", `/v1/accounts/${a.id}/name`, { name: r.querySelector("[name=n]").value }); await app.trading.resync(); await load(); } });
      b.disabled = true;
      if (act === "use") {
        tc.useAccount(a.market, a.id);
        if (app.state.market === a.market) await app.trading.reload(); else await app.openMarket(a.market);
        say(`You trade with ${a.name} now.`);
      } else {
        if (act === "archive" && a.id === app.trading.accountId) { b.disabled = false; return openDialog(`Archive ${a.name}?`, "<p>It is the account on screen. Another practice account of this market is used after that, or a new one is made. Nothing is deleted, and you can bring it back.</p>", { okLabel: "Archive", async onOk() { await req("PUT", `/v1/accounts/${a.id}/archived`, { archived: true }); tc.useAccount(a.market, undefined); await app.trading.reload(); await load(); } }); }
        await req("PUT", `/v1/accounts/${a.id}/archived`, { archived: act === "archive" });
        say(act === "archive" ? `${a.name} is archived. Its records stay.` : `${a.name} is back.`);
      }
      await load();
    } catch (x) { say(x.message, "warn"); b.disabled = false; }
  };
  await load();
}

function createDialog(env, after) {
  const { app, req } = env, markets = Object.values(app.state.markets).filter((m) => !m.practice && !m.challenge && !m.competition);
  openDialog("New practice account", `<label class="f">Name<input type="text" name="name" maxlength="60" value="Practice account"></label>
    <label class="f">Market<select name="market">${markets.map((m) => `<option value="${esc(m.id)}"${m.id === app.state.home ? " selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
    <label class="f">Virtual starting balance (USD)<input name="balance" inputmode="decimal" value="10000"></label>
    <label class="f">Leverage<select name="leverage">${LEVERAGES.map((l) => `<option${l === 20 ? " selected" : ""} value="${l}">1:${l}</option>`).join("")}</select></label>
    <p class="st-small">Between $100 and $10,000,000. Higher leverage needs less margin for a trade, so losses can grow faster.</p>`, {
    okLabel: "Create and use it", async onOk(r) {
      const v = (n) => r.querySelector(`[name=${n}]`).value.trim(), market = v("market");
      const s = await req("POST", "/v1/accounts", { market, name: v("name"), initial_balance: v("balance").replaceAll(",", ""), leverage: +v("leverage") });
      app.trading.client.useAccount(market, s.account.id);
      if (app.state.market === market) await app.trading.reload(); else await app.openMarket(market);
      env.say(`${s.account.name} is ready.`); await after();
    },
  });
}

/** Reset: what is lost, what stays, then the word "reset". */
export async function resetAccount(env, account, after) {
  const { req, app } = env, a = (await req("GET", `/v1/accounts/${account.id}`)).account;
  openDialog(`Reset ${a.name}?`, `<div class="st-box warn">This can't be undone.</div>
    <table class="st-tab"><tbody><tr><th scope="row">Balance</th><td>${money(a.balance)}</td><td>starts again with the amount below</td></tr>
    <tr><th scope="row">Open positions</th><td>${a.open_positions}</td><td>${a.open_positions ? `close at the latest price (now ${money(a.unrealized_pnl)})` : "nothing to close"}</td></tr>
    <tr><th scope="row">Waiting orders</th><td>${a.working_orders}</td><td>are cancelled</td></tr>
    <tr><th scope="row">Closed trades</th><td>period ${a.period_number}</td><td>stay in the history, the journal and the analytics</td></tr>
    <tr><th scope="row">Risk rules</th><td></td><td>stay as they are</td></tr>
    <tr><th scope="row">Challenges, competitions</th><td></td><td>are not touched</td></tr></tbody></table>
    <label class="f" style="margin-top:10px">New balance (USD)<input name="bal" inputmode="decimal" value="${esc(String(+a.initial_balance))}"></label>
    <label class="f">Leverage<select name="lev">${LEVERAGES.map((l) => `<option value="${l}"${l === +a.leverage ? " selected" : ""}>1:${l}</option>`).join("")}</select></label>
    <label class="f">Type RESET to confirm<input name="sure" autocomplete="off" autocapitalize="characters"></label>`, {
    okLabel: "Reset the account", async onOk(r) {
      const v = (n) => r.querySelector(`[name=${n}]`).value.trim();
      if (v("sure").toUpperCase() !== "RESET") throw new Error("Type RESET in the last box to confirm.");
      await app.trading.resetAccount(a.id, { initial_balance: v("bal").replaceAll(",", ""), leverage: +v("lev") });
      env.say(`${a.name} starts again with ${money(v("bal").replaceAll(",", ""))}. Your earlier trades are kept.`); await after?.();
    },
  });
}

// --------------------------------------------------------------------------------------- risk rules
/** Rule -> its fields: [name in the API, kind, unit, extra]. */
export const FIELDS = {
  risk_per_trade: [["max_risk_pct", "dec", "% of equity"]], open_risk: [["max_open_risk_pct", "dec", "% of equity"]],
  daily_loss: [["max_daily_loss", "dec", "USD"], ["daily_loss_basis", "pick", [["realized", "Closed trades only"], ["equity", "With open positions"]]]],
  drawdown: [["max_drawdown", "dec", "USD"], ["drawdown_type", "pick", [["static", "From the starting balance"], ["trailing", "From the highest equity"]]]],
  positions: [["max_positions", "int", "positions"]], leverage: [["max_leverage", "int", "x equity"]], exposure: [["max_exposure_per_instrument", "dec", "USD"]],
  trades_per_day: [["max_trades_per_day", "int", "a day"]], stop_loss: [["require_stop_loss", "on"]],
  cooldown: [["cooldown_minutes", "int", "minutes of market time"], ["cooldown_loss", "dec", "USD loss or more (empty: any loss)"]],
  plan: [["require_plan", "on"]], review: [["require_review", "on"]],
};
/** Discipline Mode: a careful starting point, sized to the account. Each number can be changed. */
export function discipline(a) {
  const pct = (p) => String(Math.max(1, Math.round((+a.equity * p) / 100)));
  return {
    values: { max_risk_pct: "1", max_open_risk_pct: "3", max_daily_loss: pct(3), daily_loss_basis: "equity", max_drawdown: pct(10), drawdown_type: "trailing", max_positions: 3, max_trades_per_day: 10, require_stop_loss: true, cooldown_minutes: 30, require_plan: true },
    modes: { risk_per_trade: "enforce", open_risk: "enforce", daily_loss: "enforce", drawdown: "enforce", positions: "enforce", trades_per_day: "enforce", stop_loss: "enforce", cooldown: "enforce", plan: "warn" },
  };
}
/** "3" for the daily loss -> "3 USD"; rules without a number say nothing more. */
export const limitText = (r) => { const [, kind, unit] = FIELDS[r.id]?.[0] ?? []; return kind === "on" || !kind ? "" : `${r.limit}${unit.startsWith("%") || unit.startsWith("x ") ? "" : " "}${unit}`; };
const MODES = [["off", "Off"], ["warn", "Warn me"], ["enforce", "Refuse the order"]];

/** The form -> what is sent. Throws in words. A rule that is on needs its number. */
export function collect(rules, read) {
  const body = { modes: {} };
  for (const r of rules) {
    const mode = read(`mode_${r.id}`);
    body.modes[r.id] = mode;
    for (const [name, k] of FIELDS[r.id] ?? []) {
      const raw = String(read(name) ?? "").trim().replaceAll(",", "");
      if (k === "on") { body[name] = mode !== "off"; continue; }
      if (k === "pick") { body[name] = raw; continue; }
      if (raw === "") { if (mode !== "off" && name === FIELDS[r.id][0][0]) throw new Error(`${r.title}: enter a limit, or switch the rule off.`); body[name] = null; continue; }
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0 || (k === "int" && !Number.isInteger(n))) throw new Error(`${r.title}: enter ${k === "int" ? "a whole number" : "a number"} above 0.`);
      body[name] = k === "int" ? n : raw;
    }
  }
  return body;
}

export async function riskPanel(el, env, arg) {
  const { req, app, say } = env;
  const accounts = (await req("GET", "/v1/accounts")).accounts.filter((a) => a.status === "active");
  if (!accounts.length) { el.innerHTML = '<p class="ch-empty">You have no account yet.</p>'; return; }
  let a = accounts.find((x) => x.id === arg) ?? accounts.find((x) => x.id === app.trading.accountId) ?? accounts[0], status = null, form = null;
  async function load() {
    status = await req("GET", `/v1/accounts/${a.id}/risk`);
    form = { ...a.risk_settings, modes: { ...a.risk_modes } };
    draw();
  }
  function draw(message = "") {
    if (!el.isConnected) return;
    const locked = status.locked;
    el.innerHTML = `<div class="st-f"><label>Account<select name="acc">${accounts.map((x) => `<option value="${esc(x.id)}"${x.id === a.id ? " selected" : ""}>${esc(x.name)} (${esc(kind(x))})</option>`).join("")}</select></label></div>
      ${locked ? `<div class="st-box warn">This account belongs to a ${esc(kind(a).toLowerCase())}. Its own rules apply and your personal rules can't change them.</div>` : `
      <div class="st-box">Your own rules protect you from yourself. The server checks them before it accepts a new order. <b>Closing or making a position smaller, and stop losses, always work</b>, whatever is set here.</div>
      <div class="st-btns"><button type="button" class="jr-btn ghost" data-a="disc">Fill in Discipline Mode</button><button type="button" class="jr-ibtn" data-a="off">Switch all off</button><small class="st-small">Discipline Mode is a set of careful limits. You see it and can change it before anything is saved.</small></div>`}
      ${status.rules.map((r) => { const m = form.modes[r.id] ?? "off"; return `<div class="st-row" data-rule="${r.id}"><div class="st-txt"><div class="st-l">${esc(r.title)}${r.exceeded && m !== "off" ? '<span class="st-tag" style="color:var(--warn-text)">Over the limit now</span>' : ""}</div><div class="st-d">${esc(r.definition)}<br>${esc(r.includes)}${r.current !== null && r.current !== undefined ? ` <b>Now: ${esc(r.current)}</b>` : ""}</div></div>
        <div class="st-c" style="flex-direction:column;align-items:flex-end"><select name="mode_${r.id}" aria-label="${esc(r.title)}: what happens"${locked ? " disabled" : ""}>${MODES.map(([k, l]) => `<option value="${k}"${k === m ? " selected" : ""}>${l}</option>`).join("")}</select>
        ${(FIELDS[r.id] ?? []).filter(([, k]) => k !== "on").map(([n, k, u]) => (k === "pick" ? `<select name="${n}" aria-label="${esc(r.title)}: measured"${locked ? " disabled" : ""}>${u.map(([x, l]) => `<option value="${x}"${x === form[n] ? " selected" : ""}>${l}</option>`).join("")}</select>` : `<span class="st-num"><input type="text" inputmode="decimal" style="width:90px" name="${n}" value="${esc(form[n] ?? "")}" aria-label="${esc(r.title)}: ${esc(u)}"${locked ? " disabled" : ""}><span class="u">${esc(u)}</span></span>`)).join("")}</div></div>`; }).join("")}
      <p class="st-e bad err" role="alert">${esc(message)}</p>
      ${locked ? "" : '<div class="st-btns"><button type="button" class="jr-btn" data-a="preview">Preview and save</button></div>'}`;
  }
  const keep = () => { for (const x of el.querySelectorAll("[data-rule] [name]")) { if (x.name.startsWith("mode_")) form.modes[x.name.slice(5)] = x.value; else form[x.name] = x.value; } };
  el.onchange = (e) => { if (e.target.name === "acc") { a = accounts.find((x) => x.id === e.target.value); load().catch((x) => say(x.message, "warn")); } else keep(); };
  el.onclick = async (e) => {
    const act = e.target.closest("button[data-a]")?.dataset.a;
    if (!act) return;
    keep();
    if (act === "disc") { const d = discipline(a); form = { ...form, ...d.values, modes: { ...form.modes, ...d.modes } }; draw("Not saved yet. Look at the limits, then choose Preview and save."); }
    else if (act === "off") { form.modes = Object.fromEntries(status.rules.map((r) => [r.id, "off"])); draw("Not saved yet."); }
    else {
      let body;
      try { body = collect(status.rules, (n) => (n.startsWith("mode_") ? form.modes[n.slice(5)] : form[n])); } catch (x) { el.querySelector(".err").textContent = x.message; return; }
      try {
        const p = await req("POST", `/v1/accounts/${a.id}/risk/preview`, body), before = new Map(status.rules.map((r) => [r.id, r]));
        const on = p.rules.filter((r) => r.mode !== "off" || before.get(r.id).mode !== "off");
        openDialog("What changes", `<p>For <b>${esc(a.name)}</b>, from the next order on.</p>${on.length ? `<table class="st-tab"><thead><tr><th scope="col">Rule</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Now</th></tr></thead><tbody>${on.map((r) => { const b = before.get(r.id), t = (x) => (x.mode === "off" ? "Off" : `${MODES.find(([k]) => k === x.mode)[1]}${x.limit && limitText(x) ? `, ${esc(limitText(x))}` : ""}`); return `<tr><th scope="row">${esc(r.title)}</th><td>${t(b)}</td><td>${t(r)}</td><td>${esc(r.current ?? "")}${r.exceeded && r.mode !== "off" ? `<br><b>${r.mode === "enforce" ? "New positions are refused now" : "You would be warned now"}</b>` : ""}</td></tr>`; }).join("")}</tbody></table>` : "<p>All rules are off.</p>"}
          <p class="st-small">You can still close positions, make them smaller and set stop losses. You can change the rules again at any time; each change is written to the security history.</p>`, {
          okLabel: "Save these rules", async onOk() {
            const s = await req("PUT", `/v1/accounts/${a.id}/risk-settings`, { ...body, if_version: a.risk_version });
            Object.assign(a, s.account ?? s); await app.trading.resync(); await load(); say("Your risk rules are saved. The server applies them now.");
          },
        });
      } catch (x) { el.querySelector(".err").textContent = x.code === "conflict" || x.status === 409 ? `${x.message}` : x.message; }
    }
  };
  await load();
}
