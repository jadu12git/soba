// Pages: Overview, Leaderboards, Seasons.

import { esc, ordinal, plural, realDate, score } from "./model.js";
import { compRow, divisionHtml, moveHtml, resultRow, stat, traderHtml } from "./views.js";
import { ratingLine } from "./rating-line.js";

const PAGE = 50;
const cell = (v) => (v === null || v === undefined ? "—" : typeof v === "number" && !Number.isInteger(v) ? String(v) : esc(String(v)));

export function boardTable(b, { small = false } = {}) {
  if (!b.rows.length) return '<p class="ch-empty">Nobody is on this leaderboard yet. Places appear only from verified results.</p>';
  const cols = small ? [] : b.columns;
  return `<div class="ch-scroll"${small ? "" : ` tabindex="0" role="region" aria-label="${esc(b.name)} table"`}><table class="jr-table cp-table"><caption class="sr">${esc(b.name)}</caption><thead><tr><th scope="col">Rank</th>${small ? "" : '<th scope="col"><abbr title="Compared with the first snapshot of today">Move</abbr></th>'}<th scope="col">Trader</th><th scope="col" class="num">${esc(b.value)}</th>${cols.map((c) => `<th scope="col"${c.id === "division" || c.id === "passed" ? "" : ' class="num"'}>${esc(c.title)}</th>`).join("")}</tr></thead>
    <tbody>${b.rows.map((r) => `<tr class="${r.me ? "me" : ""}"${r.me ? ' aria-current="true"' : ""}><td class="rank">${r.rank}</td>${small ? "" : `<td>${moveHtml(r.move)}</td>`}<td>${traderHtml(r)}</td><td class="num"><b>${cell(r.value)}</b></td>${cols.map((c) => (c.id === "division" ? `<td>${divisionHtml(r.division)}</td>` : c.id === "passed" ? `<td>${cell(r.passed)}</td>` : `<td class="num">${cell(r[c.id])}</td>`)).join("")}</tr>`).join("")}</tbody></table></div>`;
}

export function ladderHtml(divisions, at) {
  return `<ol class="ch-btns" style="list-style:none;padding:0;margin:0" aria-label="Divisions">${divisions.map((d) => `<li class="ch-tag" style="padding:4px 10px;${d.name === at ? "outline:1px solid var(--accent);color:var(--ink)" : ""}"${d.name === at ? ' aria-current="true"' : ""}>${divisionHtml(d.name)}&nbsp;<span class="jr-muted">${d.from === null ? `below ${d.below}` : `from ${d.from}`}</span>${d.name === at ? '<span class="sr"> (your division)</span>' : ""}</li>`).join("")}</ol>`;
}

export function mainPages(env) {
  const { api, store, main, show, wire, ctx } = env;
  let picked = "";

  return {
    async overview(_arg, live) {
      const o = await store.refresh();
      const [me, duels, method, list, cat] = await Promise.all([api.trader(o.me.handle), api.duels(), api.method(), api.boards(), api.catalog({ phase: "upcoming" })]);
      const featured = list.boards.filter((b) => b.total).sort((a, b) => b.total - a.total).slice(0, 3);
      const boards = await Promise.all(featured.map((b) => api.board(b.id, { limit: 5 })));
      const lessons = await env.lessonNames();
      if (!live()) return;
      const r = o.rating, s = o.season.standing, now = store.clock.now(), d = r.division;
      const upcoming = cat.items.filter((c) => c.mode === "live" && !c.mine).slice(0, 4);
      const best = o.recent.length ? me.recent.filter((x) => x.place).sort((a, b) => a.place - b.place)[0] : null;
      main.innerHTML = `<h2>Overview</h2>
        ${o.active.length ? `<div class="jr-ws-cols">${o.active.map((c) => `<div class="jr-card"><div class="ch-row"><b class="grow" style="font-size:calc(15px*var(--fs,1))">${esc(c.name)}</b><span class="ch-tag">Running</span></div><p class="jr-muted">${esc(c.level)}</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-enter="${esc(c.id)}">Open competition account</button><button type="button" class="jr-ibtn" data-comp="${esc(c.id)}">Standings and rules</button></div></div>`).join("")}</div>` : ""}
        <h3 class="sec">All time</h3>
        <div class="cp-stats">${stat("Head-to-head rating", r.rating ?? "–", r.rating === null ? "no ranked match yet" : `deviation ${r.rd}${r.provisional ? ", provisional" : ""}`)}${stat("Division", divisionHtml(d.label), esc(d.note || d.next?.note || (d.next ? `${d.next.points} points to ${d.next.label}` : "")))}${stat("Highest rating", r.best ?? "–", me.highest_division ? `division ${divisionHtml(me.highest_division)}` : "")}
          ${stat("Matches", r.matches, `${r.wins} won, ${r.draws} drawn, ${r.losses} lost`)}${stat("Ranked results", me.competitions, best ? `best recent place ${ordinal(best.place)} of ${best.of}` : `${plural(me.podiums, "top 3 place")}`)}</div>
        <h3 class="sec">${esc(o.season.name)} <span class="jr-muted" style="font-weight:400">until ${esc(realDate(o.season.ends_at))}</span></h3>
        <div class="cp-stats">${stat("Season place", s ? ordinal(s.rank) : "–", s ? `of ${s.of}` : "after your first counted result")}${stat("Season points", s ? score(s.value) : "–", `the best ${o.season.rules.counted} results count`)}${stat("Results this season", o.season.results.length, `${o.season.results.filter((x) => x.counted).length} counted`)}</div>
        ${o.path.next ? `<h3 class="sec">A way in, one step at a time</h3><ol class="cp-path">${o.path.steps.map((x, i) => `<li class="${x.done ? "done" : x.id === o.path.next ? "next" : ""}"${x.id === o.path.next ? ' aria-current="step"' : ""}><span class="n">${x.done ? "✓ Done" : `Step ${i + 1}${x.id === o.path.next ? ", next" : ""}`}</span><b>${esc(x.title)}</b><span class="jr-small jr-muted">${esc(x.text)}</span>
          ${x.lessons ? `<ul class="jr-small">${x.lessons.map((l) => `<li><button type="button" class="ch-link" data-lesson="${esc(l.id)}">${esc(lessons[l.id] ?? l.id.replaceAll("-", " "))}</button>${l.done ? " ✓" : ""}</li>`).join("")}</ul>` : x.done ? "" : `<div class="ch-btns"><button type="button" class="jr-ibtn" data-go="${x.id === "assessment" ? "ranked" : "competitions"}" data-arg="${x.id === "practice" ? "format=practice" : ""}">Show them</button></div>`}</li>`).join("")}</ol><p class="jr-small jr-muted">Nothing of this is required, and no lesson ever needs a competition.</p>` : ""}
        <div class="jr-ws-cols"><div class="jr-card"><h3>Coming up</h3><div class="jr-list">${[...o.registered, ...upcoming].map((c) => compRow(c, now)).join("") || '<p class="jr-muted">Nothing is scheduled.</p>'}</div><button type="button" class="ch-link" data-go="competitions" style="margin-top:8px">All competitions</button></div>
          <div class="jr-card"><h3>Recent results</h3>${o.recent.map(resultRow).join("") || '<p class="jr-muted">None yet.</p>'}${o.recent.length ? '<button type="button" class="ch-link" data-go="results" style="margin-top:8px">All results</button>' : ""}</div></div>
        <h3 class="sec">Rating history</h3><div class="jr-card"><div class="line"></div>${ladderHtml(method.divisions, d.name)}<p class="jr-small jr-muted" style="margin-top:8px">The rating changes only through finished ranked matches. Your division always follows it, so there is nothing to protect or win back.</p></div>
        <h3 class="sec">Leaderboards</h3>${boards.length ? `<div class="jr-ws-cols">${boards.map((b) => `<div class="jr-card"><h3>${esc(b.name)} <span class="grow"></span><button type="button" class="ch-link" data-go="boards" data-arg="${esc(b.id)}">Open</button></h3>${boardTable(b, { small: true })}</div>`).join("")}</div>` : '<p class="jr-muted">No leaderboard has a verified result yet. They fill up as people finish ranked competitions and official challenges.</p>'}
        <h3 class="sec">Competitive achievements</h3>${me.achievements.length ? `<div class="ch-btns">${me.achievements.map((a) => `<span class="ch-tag" title="${esc(a.description)}">✓ ${esc(a.title)}</span>`).join("")}</div>` : '<p class="jr-muted">None yet. The Academy lists what each one needs.</p>'}`;
      ratingLine(main.querySelector(".line"), duels.history);
      wire();
    },

    // ------------------------------------------------------------------------------ leaderboards
    async boards(arg, live) {
      const { boards } = await api.boards();
      if (!live()) return;
      if (arg) picked = arg;
      if (!boards.some((b) => b.id === picked)) picked = (boards.find((b) => b.total) ?? boards[0]).id;
      const groups = [...new Set(boards.map((b) => b.group))];
      const f = { q: "", division: "", offset: 0 };
      main.innerHTML = `<h2>Leaderboards</h2><p class="jr-muted">Each leaderboard compares results made under the same conditions. There is no list that mixes different account sizes or rules, and practice accounts are never ranked.</p>
        <div class="cp-boards"><nav aria-label="Leaderboards">${groups.map((g) => `<h3>${esc(g)}</h3>${boards.filter((b) => b.group === g).map((b) => `<button type="button" data-b="${esc(b.id)}">${esc(b.name)}<span>${b.total}<span class="sr"> traders</span></span></button>`).join("")}`).join("")}</nav>
          <div class="main"><select class="one" aria-label="Leaderboard">${groups.map((g) => `<optgroup label="${esc(g)}">${boards.filter((b) => b.group === g).map((b) => `<option value="${esc(b.id)}">${esc(b.name)} (${b.total})</option>`).join("")}</optgroup>`).join("")}</select>
            <div class="hd"></div><form class="ch-filters" role="search"><label class="q">Find a trader<input type="search" name="q" maxlength="20" placeholder="Name"></label><label class="dv" hidden>Division<select name="division"></select></label><button type="button" class="jr-ibtn mine">Show my place</button></form><div class="tb" aria-live="polite"></div></div></div>`;
      const nav = main.querySelector(".cp-boards nav"), sel = main.querySelector("select.one"), form = main.querySelector("form"), tb = main.querySelector(".tb"), hd = main.querySelector(".hd");
      let seq = 0, last = null;
      async function load(focus = false) {
        const my = ++seq;
        let b;
        try { b = await api.board(picked, { ...f, limit: PAGE }); } catch (e) { tb.innerHTML = `<p class="jr-warn">${esc(e.message)}</p>`; return; }
        if (my !== seq || !live()) return;
        last = b;
        nav.querySelectorAll("[data-b]").forEach((x) => (x.dataset.b === picked ? x.setAttribute("aria-current", "true") : x.removeAttribute("aria-current")));
        sel.value = picked;
        hd.innerHTML = `<h3 class="sec" style="margin:0">${esc(b.name)}</h3><p class="jr-small" style="color:var(--tx2);margin-top:4px">${esc(b.method)}</p><p class="jr-small jr-muted">Updated ${esc(realDate(b.updated_at))}. Equal results share a rank, and the next rank is skipped.${b.me ? ` Your rank is <b>${b.me.rank}</b>.` : " You aren't on it yet."}</p>`;
        const dv = form.querySelector(".dv");
        dv.hidden = !b.divisions.length;
        if (b.divisions.length && !dv.querySelector("option")) dv.querySelector("select").innerHTML = `<option value="">All</option>${b.divisions.map((x) => `<option>${esc(x)}</option>`).join("")}`;
        form.querySelector(".mine").disabled = !b.me;
        const to = Math.min(b.offset + b.rows.length, b.total);
        tb.innerHTML = `${f.q || f.division ? (b.rows.length ? "" : '<p class="ch-empty">Nobody matches.</p>') : ""}${b.rows.length || !(f.q || f.division) ? boardTable(b) : ""}${b.total > PAGE ? `<div class="cp-page" style="margin-top:8px"><button type="button" class="jr-ibtn prev"${b.offset ? "" : " disabled"}>Previous</button><span class="jr-small">${b.offset + 1} to ${to} of ${b.total}</span><button type="button" class="jr-ibtn next"${to < b.total ? "" : " disabled"}>Next</button></div>` : ""}`;
        tb.querySelector(".prev")?.addEventListener("click", () => { f.offset = Math.max(0, f.offset - PAGE); load(); });
        tb.querySelector(".next")?.addEventListener("click", () => { f.offset += PAGE; load(); });
        wire(tb);
        if (focus) tb.querySelector("tr.me")?.scrollIntoView({ block: "center" });
      }
      const choose = (id) => { picked = id; Object.assign(f, { q: "", division: "", offset: 0 }); form.reset(); load(); };
      nav.querySelectorAll("[data-b]").forEach((b) => (b.onclick = () => choose(b.dataset.b)));
      sel.onchange = () => choose(sel.value);
      let t = 0;
      form.addEventListener("submit", (e) => e.preventDefault());
      form.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { f.q = form.q.value; f.division = form.division.value; f.offset = 0; load(); }, 250); });
      form.querySelector(".mine").onclick = () => { if (!last?.me) return; form.reset(); Object.assign(f, { q: "", division: "", offset: Math.floor(last.me.index / PAGE) * PAGE }); load(true); };
      await load();
    },

    // ----------------------------------------------------------------------------------- seasons
    async seasons(_arg, live) {
      const r = await api.seasons();
      const tops = Object.fromEntries(await Promise.all(r.seasons.map(async (s) => [s.id, await api.board(`season:${s.id}`, { limit: 3 })])));
      if (!live()) return;
      const card = (s) => { const b = tops[s.id], cur = s.id === r.current; return `<div class="jr-card"><div class="ch-row"><b class="grow" style="font-size:calc(15px*var(--fs,1))">${esc(s.name)}</b><span class="ch-tag">${cur ? "Current season" : s.archived_at ? "Archived" : esc(s.status)}</span></div>
          <p class="jr-muted">${esc(realDate(s.starts_at))} to ${esc(realDate(s.ends_at))}. ${plural(b.total, "trader")} with a counted result.</p>
          ${s.standing ? `<p style="margin-top:6px">You: <b>${ordinal(s.standing.rank)}</b> of ${s.standing.of} with ${score(s.standing.value)} points.</p>` : '<p style="margin-top:6px">You have no counted result.</p>'}
          ${b.rows.length ? `<h3 style="margin-top:10px">${cur ? "Leading now" : "Champions"}</h3>${boardTable(b, { small: true })}` : ""}
          ${s.results.length ? `<h3 style="margin-top:10px">Your results</h3><div class="ch-scroll" tabindex="0" role="region" aria-label="Your results table"><table class="jr-table"><thead><tr><th scope="col">Competition</th><th scope="col">Date</th><th scope="col" class="num">Points</th><th scope="col">Counts</th></tr></thead><tbody>${s.results.map((x) => `<tr><td>${esc(x.name ?? x.def_id ?? "")}</td><td>${esc(x.at ? realDate(x.at) : "")}</td><td class="num">${score(x.points)}</td><td>${x.counted ? "✓ yes" : "no"}</td></tr>`).join("")}</tbody></table></div>` : ""}
          <button type="button" class="ch-link" data-go="boards" data-arg="season:${esc(s.id)}" style="margin-top:8px">Full standings</button></div>`; };
      const cur = r.seasons.find((s) => s.id === r.current), old = r.seasons.filter((s) => s.id !== r.current);
      main.innerHTML = `<h2>Seasons</h2><p class="jr-muted">A season lasts three months. Season points are separate from your rating, and the rating carries over unchanged.</p>${card(cur)}
        <div class="jr-card"><h3>How points work</h3><ul><li>A placed result in a ranked competition gives its weight x (20 + 80 x the share of the field behind you).</li><li>A ranked assessment gives its weight x the score of your best attempt.</li><li>Only your best ${cur.rules.counted} results count, so taking part more often doesn't replace trading well.</li><li>Head-to-head matches change the rating and give no season points. Practice and private competitions give neither.</li><li>At the end the standings are stored and stay as they are. A later integrity decision is written next to them.</li></ul></div>
        <h3 class="sec">Earlier seasons</h3>${old.length ? `<div class="jr-ws-cols">${old.map(card).join("")}</div>` : '<p class="jr-muted">None yet. This is the first season.</p>'}`;
      wire();
    },
  };
}
