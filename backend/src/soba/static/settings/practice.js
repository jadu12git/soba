// Your own practice markets in the browser: opening one, its clock and the bar above the chart.
// Only a market of your own has speed, pause and steps; the server has no such call for others.

import { esc } from "../marketwatch/ui.js";
import { chartTime } from "../format.js";
import { openDialog } from "../journal/ui.js";

const KEEP = "soba.practice.v1";
/** A step goes to the next tick, or to the moment the present candle of that length closes. */
export const STEP_NAME = { tick: "Next tick", "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h" };
export const speedName = (s) => (+s === 1 ? "1x (real time)" : `${s}x`);

export function createPractice({ req, app, store, say, storage = globalThis.localStorage }) {
  let markets = [], options = null, busy = false;
  const subs = new Set();
  const bar = document.createElement("div");
  bar.id = "practice-bar"; bar.hidden = true; bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Practice market");
  document.querySelector(".workspace").before(bar);
  const tell = () => { render(); for (const fn of [...subs]) fn(); };
  const put = (m) => { markets = markets.some((x) => x.id === m.id) ? markets.map((x) => (x.id === m.id ? m : x)) : [m, ...markets]; tell(); return m; };
  const current = () => markets.find((m) => m.id === app.state.market) ?? null;
  const keep = (id) => { try { if (id) storage?.setItem(KEEP, id); else storage?.removeItem(KEEP); } catch { /* private mode */ } };

  async function act(fn) {
    if (busy) return null;
    busy = true; render();
    try { return await fn(); } catch (e) { say(e.message, "warn"); return null; } finally { busy = false; render(); }
  }
  function render() {
    const m = current(), had = bar.contains(document.activeElement) ? document.activeElement.dataset.a : null;
    bar.hidden = !m;
    if (!m) return;
    const ended = m.status !== "active";
    bar.innerHTML = `<b>${esc(m.name)}</b><span class="st-small">Your own practice market${ended ? ", ended" : m.paused ? ", paused" : ""}</span>` +
      (ended ? "" : `<button type="button" class="jr-ibtn" data-a="pause" aria-pressed="${m.paused}">${m.paused ? "▶ Continue" : "❚❚ Pause"}</button>
      <label class="spd">Speed <select data-a="speed">${(options?.speeds ?? [m.speed]).map((s) => `<option value="${s}"${+s === +m.speed ? " selected" : ""}>${speedName(s)}</option>`).join("")}</select></label>
      <span class="steps" role="group" aria-label="Move the paused market forward, until a candle of this length closes">${m.paused ? "Forward to the close of: " + (options?.steps ?? []).map((s) => `<button type="button" class="jr-ibtn" data-a="step-${s}" title="${s === "tick" ? "One price change" : `Until the ${s} candle closes`}">${STEP_NAME[s]}</button>`).join("") : ""}</span>`) +
      `<span class="grow"></span><button type="button" class="jr-ibtn" data-a="leave">Back to the shared market</button>`;
    for (const x of bar.querySelectorAll("button, select")) x.disabled = busy;
    if (had) bar.querySelector(`[data-a="${had}"]`)?.focus();
  }
  bar.addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a, m = current();
    if (!a || !m) return;
    if (a === "leave") api.leave();
    else if (a === "pause") api.control(m.id, { paused: !m.paused });
    else if (a.startsWith("step-")) act(async () => put(await req("POST", `/v1/practice/markets/${m.id}/step`, { unit: a.slice(5) })));
  });
  bar.addEventListener("change", (e) => { if (e.target.dataset.a === "speed") api.control(current().id, { speed: +e.target.value }); });

  const api = {
    current, bar,
    onChange(fn) { subs.add(fn); return () => subs.delete(fn); },
    get markets() { return markets; }, get options() { return options; },
    label: () => (current() ? "Practice market" : null),
    async load() { const [o, l] = await Promise.all([options ?? req("GET", "/v1/practice/options"), req("GET", "/v1/practice/markets")]); options = o; markets = l.markets; tell(); return markets; },
    /** After a restart of the server a saved market is built again as soon as you are back: wait for it. */
    async ready(id) {
      for (let i = 0; ; i++) {
        const m = markets.find((x) => x.id === id);
        if (!m?.loading) return m;
        if (i > 80) throw new Error("This market takes too long to come back. Try again in a minute.");
        await new Promise((r) => setTimeout(r, 750)); await api.load();
      }
    },
    async open(id) {
      if (!options) await api.load();
      const m = await api.ready(id);
      if (!m) throw new Error("This market doesn't exist any more.");
      await app.openMarket(id, { name: m.name, practice: true });
      keep(id); tell();
    },
    async leave() { keep(null); await app.openMarket(app.state.home); tell(); },
    async create(body) { const m = put(await req("POST", "/v1/practice/markets", body)); await api.open(m.id); return m; },
    control: (id, patch) => act(async () => { await api.ready(id); return put(await req("PATCH", `/v1/practice/markets/${id}`, patch)); }),
    /** Another market of the same kind: same choices, new random numbers. The old one ends. */
    async again(m) {
      const a = await api.account(m);
      await api.end(m.id, true);
      return api.create({ name: m.name, scenario: m.blind ? "surprise" : m.scenario, difficulty: m.difficulty, instruments: m.instruments, history_days: m.history_days, speed: m.speed, initial_balance: a?.initial_balance ?? "10000", leverage: a?.leverage ?? 20 });
    },
    account: async (m) => (await req("GET", "/v1/accounts")).accounts.find((x) => m.accounts.includes(x.id)) ?? null,
    async end(id, stay = false) { await api.ready(id); const m = put(await req("POST", `/v1/practice/markets/${id}/end`)); if (app.state.market === id && !stay) await api.leave(); return m; },
    /** After a reload: the practice market you were in. */
    async restore() {
      let id = null; try { id = storage?.getItem(KEEP); } catch { /* private mode */ }
      if (!id || app.state.market !== app.state.home) return;
      try { await api.load(); if (markets.some((m) => m.id === id && m.status === "active")) await api.open(id); else keep(null); } catch (e) { say(`Your practice market could not be opened: ${e.message}`, "warn"); }
    },
    /** The chart shows another market now (a challenge, a shared one). */
    moved: () => tell(),
  };
  return api;
}

const usd = (x) => `$${(+x).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** Settings > Market Simulation > Your practice markets. */
export async function practicePanel(el, env) {
  const { practice, store, say } = env;
  await practice.load();
  const draw = () => {
    if (!el.isConnected) return;
    const live = practice.markets.filter((m) => m.status === "active"), old = practice.markets.filter((m) => m.status !== "active").slice(0, 10);
    const name = (m) => practice.options.scenarios.find((s) => s.id === m.scenario)?.name ?? "Hidden until the end";
    el.innerHTML = `<p class="st-small">Shared markets, challenges and competitions run at one speed for everybody. Here the market is yours alone, so its speed can't give anybody an advantage. Results stay apart from rankings.</p>
      <div class="st-list">${live.map((m) => `<div class="st-item${m.id === practice.current()?.id ? " now" : ""}" data-id="${m.id}"><div class="grow"><b>${esc(m.name)}</b> ${m.loading ? '<span class="st-tag">Coming back</span>' : m.paused ? '<span class="st-tag">Paused</span>' : `<span class="st-tag">${speedName(m.speed)}</span>`}<br><small>${esc(name(m))}, ${esc(practice.options.difficulties.find((d) => d.id === m.difficulty)?.name)}, ${m.instruments.length} instrument${m.instruments.length === 1 ? "" : "s"}. Market time ${esc(chartTime(m.sim, "full"))}</small></div>
        <button type="button" class="jr-btn" data-a="open">${m.id === practice.current()?.id ? "On screen" : "Open"}</button><button type="button" class="jr-ibtn" data-a="pause">${m.paused ? "Continue" : "Pause"}</button><button type="button" class="jr-ibtn" data-a="again">New one like this</button><button type="button" class="jr-ibtn" data-a="end">End</button></div>`).join("") || '<p class="ch-empty">You have no practice market yet.</p>'}</div>
      <div class="st-btns"><button type="button" class="jr-btn" data-a="new"${live.length >= practice.options.max_live ? " disabled" : ""}>New practice market</button>${live.length >= practice.options.max_live ? `<small class="st-small">You can run ${practice.options.max_live} at a time. End one first.</small>` : ""}</div>
      ${old.length ? `<h3>Ended</h3><div class="st-list">${old.map((m) => `<div class="st-item"><div class="grow"><b>${esc(m.name)}</b><br><small>${esc(name(m))}, ${esc(practice.options.difficulties.find((d) => d.id === m.difficulty)?.name)}. Its trades stay in the journal and the analytics.</small></div></div>`).join("")}</div>` : ""}`;
  };
  const run = async (b, fn) => { b.disabled = true; try { await fn(); } catch (e) { say(e.message, "warn"); } finally { b.disabled = false; draw(); } };
  el.onclick = (e) => {
    const b = e.target.closest("button[data-a]"), m = practice.markets.find((x) => x.id === b?.closest("[data-id]")?.dataset.id);
    if (!b) return;
    if (b.dataset.a === "new") newMarket(env);
    else if (b.dataset.a === "open") run(b, async () => { await practice.open(m.id); env.close(); });
    else if (b.dataset.a === "pause") run(b, () => practice.control(m.id, { paused: !m.paused }));
    else if (b.dataset.a === "end" || b.dataset.a === "again") endDialog(env, m, b.dataset.a === "again");
  };
  draw();
  const off = practice.onChange(draw);
  return { destroy: off };
}

async function endDialog(env, m, again) {
  const a = await env.practice.account(m).catch(() => null);
  openDialog(again ? "Start a new market like this one?" : `End ${m.name}?`, `<p>${again ? "The new market has the same scenario, difficulty and speed, but new random prices: nobody can know them. This one ends." : "This market stops for good."}</p>
    ${a ? `<ul><li>${a.open_positions ? `${a.open_positions} open position${a.open_positions === 1 ? " closes" : "s close"} at the current price.` : "Nothing is open."}</li><li>${a.working_orders} waiting order${a.working_orders === 1 ? " is" : "s are"} cancelled.</li><li>The account (${usd(a.equity)} virtual) is closed; its trades stay in the journal and the analytics.</li></ul>` : ""}`,
  { okLabel: again ? "End it and start a new one" : "End this market", async onOk() { if (again) { await env.practice.again(m); env.close(); } else await env.practice.end(m.id); env.say(again ? "Your new market is ready." : `${m.name} has ended.`); } });
}

/** A new market: scenario, difficulty, instruments, speed and virtual balance. */
export async function newMarket(env) {
  const { practice, store } = env;
  if (!practice.options) await practice.load();
  const o = practice.options, get = store.get, want = get("simulation.blind") ? "surprise" : get("simulation.scenario");
  const pick = (name, list, v, about) => `<label class="f">${name}<select name="${about}">${list.map((x) => `<option value="${x.id}"${x.id === v ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select><small class="jr-small jr-muted" data-about="${about}"></small></label>`;
  const { root } = openDialog("New practice market", `<div class="st-f"><label class="f">Name<input type="text" name="name" maxlength="60" value="Practice market"></label>
    <div class="two">${pick("Scenario", o.scenarios, want, "scenario")}${pick("Difficulty", o.difficulties, get("simulation.difficulty"), "difficulty")}</div>
    <fieldset style="border:1px solid var(--bg6);border-radius:8px"><legend class="jr-small">Instruments (up to ${o.max_instruments})</legend><div class="st-multi">${o.instruments.map((i, n) => `<label class="ck"><input type="checkbox" name="i_${i.symbol}"${n < 2 ? " checked" : ""}> ${esc(i.symbol)}</label>`).join("")}</div></fieldset>
    <div class="two"><label class="f">Speed<select name="speed">${o.speeds.map((s) => `<option value="${s}"${+s === +get("simulation.speed") ? " selected" : ""}>${speedName(s)}</option>`).join("")}</select></label>
    <label class="f">History on the chart<select name="history_days">${o.history_days.map((d) => `<option value="${d}"${+d === +get("simulation.history_days") ? " selected" : ""}>${d} day${d === 1 ? "" : "s"}</option>`).join("")}</select></label>
    <label class="f">Virtual balance (USD)<input name="initial_balance" inputmode="decimal" value="10000"></label>
    <label class="f">Leverage<select name="leverage">${[1, 2, 5, 10, 20, 30, 50, 100].map((l) => `<option value="${l}"${l === 20 ? " selected" : ""}>1:${l}</option>`).join("")}</select></label></div>
    <p class="st-small">Difficulty changes how the market behaves, never your fills or your chances to be right. A scenario says what is more likely, not what comes next.</p></div>`, {
    okLabel: "Start the market", async onOk(r) {
      const v = (n) => r.querySelector(`[name=${n}]`).value, instruments = o.instruments.map((i) => i.symbol).filter((s) => r.querySelector(`[name=i_${s}]`).checked);
      if (!instruments.length || instruments.length > o.max_instruments) throw new Error(`Choose 1 to ${o.max_instruments} instruments.`);
      r.querySelector(".err").textContent = "Preparing the market, a few seconds…";
      await practice.create({ name: v("name"), scenario: v("scenario"), difficulty: v("difficulty"), instruments, history_days: +v("history_days"), speed: +v("speed"), initial_balance: v("initial_balance").replaceAll(",", "").trim(), leverage: +v("leverage") });
      env.close(); env.say("Your practice market is running.");
    },
  });
  const about = () => { for (const [n, list] of [["scenario", o.scenarios], ["difficulty", o.difficulties]]) root.querySelector(`[data-about=${n}]`).textContent = list.find((x) => x.id === root.querySelector(`[name=${n}]`).value).about; };
  root.addEventListener("change", about); about();
}
