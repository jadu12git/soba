// People: profiles (with "as others see it"), my settings and privacy, notifications, decisions of
// moderators about my content, and the guidelines.

import { openDialog, options, readFields } from "../journal/ui.js";
import { avatarHtml } from "../competitions/styles.js";
import { guidelinesHtml, pickedTags, tagPicker } from "./dialogs.js";
import { createPostList, wireLinks } from "./pages.js";
import { avatar } from "./styles.js";
import { attachmentHtml, confirm, empty, fillMedia, menu, personRow, reportDialog } from "./views.js";
import { cap, esc, full, notificationTarget, notificationText, plural, richText, timeHtml } from "./model.js";

const TAB = { posts: "Posts", ideas: "Chart ideas", strategies: "Strategies", overview: "Overview", contributions: "Helpful contributions", achievements: "Achievements", performance: "Practice results" };
const WHO = { everyone: "Everybody", following: "Only people I follow", nobody: "Nobody" };

export async function profilePage(main, ctx, arg, opts = {}) {
  const { api, store, say } = ctx, cat = store.catalog;
  if (!arg && !store.me?.joined) { main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>My Profile</h2>${empty("You have no profile yet", "A profile lets you write, follow and save. It shows only what you choose.", '<button type="button" class="jr-btn join">Create my profile</button>')}</div></div>`; main.querySelector(".join").onclick = async () => { if (await ctx.need()) ctx.go("profile"); }; return null; }
  const own = !arg || arg === store.me?.card?.handle, preview = own && opts.preview;
  const p = preview ? await api.preview() : await api.person(own ? store.me.card.handle : arg);
  const rel = p.relation, name = (list, id) => list.find((x) => x.id === id)?.name ?? id;
  const folText = { active: "✓ Following", requested: "Request sent" }[rel.follow] ?? "Follow";
  const facts = [p.level && cat.levels[p.level], p.styles?.length && `Trades ${p.styles.map((s) => cat.styles[s].toLowerCase()).join(", ")}`, p.instruments?.length && `Practises ${p.instruments.join(", ")}`].filter(Boolean);
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main">
    ${preview ? '<div class="cm-state ch-row" role="note"><span class="grow">This is your profile as somebody sees it who doesn\'t follow you.</span><button type="button" class="jr-ibtn endpv">Back to my view</button></div>' : ""}
    ${p.cover ? `<div class="cm-cover" data-pic="${esc(p.cover)}" data-alt=""></div>` : ""}
    <div class="cm-head">${avatar(p, "l")}<div class="grow"><h2>${esc(p.name)}${p.official ? ' <span class="cm-offi">Official</span>' : ""}</h2><p class="jr-muted">@${esc(p.username)}, joined ${esc(new Date(p.joined_at).toLocaleDateString(undefined, { month: "long", year: "numeric" }))}${rel.follows_me ? ", follows you" : ""}</p>
      <p class="ch-btns" style="margin-top:4px"><button type="button" class="ch-link" data-list="followers">${plural(p.followers, "follower")}</button><button type="button" class="ch-link" data-list="following">${p.following} following</button></p></div>
      <div class="ch-btns">${own ? (preview ? "" : `<button type="button" class="jr-btn edit">Edit profile</button><button type="button" class="jr-ibtn pv">See it as others do</button><button type="button" class="jr-ibtn" data-sec="settings">Privacy and settings</button>${store.me.requests ? `<button type="button" class="jr-ibtn" data-list="requests">${plural(store.me.requests, "follow request")}</button>` : ""}`) : `<button type="button" class="${rel.follow ? "jr-ibtn" : "jr-btn"} fol">${folText}</button>${p.official ? "" : '<button type="button" class="jr-ibtn msg">Message</button><button type="button" class="jr-ibtn more" aria-haspopup="menu">More</button>'}`}</div></div>
    ${p.open ? `${p.bio ? `<div class="cm-txt">${richText(p.bio)}</div>` : own && !preview ? '<p class="cm-help">Tell others in a few words what you are learning.</p>' : ""}
      ${facts.length ? `<p>${esc(facts.join(". "))}.</p>` : ""}${p.interests?.length ? `<div class="cm-tags">${p.interests.map((t) => `<button type="button" class="cm-tag" data-tag="${esc(t)}">${esc(name(cat.tags, t))}</button>`).join("")}</div>` : ""}${p.peer?.length ? `<p class="cm-help">${p.peer.map((x) => esc(cat.peer[x])).join(". ")}.</p>` : ""}
      <div class="cm-tabs" role="group" aria-label="Profile sections">${p.sections.map((s, i) => `<button type="button" data-s="${s}" aria-pressed="${i === 0}">${TAB[s] ?? cap(s)}</button>`).join("")}</div><div class="tab"></div>` : `<div class="ch-empty"><p><b>This profile is private.</b></p><p>Follow ${esc(p.name)} to ask for access.</p></div>`}</div></div>`;
  const $ = (s) => main.querySelector(s), tab = $(".tab");
  wireLinks(main.firstElementChild, ctx); let list = null, media = fillMedia(main, ctx);
  function show(s) {
    list?.destroy(); list = null; if (!tab) return;
    main.querySelectorAll("[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s)));
    const type = { ideas: "idea", strategies: "strategy" }[s];
    if (s === "overview") {
      const r = p.reputation;
      tab.innerHTML = `${r ? `<section class="jr-card"><h3>Reputation</h3><p><b>${esc(r.level)}</b>, ${plural(r.total, "point")} for helping others.</p><p class="cm-help">${esc(cat.reputation.note)}</p></section>` : ""}<div class="feed" style="margin-top:12px"></div>`;
      if (!Object.values(p.counts).some(Boolean)) { tab.querySelector(".feed").innerHTML = `<p class="ch-empty">${own ? "You haven't published anything yet." : "Nothing published yet."}</p>`; return; }
    } else if (s === "contributions") {
      tab.innerHTML = `<table class="jr-table"><thead><tr><th scope="col">What counts</th><th scope="col">How often</th><th scope="col">Points</th></tr></thead><tbody>${p.reputation.sources.map((x) => `<tr style="cursor:default"><td>${esc(x.text)}</td><td>${x.count}</td><td>${x.points}</td></tr>`).join("")}</tbody></table><p class="cm-help" style="margin-top:8px">${esc(cat.reputation.note)}</p>`; return;
    } else if (s === "achievements") {
      tab.innerHTML = `<div class="cm-list">${p.achievements.map((a) => `<div class="cm-person"><div class="grow"><b>${esc(a.title)}</b><div class="jr-small jr-muted">${esc(a.text)}</div></div><span class="jr-small jr-muted">${esc(a.from)}, ${esc(new Date(a.at).toLocaleDateString())}</span></div>`).join("")}${p.competitions.map((c) => `<div class="cm-person"><div class="grow"><b>${esc(c.name)}</b><div class="jr-small jr-muted">Place ${c.place} of ${c.of}, simulated competition</div></div><span class="jr-small jr-muted">${esc(new Date(c.at).toLocaleDateString())}</span></div>`).join("")}</div>`; return;
    } else if (s === "performance") {
      tab.innerHTML = `<p class="cm-help">Results ${own ? "you" : esc(p.name)} chose to publish. They are simulated and say nothing about real trading.</p>${p.performance.map((a) => `<div style="margin-top:10px">${attachmentHtml(a)}<button type="button" class="ch-link" data-open="${esc(a.post)}">Open the post</button></div>`).join("")}`; return;
    } else tab.innerHTML = '<div class="feed"></div>';
    list = createPostList(tab.querySelector(".feed"), ctx, { none: '<p class="ch-empty">Nothing here.</p>', load: (cursor) => api.feed("latest", { order: "latest", author: p.handle, type, cursor }) });
    list.reload().catch((x) => say(x.message, "warn"));
  }
  if (p.open) show("overview");
  main.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => show(b.dataset.s)));
  main.querySelectorAll("[data-list]").forEach((b) => (b.onclick = () => peopleDialog(ctx, p, b.dataset.list, () => ctx.reload())));
  const on = (s, f) => { const b = $(s); if (b) b.onclick = async () => { try { await f(b); } catch (x) { say(x.message, "warn"); } }; };
  on(".pv", () => ctx.go("profile", null, { preview: true })); on(".endpv", () => ctx.go("profile"));
  on(".edit", () => editProfile(ctx));
  on(".fol", async () => { if (await ctx.need()) { await api.follow(p.handle, !rel.follow); ctx.reload(); } });
  on(".msg", async () => { if (await ctx.need()) ctx.writeTo(p); });
  on(".more", (b) => menu(b, [
    [rel.muted ? "Unmute" : "Mute", async () => { try { if (!(await ctx.need())) return; await api.mute("user", p.handle, !rel.muted); say(rel.muted ? "You see their posts again." : "You don't see their posts in your lists now. They aren't told."); ctx.reload(); } catch (x) { say(x.message, "warn"); } }],
    ["Block", async () => { try { if (!(await ctx.need()) || !(await confirm(`Block ${p.name}?`, "Neither of you sees the other's profile, posts, comments or messages. Following ends in both directions. They aren't told.", "Block"))) return; await api.block(p.handle, true); say("Blocked. You can undo it in Privacy and settings."); ctx.back(); } catch (x) { say(x.message, "warn"); } }],
    ["Report", async () => { if (await ctx.need()) reportDialog(ctx, "profile", p.handle); }],
  ]));
  return { destroy() { list?.destroy(); media.destroy(); } };
}

async function peopleDialog(ctx, p, which, changed) {
  const { api, say } = ctx; let touched = false;
  try {
    const r = await api.people(p.handle, which);
    const act = (x) => ({ requests: `<button type="button" class="jr-btn" data-yes="${esc(x.handle)}">Accept</button><button type="button" class="jr-ibtn" data-no="${esc(x.handle)}">Decline</button>`, blocked: `<button type="button" class="jr-ibtn" data-ub="${esc(x.handle)}">Unblock</button>`, followers: p.me ? `<button type="button" class="jr-ibtn" data-no="${esc(x.handle)}">Remove</button>` : "" })[which] ?? "";
    const d = openDialog({ followers: "Followers", following: "Following", requests: "Follow requests", blocked: "Blocked people" }[which], `<div class="cm-list">${r.items.map((x) => personRow(x, act(x))).join("") || '<p class="cm-help">Nobody.</p>'}</div>${r.next ? '<button type="button" class="jr-ibtn more">Show more</button>' : ""}`, { cancelLabel: "Close", onClose: () => { if (touched) changed?.(); } });
    fillMedia(d.root, ctx); let next = r.next;
    d.root.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return;
      try {
        if (b.dataset.person) { touched = false; d.close(); return ctx.go("profile", b.dataset.person); }
        if (b.classList.contains("more")) { const m = await api.people(p.handle, which, next); d.root.querySelector(".cm-list").insertAdjacentHTML("beforeend", m.items.map((x) => personRow(x, act(x))).join("")); next = m.next; if (!next) b.remove(); return; }
        if (b.dataset.yes) await api.follower(b.dataset.yes, true); else if (b.dataset.no) await api.follower(b.dataset.no, false); else if (b.dataset.ub) await api.block(b.dataset.ub, false); else return;
        touched = true; b.closest(".cm-person").remove(); ctx.store.load().catch(() => {});
      } catch (x) { say(x.message, "warn"); }
    });
  } catch (x) { say(x.message, "warn"); }
}

function editProfile(ctx) {
  const { api, store } = ctx, me = store.me, c = store.catalog; let pic = me.card.picture, cover = me.cover, av = me.card.avatar;
  const ticks = (n, map, on) => Object.entries(map).filter(([k]) => k).map(([k, l]) => `<label class="cm-tick"><input type="checkbox" data-m="${n}" value="${esc(k)}"${on.includes(k) ? " checked" : ""}><span>${esc(l)}</span></label>`).join("");
  const d = openDialog("Edit profile", `<div class="cm-form"><p class="cm-help">Everything here is optional and public${me.restricted ? " for your followers" : ""}. Empty parts don't appear.</p>
    <div class="jr-grid2"><label class="f">Shown name<input name="display_name" maxlength="${c.limits.display_name}" value="${esc(me.display_name)}" placeholder="${esc(me.username)}"></label><label class="f">User name${me.can_rename ? "" : " (can be changed later)"}<input name="username" maxlength="20" value="${esc(me.username)}"${me.can_rename ? "" : " readonly"}></label></div>
    <label class="f">About me<textarea name="bio" maxlength="${c.limits.bio}" rows="3">${esc(me.bio)}</textarea></label>
    <div><div class="cm-help">Picture</div><div class="cm-types avs" role="group" aria-label="Drawn picture">${me.avatars.map((a) => `<button type="button" data-av="${esc(a)}" aria-pressed="${!pic && a === av}" aria-label="${esc(a)}" style="padding:4px"><span class="cm-av">${avatarHtml(a)}</span></button>`).join("")}</div><div class="ch-btns" style="margin-top:6px"><label class="jr-ibtn">Upload a picture<input type="file" class="sr" data-up="avatar" accept="image/png,image/jpeg,image/webp"></label><label class="jr-ibtn">Upload a cover<input type="file" class="sr" data-up="cover" accept="image/png,image/jpeg,image/webp"></label>${cover ? '<button type="button" class="jr-ibtn nocov">Remove cover</button>' : ""}<span class="cm-help ust" role="status"></span></div></div>
    <label class="f">Where I am<select name="level">${options(Object.keys(c.levels).filter(Boolean), me.data.level, { blank: "Not shown", label: (k) => c.levels[k] })}</select></label>
    <div class="jr-grid2"><div><div class="cm-help">How I trade</div>${ticks("styles", c.styles, me.data.styles)}</div><div><div class="cm-help">Learning with others</div>${ticks("peer", c.peer, me.data.peer)}</div></div>
    <div><div class="cm-help" style="margin-bottom:5px">Instruments I practise</div><div class="jr-chips">${c.instruments.map((i) => `<button type="button" class="jr-chip" data-ins="${esc(i.symbol)}" aria-pressed="${me.data.instruments.includes(i.symbol)}">${esc(i.symbol)}</button>`).join("")}</div></div>
    <div><div class="cm-help" style="margin-bottom:5px">Topics I am interested in</div>${tagPicker(c, me.data.interests).replace('class="cm-types tags"', 'class="cm-types tags" data-max="16"')}</div></div>`, {
    wide: true, onOk: async (r) => {
      const f = readFields(r), many = (n) => [...r.querySelectorAll(`[data-m=${n}]:checked`)].map((x) => x.value);
      store.set(await api.update({ display_name: f.display_name.trim(), ...(me.can_rename && f.username.trim() !== me.username ? { username: f.username.trim() } : {}), bio: f.bio.trim(), avatar: av, avatar_media: pic ?? "", cover_media: cover ?? "", level: f.level, styles: many("styles"), peer: many("peer"), interests: pickedTags(r), instruments: [...r.querySelectorAll("[data-ins][aria-pressed=true]")].map((b) => b.dataset.ins) }));
      ctx.reload();
    },
  });
  const r = d.root, st = r.querySelector(".ust");
  r.querySelectorAll("[data-ins]").forEach((b) => (b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
  r.querySelectorAll("[data-av]").forEach((b) => (b.onclick = () => { av = b.dataset.av; pic = null; r.querySelectorAll("[data-av]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); st.textContent = ""; }));
  r.querySelectorAll("[data-up]").forEach((i) => (i.onchange = async () => { if (!i.files[0]) return; st.textContent = "Uploading…"; try { const m = await api.upload(i.files[0], i.dataset.up); if (i.dataset.up === "avatar") { pic = m.id; r.querySelectorAll("[data-av]").forEach((x) => x.setAttribute("aria-pressed", "false")); } else cover = m.id; st.textContent = "✓ Uploaded. Press Save to use it."; } catch (x) { st.textContent = x.message; } }));
  const nc = r.querySelector(".nocov"); if (nc) nc.onclick = () => { cover = null; nc.remove(); st.textContent = "The cover goes away when you save."; };
}

export async function settingsPage(main, ctx) {
  const { api, store, say } = ctx, c = store.catalog;
  if (!store.me?.joined) return profilePage(main, ctx, null);
  const me = store.me, p = me.privacy, mutes = (await api.mutes()).items;
  const tick = (n, l, s, on, dis = false) => `<label class="cm-tick"><input type="checkbox" name="${n}"${on ? " checked" : ""}${dis ? " disabled" : ""}><span>${l}${s ? `<small>${s}</small>` : ""}</span></label>`;
  const who = (n, l) => `<label class="f">${l}<select name="${n}">${Object.entries(WHO).map(([k, t]) => `<option value="${k}"${p[n] === k ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main cm-form"><h2>Privacy and settings</h2><p class="cm-help">Changes are saved at once. Account balances, orders, open positions, your email and your journal are never on your profile.</p>
    <section class="jr-card pr"><h3>Who sees my profile</h3>${tick("restricted", "Private profile", "Only followers you accept see your profile and your posts for followers. Posts you make public stay public.", me.restricted)}${tick("lists", "Show whom I follow and who follows me", "", p.lists)}${tick("contributions", "Show my helpful contributions", "", p.contributions)}${tick("achievements", "Show my achievements", "", p.achievements)}${tick("competitions", "Show my final places in competitions", "", p.competitions)}${tick("performance", "Show practice results I published", "Only results you attached to a post yourself.", p.performance)}</section>
    <section class="jr-card pr"><h3>Who may contact me</h3>${tick("messages_on", "Private messages", "Only for people aged 18 or older. Somebody new can send one request first.", me.messages_enabled)}<div class="cm-form" style="margin-top:8px">${who("messages", "Who may send me a message request")}${who("mentions", "Who may mention me")}${who("invites", "Who may invite me to groups")}</div></section>
    <section class="jr-card"><h3>Learning</h3>${tick("beginner", "Beginner mode", "More explanations and beginner posts in your recommendations.", me.data.beginner)}</section>
    <section class="jr-card no"><h3>Notifications</h3>${Object.entries(c.notify).map(([k, l]) => tick(`n_${k}`, esc(l), "", me.notify[k], k === "moderation")).join("")}<p class="cm-help">Only inside SOBA. There are no emails or push messages.</p></section>
    <section class="jr-card"><h3>Muted</h3>${mutes.length ? mutes.map((m) => `<div class="cm-person"><span class="grow">${esc(m.name)} <span class="jr-muted">(${{ user: "person", post: "discussion", group: "group", tag: "topic" }[m.kind]})</span></span><button type="button" class="jr-ibtn" data-um="${esc(m.kind)}|${esc(m.ref)}">Unmute</button></div>`).join("") : '<p class="cm-help">Nothing is muted.</p>'}<label class="f" style="margin-top:8px">Mute a topic<select name="mtag">${options(c.tags.map((t) => t.id), null, { blank: "Choose a topic", label: (i) => c.tags.find((t) => t.id === i).name })}</select></label></section>
    <div class="ch-btns"><button type="button" class="jr-ibtn blk">Blocked people</button><button type="button" class="jr-ibtn" data-sec="decisions">Reports and decisions</button><button type="button" class="jr-ibtn" data-sec="guidelines">Guidelines</button></div></div></div>`;
  wireLinks(main.firstElementChild, ctx);
  main.querySelector(".blk").onclick = () => peopleDialog(ctx, { handle: me.card.handle, me: true }, "blocked");
  main.querySelectorAll("[data-um]").forEach((b) => (b.onclick = async () => { const [k, r] = b.dataset.um.split("|"); try { await api.mute(k, r, false); ctx.reload(); } catch (x) { say(x.message, "warn"); } }));
  main.onchange = async (e) => {
    const n = e.target.name, v = e.target.type === "checkbox" ? e.target.checked : e.target.value; if (!n || !main.querySelector(".pr")) return;
    try {
      if (n === "mtag") { if (v) { await api.mute("tag", v, true); ctx.reload(); } return; }
      if (n === "messages_on") {
        if (v && !(await confirm("Turn on private messages?", `${c.message_note} By continuing you confirm that you are 18 or older.`, "I am 18 or older, turn on"))) { e.target.checked = false; return; }
        store.set(await api.allowMessages(v));
      } else if (n.startsWith("n_")) { const nn = await api.notify({ [n.slice(2)]: v }); store.set({ ...store.me, notify: nn }); }
      else store.set(await api.update(["restricted", "beginner"].includes(n) ? { [n]: v } : { privacy: { [n]: v } }));
      say("Saved.");
    } catch (x) { say(x.message, "warn"); ctx.reload(); }
  };
  return { destroy() { main.onchange = null; } };
}

export async function notificationsPage(main, ctx) {
  main.innerHTML = '<div class="cm-cols one"><div class="cm-main"><div class="ch-row"><h2 class="grow">Notifications</h2><button type="button" class="jr-ibtn all">Mark all as read</button><button type="button" class="jr-ibtn" data-sec="settings">Choose what you get</button></div><div class="ls"></div></div></div>';
  wireLinks(main.firstElementChild, ctx);
  const l = notificationList(main.querySelector(".ls"), ctx); await l.reload();
  main.querySelector(".all").onclick = async () => { await ctx.api.read(); await ctx.store.load(); l.reload(); };
  return l;
}
export function notificationList(el, ctx, { short = false } = {}) {
  let items = [], next = null;
  function draw() {
    el.innerHTML = items.length ? `<div class="cm-list">${(short ? items.slice(0, 12) : items).map((n) => `<button type="button" class="cm-row" data-n="${n.id}"><b>${n.read ? "" : '<span class="cm-n" style="min-width:0">New</span> '}${esc(notificationText(n))}</b><span>${timeHtml(n.at)}</span></button>`).join("")}</div>${next !== null && !short ? '<button type="button" class="jr-ibtn more" style="margin-top:10px">Show more</button>' : ""}` : '<p class="ch-empty">No notifications.</p>';
    el.querySelectorAll("[data-n]").forEach((b) => (b.onclick = async () => { const n = items.find((x) => String(x.id) === b.dataset.n); if (!n.read) ctx.api.read([n.id]).then(() => ctx.store.load()).catch(() => {}); n.read = true; const [s, a] = notificationTarget(n); ctx.go(s, a); }));
    const m = el.querySelector(".more"); if (m) m.onclick = () => load(next);
  }
  async function load(offset = 0) { if (!ctx.store.me?.joined) { items = []; draw(); return; } const r = await ctx.api.notifications(offset); items = offset ? [...items, ...r.items] : r.items; next = r.next; draw(); }
  const off = ctx.store.on((w) => { if (w === "notification" || w === "again") load().catch(() => {}); });
  return { reload: () => load(), destroy: off };
}

export async function decisionsPage(main, ctx) {
  if (!ctx.store.me?.joined) { main.innerHTML = '<div class="cm-cols one"><div class="cm-main"><h2>Reports and decisions</h2><p class="ch-empty">Nothing here.</p></div></div>'; return null; }
  const d = await ctx.api.decisions(), c = ctx.store.catalog, s = ctx.store.me.suspension;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Reports and decisions</h2>${s ? `<div class="cm-state" role="note">You can't write in the community ${s.until ? `until ${esc(full(s.until))}` : "any more"}. Reason: ${esc(s.reason ?? "")} You can still read, trade and learn.</div>` : ""}
    <h3 class="sec">Decisions about your content</h3>${d.decisions.length ? d.decisions.map((x) => `<div class="jr-card"><p><b>${esc(x.title)}</b> (${esc(x.kind)}), ${esc(full(x.at))}${x.until ? `, until ${esc(full(x.until))}` : ""}</p><p>${esc(x.reason)}</p>${x.appeal ? `<p class="cm-help">Your appeal: ${esc({ open: "a moderator will read it", accepted: "accepted", rejected: "not accepted" }[x.appeal] ?? x.appeal)}.${x.answer ? ` ${esc(x.answer)}` : ""}</p>` : ""}${x.can_appeal ? `<button type="button" class="jr-ibtn" data-ap="${x.id}">Appeal</button>` : ""}</div>`).join("") : '<p class="cm-help">None.</p>'}
    <h3 class="sec">Your reports</h3>${d.reports.length ? `<div class="cm-list">${d.reports.map((r) => `<div class="cm-person"><span class="grow">${esc(cap(r.kind))}: ${esc(c.reports[r.category])}</span><span class="jr-muted">${esc({ open: "waiting", acted: "action taken", dismissed: "no action needed" }[r.status] ?? r.status)}</span></div>`).join("")}</div>` : '<p class="cm-help">None.</p>'}</div></div>`;
  main.querySelectorAll("[data-ap]").forEach((b) => (b.onclick = () => openDialog("Appeal", `<p class="cm-help">Explain why you think the decision was wrong. A person reads it, if possible not the one who decided.</p><label class="f">Your explanation<textarea name="t" rows="5" maxlength="${c.limits.appeal}"></textarea></label>`, { okLabel: "Send appeal", onOk: async (r) => { await ctx.api.appeal(b.dataset.ap, r.querySelector("textarea").value.trim()); ctx.reload(); } })));
  return null;
}
export async function guidelinesPage(main, ctx) {
  const c = ctx.store.catalog;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Community guidelines</h2>${guidelinesHtml(c)}<h3 class="sec">What we would love to see</h3><ul style="line-height:1.55;margin:0;padding-left:20px">${c.encouraged.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><h3 class="sec">When somebody breaks a rule</h3><p>Use “Report” in the menu of a post, comment, profile, group or message. A moderator decides. The author learns the reason and can appeal. Some texts wait for a moderator because an automatic check found an offer or a promise in them. The check never deletes anything.</p></div></div>`;
  return null;
}
