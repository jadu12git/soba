// The compact Trading Challenges panel in the right sidebar.
//
// While a challenge is open it is a live risk dashboard to keep next to the chart: what is left
// before each limit breaks, balance and equity, objectives, time and the latest events. Without
// one it helps to choose: suggestions, categories, recent and completed attempts.

import { TROPHY } from "./styles.js";
import { esc, isOpen, primaryAction, recommend } from "./model.js";
import { attemptRow, dashboardHtml, statusHtml } from "./views.js";

export { TROPHY };

export function createChallengesPanel(el, ctx) {
  el.classList.add("ch");
  el.setAttribute("aria-label", "Trading Challenges");
  el.innerHTML = `<div class="ch-head"><h2>Trading Challenges</h2><button type="button" class="jr-ibtn full">Open Full Challenges</button></div><div class="ch-body" tabindex="-1"></div>`;
  const body = el.querySelector(".ch-body");
  el.querySelector(".full").onclick = () => ctx.openWorkspace("discover");
  let home = null, picked = null, visible = false, tab = "", queued = false, error = "";

  const shown = () => {
    const open = ctx.accounts.open;
    const cur = ctx.accounts.current();
    return (picked && open.find((a) => a.id === picked)) || (cur && isOpen(cur) ? cur : null) || open.find((a) => a.status === "active") || open[0] || null;
  };

  async function load() {
    error = "";
    try {
      await ctx.accounts.refresh();
      const a = shown();
      if (!a) {
        const [cat, hist] = await Promise.all([ctx.api.catalog(), ctx.api.history({ limit: 30 })]);
        home = { cat, hist: hist.attempts };
      }
    } catch (e) { error = e.message; }
    render();
  }
  function render() {
    if (!visible) return;
    if (error) { body.innerHTML = `<p class="jr-warn">${esc(error)}</p><button type="button" class="jr-ibtn again">Try again</button>`; body.querySelector(".again").onclick = load; tab = ""; return; }
    const a = shown();
    if (a) return renderActive(a);
    if (home) return renderHome();
    body.innerHTML = '<p class="ch-empty">Loading…</p>';
  }

  function renderActive(a) {
    const open = ctx.accounts.open, act = primaryAction(a);
    const key = [a.id, a.status, a.phase, open.length, ctx.accounts.current()?.id].join();
    if (tab !== key) {
      tab = key;
      const here = ctx.accounts.current()?.id === a.id;
      body.innerHTML = `${open.length > 1 ? `<label class="jr-small jr-muted">Challenge <select class="pick">${open.map((x) => `<option value="${esc(x.id)}"${x.id === a.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}
        <div class="ch-btns">${act && !(act.act === "open" && here) ? `<button type="button" class="jr-btn go">${esc(act.act === "open" ? "Show on chart" : act.label)}</button>` : ""}
          <button type="button" class="jr-ibtn rules">View Full Rules</button><button type="button" class="jr-ibtn det">View Challenge Details</button></div><div class="dash" style="display:flex;flex-direction:column;gap:10px"></div>`;
      body.querySelector(".pick")?.addEventListener("change", (e) => { picked = e.target.value; tab = ""; load(); });
      body.querySelector(".go")?.addEventListener("click", (e) => { e.target.disabled = true; ctx.act(a, act.act).finally(() => { e.target.disabled = false; }); });
      body.querySelector(".rules").onclick = () => ctx.openWorkspace("attempt", `${a.id}#rules`);
      body.querySelector(".det").onclick = () => ctx.openWorkspace("attempt", a.id);
    }
    body.querySelector(".dash").innerHTML = dashboardHtml(a, ctx.accounts.live(a), ctx.accounts.account(a), { connected: ctx.connected(), events: ctx.accounts.events(a).slice(0, 6) });
  }

  function renderHome() {
    tab = "";
    const { cat, hist } = home;
    const done = hist.filter((a) => a.outcome === "passed");
    const cats = Object.entries(cat.categories).filter(([id]) => cat.challenges.some((c) => c.category === id));
    const last = ctx.accounts.current();
    body.innerHTML = `
      ${last ? `<div class="jr-card"><div class="ch-row"><b class="grow">${esc(last.name)}</b>${statusHtml(last.status)}</div>${last.reason ? `<p>${esc(last.reason)}</p>` : ""}<div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-attempt="${esc(last.id)}">View report</button><button type="button" class="jr-ibtn home">Practice account</button></div></div>` : ""}
      <div class="jr-card"><p style="margin:0 0 8px">Practise under clear rules, on a separate virtual account and a separate simulated market. Every rule is shown before you start.</p>
        <div class="ch-btns"><button type="button" class="jr-btn" data-s="discover">Discover challenges</button><button type="button" class="jr-ibtn" data-s="builder">Create Custom Challenge</button></div></div>
      <div class="jr-card"><h3>Recommended</h3><ul class="jr-list">${recommend(cat.challenges).map((c) => `<li><button type="button" class="jr-row" data-c="${esc(c.id)}"><span class="sym">${esc(c.name)}</span><span class="ch-tag lv">${esc(c.difficulty)}</span><span class="meta" style="grid-column:1/-1">${esc(c.why)}</span></button></li>`).join("") || '<li class="jr-muted">You have passed every official challenge.</li>'}</ul></div>
      <div class="jr-card"><h3>Categories</h3><div class="ch-btns">${cats.map(([id, n]) => `<button type="button" class="jr-chip" data-cat="${esc(id)}">${esc(n)}</button>`).join("")}</div></div>
      ${hist.length ? `<div class="jr-card"><h3>Recently attempted</h3>${hist.slice(0, 4).map(attemptRow).join("")}</div>` : ""}
      ${done.length ? `<div class="jr-card"><h3>Completed</h3>${done.slice(0, 4).map((a) => `<div class="ch-row"><span class="grow">${esc(a.name)}</span>${statusHtml("passed")}</div>`).join("")}</div>` : ""}
      <p class="jr-small jr-muted">Virtual money and simulated prices. Nothing here is a real evaluation or a funded account.</p>`;
    body.querySelector(".home")?.addEventListener("click", () => ctx.accounts.leave().catch((e) => ctx.say(e.message, "warn")));
    body.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => ctx.openWorkspace(b.dataset.s)));
    body.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => ctx.openWorkspace("challenge", b.dataset.c)));
    body.querySelectorAll("[data-cat]").forEach((b) => (b.onclick = () => ctx.openWorkspace("discover", { category: b.dataset.cat })));
    body.querySelectorAll("[data-attempt]").forEach((b) => (b.onclick = () => ctx.openWorkspace("attempt", b.dataset.attempt)));
  }

  return {
    onShow() { visible = true; load(); },
    onHide() { visible = false; },
    refresh: () => { if (visible) load(); },
    /** Live numbers changed: redraw at most four times a second. */
    render() { if (!visible || queued) return; queued = true; setTimeout(() => { queued = false; render(); }, 250); },
  };
}
