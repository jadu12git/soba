// The community in the right sidebar: short lists next to the running chart. Reading a whole post
// and writing happen in the workspace; a practice room is shown here, because it needs the chart.

import { eventRow, createPostList, noneHtml, wireLinks } from "./pages.js";
import { notificationList } from "./people.js";
import { esc, plural } from "./model.js";

const TABS = [["discover", "Discover"], ["following", "Following"], ["groups", "Groups"], ["saved", "Saved"]];

export function createPanel(el, ctx, layer, roomView) {
  const { api, store } = ctx; let tab = "discover", list = null, room = null, roomId = null, bell = null, seq = 0;
  el.classList.add("ch", "cm");
  el.innerHTML = `<div class="ch-head"><h2>Community</h2><button type="button" class="jr-ibtn nt" aria-expanded="false">Notifications</button><button type="button" class="jr-ibtn exp" title="Open the community workspace">Expand</button></div>
    <form class="cm-q ch-row jr" role="search" style="height:auto;flex-direction:row"><input type="search" name="q" class="grow" maxlength="100" placeholder="Search" aria-label="Search the community" style="width:auto"><button type="button" class="jr-btn new">Create post</button></form><div class="cm-q"><button type="button" class="jr-ibtn" data-cm-share="chart">Share this chart</button></div>
    <div class="cm-tabs" role="group" aria-label="Community lists">${TABS.map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${k === tab}">${l}</button>`).join("")}</div><div class="ch-body"></div>`;
  const body = el.querySelector(".ch-body"), nt = el.querySelector(".nt"), tabs = el.querySelector(".cm-tabs"), q = el.querySelector("form");
  el.querySelector(".exp").onclick = () => ctx.openWorkspace(); el.querySelector(".new").onclick = () => ctx.openComposer(null);
  q.onsubmit = (e) => { e.preventDefault(); ctx.go("search", q.q.value.trim()); };
  tabs.querySelectorAll("button").forEach((b) => (b.onclick = () => show(b.dataset.t)));
  nt.onclick = () => { if (bell) show(tab); else { clear(); nt.setAttribute("aria-expanded", "true"); body.innerHTML = '<h3 class="sec" style="margin:8px 0">Notifications</h3><div class="n"></div><button type="button" class="ch-link" data-sec="notifications" style="margin-top:8px">All notifications</button>'; bell = notificationList(body.querySelector(".n"), ctx, { short: true }); bell.reload().catch(fail); } };
  wireLinks(body, ctx);
  const clear = () => { seq++; list?.destroy(); list = null; bell?.destroy(); bell = null; nt.setAttribute("aria-expanded", "false"); };
  const fail = (x) => { body.innerHTML = `<p class="jr-warn" role="alert" style="margin:8px 0">${esc(x.message)}</p><button type="button" class="jr-ibtn ag">Try again</button>`; body.querySelector(".ag").onclick = () => show(tab); };
  const badge = () => { const n = store.me?.unread?.notifications ?? 0; nt.innerHTML = `Notifications${n ? ` <span class="cm-n" aria-label="${n} new">${n > 99 ? "99+" : n}</span>` : ""}`; };

  async function show(t) {
    if (room) return;
    tab = t; clear(); const my = seq; tabs.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === t)));
    body.innerHTML = '<p class="ch-empty" role="status">Loading…</p>';
    try {
      if (!store.me || !store.catalog) await store.load();
      if (my !== seq) return;
      const lim = store.me.limits.active ? `<div class="cm-state" role="note">${esc(store.me.limits.text)}</div>` : "";
      if (t === "groups") {
        const [g, e] = await Promise.all([api.groups({}), api.events({})]); if (my !== seq) return; const m = g.mine;
        const row = (x, s) => `<button type="button" class="cm-row" data-group="${esc(x.id)}"><b>${esc(x.name)}</b><span>${s ?? plural(x.members, "member")}</span></button>`;
        body.innerHTML = `${lim}${m.invited.map((x) => row(x, "You are invited")).join("")}${m.member.map((x) => row(x)).join("") || '<p class="cm-help" style="margin:8px 0">You are in no group yet.</p>'}${e.rooms.length ? `<h3 class="sec">Open practice rooms</h3>${e.rooms.map((r) => `<button type="button" class="cm-row" data-room="${esc(r.id)}"><b>${esc(r.title)}</b><span>${esc(r.symbol)}, ${esc(r.tf)}, with ${esc(r.host.name)}</span></button>`).join("")}` : ""}${e.items.length ? `<h3 class="sec">Events</h3>${e.items.slice(0, 4).map((x) => eventRow(x, ctx)).join("")}` : ""}<button type="button" class="ch-link" data-sec="groups" style="margin-top:10px">Discover groups</button>`;
        return;
      }
      body.innerHTML = `${lim}${t === "discover" ? '<h3 class="sec" style="margin:8px 0 0">Recent discussions</h3>' : ""}<div class="feed"></div>`;
      list = createPostList(body.querySelector(".feed"), ctx, { compact: true, none: t === "saved" ? '<p class="ch-empty">Nothing saved yet.</p>' : noneHtml(t), load: (cursor) => (t === "saved" ? (store.me.joined ? api.saved({ offset: cursor ?? 0 }) : Promise.resolve({ items: [], next: null })) : api.feed(t === "discover" ? "latest" : t, { order: "latest", cursor, limit: 12 })) });
      await list.reload();
    } catch (x) { if (my === seq) fail(x); }
  }
  async function openRoom(id) {
    if (roomId === id && room) return;
    room?.destroy(); clear(); roomId = id; tabs.hidden = q.hidden = true; body.innerHTML = '<p class="ch-empty" role="status">Loading…</p>'; room = { destroy() {} };
    try { if (!store.catalog) await store.load(); const r = await roomView(body, ctx, id, layer); if (roomId !== id) r.destroy(); else room = r; } catch (x) { room = null; leaveRoom(); ctx.say(x.message, "warn"); }
  }
  function leaveRoom() { room?.destroy(); room = null; roomId = null; tabs.hidden = q.hidden = false; show(tab); }
  store.on((w) => { if (w === "me") badge(); if (visible && !room && !bell && (w === "again" || w === "access")) show(tab); });
  let visible = false;
  return { openRoom, leaveRoom, get room() { return roomId; }, get tab() { return tab; }, visible(on) { const was = visible; visible = on; if (on && !was && !room) show(tab); } };
}
