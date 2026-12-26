// The compact panel in the right sidebar. During a competition it shows place, score, limits, time
// and the neighbours in the standings; otherwise the rating, the season and what is coming up.

import { PODIUM } from "./styles.js";
import { esc, left, nearby, ordinal, pct, plural, score, timeLeft } from "./model.js";
import { assistHtml, compRow, divisionHtml, liveHtml, partHtml, partsHtml, provisionalHtml, resultRow, standingsHtml, stat, statusHtml, tickTimes, updatedHtml, whenHtml } from "./views.js";

export { PODIUM };

export function createCompetitionsPanel(el, ctx) {
  el.classList.add("ch", "cp");
  el.setAttribute("aria-label", "Leaderboard and Competition");
  el.innerHTML = `<div class="ch-head"><h2>Leaderboard &amp; Competition</h2><button type="button" class="jr-ibtn full">Open full view</button></div><div class="ch-body" tabindex="-1"></div>`;
  const body = el.querySelector(".ch-body"), { store, accounts, api } = ctx;
  el.querySelector(".full").onclick = () => ctx.openWorkspace("overview");
  let visible = false, error = "", extra = null, key = "", loading = false, queued = false, timer = 0;

  async function load() {
    error = ""; loading = true;
    try {
      await store.refresh();
      const c = shown();
      if (c) { store.watch(c.id); if (c.mode !== "solo" && !store.table(c.id)) await store.standings(c.id); }
      else {
        const [cat, board] = await Promise.all([api.catalog(), api.board("season:" + store.overview.season.id, { limit: 5 })]);
        extra = { cat: cat.items, board };
      }
    } catch (e) { error = e.message; }
    key = ""; loading = false;
    render();
  }
  const shown = () => { const c = accounts.current(); return c?.me?.status === "active" ? c : accounts.active()[0] ?? null; };

  function wire() {
    ctx.wire(body);
    body.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => ctx.openWorkspace(b.dataset.s, b.dataset.arg || null)));
    body.querySelectorAll("[data-act]").forEach((b) => (b.onclick = async () => { b.disabled = true; await ctx.act(b.dataset.act, store.overview.registered.find((c) => c.id === b.dataset.id) ?? shown()); b.disabled = false; }));
  }

  function render() {
    if (!visible) return;
    if (error) { body.innerHTML = `<p class="jr-warn">${esc(error)}</p><button type="button" class="jr-ibtn again">Try again</button>`; body.querySelector(".again").onclick = load; return; }
    if (!store.overview) { body.innerHTML = '<p class="ch-empty">Loading…</p>'; return; }
    const c = shown();
    if (c) renderLive(c);
    else if (extra && !key.startsWith("live:")) renderHome();
    else if (!loading) load(); // it just ended: fetch what the other view needs
  }

  function renderLive(c) {
    const live = accounts.live(c), t = store.table(c.id), now = store.clock.now(), here = accounts.onScreen(c);
    const k = `live:${c.id}:${c.me.status}:${here}:${c.status}`;
    if (k !== key) {             // the frame is built once; numbers below change without moving the focus
      key = k;
      body.innerHTML = `<div class="ch-status"><div class="ch-row"><b class="grow">${esc(c.name)}</b>${statusHtml(c.status)}</div><span class="jr-small jr-muted">${esc(c.level)}</span><span class="tm"></span></div>
        <div class="ch-btns">${here ? "" : '<button type="button" class="jr-btn" data-act="enter">Open competition account</button>'}<button type="button" class="jr-ibtn" data-s="competition" data-arg="${esc(c.id)}#rules">Rules</button><button type="button" class="jr-ibtn" data-s="competition" data-arg="${esc(c.id)}">Full competition</button></div>
        <div class="nums" style="display:flex;flex-direction:column;gap:10px"></div>`;
      wire();
    }
    const tl = timeLeft(c, live, now), st = live?.standing ?? c.me.standing;
    body.querySelector(".tm").textContent = tl === null ? "" : `${left(tl)} left`;
    const rows = t ? nearby(t.rows, (r) => r.handle === store.handle) : [];
    const nums = body.querySelector(".nums");
    const focused = nums.contains(document.activeElement) ? document.activeElement.dataset.trader : null;
    nums.innerHTML = `${live ? `<div class="cp-stats">${c.mode === "solo" ? "" : stat("Place", st?.place ? ordinal(st.place) : "–", st?.place ? `of ${st.of} placed so far` : "not placed yet")}${stat("Score", score(live.score), "provisional")}${stat("Return", pct(live.return_pct), `drawdown ${pct(live.drawdown_pct, { sign: false })}`)}</div>
        ${liveHtml(live, accounts.account(c))}<section class="jr-card" aria-label="Score parts"><h3>Your score</h3>${partsHtml(live.components)}</section>
        ${store.overview.me.prefs.assist ? assistHtml({ components: live.components, numbers: live, ranked: c.ranked }) : ""}` : `<p class="jr-muted">${here ? "Live values are loading." : "Open the competition account to see your live numbers."}</p>`}
      ${c.mode !== "solo" && t ? `<section class="jr-card" aria-label="Around you"><h3>Around you <span class="grow"></span>${provisionalHtml(t)}</h3>${standingsHtml(t, store.handle, { compact: true, rows })}${updatedHtml(t)}</section>` : ""}`;
    ctx.wire(nums);
    if (focused) nums.querySelector(`[data-trader="${CSS.escape(focused)}"]`)?.focus();
  }

  function renderHome() {
    const o = store.overview, r = o.rating, now = store.clock.now(), items = extra.cat;
    key = "home";
    const next = items.filter((c) => c.mode === "live" && c.status !== "finalized" && !c.mine).sort((a, b) => a.starts_at - b.starts_at).slice(0, 3);
    const solo = items.filter((c) => c.mode === "solo").slice(0, 2), done = items.filter((c) => c.status === "finalized").slice(0, 3), b = extra.board;
    const s = o.season.standing, over = accounts.current(); // the account on screen, already ended
    body.innerHTML = `
      ${over ? `<div class="jr-card"><div class="ch-row"><b class="grow">${esc(over.name)}</b>${partHtml(over.me)}</div>${over.me.reason ? `<p class="jr-small">${esc(over.me.reason)}</p>` : ""}<div class="ch-btns" style="margin-top:7px"><button type="button" class="jr-ibtn" data-s="competition" data-arg="${esc(over.id)}">Standings</button></div></div>` : ""}
      <div class="cp-stats">${stat("Rating", r.rating === null ? "–" : r.rating, r.provisional ? `${esc(r.division.label)}${r.division.matches_left ? `, ${plural(r.division.matches_left, "match", "matches")} to go` : ""}` : divisionHtml(r.division.label))}${stat(o.season.name, s ? ordinal(s.rank) : "–", s ? `of ${s.of}, ${score(s.value)} points` : "no counted result yet")}</div>
      ${o.duel.waiting ? '<div class="jr-card"><p><b>Looking for an opponent.</b> You can keep practicing meanwhile.</p><div class="ch-btns" style="margin-top:7px"><button type="button" class="jr-ibtn" data-s="ranked">Open Ranked Trading</button></div></div>' : ""}
      ${o.registered.length ? `<div class="jr-card"><h3>You are registered</h3>${o.registered.map((c) => { const can = c.me.status === "registered" && now >= c.checkin_at; return `<div style="padding:6px 0"><div class="ch-row"><button type="button" class="ch-link grow" data-comp="${esc(c.id)}">${esc(c.name)}</button>${statusHtml(c.status)}</div><p class="jr-small">${whenHtml(c, now)}</p>${can ? `<button type="button" class="jr-btn" data-act="checkin" data-id="${esc(c.id)}">Check in</button>` : ""}</div>`; }).join("")}</div>` : ""}
      ${o.path.next ? `<div class="jr-card"><h3>Suggested next step</h3><p><b>${esc(o.path.steps.find((x) => x.id === o.path.next).title)}.</b> ${esc(o.path.steps.find((x) => x.id === o.path.next).text)}</p><div class="ch-btns" style="margin-top:7px"><button type="button" class="jr-ibtn" data-s="overview">See the path</button></div></div>` : ""}
      <div class="ch-btns"><button type="button" class="jr-btn" data-s="competitions">Discover Competitions</button><button type="button" class="jr-ibtn" data-s="boards">Open Full Leaderboard</button></div>
      <div class="jr-card"><h3>Coming up</h3><div class="jr-list">${next.map((c) => compRow(c, now)).join("") || '<p class="jr-muted">Nothing is scheduled now.</p>'}</div></div>
      <div class="jr-card"><h3>Whenever you like</h3><div class="jr-list">${solo.map((c) => compRow(c, now)).join("")}</div></div>
      <div class="jr-card"><h3>${esc(b.name)}</h3>${b.rows.length ? `<ol class="jr-list" style="gap:5px">${b.rows.map((x) => `<li class="ch-row"><b>${x.rank}</b><span class="grow"><button type="button" class="ch-link" data-trader="${esc(x.handle)}">${esc(x.name)}</button>${x.me ? " (you)" : ""}</span><span>${score(x.value)}</span></li>`).join("")}</ol>` : '<p class="jr-muted">Nobody has a counted result this season yet.</p>'}</div>
      ${o.recent.length ? `<div class="jr-card"><h3>Your recent results</h3>${o.recent.slice(0, 3).map(resultRow).join("")}</div>` : ""}
      ${done.length ? `<div class="jr-card"><h3>Recently finished</h3><div class="jr-list">${done.map((c) => compRow(c, now)).join("")}</div></div>` : ""}
      <p class="jr-small jr-muted">Virtual money and simulated prices. No entry fees, no prizes of value.</p>`;
    wire();
  }

  return {
    onShow() { visible = true; load(); clearInterval(timer); timer = setInterval(() => { if (shown()) render(); else tickTimes(body, store.clock.now()); }, 1000); },
    onHide() { visible = false; clearInterval(timer); },
    refresh: () => { if (visible) load(); },
    render() { if (!visible || queued) return; queued = true; setTimeout(() => { queued = false; render(); }, 250); },
  };
}
