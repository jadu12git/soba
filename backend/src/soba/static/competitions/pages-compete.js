// Pages: the catalog, one competition (before, during and after), private competitions and
// Ranked Trading (assessments and head-to-head).

import { options, readFields } from "../journal/ui.js";
import { DONE, DURATIONS, RUNNING, UPCOMING, catalogQuery, checkPrivate, cleanCode, emptyFilters, esc, isRunning, lifeEvent, newPrivate, ordinal, partOf, plural, primaryAction, realDate, riskExample, score, signed } from "./model.js";
import { assistHtml, cap, cardHtml, compareHtml, divisionHtml, liveHtml, partHtml, partsHtml, provisionalHtml, rulesHtml, standingsHtml, stat, statusHtml, traderHtml, untilHtml, updatedHtml, versusHtml, whenHtml } from "./views.js";
import { ratingLine } from "./rating-line.js";

const PAGE = 50;
const opt = (rows, sel, blank) => `<option value="">${esc(blank)}</option>` + rows.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(sel) ? " selected" : ""}>${esc(l)}</option>`).join("");

export function competePages(env) {
  const { api, store, main, show, wire, ctx, openDialog, confirmRules } = env;
  const { accounts } = ctx;
  let filters = emptyFilters();

  const say = (e) => ctx.say(e.message ?? e, "warn");
  async function guard(b, fn) { b.disabled = true; try { await fn(); } catch (e) { say(e); } finally { b.disabled = false; } }

  /** The dialogs behind Register, Start and Join. */
  function enterFlow(d, act, code) {
    const solo = act === "start";
    confirmRules(d, {
      title: `${solo ? "Start an attempt" : "Register"}: ${d.name}`,
      okLabel: solo ? "Start now" : "Register",
      note: solo ? `The attempt starts as soon as its market is built, in a few seconds, and its clock can't be paused. ${d.definition.attempts > 1 ? `Attempt ${d.attempts_used + 1} of ${d.definition.attempts}; the best one counts.` : ""}`
        : `It starts ${realDate(d.starts_at)}. Check in between ${realDate(d.checkin_at)} and ${realDate(d.closes_at)}; without a check-in you don't take part. ${d.ranked ? "The result counts for the season." : "It is unranked."} You can withdraw until registration closes.`,
      run: async (x) => {
        const v = code ? await api.join(code, x) : solo ? await api.start(d.id, x) : await api.register(d.id, x);
        store.keep(v);
        ctx.say(solo ? "Building your market. The competition account opens by itself when it is ready." : `You are registered for ${d.name}.`);
        if (solo) ctx.openWhenReady(v.id);
        await store.refresh();
        show("competition", v.id);
      },
    });
  }

  function withdrawDialog(d) {
    const live = d.me?.status === "active";
    openDialog(live ? "Withdraw from the running competition?" : "Withdraw your registration?", `<p>${live ? "Your working orders are canceled and your positions are closed at the current price. You are not placed, and this attempt can't be taken up again." : "Your place becomes free. It has no effect on anything else, and you can register again while registration is open."}</p>`,
      { okLabel: "Withdraw", cancelLabel: "Stay in", onOk: async () => { store.keep(await api.withdraw(d.id)); ctx.say(`Withdrawn from ${d.name}.`); await store.refresh(); env.reload(); } });
  }

  async function compareDialog(cid, a, b) {
    try { const x = await api.compare(cid, a, b); openDialog(`Why ${x.a.name} is ahead of ${x.b.name}`, compareHtml(x), { wide: true, cancelLabel: "Close" }); }
    catch (e) { say(e); }
  }

  function exampleHtml(w, zero) {
    const x = riskExample(w, { zero }), row = (n, p) => `<tr><th scope="row">${n}</th><td class="num">+${p.ret}%</td><td class="num">${p.dd}%</td><td class="num">${score(p.r)}</td><td class="num">${score(p.d)}</td><td class="num"><b>${score(p.total)}</b></td></tr>`;
    return `<section class="cp-assist"><h3>Learning Assist: return against risk, an invented example</h3><div class="ch-scroll" tabindex="0" role="region" aria-label="Two invented results table"><table class="jr-table"><thead><tr><th scope="col">Trader</th><th scope="col" class="num">Return</th><th scope="col" class="num">Drawdown</th><th scope="col" class="num">Return part</th><th scope="col" class="num">Drawdown part</th><th scope="col" class="num">Together</th></tr></thead><tbody>${row("A", x.a)}${row("B", x.b)}</tbody></table></div>
      <p>${x.b.total > x.a.total ? "A earned more, but came close to losing the account on the way. With these weights B is ahead." : "With these weights A stays ahead, but most of the lead is lost to the drawdown."} The other parts are left out to keep the example short.</p></section>`;
  }

  return {
    // ---------------------------------------------------------------------------------- catalog
    async competitions(arg, live) {
      if (typeof arg === "string" && arg.includes("=")) { const [k, v] = arg.split("="); filters = { ...emptyFilters(), [k]: v }; }
      const first = await api.catalog(catalogQuery(filters));
      if (!live()) return;
      const f = first.facets;
      main.innerHTML = `<div class="ch-row"><h2 class="grow">Competitions</h2><button type="button" class="jr-ibtn code">Join with a code</button><button type="button" class="jr-btn" data-go="private">Create a private competition</button></div>
        <p class="jr-muted">Every participant gets the same virtual balance, the same rules and a separate account. All rules are shown before you register. Taking part is free, and there is nothing of value to win.</p>
        <form class="ch-filters" role="search" aria-label="Find a competition"><label class="q">Search<input type="search" name="q" value="${esc(filters.q)}" maxlength="60" placeholder="Name or instrument"></label>
          <label>When<select name="phase">${opt([["upcoming", "Upcoming"], ["running", "Running"], ["finished", "Finished"]], filters.phase, "Any time")}</select></label>
          <label>Format<select name="format">${opt(Object.entries(f.formats), filters.format, "All")}</select></label><label>Difficulty<select name="difficulty">${opt(f.difficulties.map((d) => [d, cap(d)]), filters.difficulty, "All")}</select></label>
          <label>Instrument<select name="instrument">${opt(f.instruments.map((x) => [x, x]), filters.instrument, "All")}</select></label><label>Duration<select name="max_minutes">${opt(DURATIONS, filters.max_minutes, "Any")}</select></label>
          <label>Ranked<select name="ranked">${opt([["true", "Ranked"], ["false", "Unranked"]], filters.ranked, "Both")}</select></label><label>For me<select name="own">${opt([["eligible", "I meet the requirements"], ["registered", "I take part"]], filters.own, "All")}</select></label><button type="reset" class="jr-ibtn">Clear</button></form>
        <p class="jr-small jr-muted count" role="status"></p><div class="rows"></div>`;
      const form = main.querySelector("form"), rows = main.querySelector(".rows");
      let seq = 0, t = 0;
      const draw = (r) => {
        store.clock.sync(r.server_time);
        const now = store.clock.now(), part = [["Running now", (c) => RUNNING.includes(c.status) && c.mode === "live"], ["Upcoming", (c) => UPCOMING.includes(c.status) && c.mode === "live"], ["Whenever you like", (c) => c.mode === "solo"], ["Finished", (c) => c.mode === "live" && !RUNNING.includes(c.status) && !UPCOMING.includes(c.status)]];
        main.querySelector(".count").textContent = plural(r.items.length, "competition");
        rows.innerHTML = r.items.length ? part.map(([name, is]) => { const l = r.items.filter(is).sort((a, b) => (name === "Finished" ? b.starts_at - a.starts_at : a.starts_at - b.starts_at)); return l.length ? `<h3 class="sec" style="margin:14px 0 8px">${name}</h3><div class="ch-grid">${l.map((c) => cardHtml(c, now)).join("")}</div>` : ""; }).join("") : '<p class="ch-empty">Nothing matches these filters.</p>';
        wire(rows);
      };
      const load = async () => { const my = ++seq; try { const r = await api.catalog(catalogQuery(filters)); if (my === seq && live()) draw(r); } catch (e) { say(e); } };
      form.addEventListener("submit", (e) => e.preventDefault());
      form.addEventListener("input", () => { Object.assign(filters, readFields(form)); clearTimeout(t); t = setTimeout(load, 200); });
      form.addEventListener("reset", () => { filters = emptyFilters(); setTimeout(() => { for (const el of form.elements) if (el.name) el.value = ""; load(); }); });
      main.querySelector(".code").onclick = () => codeDialog();
      draw(first); wire();
      return { live: (what) => { if (what === "overview") load(); } };
    },

    // -------------------------------------------------------------------------- one competition
    async competition(arg, live) {
      const [cid, at] = String(arg).split("#");
      let d = await store.detail(cid), t = null, seq = 0;
      const divisions = {}, solo = d.mode === "solo";
      if (!live()) return;
      store.watch(cid);
      const [method, lessons] = await Promise.all([api.method(), env.lessonNames()]);
      const hasTable = () => !solo && (isRunning(d) || ["ended", "under_review", "finalized", "archived"].includes(d.status));
      if (hasTable()) { try { t = await store.standings(cid); } catch { /* canceled before a start */ } }
      if (d.mode === "duel" && t) await Promise.all(t.rows.map(async (r) => { try { divisions[r.handle] = (await api.trader(r.handle)).division ?? ""; } catch { /* limited profile */ } }));
      if (!live()) return;
      let offset = 0;

      function frame() {
        const x = d.definition, act = primaryAction(d), me = d.me, ended = DONE.includes(d.status);
        main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="${d.mode === "duel" || solo && d.ranked ? "ranked" : "competitions"}">← ${d.mode === "duel" || solo && d.ranked ? "Ranked Trading" : "All competitions"}</button></div>
          <div class="ch-row"><h2 class="grow">${esc(d.name)}</h2>${statusHtml(d.status, d.mode)}<span class="ch-tag">${esc(d.format_name)}</span><span class="ch-tag lv">${esc(cap(d.difficulty))}</span><span class="ch-tag">${d.ranked ? "Ranked" : "Unranked"}</span></div>
          <p>${esc(x.description)}</p><p class="jr-small jr-muted">${esc(d.level)}</p>
          ${d.canceled ? `<p class="jr-warn">${esc(d.canceled.message)}</p>` : ""}
          <div class="jr-card"><div class="ch-row"><div class="grow"><b class="when">${whenHtml(d, store.clock.now())}</b><p class="jr-muted ppl"></p>${me ? `<p>You: ${partHtml(me)}${me.reason && me.status !== "active" ? ` <span class="jr-muted">${esc(me.reason)}</span>` : ""}</p>` : ""}${d.blocked ? `<p class="jr-warn" style="margin-top:6px">${esc(d.blocked)}</p>` : ""}</div>
            <div class="ch-btns">${act ? `<button type="button" class="jr-btn" data-act="${act.act}">${esc(act.label)}</button>` : ""}${me && !["registered", "checked_in", "ready", "active"].includes(me.status) ? `<button type="button" class="jr-btn" data-result="${esc(me.participant_id)}">Your report</button>` : ""}${d.can.withdraw ? '<button type="button" class="jr-ibtn wd">Withdraw…</button>' : ""}${d.can.cancel ? '<button type="button" class="jr-ibtn cancel">Cancel competition…</button>' : ""}${store.overview?.admin && !ended && !solo ? '<button type="button" class="jr-ibtn admin">Cancel as administrator…</button>' : ""}</div></div>
            ${me?.status === "registered" && d.checkin_at > store.clock.now() ? `<p class="jr-small" style="margin-top:8px">Check-in opens in ${untilHtml(d.checkin_at, store.clock.now())}. Without it you don't take part.</p>` : ""}
            ${d.requirements.length ? `<h3 style="margin-top:12px">Requirements</h3><ul>${d.requirements.map((q) => `<li>${q.ok ? "✓" : "○"} ${esc(q.text)} <span class="jr-muted">(you have ${q.have})</span><span class="sr">${q.ok ? " (met)" : " (not met yet)"}</span></li>`).join("")}</ul>` : ""}</div>
          ${d.code && ["published", "registration_open"].includes(d.status) ? `<div class="jr-card"><h3>Invite people</h3><p class="cp-code" aria-label="Code ${esc(d.code.split("").join(" "))}">${esc(d.code)}</p><p class="jr-muted">Whoever has this code can read the rules and join until registration closes. Under Competitions, choose "Join with a code".</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn copy">Copy code</button></div></div>` : ""}
          <div class="live"></div>
          ${d.participants.length ? `<div class="jr-card"><h3>On the list (${d.participants.length} of ${d.capacity.max})</h3><div class="ch-row" style="gap:14px">${d.participants.map((p) => `<span class="ch-row" style="gap:6px">${traderHtml(p)}${partHtml(p)}${d.can.remove && !p.me ? `<button type="button" class="ch-link" data-rm="${esc(p.handle)}">Remove<span class="sr"> ${esc(p.name)}</span></button>` : ""}</span>`).join("")}</div></div>` : ""}
          ${d.tries.length ? `<h3 class="sec">Your attempts</h3><div class="ch-scroll" tabindex="0" role="region" aria-label="Your attempts table"><table class="jr-table"><thead><tr><th scope="col">Attempt</th><th scope="col">Started</th><th scope="col">Result</th><th scope="col" class="num">Score</th><th scope="col"></th></tr></thead><tbody>${d.tries.map((p) => `<tr><td>${p.attempt}</td><td>${p.started_at ? esc(realDate(p.started_at)) : "preparing"}</td><td>${partHtml(p)}</td><td class="num">${score(p.score)}</td><td>${p.started_at && p.status !== "active" ? `<button type="button" class="ch-link" data-result="${esc(p.participant_id)}">Report</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}
          <h3 class="sec" id="cp-rules">Rules <span class="jr-muted" style="font-weight:400">(version ${x.version}, fixed for everybody in it)</span></h3>${rulesHtml(x)}
          ${store.overview?.me.prefs.assist !== false ? exampleHtml(Object.fromEntries(x.scoring.components.map((c) => [c.id, c.weight])), +(x.rule_list.find((r) => r.type === "static_drawdown")?.config.limit.value ?? 8)) : ""}
          ${x.lessons.length || d.ranked ? `<h3 class="sec">Prepare</h3><div class="jr-ws-cols"><div class="jr-card"><h3>What you practice</h3><ul>${x.learning_objectives.map((o) => `<li>${esc(o)}</li>`).join("")}</ul>${x.lessons.length ? `<h3 style="margin-top:10px">Lessons, recommended and not required</h3><ul>${x.lessons.map((l) => `<li><button type="button" class="ch-link" data-lesson="${esc(l)}">${esc(lessons[l] ?? l.replaceAll("-", " "))}</button></li>`).join("")}</ul>` : ""}</div>
            ${d.ranked ? `<div class="jr-card"><h3>Before your first ranked result</h3><p>${esc(method.integrity)}</p><p style="margin-top:6px">Try the same screens without a ranking first: a practice run gives no points and changes nothing.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn" data-go="competitions" data-arg="format=practice">Show practice runs</button></div></div>` : ""}</div>` : ""}
          <details class="tl"><summary class="ch-link">What happened so far</summary><ol class="ch-events" style="margin-top:8px"></ol></details>`;
        const el = main.querySelector(".ppl");
        el.textContent = solo ? `${plural(d.count, "person", "people")} took it so far. You used ${d.attempts_used} of ${d.definition.attempts} attempts.` : UPCOMING.includes(d.status) ? `${d.taken} of ${d.capacity.max} places taken; at least ${plural(d.capacity.min, "person", "people")} must check in.` : `${plural(d.count, "participant")}.`;
        wire();
        const on = (s, fn) => main.querySelector(s)?.addEventListener("click", (e) => fn(e.currentTarget));
        on("[data-act]", (b) => {
          const a = b.dataset.act;
          if (a === "register" || a === "start") return enterFlow(d, a);
          guard(b, async () => { if (a === "enter") { await ctx.act("enter", { ...d, me: d.me }); env.close(); } else { store.keep(await api.checkIn(cid)); ctx.say("You are checked in."); await store.refresh(); env.reload(); } });
        });
        on(".wd", () => withdrawDialog(d));
        on(".cancel", () => openDialog("Cancel this competition?", "<p>Everybody on the list is told, and nobody can join any more.</p>", { okLabel: "Cancel competition", cancelLabel: "Keep it", onOk: async () => { store.keep(await api.cancel(cid)); await store.refresh(); env.reload(); } }));
        on(".admin", () => openDialog("Cancel as administrator", '<p>Ratings and points of this competition are not given. The decision is recorded and can\'t be undone.</p><label class="f">Reason, shown to the participants<textarea name="r" rows="3" maxlength="1000"></textarea></label>', { okLabel: "Cancel competition", cancelLabel: "Keep it", onOk: async (r) => { await api.adminCancel(cid, r.querySelector("[name=r]").value); env.reload(); } }));
        on(".copy", () => navigator.clipboard?.writeText(d.code).then(() => ctx.say("Code copied."), () => ctx.say("Copying isn't allowed here. Select the code instead.", "warn")));
        main.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => guard(b, async () => { store.keep(await api.remove(cid, b.dataset.rm)); env.reload(); })));
        main.querySelector(".tl").addEventListener("toggle", (e) => { if (e.target.open) timeline(); });
        drawLive();
      }

      async function timeline() {
        const box = main.querySelector(".tl ol");
        try {
          const { events } = await api.events(cid);
          box.innerHTML = events.map((e) => [e, lifeEvent(e)]).filter(([, x]) => x).map(([e, x]) => `<li><span class="i" aria-hidden="true">·</span><span>${esc(x)}</span><span class="t">${esc(realDate(e.at))}</span></li>`).join("");
        } catch (e) { say(e); }
      }

      /** Standings, the match and the learner's own numbers: everything that moves. */
      function drawLive() {
        const box = main.querySelector(".live");
        if (!box) return;
        const row = accounts.active().find((c) => c.id === cid), mine = row ? accounts.live(row) : null, final = t && !t.provisional;
        const focus = box.contains(document.activeElement) ? document.activeElement : null, key = focus && ["trader", "cmp", "pg"].map((k) => (focus.dataset[k] ? `[data-${k}="${CSS.escape(focus.dataset[k])}"]` : "")).join("");
        const table = t ? (offset || !t.rows.length ? t : { ...t, rows: t.rows.slice(0, PAGE) }) : null;
        const me = t?.me ?? t?.rows.find((r) => r.handle === store.handle);
        box.innerHTML = `${mine ? `<div class="jr-ws-cols" style="margin-bottom:12px"><div class="col">${liveHtml(mine, accounts.account(row))}</div><section class="jr-card"><h3>Your score</h3><p class="cp-big">${score(mine.score)} <small>of 100, provisional</small></p>${partsHtml(mine.components)}</section></div>${store.overview.me.prefs.assist ? assistHtml({ components: mine.components, numbers: mine, ranked: d.ranked }) : ""}` : row && d.me?.status === "active" ? '<p class="jr-muted" style="margin-bottom:10px">Open the competition account to see your own live numbers here.</p>' : ""}
          ${table ? `<h3 class="sec" style="margin-top:14px">${d.mode === "duel" ? "Match" : "Standings"} ${provisionalHtml(t)} ${updatedHtml(t)}</h3>${d.mode === "duel" && t.rows.length ? versusHtml(t.rows, store.handle, { balance: d.balance, division: divisions, final }) : ""}
            ${d.mode === "duel" && !final ? "" : `<div style="margin-top:8px">${standingsHtml(table, store.handle)}</div>`}
            <div class="cp-page" style="margin-top:8px">${t.total > PAGE ? `<button type="button" class="jr-ibtn" data-pg="prev"${offset ? "" : " disabled"}>Previous</button><span class="jr-small">${offset + 1} to ${Math.min(offset + PAGE, t.total)} of ${t.total}</span><button type="button" class="jr-ibtn" data-pg="next"${offset + PAGE < t.total ? "" : " disabled"}>Next</button>` : ""}<span class="jr-small jr-muted">${plural(t.placed, "placed participant")} of ${t.total}. ${final ? "Final." : "Places can change until the results are final."} ${me ? "Choose Compare to see why someone is ahead of you or behind you." : ""}</span></div>` : ""}`;
        ctx.wire(box);
        box.querySelectorAll("[data-cmp]").forEach((b) => (b.onclick = () => { const other = b.dataset.cmp, own = me?.handle ?? t.rows.find((r) => r.handle !== other)?.handle; if (own) compareDialog(cid, own, other); }));
        box.querySelectorAll("[data-pg]").forEach((b) => (b.onclick = () => page(b.dataset.pg === "next" ? offset + PAGE : Math.max(0, offset - PAGE))));
        if (key) box.querySelector(key)?.focus({ preventScroll: true });
      }
      async function page(to) {
        const my = ++seq;
        try { const x = to ? await api.standings(cid, { offset: to, limit: PAGE }) : await store.standings(cid); if (my !== seq || !live()) return; offset = to; t = x; drawLive(); } catch (e) { say(e); }
      }
      async function again() {
        const was = `${d.status}:${d.me?.status}:${d.taken}:${d.round}:${d.me?.account_id}`;
        d = await store.detail(cid);
        if (hasTable() && !offset) t = await store.standings(cid);
        if (!live()) return;
        if (was !== `${d.status}:${d.me?.status}:${d.taken}:${d.round}:${d.me?.account_id}`) { const top = main.scrollTop; frame(); main.scrollTop = top; } else drawLive();
      }
      frame();
      if (at === "rules") main.querySelector("#cp-rules").scrollIntoView();
      let timer = 0, last = 0;
      const soon = () => { clearTimeout(timer); timer = setTimeout(() => again().catch(() => {}), 250); };
      return {
        live(what, data) {
          if (what === "standings" && data.competition_id === cid && !offset) { t = store.table(cid); drawLive(); }
          else if (what === "event" && data.competition_id === cid) soon();
          else if (what === "snapshot" || what === "overview" || what === "refresh") soon();
          else if (what === "account" && Date.now() - last > 1000) { last = Date.now(); drawLive(); }
        },
        destroy() { clearTimeout(timer); ctx.refocus(); },
      };
    },

    // ----------------------------------------------------------------------- private competition
    async private(_arg, live) {
      const o = await api.privateOptions();
      if (!live()) return;
      const c = newPrivate(o);
      const num = (n, l, r, help) => `<div class="ch-f"><label for="pv-${n}">${l}</label><input id="pv-${n}" name="${n}" type="number" min="${r[0]}" max="${r[1]}" value="${c[n]}" aria-describedby="pv-${n}-h pv-${n}-e"><span class="help" id="pv-${n}-h">${help}</span><span class="err" id="pv-${n}-e"></span></div>`;
      const pickOne = (n, l, rows, help = "") => `<div class="ch-f"><label for="pv-${n}">${l}</label><select id="pv-${n}" name="${n}">${rows.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(c[n]) ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>${help ? `<span class="help">${help}</span>` : ""}</div>`;
      main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="competitions">← All competitions</button></div><h2>Create a private competition</h2>
        <p class="jr-muted">For people you invite with a code. It uses the same accounts, rules and scoring as the official ones, but it is unranked: no rating, no season points, no achievements and no XP.</p>
        <form class="ch-form"><fieldset class="ch-fs"><legend>General</legend><div class="ch-f"><label for="pv-name">Name</label><input id="pv-name" name="name" maxlength="60" autocomplete="off" aria-describedby="pv-name-e"><span class="err" id="pv-name-e"></span></div>
            ${num("participants", "Places", o.participants, `${o.participants[0]} to ${o.participants[1]}, you included. At least 2 must check in.`)}${pickOne("start_in", "Starts in", o.start_in.map((m) => [m, m < 60 ? `${m} minutes` : m < 1440 ? plural(m / 60, "hour") : "1 day"]))}</fieldset>
          <fieldset class="ch-fs"><legend>Account and market</legend>${pickOne("balance", "Start balance", o.balance.map((b) => [b, `$${(+b).toLocaleString("en-US")} (virtual)`]))}${pickOne("leverage", "Leverage", o.leverage.map((x) => [x, `up to 1:${x}`]))}
            <div class="ch-f" role="group" aria-labelledby="pv-in"><span class="lab" id="pv-in">Instruments, up to ${o.max_instruments}</span><div class="ch-row" style="gap:4px 14px">${o.instruments.map((i) => `<label class="ch-check" title="${esc(i.name)}"><input type="checkbox" data-in="${esc(i.symbol)}"${c.instruments.includes(i.symbol) ? " checked" : ""}> <span>${esc(i.symbol)}</span></label>`).join("")}</div><span class="err" id="pv-instruments-e"></span></div>${pickOne("environment", "Market conditions", o.environment.map((e) => [e, cap(e.replaceAll("_", " "))]))}</fieldset>
          <fieldset class="ch-fs"><legend>Time</legend>${pickOne("sessions", "Simulated days", o.sessions.map((s) => [s, plural(s, "day")]))}${pickOne("speed", "Speed", o.speed.map((s) => [s, `${s}x`]))}<p class="jr-small len" role="status"></p></fieldset>
          <fieldset class="ch-fs"><legend>Risk and score</legend>${num("max_loss", "Loss limit, % of the start balance", o.max_loss, "Reaching it ends the participation.")}${num("risk_per_trade", "Risk per trade, % of equity", o.risk_per_trade, "0 means no limit.")}<label class="ch-check"><input type="checkbox" name="require_stop" checked> <span>Every trade needs a stop loss</span></label>${pickOne("scoring", "Scoring", Object.entries(o.scoring))}</fieldset></form>
        <div class="jr-card ch-row"><p class="grow msg" role="alert"></p><button type="button" class="jr-ibtn see">Show the complete rules</button><button type="button" class="jr-btn make">Create and get a code</button></div><div class="pre"></div>`;
      wire();
      const form = main.querySelector("form");
      const read = () => { const v = readFields(form); return { ...v, name: v.name.trim(), leverage: +v.leverage, sessions: +v.sessions, speed: +v.speed, start_in: +v.start_in, participants: +v.participants, max_loss: +v.max_loss, risk_per_trade: +v.risk_per_trade, instruments: [...form.querySelectorAll("[data-in]:checked")].map((x) => x.dataset.in) }; };
      const len = () => { const v = read(); main.querySelector(".len").textContent = `Takes ${Math.round((v.sessions * 1440) / v.speed)} minutes of real time.`; };
      const check = () => {
        const v = read(), bad = checkPrivate(v, o);
        for (const e of form.querySelectorAll(".err")) { const k = e.id.slice(3, -2); e.textContent = bad[k] ?? ""; form.querySelector(`#pv-${k}`)?.setAttribute("aria-invalid", bad[k] ? "true" : "false"); }
        const first = Object.keys(bad)[0];
        if (first) (form.querySelector(`#pv-${first}`) ?? form.querySelector("[data-in]")).focus();
        return first ? null : v;
      };
      const msg = main.querySelector(".msg");
      form.addEventListener("submit", (e) => e.preventDefault());
      form.addEventListener("input", len); len();
      const run = (fn) => async (e) => { const v = check(); msg.textContent = ""; if (!v) { msg.textContent = "Check the marked fields."; return; } e.target.disabled = true; try { await fn(v); } catch (x) { msg.textContent = x.message; } e.target.disabled = false; };
      main.querySelector(".see").onclick = run(async (v) => { const d = await api.previewPrivate(v); main.querySelector(".pre").innerHTML = rulesHtml(d); main.querySelector(".pre").scrollIntoView(); });
      main.querySelector(".make").onclick = run(async (v) => { const d = store.keep(await api.createPrivate(v)); await store.refresh(); ctx.say(`${d.name} is created. Share its code.`); show("competition", d.id); });
    },

    // ---------------------------------------------------------------------------- ranked trading
    async ranked(_arg, live) {
      const [r, cat, method] = await Promise.all([api.duels(), api.catalog({ format: "assessment" }), api.method()]);
      if (!live()) return;
      const g = r.rating, now = store.clock.now();
      main.innerHTML = `<h2>Ranked Trading</h2><p class="jr-muted">Two separate measures: assessments you take alone give a score on their own leaderboard, and head-to-head matches change your rating.</p>
        <h3 class="sec">Head-to-head</h3><div class="cp-stats">${stat("Rating", g.rating ?? "–", g.rating === null ? "starts at 1500 with your first match" : `deviation ${g.rd}`)}${stat("Division", divisionHtml(g.division.label), g.division.next ? `${g.division.next.points} points to ${esc(g.division.next.label)}` : g.division.matches_left ? `${plural(g.division.matches_left, "match", "matches")} to go` : "")}${stat("Record", `${g.wins}–${g.draws}–${g.losses}`, "won, drawn, lost")}${stat("Last change", g.last_change === null ? "–" : signed(g.last_change), "")}</div>
        <div class="q"></div>
        <div class="ch-grid fm">${r.formats.map((d) => `<article class="ch-card"><h4>${esc(d.name)}</h4><p class="sum">${esc(d.summary)}</p><dl><dt>Duration</dt><dd>${Math.round(d.duration_ms / 60000)} min at ${d.speed}x</dd><dt>Instruments</dt><dd>${esc(d.instruments.join(", "))}</dd><dt>Limits</dt><dd>${esc(d.rules.join(". "))}</dd></dl><div class="foot ch-btns"><button type="button" class="jr-btn" data-find="${esc(d.def_id)}">Find an opponent…</button><button type="button" class="jr-ibtn" data-rules="${esc(d.def_id)}">All rules</button></div></article>`).join("")}</div>
        <h3 class="sec">Ranked assessments</h3><p class="jr-muted">Each attempt runs in a market nobody has seen, chosen from a common range of difficulty, so there is nothing to learn by heart. The best counted attempt appears on the leaderboard.</p><div class="ch-grid as">${cat.items.map((c) => cardHtml(c, now)).join("") || '<p class="ch-empty">None is open now.</p>'}</div>
        <h3 class="sec">Match history</h3>${r.history.length ? `<div class="jr-card"><div class="line"></div><div class="ch-scroll" tabindex="0" role="region" aria-label="Match history table"><table class="jr-table cp-table"><thead><tr><th scope="col">Match</th><th scope="col">Date</th><th scope="col">Opponent</th><th scope="col">Result</th><th scope="col" class="num">Rating</th><th scope="col" class="num">Change</th><th scope="col"></th></tr></thead><tbody>${r.history.map((h) => `<tr><td>${h.number}</td><td>${esc(realDate(h.at))}</td><td>${traderHtml(h.opponent)} <span class="jr-muted">(${h.opponent.rating})</span></td><td>${esc(cap(h.outcome))}</td><td class="num">${Math.round(h.after)}</td><td class="num">${signed(h.change)}</td><td><button type="button" class="ch-link" data-comp="${esc(h.competition_id)}">Open<span class="sr"> match ${h.number}</span></button></td></tr>`).join("")}</tbody></table></div></div>` : '<p class="jr-muted">No ranked match yet.</p>'}
        <h3 class="sec">How the rating works</h3><div class="jr-card"><ul><li>The rating is calculated with Glicko-2 from who won, against whom, and how certain both ratings are. The size of a win or a profit plays no part.</li><li>A match is won with the higher score, not with the higher profit. Equal scores after the published tie-breaks are a draw.</li><li>The first five matches are provisional and move the rating more.</li><li>${esc(method.integrity)}</li></ul></div>`;
      if (r.history.length) ratingLine(main.querySelector(".line"), r.history);
      const q = main.querySelector(".q");
      const drawQueue = (s) => {
        const d = r.formats.find((x) => x.def_id === s?.def_id);
        q.innerHTML = s?.match ? `<div class="jr-card ch-row"><p class="grow" role="status"><b>Opponent found.</b> The match starts within seconds, or is already running. Its account opens by itself.</p><button type="button" class="jr-btn" data-comp="${esc(s.match)}">Open match</button></div>`
          : s?.waiting ? `<div class="jr-card"><div class="ch-row"><div class="grow" role="status"><b>Looking for an opponent: ${esc(d?.name ?? "")}</b><p class="jr-muted">Waiting for ${Math.max(0, Math.round((store.clock.now() - s.since) / 1000))} s. Accepting ratings within ${s.range} points of yours; the range widens slowly. ${s.others ? `${plural(s.others, "other person", "other people")} waiting.` : "Nobody else is waiting now. SOBA never invents an opponent, so this can take a while."}</p></div><button type="button" class="jr-ibtn out">Stop looking</button></div><p class="jr-small jr-muted" style="margin-top:6px">You can close this window and keep practicing. Keep the page open: whoever is away for 30 seconds leaves the queue.</p></div>` : "";
        main.querySelectorAll("[data-find]").forEach((b) => { b.disabled = !!(s?.waiting || s?.match); });
        q.querySelector(".out")?.addEventListener("click", (e) => guard(e.currentTarget, async () => ctx.duel.leave()));
        ctx.wire(q);
      };
      main.querySelectorAll("[data-find]").forEach((b) => (b.onclick = () => {
        const d = r.formats.find((x) => x.def_id === b.dataset.find);
        confirmRules(d, { title: `Find an opponent: ${d.name}`, okLabel: "Start looking", note: `When an opponent is found the match starts after 15 seconds and changes both ratings. Leaving a running match counts as a loss.`, run: (x) => ctx.duel.join(x) });
      }));
      main.querySelectorAll("[data-rules]").forEach((b) => (b.onclick = () => openDialog(r.formats.find((x) => x.def_id === b.dataset.rules).name, `<div style="max-height:70vh;overflow:auto" tabindex="0">${rulesHtml(r.formats.find((x) => x.def_id === b.dataset.rules))}</div>`, { wide: true, cancelLabel: "Close" })));
      ctx.duel.set(r.status);
      drawQueue(r.status);
      wire();
      return { live(what, s) { if (what === "queue") drawQueue(s); } };
    },
  };

  function codeDialog() {
    openDialog("Join a private competition", '<label class="f">Code (8 letters and digits)<input name="c" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" style="text-transform:uppercase;letter-spacing:.12em"></label><p class="jr-small jr-muted">You see all rules before you join.</p>', { okLabel: "Show the rules", onOk: async (r) => {
      const code = cleanCode(r.querySelector("[name=c]").value);
      if (code.length !== 8) throw new Error("A code has 8 letters and digits.");
      const d = await api.lookup(code);
      if (d.me && partOf(d.me).label !== "Withdrawn") return void setTimeout(() => show("competition", d.id));
      if (d.blocked) throw new Error(d.blocked);
      setTimeout(() => enterFlow(d, "register", code));
    } });
  }
}
