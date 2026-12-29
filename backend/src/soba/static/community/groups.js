// Study groups and events.

import { openDialog, options, readFields } from "../journal/ui.js";
import { pickedTags, tagPicker } from "./dialogs.js";
import { createPostList, eventRow, groupCard, wireLinks } from "./pages.js";
import { confirm, empty, fillMedia, menu, personRow, reportDialog } from "./views.js";
import { esc, eventTime, localToMs, plural, richText, timeHtml } from "./model.js";

const ROLE = { member: "Member", moderator: "Moderator", admin: "Administrator", owner: "Owner" }, RANK = ["member", "moderator", "admin", "owner"];

export async function groupsPage(main, ctx) {
  let r = await ctx.api.groups({}); const c = ctx.store.catalog, m = r.mine;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><div class="ch-row"><h2 class="grow">Study Groups</h2><button type="button" class="jr-btn mk">Start a group</button></div>
    ${m.invited.length ? `<h3 class="sec">Invitations</h3><div class="cm-grid">${m.invited.map(groupCard).join("")}</div>` : ""}${m.member.length ? `<h3 class="sec">My groups</h3><div class="cm-grid">${m.member.map(groupCard).join("")}</div>` : ""}${m.requested.length ? `<h3 class="sec">Waiting for an answer</h3><div class="cm-grid">${m.requested.map(groupCard).join("")}</div>` : ""}
    <div class="ch-row"><h3 class="sec grow">Discover</h3><label class="jr-small jr-muted">Topic <select class="tp" style="width:auto">${options(c.tags.map((t) => t.id), "", { blank: "All", label: (i) => c.tags.find((t) => t.id === i).name })}</select></label></div><div class="disc"></div></div></div>`;
  wireLinks(main.firstElementChild, ctx);
  const draw = () => { main.querySelector(".disc").innerHTML = r.items.length ? `<div class="cm-grid">${r.items.map(groupCard).join("")}</div>` : empty("No other groups here", "You can start one. A small group with a clear goal works best."); };
  draw();
  main.querySelector(".tp").onchange = async (e) => { try { r = await ctx.api.groups({ topic: e.target.value }); draw(); } catch (x) { ctx.say(x.message, "warn"); } };
  main.querySelector(".mk").onclick = async () => { if (await ctx.need()) groupForm(ctx, null, (g) => ctx.go("group", g.id)); };
  return null;
}
function groupForm(ctx, g, done) {
  const c = ctx.store.catalog, key = ctx.api.newKey(), les = new Set((g?.lessons ?? []).map((l) => l.id));
  openDialog(g ? "Group settings" : "Start a study group", `<div class="cm-form"><label class="f">Name<input name="name" maxlength="${c.limits.group_name}" value="${esc(g?.name ?? "")}"></label><label class="f">What is it about?<textarea name="description" maxlength="600">${esc(g?.description ?? "")}</textarea></label><label class="f">What the group wants to learn next<textarea name="objective" maxlength="${c.limits.group_text}">${esc(g?.objective ?? "")}</textarea></label><label class="f">Group rules<textarea name="rules" maxlength="${c.limits.group_text}">${esc(g?.rules ?? "")}</textarea></label>
    <div class="cm-pick" role="radiogroup" aria-label="Who can join">${[["public", "Public", "Everybody can read and join."], ["private", "Private", "People find it by name and ask to join. Only members read it."], ["invite", "Invitation only", "Only invited people know that it exists."]].map(([v, l, s]) => `<label><input type="radio" name="visibility" value="${v}"${(g?.visibility ?? "public") === v ? " checked" : ""}><span>${l}<small>${s}</small></span></label>`).join("")}</div>
    <div><div class="cm-help" style="margin-bottom:5px">Topics</div>${tagPicker(c, g?.topics ?? [])}</div><details><summary class="ch-link">Academy lessons the group works on</summary><div class="cm-pick">${c.lessons.map((l) => `<label><input type="checkbox" data-les value="${esc(l.id)}"${les.has(l.id) ? " checked" : ""}><span>${esc(l.title)}</span></label>`).join("")}</div></details></div>`, {
    wide: true, okLabel: g ? "Save" : "Start the group", onOk: async (r) => {
      const f = readFields(r), b = { name: f.name.trim(), description: f.description.trim(), objective: f.objective.trim(), rules: f.rules.trim(), visibility: f.visibility, topics: pickedTags(r), lessons: [...r.querySelectorAll("[data-les]:checked")].map((x) => x.value) };
      done(g ? await ctx.api.editGroup(g.id, b) : await ctx.api.createGroup(b, key));
    },
  });
}

export async function groupPage(main, ctx, id) {
  const { api, say, store } = ctx, c = store.catalog, g = await api.group(id), can = (p) => g.can.includes(p) && g.status === "active";
  const joinText = g.membership === "requested" ? "Withdraw my request" : g.membership === "invited" ? "Accept the invitation" : g.visibility === "public" ? "Join" : "Ask to join";
  const tabs = g.content ? [["posts", "Discussions"], ["about", "About and learning"], ["events", "Events and rooms"], ["members", `Members (${g.members})`], ...(g.requests ? [["requests", `Requests (${g.requests})`]] : []), ...(can("audit") ? [["history", "History"]] : [])] : [];
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main">${g.cover ? `<div class="cm-cover" data-pic="${esc(g.cover)}" data-alt=""></div>` : ""}<div class="cm-head"><div class="grow"><h2>${esc(g.name)}${g.official ? ' <span class="cm-offi">Official</span>' : ""}</h2><p class="jr-muted">${{ public: "Public group", private: "Private group", invite: "Invitation only" }[g.visibility]}, ${plural(g.members, "member")}${g.role ? `, you: ${ROLE[g.role].toLowerCase()}` : ""}</p></div>
    <div class="ch-btns">${g.role ? (can("post") ? '<button type="button" class="jr-btn wr">Write in the group</button>' : "") : g.status === "active" ? `<button type="button" class="jr-btn jn">${joinText}</button>${g.membership === "invited" ? '<button type="button" class="jr-ibtn dec">Decline</button>' : ""}` : ""}<button type="button" class="jr-ibtn mo" aria-haspopup="menu">More</button></div></div>
    ${g.status === "archived" ? '<div class="cm-state" role="note">This group is archived. It can be read but not changed.</div>' : ""}<p>${esc(g.description)}</p>
    ${g.content ? `<div class="cm-tabs" role="group" aria-label="Group sections">${tabs.map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="false">${esc(l)}</button>`).join("")}</div><div class="tab"></div>` : `${g.rules ? `<h3 class="sec">Rules</h3><div class="cm-txt">${richText(g.rules)}</div>` : ""}<p class="ch-empty">Only members can read the discussions.</p>`}</div></div>`;
  const $ = (s) => main.querySelector(s), tab = $(".tab"); let list = null; const media = fillMedia(main, ctx);
  wireLinks(main.firstElementChild, ctx);
  const safe = (f) => async (...a) => { try { await f(...a); } catch (x) { say(x.message, "warn"); } };
  if ($(".jn")) $(".jn").onclick = safe(async () => { if (!(await ctx.need())) return; await api.membership(id, g.membership !== "requested"); ctx.reload(); });
  if ($(".dec")) $(".dec").onclick = safe(async () => { await api.membership(id, false); ctx.go("groups"); });
  if ($(".wr")) $(".wr").onclick = () => ctx.openComposer({ group_id: id, audience: "group" });
  $(".mo").onclick = (e) => {
    const l = [];
    if (can("invite")) l.push(["Invite somebody", inviteDialog]);
    if (can("edit") && !g.official) l.push(["Group settings", () => groupForm(ctx, g, () => ctx.reload())]);
    if (g.can.includes("transfer")) l.push(["Hand over to another member", transferDialog]);
    if (g.can.includes("archive")) l.push([g.status === "archived" ? "Open again" : "Archive the group", safe(async () => { if (await confirm(g.status === "archived" ? "Open the group again?" : "Archive the group?", "Members can still read everything.", "Continue")) { await api.archiveGroup(id, g.status !== "archived"); ctx.reload(); } })]);
    l.push(["Mute posts of this group", safe(async () => { if (!(await ctx.need())) return; await api.mute("group", id, true); say("Its posts don't appear in your lists now. Undo it in Privacy and settings."); })]);
    if (g.role && g.role !== "owner") l.push(["Leave the group", safe(async () => { if (await confirm("Leave this group?", g.visibility === "public" ? "You can join again later." : "You lose access to its discussions at once.", "Leave")) { await api.membership(id, false); ctx.go("groups"); } })]);
    if (!g.official) l.push(["Report", async () => { if (await ctx.need()) reportDialog(ctx, "group", id); }]);
    menu(e.currentTarget, l);
  };
  function personField(title, text, ok, okLabel) {
    const d = openDialog(title, `<p class="cm-help">${text}</p><label class="f">User name<input name="q" maxlength="30" autocomplete="off"></label><div class="cm-pick res" role="radiogroup" aria-label="People"></div>`, { okLabel, onOk: async (r) => { const h = r.querySelector("[name=h]:checked")?.value; if (!h) throw new Error("Choose a person from the list."); await ok(h); } });
    let t = 0; d.root.querySelector("[name=q]").oninput = (e) => { clearTimeout(t); t = setTimeout(async () => { const r = e.target.value.trim() ? (await api.suggest(e.target.value.trim()).catch(() => ({ items: [] }))).items.filter((p) => !p.official) : []; d.root.querySelector(".res").innerHTML = r.map((p, i) => `<label><input type="radio" name="h" value="${esc(p.handle)}"${i ? "" : " checked"}><span>${esc(p.name)} <span class="jr-muted">@${esc(p.username)}</span></span></label>`).join("") || '<p class="cm-help">Nobody found.</p>'; }, 200); };
  }
  function inviteDialog() { personField("Invite somebody", "They get a notification and decide themselves.", async (h) => { await api.invite(id, h); say("Invitation sent."); }, "Invite"); }
  function transferDialog() { personField("Hand the group over", "The other member becomes the owner. You stay as an administrator. Only they can give it back.", async (h) => { await api.transfer(id, h); ctx.reload(); }, "Hand over"); }

  async function people(status) {
    const r = await api.members(id, status), mine = RANK.indexOf(g.role);
    const act = (p) => (status === "requested" ? `<button type="button" class="jr-btn" data-y="${esc(p.handle)}">Accept</button><button type="button" class="jr-ibtn" data-no="${esc(p.handle)}">Decline</button>` : status === "banned" ? `<button type="button" class="jr-ibtn" data-ub="${esc(p.handle)}">Allow again</button>` : !p.me && can("remove") && RANK.indexOf(p.role) < mine ? `<button type="button" class="jr-ibtn" data-mm="${esc(p.handle)}" aria-haspopup="menu" aria-label="Actions for ${esc(p.name)}">Manage</button>` : "");
    tab.innerHTML = `${status !== "requested" && can("approve") ? `<label class="jr-small jr-muted">Show <select class="ms" style="width:auto">${[["active", "Members"], ["invited", "Invited"], ["banned", "Not allowed to join"]].map(([k, l]) => `<option value="${k}"${k === status ? " selected" : ""}>${l}</option>`).join("")}</select></label>` : ""}<div class="cm-list">${r.items.map((p) => personRow(p, act(p), `${ROLE[p.role] ?? ""}${p.me ? ", you" : ""}`)).join("") || '<p class="ch-empty">Nobody.</p>'}</div>${can("roles") && status === "active" ? `<details style="margin-top:10px"><summary class="ch-link">What each role may do</summary><ul class="cm-help" style="padding-left:18px">${c.permissions.map((x) => `<li>${esc(x.text)}: ${ROLE[x.role].toLowerCase()}${x.role === "owner" ? "" : " and higher"}</li>`).join("")}</ul></details>` : ""}`;
    fillMedia(tab, ctx);
    const ms = tab.querySelector(".ms"); if (ms) ms.onchange = safe(() => people(ms.value));
    tab.querySelectorAll("[data-y], [data-no]").forEach((b) => (b.onclick = safe(async () => { await api.answerRequest(id, b.dataset.y ?? b.dataset.no, !!b.dataset.y); b.closest(".cm-person").remove(); })));
    tab.querySelectorAll("[data-ub]").forEach((b) => (b.onclick = safe(async () => { await api.unban(id, b.dataset.ub); people(status); })));
    tab.querySelectorAll("[data-mm]").forEach((b) => (b.onclick = () => {
      const p = r.items.find((x) => x.handle === b.dataset.mm), l = [];
      const role = (x) => safe(async () => { await api.role(id, p.handle, x); people("active"); });
      if (can("roles")) l.push(p.role === "moderator" ? ["Make a normal member", role("member")] : p.role === "member" ? ["Make a moderator", role("moderator")] : ["Make a moderator", role("moderator")]);
      if (can("admins") && p.role !== "admin") l.push(["Make an administrator", role("admin")]);
      l.push(["Remove from the group", safe(async () => { if (await confirm(`Remove ${p.name}?`, "They lose access at once.", "Remove")) { await api.removeMember(id, p.handle); people("active"); } })], ["Remove and don't allow again", safe(async () => { if (await confirm(`Remove ${p.name} for good?`, "They lose access at once and can't join again until you allow it.", "Remove")) { await api.removeMember(id, p.handle, true); people("active"); } })]);
      menu(b, l);
    }));
  }
  const SHOW = {
    posts: async () => {
      tab.innerHTML = '<div class="pin"></div><div class="feed"></div>';
      list = createPostList(tab.querySelector(".feed"), ctx, { none: empty("No posts yet", g.role ? "Ask the first question or say what you would like to practise." : "Nobody has written here yet."), load: async (cursor) => { const r = await api.feed("latest", { group: id, cursor }); return cursor ? r : { ...r, items: [...g.pinned, ...r.items.filter((p) => !g.pinned.some((q) => q.id === p.id))] }; } });
      await list.reload();
    },
    about: async () => { tab.innerHTML = `<div class="cm-main">${g.objective ? `<h3 class="sec">What we want to learn</h3><div class="cm-txt">${richText(g.objective)}</div>` : ""}${g.rules ? `<h3 class="sec">Rules</h3><div class="cm-txt">${richText(g.rules)}</div>` : ""}${g.lessons.length ? `<h3 class="sec">Lessons we work on</h3><div class="cm-list">${g.lessons.map((l) => `<button type="button" class="cm-row" data-lesson="${esc(l.id)}"><b>${esc(l.title)}</b><span>${plural(l.minutes, "minute")}</span></button>`).join("")}</div>` : ""}${g.topics.length ? `<div class="cm-tags">${g.topics.map((t) => `<button type="button" class="cm-tag" data-tag="${esc(t)}">${esc(c.tags.find((x) => x.id === t)?.name ?? t)}</button>`).join("")}</div>` : ""}<h3 class="sec">Who looks after it</h3><div class="cm-list">${g.staff.map((p) => personRow(p, "", ROLE[p.role])).join("")}</div></div>`; fillMedia(tab, ctx); },
    events: async () => { tab.innerHTML = `${can("event") ? '<div class="ch-btns" style="margin-bottom:8px"><button type="button" class="jr-ibtn ne">Plan an event</button><button type="button" class="jr-ibtn nr">Open a practice room</button></div>' : ""}${roomsHtml(g.rooms)}${g.events.length ? `<h3 class="sec">Events</h3><div class="cm-list">${g.events.map((e) => eventRow(e, ctx)).join("")}</div>` : g.rooms.length ? "" : '<p class="ch-empty">Nothing is planned.</p>'}`; const ne = tab.querySelector(".ne"); if (ne) { ne.onclick = () => eventForm(ctx, id, (e) => ctx.go("events", e.id)); tab.querySelector(".nr").onclick = () => roomForm(ctx, { group_id: id }); } },
    members: () => people("active"), requests: () => people("requested"),
    history: async () => { const h = (await api.groupHistory(id)).items; tab.innerHTML = `<p class="cm-help">Who changed what. Administrators can read it.</p><div class="cm-list">${h.map((x) => `<div class="cm-person"><span class="grow">${esc(x.actor?.name ?? "SOBA")}: ${esc(x.action.replaceAll("_", " "))}${x.person ? ` ${esc(x.person.name)}` : ""}${x.data?.reason ? `. Reason: ${esc(x.data.reason)}` : ""}${x.data?.fields?.length ? ` (${esc(x.data.fields.join(", "))})` : ""}</span><span class="jr-small jr-muted">${timeHtml(x.at)}</span></div>`).join("")}</div>`; },
  };
  const show = async (t) => { list?.destroy(); list = null; ctx.memory[`g${id}`] = t; main.querySelectorAll("[data-t]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === t))); try { await SHOW[t](); } catch (x) { tab.innerHTML = `<p class="jr-warn">${esc(x.message)}</p>`; } };
  main.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => show(b.dataset.t)));
  if (g.content) await show(tabs.some(([k]) => k === ctx.memory[`g${id}`]) ? ctx.memory[`g${id}`] : "posts");
  store.watch(`group:${id}`);
  const off = store.on((w, ev) => { if (w === "again" || (w === "access" && (!ev.group || ev.group === id))) { store.watch(null); ctx.reload(); } if (w === "group" && ev.group === id && list && ctx.scroller.scrollTop < 200) list.reload().catch(() => {}); });
  return { title: g.name, destroy() { off(); store.watch(null); list?.destroy(); media.destroy(); } };
}

export const roomsHtml = (rooms) => (rooms.length ? `<h3 class="sec">Open practice rooms</h3><div class="cm-list">${rooms.map((r) => `<button type="button" class="cm-row" data-room="${esc(r.id)}"><b>${esc(r.title)}</b><span>${esc(r.symbol)}, ${esc(r.tf)}, with ${esc(r.host.name)}. ${r.here ? `${plural(r.here, "person", "people")} here now` : "Nobody here right now"}</span></button>`).join("")}</div>` : "");

export async function eventsPage(main, ctx, id) {
  if (id) return eventPage(main, ctx, id);
  const r = await ctx.api.events({}), going = r.items.filter((e) => e.going), other = r.items.filter((e) => !e.going), lim = ctx.store.me?.limits.active;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><div class="ch-row"><h2 class="grow">Challenges & Events</h2><button type="button" class="jr-btn ne">Plan an event</button>${lim ? "" : '<button type="button" class="jr-ibtn nr">Open a practice room</button>'}</div><p class="cm-help">Events happen at a real date and time. The markets in them stay simulated and run on their own simulated clock.</p>
    ${lim ? `<div class="cm-state" role="note">${esc(ctx.store.me.limits.text)}</div>` : ""}${roomsHtml(r.rooms)}${going.length ? `<h3 class="sec">You are registered</h3><div class="cm-list">${going.map((e) => eventRow(e, ctx)).join("")}</div>` : ""}<h3 class="sec">Coming up</h3>${other.length ? `<div class="cm-list">${other.map((e) => eventRow(e, ctx)).join("")}</div>` : '<p class="cm-help">No events are planned.</p>'}
    <h3 class="sec">Challenges and competitions</h3><p class="cm-help">They have their own pages with their own rules. Here you can talk about the ones that are over.</p><div class="ch-btns"><button type="button" class="jr-ibtn ch">Trading Challenges</button><button type="button" class="jr-ibtn co">Competitions</button><button type="button" class="jr-ibtn" data-create="challenge">Talk about a finished one</button></div><div class="feed"></div></div></div>`;
  wireLinks(main.firstElementChild, ctx);
  main.querySelector(".ne").onclick = async () => { if (await ctx.need()) await planEvent(ctx); };
  if (main.querySelector(".nr")) main.querySelector(".nr").onclick = async () => { if (await ctx.need()) roomForm(ctx, {}); };
  main.querySelector(".ch").onclick = () => ctx.openOther("challenges"); main.querySelector(".co").onclick = () => ctx.openOther("competitions");
  const list = createPostList(main.querySelector(".feed"), ctx, { compact: true, none: "", load: (cursor) => ctx.api.feed("latest", { type: "challenge", cursor }) });
  await list.reload(); return list;
}
async function eventPage(main, ctx, id) {
  const { api, say } = ctx, e = await api.event(id), full = e.capacity && e.registered >= e.capacity && !e.going;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><button type="button" class="ch-link" data-sec="events" style="align-self:flex-start">All events</button><h2>${esc(e.title)}</h2>${e.status === "canceled" ? '<div class="cm-state" role="note">This event was canceled.</div>' : e.over ? '<div class="cm-state" role="note">This event is over.</div>' : ""}
    <dl class="cm-facts"><div class="wide"><dt>When</dt><dd>${esc(eventTime(e.starts_at, e.tz))}</dd></div><div><dt>Length</dt><dd>${plural(e.minutes, "minute")}</dd></div><div><dt>Kind</dt><dd>${esc(ctx.store.catalog.event_kinds[e.kind])}</dd></div><div><dt>Registered</dt><dd>${e.registered}${e.capacity ? ` of ${e.capacity}` : ""}</dd></div></dl>
    ${e.description ? `<div class="cm-txt">${richText(e.description)}</div>` : ""}${personRow(e.organizer, "", "Organizer")}${e.group ? `<p>In the group <button type="button" class="ch-link" data-group="${esc(e.group.id)}">${esc(e.group.name)}</button></p>` : ""}${e.lesson ? `<p>Prepare with the lesson <button type="button" class="ch-link" data-lesson="${esc(e.lesson.id)}">${esc(e.lesson.title)}</button></p>` : ""}
    <div class="ch-btns">${e.status === "scheduled" && !e.over ? `<button type="button" class="${e.going ? "jr-ibtn" : "jr-btn"} rg"${full ? " disabled" : ""}>${e.going ? "Cancel my registration" : full ? "Full" : "Register"}</button>${e.going ? `<label class="cm-tick"><input type="checkbox" class="rm"${e.remind ? " checked" : ""}><span>Remind me 15 minutes before</span></label>` : ""}` : ""}${e.room ? `<button type="button" class="jr-btn" data-room="${esc(e.room)}">Open the practice room</button>` : e.can_cancel && e.status === "scheduled" && !e.over ? '<button type="button" class="jr-ibtn nr">Open a practice room for it</button>' : ""}${e.can_cancel && e.status === "scheduled" && !e.over ? '<button type="button" class="jr-ibtn cx">Cancel the event</button>' : ""}${e.organizer.handle === ctx.store.me?.card?.handle ? "" : '<button type="button" class="jr-ibtn rp">Report</button>'}</div></div></div>`;
  wireLinks(main.firstElementChild, ctx); fillMedia(main, ctx);
  const on = (s, f, ev = "onclick") => { const b = main.querySelector(s); if (b) b[ev] = async () => { try { if (await ctx.need()) await f(b); } catch (x) { say(x.message, "warn"); } }; };
  on(".rg", async () => { await api.register(id, !e.going); ctx.reload(); }); on(".rm", (b) => api.register(id, true, b.checked), "onchange");
  on(".cx", async () => { if (await confirm("Cancel this event?", "Everybody who registered gets a notification.", "Cancel the event")) { await api.cancelEvent(id); ctx.reload(); } }); on(".nr", () => roomForm(ctx, { event_id: id, group_id: e.group?.id ?? null, title: e.title })); on(".rp", () => reportDialog(ctx, "event", id));
  return null;
}
// An event belongs to a group you help to run. Only the community's moderators plan one for everybody.
async function planEvent(ctx) {
  const mine = (await ctx.api.groups({})).mine.member.filter((g) => g.status === "active" && ["owner", "admin", "moderator"].includes(g.role)), all = ctx.store.me.moderator;
  if (!mine.length && !all) return openDialog("Plan an event", '<p>An event belongs to a study group, so that people know who organizes it. Start a group of your own, or ask to help run one you are in.</p>', { okLabel: "See study groups", onOk: () => ctx.go("groups") });
  eventForm(ctx, all ? null : mine[0].id, (e) => ctx.go("events", e.id), [...(all ? [["", "Everybody on SOBA"]] : []), ...mine.map((g) => [g.id, g.name])]);
}
function eventForm(ctx, group_id, done, choices = null) {
  const c = ctx.store.catalog, tz = Intl.DateTimeFormat().resolvedOptions().timeZone, key = ctx.api.newKey();
  openDialog("Plan an event", `<div class="cm-form"><label class="f">Title<input name="title" maxlength="140"></label>${choices ? `<label class="f">For<select name="group">${choices.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join("")}</select></label>` : ""}<div class="jr-grid2"><label class="f">Kind<select name="kind">${Object.entries(c.event_kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label><label class="f">Date and time (${esc(tz)})<input name="at" type="datetime-local"></label><label class="f">Length in minutes<input name="minutes" type="number" min="10" max="10080" value="60"></label><label class="f">Places (empty: no limit)<input name="capacity" type="number" min="2" max="1000"></label></div><label class="f">What will you do together?<textarea name="description" maxlength="3000"></textarea></label><label class="f">Lesson to prepare<select name="lesson">${options(c.lessons.map((l) => l.id), "", { blank: "None", label: (i) => c.lessons.find((l) => l.id === i).title })}</select></label><p class="cm-help">${group_id ? "Members of the group see it." : "Everybody on SOBA sees it, unless you choose a group."} Others see the time in their own time zone. SOBA has no voice or video.</p></div>`, {
    wide: true, okLabel: "Plan it", onOk: async (r) => { const f = readFields(r), at = localToMs(f.at); if (!at) throw new Error("Choose a date and time."); done(await ctx.api.createEvent({ group_id: choices ? f.group || null : group_id, kind: f.kind, title: f.title.trim(), description: f.description.trim(), starts_at: at, minutes: +f.minutes || 60, tz, capacity: f.capacity ? +f.capacity : null, lesson_id: f.lesson || null }, key)); },
  });
}
export function roomForm(ctx, { group_id = null, event_id = null, title = "" }) {
  const now = ctx.page.now(), key = ctx.api.newKey();
  openDialog("Open a practice room", `<div class="cm-form"><p class="cm-help">Everybody looks at the same simulated market, <b>${esc(now.symbol)}, ${esc(now.tf)}</b>, and trades only in their own practice account. Choose another chart first if you want a different one.</p><label class="f">Title<input name="title" maxlength="140" value="${esc(title)}"></label><label class="f">Question for everybody<textarea name="question" maxlength="1000" placeholder="For example: How do you read the structure right now, and what would prove you wrong?"></textarea></label></div>`, {
    okLabel: "Open the room", onOk: async (r) => { const f = readFields(r), x = await ctx.api.createRoom({ group_id, event_id, market: now.market, symbol: now.symbol, tf: now.tf, title: f.title.trim(), question: f.question.trim() }, key); ctx.openRoom(x.id); },
  });
}
