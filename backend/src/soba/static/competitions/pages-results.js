// Pages: My Results, one result's report, profiles and settings, and the administrator's queue.

import { askButton } from "../coach/ask.js";
import { shareButton } from "../community/share.js";
import { readFields } from "../journal/ui.js";
import { equityChart } from "../challenges/equity-chart.js";
import { avatarHtml } from "./styles.js";
import { equityData, esc, fmtMoney, fmtSignedMoney, ordinal, pct, plural, realDate, score, signed, usd } from "./model.js";
import { assistHtml, cap, compareHtml, divisionHtml, partHtml, partsHtml, provisionalHtml, stat } from "./views.js";

const LIMIT = 25;
const opt = (rows, sel, blank) => `<option value="">${esc(blank)}</option>` + rows.map(([v, l]) => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(l)}</option>`).join("");

export function resultPages(env) {
  const { api, store, main, show, wire, ctx, openDialog } = env;

  /** The learner's name, picture, visibility and preferences. */
  function settingsHtml(me) {
    const n = me.prefs.notify;
    return `<h3 class="sec" id="cp-settings">Your public name and settings</h3><form class="ch-form set">
      <fieldset class="ch-fs"><legend>How others see you</legend><div class="ch-f"><label for="pf-name">Trader name</label><input id="pf-name" name="username" maxlength="20" autocomplete="off" value="${esc(me.username ?? "")}" placeholder="${esc(me.name)}"${me.can_rename ? "" : " disabled"} aria-describedby="pf-name-h"><span class="help" id="pf-name-h">${me.can_rename ? "3 to 20 letters, digits or underscores. Don't use your real name. You can change it once every 30 days; without one you appear under a neutral name." : `You can change it again ${esc(realDate(me.rename_at))}.`}</span></div>
        <fieldset class="cp-avs"><legend class="ch-f" style="padding:0">Picture</legend>${me.avatars.map((a) => `<label>${avatarHtml(a)}<input type="radio" name="avatar" value="${esc(a)}"${a === me.avatar ? " checked" : ""}><span>${esc(cap(a))}</span></label>`).join("")}</fieldset>
        <div class="ch-f"><label for="pf-vis">Profile page</label><select id="pf-vis" name="visibility"><option value="public"${me.visibility === "public" ? " selected" : ""}>Public: division, rating and results</option><option value="limited"${me.visibility === "limited" ? " selected" : ""}>Limited: name and picture only</option></select><span class="help">Leaderboards and standings always show your trader name with your result. Your email address, practice account, journal, notes and trades are never public.</span></div></fieldset>
      <fieldset class="ch-fs"><legend>Notifications</legend>${Object.entries(me.notification_kinds).map(([k, l]) => `<label class="ch-check"><input type="checkbox" data-k="${esc(k)}"${n[k] !== false ? " checked" : ""}${k === "integrity" ? " disabled" : ""}> <span>${esc(l)}</span></label>`).join("")}
        <label class="ch-check"><input type="checkbox" name="toasts"${me.prefs.toasts ? " checked" : ""}> <span>Also show them as a short message over the chart</span></label></fieldset>
      <fieldset class="ch-fs"><legend>Learning Assist</legend><label class="ch-check"><input type="checkbox" name="assist"${me.prefs.assist ? " checked" : ""}> <span>Explain my score, the ranking and the risk behind a result. It never suggests a trade.</span></label></fieldset></form>
      <div class="ch-row"><button type="button" class="jr-btn save">Save</button><span class="msg" role="status"></span></div>`;
  }
  function wireSettings(me) {
    const form = main.querySelector("form.set"), msg = main.querySelector(".msg");
    form.addEventListener("submit", (e) => e.preventDefault());
    main.querySelector(".save").onclick = async (e) => {
      const v = readFields(form), body = { avatar: v.avatar, visibility: v.visibility, prefs: { toasts: v.toasts, assist: v.assist, notify: Object.fromEntries([...form.querySelectorAll("[data-k]")].map((x) => [x.dataset.k, x.checked])) } };
      if (me.can_rename && v.username?.trim() && v.username.trim() !== me.username) body.username = v.username.trim();
      e.target.disabled = true; msg.textContent = "";
      try { await api.setProfile(body); await store.refresh(); ctx.say("Saved."); env.reload(); }
      catch (x) { msg.textContent = x.message; form.querySelector("#pf-name").setAttribute("aria-invalid", String(/name/i.test(x.message))); }
      e.target.disabled = false;
    };
  }

  function profileHtml(p) {
    const head = `<div class="jr-card ch-row" style="gap:14px">${avatarHtml(p.avatar, true)}<div class="grow"><h2>${esc(p.name)}</h2><p class="jr-muted">${p.hidden ? "This trader shares the name and picture only." : `${divisionHtml(p.division)} · taking part since ${esc(p.since)}`}</p></div>${p.me ? '<span class="ch-tag">This is you</span>' : '<button type="button" class="jr-ibtn rep">Report this name…</button>'}</div>`;
    if (p.hidden) return head;
    return `${head}<h3 class="sec">All time</h3><div class="cp-stats">${stat("Rating", p.rating ?? "–", p.rating === null ? "provisional or none" : `highest division ${divisionHtml(p.highest_division)}`)}${stat("Matches", p.matches, `${p.wins} won, ${p.draws} drawn, ${p.losses} lost`)}${stat("Ranked results", p.competitions, plural(p.podiums, "top 3 place"))}${stat("This season", p.season ? ordinal(p.season.rank) : "–", p.season ? `of ${p.season.of}, ${score(p.season.points)} points` : "no counted result")}</div>
      <div class="jr-ws-cols"><div class="jr-card"><h3>Recent ranked results</h3>${p.recent.length ? `<div class="ch-scroll" tabindex="0" role="region" aria-label="Recent ranked results table"><table class="jr-table"><thead><tr><th scope="col">Competition</th><th scope="col">Date</th><th scope="col">Place</th><th scope="col" class="num">Score</th></tr></thead><tbody>${p.recent.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(realDate(r.at))}</td><td>${r.place ? `${ordinal(r.place)} of ${r.of}` : "solo"}</td><td class="num">${score(r.score)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="jr-muted">None yet.</p>'}</div>
        <div class="jr-card"><h3>Achievements</h3>${p.achievements.length ? `<ul>${p.achievements.map((a) => `<li><b>${esc(a.title)}</b><br><span class="jr-small jr-muted">${esc(a.description)}</span></li>`).join("")}</ul>` : '<p class="jr-muted">None yet.</p>'}</div></div>`;
  }

  return {
    // ------------------------------------------------------------------------------- my results
    async results(_arg, live) {
      const cat = await api.catalog();
      const f = { season: "", mode: "", instrument: "", outcome: "", ranked: "", since: "", until: "", offset: 0, limit: LIMIT };
      const first = await api.results(f);
      if (!live()) return;
      main.innerHTML = `<div class="ch-row"><h2 class="grow">My Results</h2><button type="button" class="jr-ibtn jrn">Trades in the journal</button><button type="button" class="jr-ibtn ana">Performance analytics</button></div><p class="jr-muted">Every result stays here, good and bad. Practice trades are never part of it.</p>
        <form class="ch-filters" aria-label="Filter results"><label>Season<select name="season">${opt(first.seasons.map((s) => [s.id, s.name]), "", "All")}</select></label><label>Mode<select name="mode">${opt([["live", "Live competitions"], ["solo", "Assessments and practice runs"], ["duel", "Head-to-head"]], "", "All")}</select></label>
          <label>Instrument<select name="instrument">${opt(cat.facets.instruments.map((x) => [x, x]), "", "All")}</select></label><label>Ended as<select name="outcome">${opt([["completed", "Completed"], ["eliminated", "Eliminated"], ["withdrawn", "Withdrawn"], ["disqualified", "Disqualified"], ["void", "Not counted"]], "", "All")}</select></label>
          <label>Ranked<select name="ranked">${opt([["true", "Ranked"], ["false", "Unranked"]], "", "Both")}</select></label><label>From<input type="date" name="since"></label><label>To<input type="date" name="until"></label></form><div class="rows" aria-live="polite"></div>`;
      const rows = main.querySelector(".rows"), form = main.querySelector("form");
      const draw = (r) => {
        const to = Math.min(f.offset + r.items.length, r.total);
        rows.innerHTML = r.items.length ? `<div class="ch-scroll" tabindex="0" role="region" aria-label="Results table"><table class="jr-table cp-table"><thead><tr><th scope="col">Competition</th><th scope="col">Date</th><th scope="col">Result</th><th scope="col">Place</th><th scope="col" class="num">Score</th><th scope="col" class="num">Return</th><th scope="col" class="num">Max drawdown</th><th scope="col" class="num">Rating</th><th scope="col" class="num">Season points</th><th scope="col">Achievements</th></tr></thead><tbody>${r.items.map((x) => `<tr><td class="wrap"><button type="button" class="ch-link" ${x.status === "active" ? `data-comp="${esc(x.competition_id)}"` : `data-result="${esc(x.participant_id)}"`}>${esc(x.name)}</button><br><span class="jr-small jr-muted">${esc(x.format_name)}${x.mode === "solo" ? `, attempt ${x.attempt}` : ""}${x.ranked ? "" : ", unranked"}</span></td><td>${esc(realDate(x.at))}</td><td>${partHtml(x)}${x.outcome && x.status !== "finalized" ? "<br><span class=\"jr-small jr-muted\">provisional</span>" : ""}</td><td>${x.place ? `${ordinal(x.place)} of ${x.of}` : "—"}</td><td class="num">${score(x.score)}</td><td class="num">${pct(x.return_pct)}</td><td class="num">${pct(x.drawdown_pct, { sign: false })}</td><td class="num">${x.rating ? signed(x.rating.change) : "—"}</td><td class="num">${score(x.points)}</td><td>${x.achievements.map((a) => esc(a.title)).join(", ") || "—"}</td></tr>`).join("")}</tbody></table></div>
          ${r.total > LIMIT ? `<div class="cp-page" style="margin-top:8px"><button type="button" class="jr-ibtn prev"${f.offset ? "" : " disabled"}>Previous</button><span class="jr-small">${f.offset + 1} to ${to} of ${r.total}</span><button type="button" class="jr-ibtn next"${to < r.total ? "" : " disabled"}>Next</button></div>` : ""}` : '<p class="ch-empty">No result here. A practice run is a good first one: nothing is ranked.</p>';
        rows.querySelector(".prev")?.addEventListener("click", () => { f.offset = Math.max(0, f.offset - LIMIT); load(); });
        rows.querySelector(".next")?.addEventListener("click", () => { f.offset += LIMIT; load(); });
        wire(rows);
      };
      let seq = 0;
      const day = (v, add) => (v ? new Date(`${v}T00:00:00`).getTime() + add : "");
      const load = async () => { const my = ++seq; try { const r = await api.results({ ...f, since: day(f.since, 0), until: day(f.until, 86_400_000) }); if (my === seq && live()) draw(r); } catch (e) { ctx.say(e.message, "warn"); } };
      form.addEventListener("submit", (e) => e.preventDefault());
      form.addEventListener("input", () => { Object.assign(f, readFields(form), { offset: 0 }); load(); });
      main.querySelector(".jrn").onclick = () => ctx.openJournal("competitions", "All competition trades");
      main.querySelector(".ana").onclick = () => ctx.openAnalytics("competitions", "All competition trades");
      draw(first);
      return { live: (what) => { if (what === "overview") load(); } };
    },

    // ----------------------------------------------------------------------------------- report
    async result(pid, live) {
      const r = await api.result(pid), c = r.competition, s = r.summary, m = r.financial;
      const [names, table] = await Promise.all([env.lessonNames(), c.mode === "solo" ? null : store.standings(c.id).catch(() => null)]);
      if (!live()) return;
      const perf = r.rounds.map((x) => x.performance).filter(Boolean), scope = `entry:${pid}`, label = c.name;
      const mine = table?.rows.find((x) => x.handle === store.handle), ahead = mine?.place > 1 ? [...table.rows].reverse().find((x) => x.place && x.place < mine.place) : null;
      let why = null;
      if (ahead) { try { why = await api.compare(c.id, ahead.handle, store.handle); } catch { /* the report stands without it */ } }
      if (!live()) return;
      main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="results">← My Results</button></div>
        <div class="ch-row"><h2 class="grow">${esc(c.name)}</h2>${partHtml(s)}${provisionalHtml({ provisional: !s.final })}</div><p class="jr-muted">${esc(c.format_name)}${c.ranked ? ", ranked" : ", unranked"}${c.mode === "solo" ? `, attempt ${s.attempt} of ${s.attempts}` : ""}. ${esc(realDate(s.started_at))}.</p>
        ${s.reason ? `<p>${esc(s.reason)}</p>` : ""}${s.not_placed ? `<p class="jr-warn">${esc(s.not_placed)}</p>` : ""}
        <div class="cp-stats">${c.mode === "solo" ? "" : stat("Place", s.place ? ordinal(s.place) : "none", s.place ? `of ${s.of} placed` : "not placed")}${(s.outcome === "eliminated" ? stat("Score", "–", "none after a loss limit") : stat("Score", score(s.score), "of 100"))}${m ? stat("Net return", pct(m.return_pct), esc(fmtSignedMoney(m.net_pnl))) + stat("Max drawdown", pct(m.drawdown_pct, { sign: false }), "from an equity peak") : ""}${r.rating ? stat("Rating", Math.round(r.rating.after), `${signed(r.rating.change)} from ${Math.round(r.rating.before)}`) : ""}${r.season_points ? stat("Season points", score(r.season_points.points), r.season_points.counted ? "counts among your best" : "not among your best now") : ""}</div>
        <div class="jr-ws-cols"><section class="jr-card"><h3>Score</h3>${r.score.components.length ? partsHtml(r.score.components) : '<p class="jr-muted">No score: there was nothing to judge.</p>'}${r.score.rounds > 1 ? `<p class="jr-small jr-muted" style="margin-top:8px">The average of ${r.score.rounds} rounds.</p>` : ""}</section>
          ${m ? `<section class="jr-card"><h3>Account</h3><dl class="ch-kv"><dt>Start balance</dt><dd>${esc(usd(m.starting_balance))}</dd><dt>Final balance</dt><dd>${esc(r.rounds.length === 1 ? fmtMoney(r.rounds[0].final_balance) : "per round below")}</dd><dt>Final equity</dt><dd>${esc(fmtMoney(m.final_equity))}</dd><dt>Net profit or loss</dt><dd>${esc(fmtSignedMoney(m.net_pnl))}</dd><dt>Commissions</dt><dd>${esc(fmtMoney(m.commission))}</dd><dt>Closed trades</dt><dd>${m.trades}</dd><dt>Opened with a stop loss</dt><dd>${m.with_stop} of ${m.trades}</dd>${perf.length === 1 && perf[0].trades ? `<dt>Won</dt><dd>${perf[0].wins} of ${perf[0].trades}</dd><dt>Average win, loss</dt><dd>${esc(perf[0].avg_win ? fmtMoney(perf[0].avg_win) : "—")}, ${esc(perf[0].avg_loss ? fmtMoney(perf[0].avg_loss) : "—")}</dd><dt>Profit factor</dt><dd>${perf[0].profit_factor ? score(perf[0].profit_factor, 2) : "—"}</dd>` : ""}</dl></section>` : ""}</div>
        ${store.overview?.me.prefs.assist !== false && r.score.components.length ? assistHtml({ components: r.score.components, numbers: m ?? {}, ranked: c.ranked, final: true, gapText: mine?.place ? `You finished ${ordinal(mine.place)} of ${table.placed}. Places follow the score; ties are decided by ${c.scoring.ties.slice(1, 3).map((x) => x.toLowerCase()).join(", then ")}.` : "" }) : ""}
        ${why ? `<h3 class="sec">Why ${esc(why.a.name)} finished ahead of you</h3><section class="jr-card">${compareHtml(why)}</section>` : ""}
        ${r.rating ? `<div class="jr-card"><h3>Rating</h3><p>${esc(cap(r.rating.outcome))} against an opponent rated ${r.rating.opponent_rating}. ${Math.round(r.rating.before)} became ${Math.round(r.rating.after)} (${signed(r.rating.change)}), and the uncertainty went from ${Math.round(r.rating.rd_before)} to ${Math.round(r.rating.rd_after)}. Division: ${r.rating.division_before === r.rating.division_after ? divisionHtml(r.rating.division_after) : `${divisionHtml(r.rating.division_before)} to ${divisionHtml(r.rating.division_after)}`}.</p></div>` : ""}
        ${r.rounds.map((x) => `<h3 class="sec">${esc(x.name)}${r.rounds.length > 1 ? ` <span class="jr-muted" style="font-weight:400">score ${score(x.result?.score)}, ${esc(fmtMoney(x.starting_balance))} to ${esc(fmtMoney(x.final_balance))}</span>` : ""}</h3><div class="jr-card"><div data-eq="${x.n}"></div></div>`).join("")}
        ${r.events.length ? `<h3 class="sec">Recorded rule events</h3><div class="jr-card"><ul>${r.events.map((e) => `<li><b>${esc(e.title)}</b>${r.rounds.length > 1 ? `, round ${e.round + 1}` : ""}: ${esc(e.message)}</li>`).join("")}</ul></div>` : ""}
        <h3 class="sec">What to take from it</h3><div class="jr-ws-cols"><div class="jr-card"><h3>Shown in the numbers</h3>${r.strengths.length ? `<ul>${r.strengths.map((x) => `<li><b>${esc(x.title)}.</b> ${esc(x.text)}</li>`).join("")}</ul>` : '<p class="jr-muted">No part scored 80 or more this time.</p>'}</div>
          <div class="jr-card"><h3>Worth improving</h3>${r.improve.length ? `<ul>${r.improve.map((x) => `<li><b>${esc(x.title)}.</b> ${esc(x.text)}</li>`).join("")}</ul>` : '<p class="jr-muted">Nothing in the record stands out.</p>'}</div>
          <div class="jr-card"><h3>Recommended practice</h3>${r.recommendations.length ? `<ul>${r.recommendations.map((x) => `<li><button type="button" class="ch-link" data-${x.kind}="${esc(x.target)}">${esc(x.kind === "lesson" ? names[x.target] ?? x.name.replaceAll("-", " ") : x.name)}</button> <span class="ch-tag">${esc(cap(x.kind))}</span><br><span class="jr-small jr-muted">${esc(x.why)}</span></li>`).join("")}</ul>` : '<p class="jr-muted">Nothing specific follows from this result.</p>'}</div>
          <div class="jr-card"><h3>Review it yourself</h3><ul>${r.review.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="ch-btns" style="margin-top:8px">${s.final ? askButton("competition", pid) + shareButton("competition", pid) : ""}<button type="button" class="jr-ibtn jrn">Trades in the journal</button><button type="button" class="jr-ibtn ana">Performance analytics</button></div></div></div>
        ${r.achievements.length ? `<div class="jr-card"><h3>Achievements</h3><div class="ch-btns">${r.achievements.map((a) => `<span class="ch-tag">✓ ${esc(a.title)}</span>`).join("")}</div></div>` : ""}
        ${r.appeal ? `<div class="jr-card"><h3>Your appeal</h3><p>${esc(cap(r.appeal.status))}. ${esc(r.appeal.note ?? "")}</p></div>` : r.can_appeal ? '<div class="jr-card ch-row"><p class="grow">If you think a fault in SOBA caused this, you can appeal once within 14 days. A person reads it.</p><button type="button" class="jr-ibtn app">Appeal…</button></div>' : ""}
        <div class="ch-row"><p class="grow jr-small jr-muted">${esc(r.note)}</p><button type="button" class="jr-ibtn" data-comp="${esc(c.id)}">${c.mode === "solo" ? "Rules and attempts" : "Full standings"}</button></div>`;
      const charts = r.rounds.map((x) => equityChart(main.querySelector(`[data-eq="${x.n}"]`), equityData(x, c), { height: 230 }));
      wire();
      main.querySelector(".jrn").onclick = () => ctx.openJournal(scope, label);
      main.querySelector(".ana").onclick = () => ctx.openAnalytics(scope, label);
      main.querySelector(".app")?.addEventListener("click", () => openDialog("Appeal this result", '<label class="f">What went wrong? Describe facts that can be checked, such as times and orders.<textarea name="t" rows="5" maxlength="2000"></textarea></label>', { okLabel: "Send appeal", onOk: async (d) => { await api.appeal(pid, d.querySelector("[name=t]").value.trim()); ctx.say("Your appeal was sent."); env.reload(); } }));
      return { live: (what) => { if (what === "overview" && !s.final) env.reload(); }, destroy: () => charts.forEach((x) => x.destroy()) };
    },

    // ---------------------------------------------------------------------------------- profiles
    async profile(arg, live) {
      const o = await store.refresh(), p = await api.trader(o.me.handle);
      if (!live()) return;
      main.innerHTML = `${profileHtml(p)}<p class="jr-small jr-muted">This is what others see${o.me.visibility === "limited" ? " when your profile is public. Now it is limited, so they see the name and picture only" : ""}.</p>${settingsHtml(o.me)}${o.admin ? '<div class="jr-card ch-row"><p class="grow">You are an administrator of this SOBA server.</p><button type="button" class="jr-ibtn" data-go="admin">Reviews and appeals</button></div>' : ""}`;
      wire(); wireSettings(o.me);
      if (arg === "settings") main.querySelector("#cp-settings").scrollIntoView();
    },
    async trader(handle, live) {
      if (handle === store.handle) return show("profile");
      const p = await api.trader(handle);
      if (!live()) return;
      main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="boards">← Leaderboards</button></div>${profileHtml(p)}`;
      wire();
      main.querySelector(".rep")?.addEventListener("click", () => openDialog(`Report the name ${p.name}`, '<p>For names that pretend to be another person, or insult somebody. A person decides; the trader isn\'t told who reported it.</p><label class="f">What is wrong with it?<textarea name="t" rows="3" maxlength="2000"></textarea></label>', { okLabel: "Send report", onOk: async (d) => { await api.reportTrader(handle, d.querySelector("[name=t]").value.trim()); ctx.say("Thank you. The report was sent."); } }));
    },

    // ----------------------------------------------------------------------------- administration
    async admin(_arg, live) {
      const q = await api.adminQueue();
      if (!live()) return;
      const fact = (o) => `<dl class="ch-facts">${Object.entries(o).map(([k, v]) => `<dt>${esc(k.replaceAll("_", " "))}</dt><dd>${esc(typeof v === "object" ? JSON.stringify(v) : String(v))}</dd>`).join("")}</dl>`;
      main.innerHTML = `<div class="ch-btns"><button type="button" class="ch-link" data-go="profile">← Trader Profile</button></div><h2>Reviews and appeals</h2><p class="jr-muted">Observations are facts that were noticed automatically, not proof. Every decision needs a reason, is shown to the person and stays in the log below.</p>
        <h3 class="sec">Open observations (${q.flags.length})</h3>${q.flags.map((f) => `<div class="jr-card" data-f="${f.id}"><div class="ch-row"><b class="grow">${esc(f.meaning)}</b>${f.holds ? '<span class="ch-tag">Holds the results</span>' : ""}</div><p class="jr-muted">${f.trader ? esc(f.trader.name) : ""}${f.competition ? `, ${esc(f.competition.name)}` : ""}, ${esc(realDate(f.at))}</p>${fact(f.evidence)}<div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn" data-d="dismiss">Dismiss…</button><button type="button" class="jr-ibtn" data-d="uphold">Uphold…</button></div></div>`).join("") || '<p class="jr-muted">None.</p>'}
        <h3 class="sec">Open appeals (${q.appeals.length})</h3>${q.appeals.map((a) => `<div class="jr-card" data-a="${a.id}"><b>${esc(a.trader.name)}</b> <span class="jr-muted">${esc(realDate(a.at))}</span><p style="margin-top:5px">${esc(a.text)}</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn" data-d="accept">Accept…</button><button type="button" class="jr-ibtn" data-d="reject">Reject…</button></div></div>`).join("") || '<p class="jr-muted">None.</p>'}
        <h3 class="sec">Decision log</h3>${q.audit.length ? `<div class="ch-scroll" tabindex="0" role="region" aria-label="Decision log table"><table class="jr-table"><thead><tr><th scope="col">When</th><th scope="col">Action</th><th scope="col">About</th><th scope="col">Reason</th></tr></thead><tbody>${q.audit.map((x) => `<tr><td>${esc(realDate(x.at))}</td><td>${esc(x.action)}</td><td>${esc(x.target)}</td><td>${esc(x.reason)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="jr-muted">Empty.</p>'}`;
      wire();
      main.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => {
        const f = b.closest("[data-f]")?.dataset.f, a = b.closest("[data-a]")?.dataset.a, d = b.dataset.d;
        openDialog(`${cap(d)}: write the reason`, `<p>${d === "uphold" ? "The participant is disqualified (or the reported name is removed), and the places and season points of the others are calculated again." : d === "accept" ? "A disqualification is taken back and the calculated result counts again." : "Nothing changes in the results."}</p><label class="f">Reason, shown to the person<textarea name="r" rows="3" maxlength="1000"></textarea></label>`, { okLabel: cap(d), onOk: async (r) => { const why = r.querySelector("[name=r]").value; if (f) await api.adminFlag(f, d, why); else await api.adminAppeal(a, d === "accept", why); show("admin"); } });
      }));
    },
  };
}
