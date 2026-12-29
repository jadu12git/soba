// The pieces every page uses: a person's line, a post card, a verified record, buttons that act on
// a post, and pictures that need the token. All text of people goes through richText() or esc().

import { chartTime } from "../format.js";
import { openDialog } from "../journal/ui.js";
import { lazyChart } from "./chart.js";
import { avatar } from "./styles.js";
import { KIND_NAMES, esc, factText, full, plural, richText, timeHtml } from "./model.js";

export const btn = (act, text, { on = null, id = "", cls = "cm-act", title = "" } = {}) => `<button type="button" class="${cls}" data-cm="${act}"${id ? ` data-id="${esc(id)}"` : ""}${on === null ? "" : ` aria-pressed="${on}"`}${title ? ` title="${esc(title)}"` : ""}>${text}</button>`;
export const personHtml = (p, extra = "", meta = "") => `<div class="cm-by">${avatar(p)}<div class="who"><button type="button" class="cm-name" data-person="${esc(p.handle)}">${esc(p.name)}</button>${p.official ? ' <span class="cm-offi">Official</span>' : ""}${extra}<div class="meta">${meta || `@${esc(p.username)}`}</div></div></div>`;
export const personRow = (p, right = "", meta = "") => `<div class="cm-person">${avatar(p)}<div class="grow"><button type="button" class="cm-name" data-person="${esc(p.handle)}">${esc(p.name)}</button>${p.official ? ' <span class="cm-offi">Official</span>' : ""}<div class="jr-small jr-muted">${meta || `@${esc(p.username)}`}</div></div>${right}</div>`;
export const empty = (title, text, button = "") => `<div class="ch-empty"><p><b>${esc(title)}</b></p><p>${esc(text)}</p>${button ? `<p style="margin-top:10px">${button}</p>` : ""}</div>`;
const tagName = (ctx, id) => ctx.store.catalog?.tags.find((t) => t.id === id)?.name ?? id;
export const typeOf = (ctx, id) => ctx.store.catalog?.types.find((t) => t.id === id) ?? (id === "room" ? { id, name: "Practice room", fields: [] } : { id, name: id, fields: [] });
export const tagsHtml = (ctx, p) => `${p.symbol ? `<span class="cm-tag">${esc(p.symbol)}${p.tf ? `, ${esc(p.tf)}` : ""}</span>` : ""}${p.tags.map((t) => `<button type="button" class="cm-tag" data-tag="${esc(t)}">${esc(tagName(ctx, t))}</button>`).join("")}${p.lesson ? `<button type="button" class="cm-tag" data-lesson="${esc(p.lesson.id)}">Lesson: ${esc(p.lesson.title)}</button>` : ""}`;

// ---- records -----------------------------------------------------------------------------------------
const row = (f) => `<div class="${f.format === "text" && String(f.value).length > 60 || f.format === "list" ? "wide" : ""}"><dt>${esc(f.label)}</dt><dd>${f.format === "list" && Array.isArray(f.value) ? `<ul style="margin:0;padding-left:18px">${f.value.map((x) => `<li>${esc(typeof x === "string" ? x : JSON.stringify(x))}</li>`).join("")}</ul>` : esc(factText(f))}</dd></div>`;
/** One attachment. `mine`: the author may take it off again. */
export function attachmentHtml(a, { mine = false, big = false } = {}) {
  const d = a.data, off = mine ? btn("detach", "Remove", { id: a.id, cls: "ch-link" }) : "";
  if (a.kind === "image") return `<figure class="cm-att" style="margin:0" data-att="${esc(a.id)}"><div class="cm-pic-box" data-pic="${esc(a.media)}" data-alt="${esc(d.alt)}"></div><figcaption class="bd"><p class="cm-cap">${esc(d.alt)}. ${esc(d.source ?? "A picture from the author. SOBA has not checked it.")} ${off}</p></figcaption></figure>`;
  const badge = a.verified ? `<span class="cm-ver" title="${esc(d.verified_note ?? "")}">✓ Checked by SOBA</span>` : `<span class="cm-unv">Written by the author</span>`;
  if (a.kind === "chart") return `<div class="cm-att" data-att="${esc(a.id)}"><div class="hd"><b>${esc(d.symbol)}, ${esc(d.tf)}</b><span class="jr-pill sim">Simulated market</span>${badge}${off}</div><div data-chart="${esc(a.id)}" data-big="${big ? 1 : ""}" style="min-height:${big ? 400 : 310}px"></div><p class="cm-cap" style="padding:8px 11px;border-top:1px solid var(--bg4)">Frozen at ${esc(simDate(d.observed))}. Later prices are not on this chart.</p></div>`;
  const facts = d.facts ?? d.parts ?? [];
  return `<div class="cm-att" data-att="${esc(a.id)}"><div class="hd"><b>${esc(d.title ?? KIND_NAMES[a.kind])}</b>${d.simulated && a.kind !== "strategy" ? '<span class="jr-pill sim">Simulated</span>' : ""}${badge}${off}</div><div class="bd">
    ${d.kind_note ? `<p class="cm-cap">${esc(d.kind_note)}</p>` : ""}${d.scope ? `<p class="cm-cap"><b>Covers:</b> ${esc(d.scope)}${d.period?.label ? `, ${esc(d.period.label)}` : ""}.</p>` : ""}
    <dl class="cm-facts">${facts.map(row).join("")}</dl>
    ${(d.author_text ?? []).length ? `<dl class="cm-fields">${d.author_text.map((t) => `<div><dt>${esc(t.label)} <span class="cm-unv">(author's words)</span></dt><dd class="cm-txt">${richText(t.text ?? t.value)}</dd></div>`).join("")}</dl>` : ""}
    ${d.chart ? `<div data-chart="${esc(a.id)}" data-sub="1" style="min-height:300px"></div>` : ""}
    ${(d.limits ?? []).length ? `<ul class="cm-cap" style="padding-left:18px">${d.limits.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${d.forked_from ? `<p class="cm-cap">Based on a strategy by ${d.forked_from.author ? `<button type="button" class="cm-men" data-person="${esc(d.forked_from.author.handle)}">${esc(d.forked_from.author.name)}</button>` : "another trader"}.</p>` : ""}
    <details class="cm-cap"><summary class="ch-link" style="list-style-position:inside">Source and what is not shown</summary><p class="cm-cap" style="margin-top:6px">${esc(d.source ?? "")}. ${esc(d.verified_note ?? "")} ${esc(d.simulated_note ?? "")}</p>${(d.not_shared ?? []).length ? `<p class="cm-cap">The author didn't share: ${esc(d.not_shared.join(", ").toLowerCase())}.</p>` : ""}</details></div></div>`;
}
const simDate = (ms) => `${chartTime(ms, "stamp")} simulated time`;

// ---- a post --------------------------------------------------------------------------------------------
const AUD = { public: "", followers: "For followers", private: "Only you", group: "" };
const STATE = { pending: "This is waiting for a moderator. An automatic check held it back because it may contain an offer or a promise. Only you can see it.", restricted: "A moderator hid this post until it is changed. Edit it and it will be looked at again.", archived: "Archived. Only you can see it." };

export function postHtml(p, ctx, { full: whole = false } = {}) {
  const c = ctx.store.catalog, t = typeOf(ctx, p.type), me = p.author.me, good = p.reactions.helpful ?? 0, others = Object.entries(p.reactions).filter(([k]) => k !== "helpful");
  const fields = Object.entries(p.fields ?? {}).map(([k, v]) => [t.fields.find((f) => f.id === k)?.label ?? k, v]);
  const shown = whole ? p.attachments : p.attachments.slice(0, 1);
  return `<article class="cm-post${whole ? " full" : ""}" data-post="${esc(p.id)}" aria-label="${esc(`${t.name}: ${p.title}`)}">
    ${personHtml(p.author, "", `${timeHtml(p.created_at)}${p.edited_at ? `, <span title="${esc(full(p.edited_at))}">edited</span>` : ""}${p.group ? ` in <button type="button" class="ch-link" data-group="${esc(p.group.id)}">${esc(p.group.name)}</button>` : ""}${AUD[p.audience] ? `, ${AUD[p.audience].toLowerCase()}` : ""}`)}
    ${STATE[p.status] ? `<div class="cm-state" role="note">${STATE[p.status]}</div>` : ""}
    <div><span class="cm-kind">${esc(t.name)}${p.announcement ? ", announcement" : ""}${p.pinned ? ", pinned" : ""}${p.type === "question" && p.resolved ? ", solved" : ""}</span>
    ${whole ? `<h2 class="cm-title">${esc(p.title)}</h2>` : `<h3 class="cm-title"><button type="button" data-open="${esc(p.id)}">${esc(p.title)}</button></h3>`}</div>
    ${p.body ? `<div class="cm-txt">${richText(p.body)}${p.cut ? `<button type="button" class="ch-link" data-open="${esc(p.id)}">Read all</button>` : ""}</div>` : ""}
    ${fields.length ? `<dl class="cm-fields">${(whole ? fields : fields.slice(0, 2)).map(([l, v]) => `<div><dt>${esc(l)}</dt><dd class="cm-txt">${richText(v)}</dd></div>`).join("")}</dl>` : ""}
    ${shown.map((a) => attachmentHtml(a, { mine: whole && me, big: whole })).join("")}
    ${!whole && p.attachments.length > 1 ? `<button type="button" class="ch-link" data-open="${esc(p.id)}">${plural(p.attachments.length - 1, "more attachment")}</button>` : ""}
    ${p.poll ? pollHtml(p) : ""}
    ${p.updates.length ? updatesHtml(p, c, whole) : ""}
    ${p.ai ? '<p class="cm-cap">The author says this was written with the help of AI.</p>' : ""}${p.money_note ? `<p class="cm-cap">${esc(p.money_note)}</p>` : ""}
    <div class="cm-tags">${p.beginner ? '<span class="cm-tag">For beginners</span>' : ""}${tagsHtml(ctx, p)}</div>
    ${!whole && p.why?.length ? `<p class="cm-why">Why you see this: ${esc(p.why.join(", ").toLowerCase())}</p>` : ""}
    <div class="cm-acts">${me ? `<span class="cm-act" style="cursor:default">${good ? `${good} found it helpful` : "No reactions yet"}</span>` : `${btn("helpful", `${p.my_reaction === "helpful" ? "✓ " : ""}Helpful${good ? ` ${good}` : ""}`, { on: p.my_reaction === "helpful" })}${btn("reacts", others.length ? others.map(([k, n]) => `${esc(c.reactions[k])} ${n}`).join(", ") : "React", { on: !!p.my_reaction && p.my_reaction !== "helpful" })}`}
      <button type="button" class="cm-act" data-open="${esc(p.id)}" data-talk="1">${p.comments ? plural(p.comments, "comment") : "Comment"}</button>${btn("save", p.saved ? "✓ Saved" : "Save", { on: p.saved })}<span class="grow"></span>${btn("menu", "More", { title: "More actions for this post" })}</div></article>`;
}
function pollHtml(p) {
  const { options, total, voted } = p.poll, open = options[0].votes !== null;
  return `<div class="cm-types" role="group" aria-label="Poll" style="flex-direction:column">${options.map((o, i) => `<button type="button" data-cm="vote" data-id="${i}" aria-pressed="${voted === i}" ${p.author.me ? "disabled" : ""} style="text-align:left;position:relative;${open && total ? `background:linear-gradient(90deg, color-mix(in srgb, var(--accent) 20%, transparent) ${Math.round((o.votes / total) * 100)}%, var(--bg2) 0)` : ""}">${voted === i ? "✓ " : ""}${esc(o.text)}${open ? `<span style="float:right">${o.votes}</span>` : ""}</button>`).join("")}</div><p class="cm-cap">${plural(total, "answer")}. ${open ? "" : "You see the others' answers after your own."}</p>`;
}
const updatesHtml = (p, c, whole) => `<div class="jr-tl" style="list-style:none">${(whole ? p.updates : p.updates.slice(-1)).map((u) => `<div style="position:relative"><b>${esc(c.update_kinds[u.kind] ?? u.kind)}</b> <span class="cm-why">${timeHtml(u.at)}</span><div class="cm-txt">${richText(u.body)}</div>${whole && u.chart ? attachmentHtml(u.chart, { big: true }) : ""}</div>`).join("")}</div><p class="cm-cap">The original above was not changed by ${p.updates.length === 1 ? "this update" : "these updates"}.</p>`;

// ---- pictures and charts, loaded after the HTML is on the page --------------------------------------
/** Returns { destroy() } for the charts and picture requests inside `root`. */
export function fillMedia(root, ctx) {
  const live = [];
  root.querySelectorAll("[data-pic]:not([data-ok])").forEach((el) => {
    el.dataset.ok = "1";
    ctx.api.picture(el.dataset.pic, !!el.dataset.thumb).then((url) => {
      const img = document.createElement("img");
      img.src = url; img.alt = el.dataset.alt ?? ""; if (!el.dataset.thumb) img.className = "cm-pic";
      el.replaceChildren(img);
    }).catch(() => { if (!el.dataset.thumb) el.innerHTML = '<p class="cm-cap" style="padding:20px">This picture isn\'t available.</p>'; });
  });
  root.querySelectorAll("[data-chart]:not([data-ok])").forEach((el) => { el.dataset.ok = "1"; live.push(lazyChart(el, ctx, el.dataset.chart, { wheel: !!el.dataset.big })); });
  return { destroy() { for (const x of live) x.destroy(); } };
}

// ---- what a click on a post does -----------------------------------------------------------------------
/**
 * One listener for a whole page. `cards`: Map id -> post on this page. `changed(post)` redraws it,
 * `gone(id)` removes it.
 */
export function wirePosts(root, ctx, { cards, changed, gone }) {
  const { api, say } = ctx;
  root.addEventListener("click", async (e) => {
    const x = e.target.closest("button"); if (!x || !root.contains(x)) return;
    const { person, tag, lesson, group, open, cm, name } = x.dataset;
    if (person) return ctx.go("profile", person);
    if (name && x.classList.contains("cm-men")) return ctx.openName(name);
    if (tag) return ctx.go("tag", tag);
    if (lesson) return ctx.openLesson(lesson);
    if (group) return ctx.go("group", group);
    if (open) return ctx.go("post", open, { talk: !!x.dataset.talk });
    const p = cm && cards.get(x.closest("[data-post]")?.dataset.post);
    if (!p) return;
    const act = ACTS[cm]; if (!act) return;
    try {
      if (cm !== "menu" && !(await ctx.need())) return;
      const r = await act({ p, x, ctx, gone });
      if (r) { cards.set(p.id, r); changed(r); }
    } catch (err) { say(err.message, "warn"); }
  });
  const react = async (p, r) => ({ ...p, ...pick(await api.react(p.id, r)) });
  const pick = ({ reactions, my_reaction }) => ({ reactions, my_reaction });
  const ACTS = {
    helpful: ({ p }) => react(p, p.my_reaction === "helpful" ? null : "helpful"),
    reacts: ({ p, x }) => new Promise((ok) => menu(x, [...Object.entries(ctx.store.catalog.reactions).map(([k, l]) => [`${p.my_reaction === k ? "✓ " : ""}${l}`, () => react(p, p.my_reaction === k ? null : k).then(ok, (e) => { say(e.message, "warn"); ok(null); })])], () => ok(null))),
    async save({ p }) {
      if (p.saved) { await api.save(p.id, false); return { ...p, saved: false, collection: null }; }
      await api.save(p.id, true); say("Saved. You find it under Saved.");
      return { ...p, saved: true };
    },
    async vote({ p, x }) { return { ...p, ...(await api.vote(p.id, +x.dataset.id)) }; },
    async detach({ p, x }) { return (await confirm("Remove this attachment?", "It disappears from the post for everybody. The rest of the post stays.", "Remove")) ? { ...p, ...(await api.dropAttachment(p.id, x.dataset.id)) } : null; },
    menu: ({ p, x }) => new Promise((ok) => menu(x, postMenu(ctx, p, { changed: (n) => { cards.set(p.id, n); changed(n); }, gone }), () => ok(null))),
  };
}

function postMenu(ctx, p, { changed, gone }) {
  const { api, say } = ctx, run = (f) => async () => { try { if (await ctx.need()) await f(); } catch (e) { say(e.message, "warn"); } };
  const list = [["Copy link", async () => { try { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#community/post/${p.id}`); say("Link copied. It opens only for people who may read this post."); } catch { say("This browser doesn't allow copying here.", "warn"); } }]];
  if (p.saved) list.push(["Choose a collection", run(() => ctx.collectionDialog(p))]);
  else list.push(["Save to a collection", run(() => ctx.collectionDialog(p))]);
  if (p.audience === "public" && !p.group && p.status === "published") list.push(["✦ Ask AI to summarise", () => ctx.askAi(p)]);
  if (p.can.edit) {
    list.push(["Edit", run(() => ctx.editDialog(p, changed))], ["Add an update", run(() => ctx.updateDialog(p, changed))]);
    if (!p.group) list.push(["Who can read it", run(() => ctx.audienceDialog(p, changed))]);
    list.push([p.status === "archived" ? "Publish again" : "Archive", run(async () => { changed(await api.archive(p.id, p.status !== "archived")); })],
      ["Delete", run(async () => { if (await confirm("Delete this post?", "The text, its attachments and its place in other people's lists are gone for good. Comments of others stop being reachable too.", "Delete")) { await api.remove(p.id); gone(p.id); say("Deleted."); } })]);
  }
  if (p.can.pin) list.push([p.pinned ? "Unpin" : "Pin in the group", run(async () => changed(await api.pin(p.id, !p.pinned)))]);
  if (p.can.moderate) list.push(["Remove from the group", run(() => reasonDialog("Remove from the group", "The author gets this reason and can appeal.", async (t) => { await api.groupRemove("post", p.id, t); gone(p.id); }))]);
  if (!p.author.me) {
    list.push([p.muted ? "Show this discussion again" : "Mute this discussion", run(async () => { await api.mute("post", p.id, !p.muted); p.muted ? changed({ ...p, muted: false }) : gone(p.id); })]);
    if (!p.author.official) list.push([`Mute ${p.author.name}`, run(async () => { await api.mute("user", p.author.handle, true); gone(p.id); say(`You don't see posts of ${p.author.name} in your lists now. They aren't told.`); })], ["Report", run(() => reportDialog(ctx, "post", p.id))]);
  }
  return list;
}

/** A small menu under a button, with arrow keys. */
export function menu(anchor, items, onClose) {
  document.querySelector(".co-menu")?.remove();
  const m = document.createElement("div"); m.className = "co-menu"; m.setAttribute("role", "menu"); m.style.zIndex = 70;
  const close = () => { m.remove(); removeEventListener("pointerdown", away, true); onClose?.(); };
  const away = (e) => { if (!m.contains(e.target)) close(); };
  for (const [text, fn] of items) {
    const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "menuitem"); b.textContent = text;
    b.onclick = () => { m.remove(); removeEventListener("pointerdown", away, true); anchor.focus?.(); const r = fn(); Promise.resolve(r).finally(() => onClose?.()); };
    m.append(b);
  }
  m.onkeydown = (k) => {
    const bs = [...m.children], i = bs.indexOf(document.activeElement);
    if (k.key === "Escape") { k.stopPropagation(); close(); anchor.focus?.(); }
    else if (k.key === "ArrowDown" || k.key === "ArrowUp") { k.preventDefault(); bs[(i + (k.key === "ArrowDown" ? 1 : bs.length - 1)) % bs.length].focus(); }
  };
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(r.left, innerWidth - m.offsetWidth - 6))}px`;
  m.style.top = `${r.bottom + m.offsetHeight + 6 > innerHeight ? Math.max(4, r.top - m.offsetHeight - 4) : r.bottom + 4}px`;
  m.firstChild.focus();
  addEventListener("pointerdown", away, true);
}
export function confirm(title, text, okLabel) {
  return new Promise((ok) => { let yes = false; openDialog(title, `<p style="margin:0;line-height:1.55">${esc(text)}</p>`, { okLabel, onOk: () => { yes = true; }, onClose: () => ok(yes) }); });
}
export const reasonDialog = (title, text, onOk, okLabel = "Remove") => openDialog(title, `<p class="cm-help">${esc(text)}</p><label class="f">Reason<textarea name="r" maxlength="1000" rows="3"></textarea></label>`, { okLabel, onOk: (r) => { const v = r.querySelector("[name=r]").value.trim(); if (!v) throw new Error("Write a short reason."); return onOk(v); } });
export function reportDialog(ctx, kind, id) {
  const c = ctx.store.catalog;
  openDialog("Report", `<p class="cm-help">A moderator will read it. The person isn't told who reported them.</p><div class="cm-pick" role="radiogroup" aria-label="What is wrong">${Object.entries(c.reports).map(([k, l], i) => `<label><input type="radio" name="c" value="${esc(k)}"${i ? "" : " checked"}><span>${esc(l)}</span></label>`).join("")}</div><label class="f" style="margin-top:10px">More details (optional)<textarea name="t" rows="3" maxlength="${c.limits.report}"></textarea></label>`, {
    okLabel: "Send report", onOk: async (r) => { const x = await ctx.api.report(kind, id, r.querySelector("[name=c]:checked").value, r.querySelector("[name=t]").value.trim()); ctx.say(x.text); },
  });
}
