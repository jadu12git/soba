// One post with its discussion: threads, reviews, accepted answers, editing, and updates that
// arrive while you read. New comments of others are announced with a button; the text under your
// eyes never jumps.

import { confirm, fillMedia, menu, personHtml, postHtml, reasonDialog, reportDialog, wirePosts } from "./views.js";
import { openDialog } from "../journal/ui.js";
import { esc, full, merge, plural, richText, threads, timeHtml } from "./model.js";

/** Name suggestions while an @name is typed. */
export function mentionBox(area, ctx) {
  const wrap = document.createElement("div"); wrap.className = "cm-sug"; area.before(wrap); wrap.append(area);
  let list = null, timer = 0;
  const close = () => { list?.remove(); list = null; };
  const word = () => /(?:^|[^\w@])@(\w{2,20})$/.exec(area.value.slice(0, area.selectionStart))?.[1];
  area.addEventListener("input", () => {
    clearTimeout(timer); const w = word(); if (!w) return close();
    timer = setTimeout(async () => {
      const people = (await ctx.api.suggest(w).catch(() => ({ items: [] }))).items.filter((p) => !p.official);
      close(); if (!people.length || word() !== w) return;
      list = document.createElement("ul"); list.setAttribute("aria-label", "People");
      for (const p of people) {
        const li = document.createElement("li"); li.innerHTML = `<button type="button">@${esc(p.username)}${p.name !== p.username ? ` <span class="jr-muted">${esc(p.name)}</span>` : ""}</button>`;
        li.firstChild.onclick = () => { const i = area.selectionStart; area.value = `${area.value.slice(0, i - w.length)}${p.username} ${area.value.slice(i)}`; const at = i - w.length + p.username.length + 1; close(); area.focus(); area.setSelectionRange(at, at); area.dispatchEvent(new Event("change", { bubbles: true })); };
        list.append(li);
      }
      wrap.append(list);
    }, 200);
  });
  wrap.addEventListener("keydown", (e) => {
    if (!list) return;
    const bs = [...list.querySelectorAll("button")], i = bs.indexOf(document.activeElement);
    if (e.key === "Escape") { e.stopPropagation(); close(); area.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); (bs[i + 1] ?? bs[0]).focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (bs[i - 1] ?? area).focus(); }
  });
}

export function commentHtml(c, ctx, p) {
  const cat = ctx.store.catalog;
  const cls = `cm-com${c.depth ? ` r r${c.depth}` : ""}${c.accepted ? " ok" : ""}`;
  if (c.gone) return `<div class="${cls}" data-com="${esc(c.id)}"><p class="gone">${{ removed: "Removed by a moderator.", deleted: "Deleted by its author.", unavailable: "This comment isn't available to you." }[c.gone]}</p></div>`;
  if (c.muted) return `<div class="${cls}" data-com="${esc(c.id)}"><details><summary class="cm-why">A comment of somebody you muted</summary><div class="cm-txt">${richText(c.body)}</div></details></div>`;
  const good = c.reactions.helpful ?? 0, mine = c.my_reaction === "helpful";
  return `<div class="${cls}" data-com="${esc(c.id)}" id="com-${esc(c.id)}">${personHtml(c.author, c.by_author ? ' <span class="jr-pill">Author</span>' : "", `${timeHtml(c.created_at)}${c.edited_at ? `, <span title="${esc(full(c.edited_at))}">edited</span>` : ""}${c.review ? `, review: ${esc(cat.review_topics[c.review])}` : ""}`)}
    ${c.accepted ? '<b class="cm-ver">✓ Accepted answer</b>' : ""}${c.status === "pending" ? '<div class="cm-state">Waiting for a moderator. Only you can see it.</div>' : ""}
    <div class="cm-txt">${richText(c.body)}</div>
    <div class="ft">${c.author.me ? (good ? `<span class="cm-act" style="cursor:default">${good} found it helpful</span>` : "") : `<button type="button" class="cm-act" data-c="helpful" aria-pressed="${mine}">${mine ? "✓ " : ""}Helpful${good ? ` ${good}` : ""}</button>`}<button type="button" class="cm-act" data-c="reply">Reply</button>${c.can.accept ? `<button type="button" class="cm-act" data-c="accept">${c.accepted ? "Not the answer" : "Accept answer"}</button>` : ""}<button type="button" class="cm-act" data-c="more" aria-label="More actions for this comment">More</button></div></div>`;
}

/** The discussion under a post or in a practice room. { reload(), destroy() } */
export function createTalk(el, ctx, p, { focus = false, onCount, noteId = null } = {}) {
  const { api, say, store } = ctx, cat = store.catalog, idea = p.type === "idea" && !p.author.me;
  let sort = "helpful", items = [], next = null, replyTo = null, key = api.newKey(), dead = false, busy = false;
  el.innerHTML = `<div class="ch-row"><h3 class="sec grow" style="margin:0">${p.type === "question" ? "Answers" : "Discussion"}</h3><label class="jr-small jr-muted">Order <select class="sort" style="width:auto"><option value="helpful">Most helpful</option><option value="latest">Newest</option><option value="oldest">Oldest</option></select></label></div>
    <form class="cm-write" style="margin-top:10px"><div class="to jr-small jr-muted" hidden></div>
      ${idea ? `<label class="f">What is your comment about? <select name="review"><option value="">General comment</option>${Object.entries(cat.review_topics).map(([k, l]) => `<option value="${esc(k)}">Review: ${esc(l)}</option>`).join("")}</select></label>` : ""}
      <label><span class="sr">${p.type === "question" ? "Your answer" : "Your comment"}</span><textarea name="body" maxlength="${cat.limits.comment}" placeholder="${p.type === "question" ? "Explain it in your own words" : idea ? "Say what you see, and why. Criticise the idea, not the person." : "Write a comment"}"></textarea></label>
      <div class="ch-btns"><button type="submit" class="jr-btn">${p.type === "question" ? "Answer" : "Comment"}</button><span class="cm-why">**bold**, lists and https links work. @name mentions somebody.</span></div></form>
    <button type="button" class="jr-ibtn fresh" hidden style="margin-top:8px">Show new comments</button><div class="list" aria-live="off"></div><button type="button" class="jr-ibtn more" hidden style="margin-top:10px">Show more</button>`;
  const $ = (s) => el.querySelector(s), form = $("form"), area = form.body, list = $(".list");
  mentionBox(area, ctx);

  function draw() {
    const shown = noteId ? items.filter((c) => c.note_id === noteId) : items;
    list.innerHTML = shown.length ? threads(shown).map((t) => commentHtml(t, ctx, p) + t.replies.map((r) => commentHtml(r, ctx, p)).join("") + (t.more ? `<button type="button" class="ch-link" data-all="${esc(t.id)}" style="margin:8px 0 8px 16px">Show all replies</button>` : "")).join("") : `<p class="ch-empty">${p.type === "question" ? "Nobody has answered yet." : "No comments yet."}</p>`;
    $(".more").hidden = !next;
    media.destroy(); media = fillMedia(list, ctx);
  }
  let media = { destroy() {} };
  async function load(more = false) {
    const r = await api.comments(p.id, sort, more ? next : null);
    if (dead) return;
    items = more ? merge(items, r.items) : r.items; next = r.next; $(".fresh").hidden = true; draw();
  }
  const put = (c) => { items = items.map((x) => (x.id === c.id ? { ...x, ...c } : x)); draw(); };
  const reply = (c) => { replyTo = c; const t = $(".to"); t.hidden = !c; if (c) { t.innerHTML = `Reply to ${esc(c.author.name)} <button type="button" class="ch-link">Cancel</button>`; t.querySelector("button").onclick = () => reply(null); area.focus(); } };

  $(".sort").onchange = (e) => { sort = e.target.value; load().catch((x) => say(x.message, "warn")); };
  $(".more").onclick = () => load(true).catch((x) => say(x.message, "warn"));
  $(".fresh").onclick = () => load().catch((x) => say(x.message, "warn"));
  form.onsubmit = async (e) => {
    e.preventDefault(); const body = area.value.trim(); if (!body || busy) return;
    if (!(await ctx.need())) return;
    busy = true; form.querySelector("[type=submit]").disabled = true;
    try {
      const c = await api.comment(p.id, { body, parent_id: replyTo?.id ?? null, review: replyTo ? null : form.review?.value || null, note_id: noteId }, key);
      key = api.newKey(); area.value = ""; reply(null); if (form.review) form.review.value = "";
      if (c.status === "pending") say("Your comment waits for a moderator. An automatic check held it back.", "warn");
      await load(); onCount?.();
      el.querySelector(`[data-com="${CSS.escape(c.id)}"]`)?.scrollIntoView({ block: "nearest" });
    } catch (x) { say(x.message, "warn"); } finally { busy = false; form.querySelector("[type=submit]").disabled = false; }
  };
  list.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.person) return ctx.go("profile", b.dataset.person);
    if (b.classList.contains("cm-men")) return ctx.openName(b.dataset.name);
    if (b.dataset.all) {
      try { let after = 0; do { const r = await api.thread(b.dataset.all, after); items = merge(items, r.items); after = r.next; } while (after); items = items.map((x) => (x.id === b.dataset.all ? { ...x, more: false } : x)); draw(); } catch (x) { say(x.message, "warn"); }
      return;
    }
    const c = items.find((x) => x.id === b.closest("[data-com]")?.dataset.com); if (!c || !b.dataset.c) return;
    try {
      if (!(await ctx.need())) return;
      if (b.dataset.c === "helpful") put({ id: c.id, ...pickR(await api.reactComment(c.id, c.my_reaction === "helpful" ? null : "helpful")) });
      if (b.dataset.c === "reply") reply(c);
      if (b.dataset.c === "accept") { const q = await api.accept(p.id, c.accepted ? null : c.id); Object.assign(p, q); await load(); onCount?.(q); }
      if (b.dataset.c === "more") menu(b, more(c));
    } catch (x) { say(x.message, "warn"); }
  });
  const pickR = ({ reactions, my_reaction }) => ({ reactions, my_reaction });
  const safe = (f) => async () => { try { await f(); } catch (x) { say(x.message, "warn"); } };
  function more(c) {
    if (c.author.me) return [["Edit", () => openDialog("Edit comment", `<textarea name="b" rows="6" maxlength="${cat.limits.comment}" aria-label="Comment">${esc(c.body)}</textarea>`, { onOk: async (r) => { put(await api.editComment(c.id, r.querySelector("[name=b]").value.trim())); } })],
      ["Delete", safe(async () => { if (await confirm("Delete this comment?", "The words are gone for good. Replies to it stay.", "Delete")) { await api.deleteComment(c.id); await load(); onCount?.(); } })]];
    const l = [[`Mute ${c.author.name}`, safe(async () => { await api.mute("user", c.author.handle, true); await load(); })], ["Report", () => reportDialog(ctx, "comment", c.id)]];
    if (c.can.moderate) l.unshift(["Remove from the group", () => reasonDialog("Remove this comment", "The author gets this reason and can appeal.", async (t) => { await api.groupRemove("comment", c.id, t); await load(); })]);
    return l;
  }
  load().then(() => { if (focus) area.focus(); }).catch((x) => { if (!dead) list.innerHTML = `<p class="jr-warn">${esc(x.message)}</p>`; });
  const off = store.on((what, ev) => {
    if (what === "again") load().catch(() => {});
    if (what !== "post" || ev.post !== p.id || !ev.comment) return;
    if (items.some((x) => x.id === ev.comment)) load().catch(() => {}); else if (!busy) $(".fresh").hidden = false;
  });
  return { reload: load, get text() { return area.value; }, destroy() { dead = true; off(); media.destroy(); } };
}

export async function postPage(main, ctx, id, { talk = false } = {}) {
  const { api, store } = ctx;
  let p = await api.post(id), media = null, disc = null;
  if (p.type === "room") { ctx.openRoom(id); return null; }
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><div class="p"></div><section class="talk" aria-label="Discussion"></section></div></div>`;
  const box = main.querySelector(".p"), cards = new Map([[p.id, p]]);
  function draw(q = p) {
    p = q; cards.set(p.id, p); media?.destroy();
    box.innerHTML = postHtml(p, ctx, { full: true }) + (p.revisions?.length ? `<details class="cm-cap" style="margin-top:8px"><summary class="ch-link">${plural(p.revisions.length, "earlier version")}</summary>${p.revisions.map((r) => `<div class="jr-card" style="margin-top:8px"><p class="cm-why">Until ${esc(full(r.until))}</p><b>${esc(r.title)}</b><div class="cm-txt">${richText(r.body)}</div>${Object.values(r.fields).map((v) => `<div class="cm-txt">${richText(v)}</div>`).join("")}</div>`).join("")}</details>` : "")
      + actions();
    media = fillMedia(box, ctx);
    const bind = (s, f) => { const b = box.querySelector(s); if (b) b.onclick = async () => { try { if (await ctx.need()) await f(); } catch (x) { ctx.say(x.message, "warn"); } }; };
    bind(".solve", async () => draw({ ...p, ...(await api.resolve(p.id, !p.resolved)) }));
    bind(".upd", () => ctx.updateDialog(p, draw));
    bind(".copy", async () => { const r = await api.copyStrategy(p.id); ctx.say(r.existing ? "It is already in your playbook." : "Copied to your playbook with the author's name. Your changes don't affect the original."); ctx.openCompare(r.setup_id); });
  }
  function actions() {
    const s = p.attachments.find((a) => a.kind === "strategy"), out = [];
    if (p.author.me && p.type === "question") out.push(`<button type="button" class="jr-ibtn solve">${p.resolved ? "Open the question again" : "Mark as solved"}</button>`);
    if (p.author.me && p.type !== "question" && p.can.edit) out.push('<button type="button" class="jr-ibtn upd">Add an update</button><span class="cm-why">An update never changes the original post.</span>');
    if (s && !p.author.me) out.push(s.data.allow_copy ? '<button type="button" class="jr-btn copy">Copy to my playbook</button><span class="cm-why">A copy is text for you to work with. It never places a trade.</span>' : '<span class="cm-why">The author allows reading and saving, but no copies.</span>');
    return out.length ? `<div class="ch-btns" style="margin-top:10px">${out.join("")}</div>` : "";
  }
  wirePosts(box, ctx, { cards, changed: (q) => draw(q), gone: () => ctx.back() });
  draw();
  const refresh = async () => { try { draw(await api.post(id)); } catch (x) { if (x.status === 404) { disc?.destroy(); main.innerHTML = '<p class="ch-empty" role="status">This post isn\'t available any more.</p>'; } } };
  disc = createTalk(main.querySelector(".talk"), ctx, p, { focus: talk, onCount: refresh });
  store.watch(`post:${id}`);
  const off = store.on((what, ev) => { if (what === "again" || (what === "access" && (!ev.post || ev.post === id)) || (what === "post" && ev.post === id && !ev.comment && !ev.reaction)) refresh(); if (what === "access") store.watch(null), store.watch(`post:${id}`); });
  if (talk) main.querySelector(".talk").scrollIntoView();
  return { title: p.title, destroy() { off(); store.watch(null); disc?.destroy(); media?.destroy(); } };
}
