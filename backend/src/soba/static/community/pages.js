// Pages with lists of posts: Home and the other feeds, Explore, a topic, search, saved posts.

import { esc, eventTime, merge, plural } from "./model.js";
import { confirm, empty, fillMedia, personRow, postHtml, wirePosts } from "./views.js";
import { openDialog, options } from "../journal/ui.js";

const VIS = { public: "Public", private: "Private, ask to join", invite: "Invitation only" };
export const groupCard = (g) => `<article class="ch-card"><h4><button type="button" class="cm-name" data-group="${esc(g.id)}">${esc(g.name)}</button>${g.official ? ' <span class="cm-offi">Official</span>' : ""}</h4><p class="sum">${esc(g.description)}</p><p class="jr-small jr-muted">${VIS[g.visibility]}, ${plural(g.members, "member")}${g.role ? `, you are ${g.role === "member" ? "a member" : `${g.role === "moderator" ? "a" : "the"} ${g.role}`.replace("the admin", "an administrator")}` : g.membership === "invited" ? ", you are invited" : g.membership === "requested" ? ", you asked to join" : ""}</p></article>`;
export const eventRow = (e, ctx) => `<button type="button" class="cm-row" data-event="${esc(e.id)}"><b>${esc(e.title)}</b><span>${esc(eventTime(e.starts_at, e.tz))}</span><span>${esc(ctx.store.catalog.event_kinds[e.kind])}, ${plural(e.minutes, "minute")}${e.group ? `, ${esc(e.group.name)}` : ""}${e.going ? ", you are registered" : ""}</span></button>`;
export const tagButton = (t) => `<button type="button" class="cm-tag" data-tag="${esc(t.id)}" title="${esc(t.about ?? "")}">${esc(t.name)}${t.posts ? ` ${t.posts}` : ""}</button>`;

/** Clicks that lead somewhere else, for everything that isn't inside a post. */
export function wireLinks(root, ctx) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.closest("[data-post]")) return;
    const { group, event, tag, person, open, lesson, room, sec, prompt } = b.dataset;
    if (group) ctx.go("group", group); else if (event) ctx.go("events", event); else if (tag) ctx.go("tag", tag); else if (person) ctx.go("profile", person);
    else if (open) ctx.go("post", open); else if (lesson) ctx.openLesson(lesson); else if (room) ctx.openRoom(room); else if (sec) ctx.go(sec);
    else if (prompt !== undefined) { const p = ctx.store.catalog.prompts[+prompt]; ctx.openComposer({ type: p.type, title: p.title, body: p.text ?? "", tags: p.tags ?? [] }); }
    else if (b.dataset.create !== undefined) ctx.openComposer(b.dataset.create ? { type: b.dataset.create } : null);
  });
}

export async function sideHtml(ctx) {
  const s = await ctx.api.side(), box = (title, html) => (html ? `<section class="jr-card"><h3>${title}</h3>${html}</section>` : "");
  return box("Waiting for an answer", s.unanswered.map((q) => `<button type="button" class="cm-row" data-open="${esc(q.id)}"><b>${esc(q.title)}</b></button>`).join("")) + box("Next events", s.events.map((e) => eventRow(e, ctx)).join(""))
    + box("Study groups", s.groups.map((g) => `<button type="button" class="cm-row" data-group="${esc(g.id)}"><b>${esc(g.name)}</b><span>${plural(g.members, "member")}</span></button>`).join(""))
    + box("Interested in the same topics", s.people.map((p) => personRow(p, "", esc(p.shared.map((t) => ctx.store.catalog.tags.find((x) => x.id === t)?.name ?? t).join(", ")))).join("")) + box("Topics", `<div class="cm-tags">${s.tags.map(tagButton).join("")}</div>`);
}

/**
 * A list of posts that can grow. load(cursor) -> { items, next }. Without a page behind it (in the
 * sidebar) it works the same.
 */
export function createPostList(el, ctx, { load, none, compact = false }) {
  const cards = new Map(); let items = [], next = null, media = null, dead = false, seq = 0;
  el.innerHTML = '<div class="cm-main list"></div><button type="button" class="jr-ibtn more" hidden style="margin-top:12px">Show more</button>';
  const list = el.querySelector(".list"), more = el.querySelector(".more");
  const html = (p) => (compact ? compactHtml(p, ctx) : postHtml(p, ctx));
  function draw() { media?.destroy(); cards.clear(); for (const p of items) cards.set(p.id, p); list.innerHTML = items.length ? items.map(html).join("") : none; media = fillMedia(list, ctx); more.hidden = !next; }
  function changed(p) {
    items = items.map((x) => (x.id === p.id ? { ...p, body: x.cut ? x.body : p.body, cut: x.cut, why: x.why } : x)); cards.set(p.id, items.find((x) => x.id === p.id));
    const old = list.querySelector(`[data-post="${CSS.escape(p.id)}"]`); if (!old) return;
    const had = document.activeElement?.closest("[data-post]") === old ? document.activeElement.dataset.cm : null;
    const box = document.createElement("div"); box.innerHTML = html(items.find((x) => x.id === p.id)); const fresh = box.firstElementChild;
    // The chart in the card stays the same element, so a reaction doesn't draw it again.
    for (const c of old.querySelectorAll("[data-chart][data-ok]")) fresh.querySelector(`[data-chart="${CSS.escape(c.dataset.chart)}"]`)?.replaceWith(c);
    old.replaceWith(fresh); const m2 = fillMedia(fresh, ctx), m1 = media; media = { destroy() { m1.destroy(); m2.destroy(); } };
    if (had) fresh.querySelector(`[data-cm="${had}"]`)?.focus();
  }
  async function go(append = false) {
    const my = ++seq, r = await load(append ? next : null);
    if (dead || my !== seq) return r;
    items = append ? merge(items, r.items) : r.items; next = r.next; draw(); return r;
  }
  more.onclick = async () => { more.disabled = true; try { await go(true); } catch (x) { ctx.say(x.message, "warn"); } more.disabled = false; };
  wirePosts(list, ctx, { cards, changed, gone: (id) => { items = items.filter((x) => x.id !== id); draw(); } });
  wireLinks(list, ctx);
  return { reload: () => go(false), changed, get size() { return items.length; }, destroy() { dead = true; media?.destroy(); } };
}
export function compactHtml(p, ctx) {
  const t = ctx.store.catalog.types.find((x) => x.id === p.type)?.name ?? "Practice room", good = p.reactions.helpful ?? 0;
  return `<button type="button" class="cm-row" data-open="${esc(p.id)}"><b>${esc(p.title)}</b><span>${esc(t)}${p.symbol ? `, ${esc(p.symbol)}` : ""}${p.type === "question" && p.resolved ? ", solved" : ""} by ${esc(p.author.name)}${p.author.official ? " (official)" : ""}</span><span>${plural(p.comments, "comment")}${good ? `, ${good} found it helpful` : ""}</span></button>`;
}

const FEEDS = {
  home: { title: "Home", feed: "discover", tabs: [["discover", "For you"], ["latest", "Latest"], ["educational", "Learning"], ["groups", "My groups"]] },
  ideas: { title: "Chart Ideas", feed: "ideas", create: "idea", text: "How other learners read simulated charts. An idea is something to discuss. It is never advice to buy or sell." },
  discussions: { title: "Discussions", feed: "discussions", create: "discussion", kinds: [["", "Everything"], ["question", "Questions"], ["education", "Explanations"], ["lesson", "Lessons learned"], ["poll", "Polls"]] },
  following: { title: "Following", feed: "following", text: "Posts of people you follow, newest first." },
};
const NONE = {
  following: ["Nothing here yet", "Follow somebody whose explanations help you. Their posts appear here.", '<button type="button" class="jr-ibtn" data-sec="explore">Explore</button>'],
  groups: ["No posts from your groups", "Join a study group to see what its members write.", '<button type="button" class="jr-ibtn" data-sec="groups">Study groups</button>'],
  ideas: ["No chart ideas yet", "Open a chart, look at its structure, and explain what you see. You can be the first.", '<button type="button" class="jr-btn" data-create="idea">Share a chart idea</button>'],
};
export const noneHtml = (name) => { const n = NONE[name] ?? ["Nothing here yet", "SOBA is new and shows only what real people write. Start the first discussion.", '<button type="button" class="jr-btn" data-create="">Create a post</button>']; return empty(...n); };

export async function feedPage(main, ctx, sec, arg) {
  const f = FEEDS[sec], mem = ctx.memory[sec] ??= { feed: f.feed, order: ctx.memory.order ?? "ranked", type: "" };
  main.innerHTML = `<div class="cm-cols feed"><div class="cm-main"><div class="ch-row"><h2 class="grow">${f.title}</h2><button type="button" class="jr-btn" data-create="${f.create ?? ""}">Create post</button></div>${f.text ? `<p class="cm-help">${f.text}</p>` : ""}
    ${ctx.store.me?.limits.active ? `<div class="cm-state" role="note">${esc(ctx.store.me.limits.text)}</div>` : ""}<div class="welcome"></div>
    ${f.tabs ? `<div class="cm-tabs" role="group" aria-label="Feeds">${f.tabs.map(([k, l]) => `<button type="button" data-feed="${k}" aria-pressed="${mem.feed === k}">${l}</button>`).join("")}</div>` : ""}
    <div class="ch-row">${f.kinds ? `<label class="jr-small jr-muted">Show <select name="type" style="width:auto">${f.kinds.map(([k, l]) => `<option value="${k}"${mem.type === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>` : ""}<label class="jr-small jr-muted ord">Order <select name="order" style="width:auto"><option value="ranked"${mem.order === "ranked" ? " selected" : ""}>Recommended</option><option value="latest"${mem.order === "latest" ? " selected" : ""}>Newest first</option></select></label><button type="button" class="ch-link why">How is this ordered?</button></div>
    <button type="button" class="jr-ibtn fresh" hidden>Show new posts</button><div class="posts"></div></div><aside class="cm-side" aria-label="Discover"></aside></div>`;
  const $ = (s) => main.querySelector(s);
  const ranked = () => !["latest", "following"].includes(mem.feed);
  const list = createPostList($(".posts"), ctx, { none: "", load: (cursor) => ctx.api.feed(mem.feed, { order: ranked() ? mem.order : "latest", cursor, type: mem.type || null }) });
  const go = async () => { $(".ord").hidden = $(".why").hidden = !ranked(); const r = await list.reload(); if (!r.items.length) $(".posts .list").innerHTML = noneHtml(mem.feed); };
  if (sec === "home") $(".welcome").innerHTML = welcome(ctx);
  $(".welcome").querySelector?.(".join")?.addEventListener("click", async () => { if (await ctx.need()) $(".welcome").innerHTML = welcome(ctx); });
  wireLinks(main.firstElementChild, ctx);
  main.querySelectorAll("[data-feed]").forEach((b) => (b.onclick = () => { mem.feed = b.dataset.feed; main.querySelectorAll("[data-feed]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); go().catch((x) => ctx.say(x.message, "warn")); }));
  main.querySelectorAll("select").forEach((s) => (s.onchange = () => { mem[s.name] = s.value; if (s.name === "order") ctx.memory.order = s.value; go().catch((x) => ctx.say(x.message, "warn")); }));
  $(".why").onclick = () => openDialog("How the recommended order works", RANKING, { cancelLabel: "Close" });
  $(".fresh").onclick = () => { $(".fresh").hidden = true; go(); ctx.scroller.scrollTop = 0; };
  await go();
  sideHtml(ctx).then((h) => { const a = $(".cm-side"); if (a) { a.innerHTML = h; fillMedia(a, ctx); } }).catch(() => {});
  const off = ctx.store.on((w) => { if (w === "again") go().catch(() => {}); if (w === "access") go().catch(() => {}); });
  // Quietly ask once in a while whether there is something newer; the page itself never jumps.
  const top = () => ctx.api.feed(mem.feed, { order: "latest", limit: 1 }).then((r) => r.items[0]?.id ?? null).catch(() => null);
  let first = await top(); const t = setInterval(async () => { if (document.hidden) return; const n = await top(); if (n && n !== first && $(".fresh")) { first = n; $(".fresh").hidden = false; } }, 60_000);
  return { destroy() { off(); clearInterval(t); list.destroy(); } };
}
const RANKING = `<p style="line-height:1.55">Each post gets points. More points are higher up. The same rules apply to everybody.</p><ul><li>New posts first: the starting points halve every three days.</li><li>More points if you follow the author, chose the topic as an interest, or watch the instrument.</li><li>More points if different people found it helpful or discuss it, up to a limit.</li><li>More points for unanswered questions, for posts that answer the guiding questions, and for beginner posts if you are in beginner mode.</li><li>Fewer points if the same author already appears above.</li></ul><p style="line-height:1.55"><b>Never used:</b> profit, results, trading volume, number of followers, likes, or how long you look at something. “Newest first” switches all of this off.</p>`;
function welcome(ctx) {
  const c = ctx.store.catalog;
  if (!ctx.store.me?.joined) return `<section class="jr-card"><h3>Welcome</h3><p>A place to learn trading together on simulated markets. You can look around without a profile. Your account, trades and journal stay private.</p><div class="ch-btns" style="margin-top:9px"><button type="button" class="jr-btn join">Create my profile</button><button type="button" class="jr-ibtn" data-sec="guidelines">Read the guidelines</button></div></section>`;
  if (Date.now() - ctx.store.me.joined_at > 7 * 86400000) return "";
  return `<section class="jr-card"><h3>Good ways to start</h3>${c.prompts.slice(0, 3).map((p, i) => `<button type="button" class="cm-row" data-prompt="${i}"><b>${esc(p.title)}</b></button>`).join("")}</section>`;
}

export async function explorePage(main, ctx) {
  const x = await ctx.api.explore();
  const cards = new Map();
  for (const k of ["discussed", "ideas", "helpful", "beginner", "unanswered", "strategies", "academy"]) for (const p of x[k]) cards.set(p.id, p);
  const sec = (title, text, items) => (items.length ? `<section><h3 class="sec">${title}</h3>${text ? `<p class="cm-help">${text}</p>` : ""}<div class="cm-list">${items.map((p) => compactHtml(p, ctx)).join("")}</div></section>` : "");
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Explore</h2><div class="cm-tags">${x.tags.map(tagButton).join("")}</div>
    ${sec("Questions without an answer", "Explaining something is a good way to learn it.", x.unanswered)}${sec("Good for beginners", "", x.beginner)}${sec("Discussed by the most people", "From the last 30 days.", x.discussed)}${sec("Found helpful", "Counted by different people, from the last 30 days.", x.helpful)}${sec("New chart ideas", "", x.ideas)}${sec("Strategies to study", "", x.strategies)}${sec("Connected to Academy lessons", "", x.academy)}
    ${x.groups.length ? `<h3 class="sec">Study groups</h3><div class="cm-grid">${x.groups.map(groupCard).join("")}</div>` : ""}${x.events.length ? `<h3 class="sec">Events</h3><div class="cm-list">${x.events.map((e) => eventRow(e, ctx)).join("")}</div>` : ""}
    ${x.people.length ? `<h3 class="sec">People with the same interests</h3><p class="cm-help">Found by the topics you both chose. Never by results or followers.</p><div class="cm-list">${x.people.map((p) => personRow(p, "", esc(p.shared.map((t) => ctx.store.catalog.tags.find((y) => y.id === t)?.name ?? t).join(", ")))).join("")}</div>` : ""}
    <h3 class="sec">Ideas for a first post</h3><div class="cm-list">${x.prompts.map((p, i) => `<button type="button" class="cm-row" data-prompt="${i}"><b>${esc(p.title)}</b><span>${esc(ctx.store.catalog.types.find((t) => t.id === p.type)?.name ?? "")}</span></button>`).join("")}</div></div></div>`;
  wireLinks(main.firstElementChild, ctx); fillMedia(main, ctx);
  return null;
}

export async function tagPage(main, ctx, id) {
  const t = ctx.store.catalog.tags.find((x) => x.id === id); if (!t) throw new Error("This topic doesn't exist.");
  const mine = ctx.store.me?.data?.interests ?? [];
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><div class="ch-row"><h2 class="grow">${esc(t.name)}</h2><button type="button" class="jr-ibtn fol" aria-pressed="${mine.includes(id)}">${mine.includes(id) ? "✓ One of my interests" : "Add to my interests"}</button></div><p>${esc(t.about)}</p><div class="feed"></div></div></div>`;
  const list = createPostList(main.querySelector(".feed"), ctx, { none: noneHtml("tag"), load: (cursor) => ctx.api.feed("discover", { order: "latest", tag: id, cursor }) });
  main.querySelector(".fol").onclick = async (e) => {
    if (!(await ctx.need())) return;
    const now = ctx.store.me.data.interests, on = !now.includes(id);
    try { ctx.store.set(await ctx.api.update({ interests: on ? [...now, id] : now.filter((x) => x !== id) })); e.target.textContent = on ? "✓ One of my interests" : "Add to my interests"; e.target.setAttribute("aria-pressed", String(on)); } catch (x) { ctx.say(x.message, "warn"); }
  };
  await list.reload(); return list;
}

/** Posts about one Academy lesson. */
export async function lessonPage(main, ctx, id) {
  const l = ctx.store.catalog.lessons.find((x) => x.id === id); if (!l) throw new Error("This lesson doesn't exist.");
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><div class="ch-row"><h2 class="grow">Discussion: ${esc(l.title)}</h2><button type="button" class="jr-ibtn" data-lesson="${esc(id)}">Open the lesson</button><button type="button" class="jr-btn ask">Ask a question</button></div><p class="cm-help">Please don't post the answers of exercises.</p><div class="feed"></div></div></div>`;
  wireLinks(main.firstElementChild, ctx);
  main.querySelector(".ask").onclick = () => ctx.openComposer({ type: "question", lesson_id: id });
  const list = createPostList(main.querySelector(".feed"), ctx, { none: empty("Nobody has written about this lesson yet", "Ask what is unclear, or explain the main idea in your own words."), load: (cursor) => ctx.api.feed("latest", { lesson: id, cursor }) });
  await list.reload(); return list;
}

export async function searchPage(main, ctx, arg) {
  const c = ctx.store.catalog, f = ctx.memory.search ??= { q: "", type: "", symbol: "", tag: "", days: "", verified: false };
  if (typeof arg === "string") f.q = arg;
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Search</h2><form class="ch-filters" role="search"><label class="q">Words<input name="q" type="search" maxlength="100" value="${esc(f.q)}"></label><label>Kind<select name="type">${options(c.types.map((t) => t.id), f.type, { blank: "All", label: (i) => c.types.find((t) => t.id === i).name })}</select></label><label>Instrument<select name="symbol">${options(c.instruments.map((i) => i.symbol), f.symbol, { blank: "All", label: (s) => s })}</select></label><label>Topic<select name="tag">${options(c.tags.map((t) => t.id), f.tag, { blank: "All", label: (i) => c.tags.find((t) => t.id === i).name })}</select></label><label>When<select name="days"><option value="">Any time</option><option value="7"${f.days === "7" ? " selected" : ""}>Last 7 days</option><option value="30"${f.days === "30" ? " selected" : ""}>Last 30 days</option></select></label><label class="cm-tick" style="flex-direction:row"><input type="checkbox" name="verified" style="min-width:0"${f.verified ? " checked" : ""}><span>With a checked record</span></label><button type="submit" class="jr-btn">Search</button></form><div class="other"></div><h3 class="sec ph" hidden>Posts</h3><div class="feed" aria-live="polite"></div></div></div>`;
  wireLinks(main.firstElementChild, ctx);
  const other = main.querySelector(".other"), ph = main.querySelector(".ph"); let list = null;
  const go = async () => {
    list?.destroy();
    if (!f.q.trim() && !f.type && !f.symbol && !f.tag && !f.verified) { other.innerHTML = '<p class="cm-help">Search posts, people, groups, topics, events and Academy lessons.</p>'; return; }
    list = createPostList(main.querySelector(".feed"), ctx, {
      none: '<p class="ch-empty">No posts found. Try fewer or other words.</p>', load: async (offset) => {
        const r = await ctx.api.search({ q: f.q.trim(), type: f.type, symbol: f.symbol, tag: f.tag, since: f.days ? Date.now() - f.days * 86400000 : null, verified: f.verified || "", offset: offset ?? 0 });
        if (!offset) {
          const s = (t, h) => (h ? `<h3 class="sec">${t}</h3><div class="cm-list">${h}</div>` : "");
          other.innerHTML = s("People", r.people.map((p) => personRow(p)).join("")) + (r.groups.length ? `<h3 class="sec">Study groups</h3><div class="cm-grid">${r.groups.map(groupCard).join("")}</div>` : "") + (r.tags.length ? `<h3 class="sec">Topics</h3><div class="cm-tags">${r.tags.map(tagButton).join("")}</div>` : "") + s("Events", r.events.map((e) => eventRow(e, ctx)).join("")) + s("Academy lessons", r.lessons.map((l) => `<button type="button" class="cm-row" data-lesson="${esc(l.id)}"><b>${esc(l.title)}</b><span>${esc(l.summary)}</span></button>`).join(""));
          fillMedia(other, ctx); ph.hidden = false;
        }
        return { items: r.posts, next: r.next };
      },
    });
    await list.reload();
  };
  main.querySelector("form").onsubmit = (e) => { e.preventDefault(); const x = e.target; Object.assign(f, { q: x.q.value, type: x.type.value, symbol: x.symbol.value, tag: x.tag.value, days: x.days.value, verified: x.verified.checked }); go().catch((y) => ctx.say(y.message, "warn")); };
  await go(); main.querySelector("[name=q]").focus();
  return { destroy: () => list?.destroy() };
}

export async function savedPage(main, ctx, arg) {
  let col = arg ?? null;
  const first = await ctx.api.saved({ collection: col });
  main.innerHTML = '<div class="cm-cols one"><div class="cm-main"><h2>Saved</h2><p class="cm-help">Only you can see this list.</p><div class="cols"></div><div class="feed"></div></div></div>';
  const cols = main.querySelector(".cols");
  const draw = (r) => {
    cols.innerHTML = `<div class="ch-row"><div class="cm-tabs grow" role="group" aria-label="Collections">${[[null, "All"], ["none", "No collection"], ...r.collections.map((c) => [c.id, `${c.name} (${c.posts})`])].map(([id, l]) => `<button type="button" data-c="${esc(id ?? "")}" aria-pressed="${col === id}">${esc(l)}</button>`).join("")}</div>${col && col !== "none" ? '<button type="button" class="jr-ibtn ren">Rename</button><button type="button" class="jr-ibtn del">Delete collection</button>' : ""}</div>${r.unavailable ? `<p class="cm-help" style="margin-top:8px">${plural(r.unavailable, "saved post")} ${r.unavailable === 1 ? "isn't" : "aren't"} available to you any more.</p>` : ""}<div class="copies"></div>`;
    cols.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => ctx.go("saved", b.dataset.c || null)));
    const cur = r.collections.find((c) => c.id === col);
    if (cur) {
      cols.querySelector(".ren").onclick = () => openDialog("Rename collection", `<label class="f">Name<input name="n" maxlength="60" value="${esc(cur.name)}"></label>`, { onOk: async (x) => { await ctx.api.renameCollection(col, x.querySelector("input").value.trim()); ctx.go("saved", col); } });
      cols.querySelector(".del").onclick = async () => { if (await confirm("Delete this collection?", "The posts stay in your saved list.", "Delete")) { await ctx.api.deleteCollection(col); ctx.go("saved"); } };
    }
  };
  draw(first);
  const list = createPostList(main.querySelector(".feed"), ctx, { none: empty("Nothing saved here", "Press “Save” under a post you would like to read again."), load: async (offset) => (offset ? ctx.api.saved({ collection: col, offset }) : first.items ? take() : ctx.api.saved({ collection: col })) });
  let used = false; function take() { if (used) return ctx.api.saved({ collection: col }); used = true; return first; }
  await list.reload();
  const copies = (await ctx.api.copies()).items;
  if (copies.length && !col) {
    cols.querySelector(".copies").innerHTML = `<h3 class="sec">Strategies you copied</h3><div class="cm-list">${copies.map((c) => `<div class="cm-person"><div class="grow"><b>${esc(c.name)}</b><div class="jr-small jr-muted">Original by ${c.author ? esc(c.author.name) : "somebody who left"}</div></div><button type="button" class="jr-ibtn" data-cmp="${esc(c.setup_id)}">Compare with the original</button></div>`).join("")}</div>`;
    cols.querySelectorAll("[data-cmp]").forEach((b) => (b.onclick = () => ctx.openCompare(b.dataset.cmp)));
  }
  return list;
}
export async function comparePage(main, ctx, id) {
  const c = await ctx.api.compare(id), show = (v) => (v === null || v === undefined || v === "" ? '<span class="jr-muted">Empty</span>' : esc(Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : Object.values(x).join(", "))).join("\n") : v).replaceAll("\n", "<br>"));
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>${esc(c.name)}: yours and the original</h2><p>Original by ${c.author ? `<button type="button" class="cm-men" data-person="${esc(c.author.handle)}">${esc(c.author.name)}</button>` : "somebody who left"}. ${c.rows.some((r) => r.changed) ? `You changed ${plural(c.rows.filter((r) => r.changed).length, "part")}.` : "You haven't changed anything yet."}</p><div class="ch-scroll"><table class="jr-table"><thead><tr><th scope="col">Part</th><th scope="col">Original</th><th scope="col">Yours</th></tr></thead><tbody>${c.rows.map((r) => `<tr style="cursor:default"><th scope="row">${esc(r.label)}${r.changed ? '<br><span class="cm-kind">Changed</span>' : ""}</th><td>${show(r.original)}</td><td>${show(r.mine)}</td></tr>`).join("")}</tbody></table></div><div class="ch-btns"><button type="button" class="jr-btn pb">Edit yours in the playbook</button>${c.post ? `<button type="button" class="jr-ibtn" data-open="${esc(c.post)}">Open the original post</button>` : ""}</div></div></div>`;
  wireLinks(main.firstElementChild, ctx); main.querySelector(".pb").onclick = () => ctx.openPlaybook(id);
  return null;
}
