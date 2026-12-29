// Writing a post: ten kinds, each with its own questions. The draft is kept in this browser while
// you type and on the server when you have a profile, so closing the page loses nothing. "Preview"
// shows the post through the same code that readers get.

import { openDialog, options } from "../journal/ui.js";
import { chartDialog, imageDialog, pickedTags, recordDialog, tagPicker } from "./dialogs.js";
import { mentionBox } from "./post.js";
import { attachmentHtml, confirm, fillMedia, postHtml, typeOf } from "./views.js";
import { EMPTY, KIND_NAMES, ago, esc, isBlank, loadDraft, missing, postBody, saveDraft } from "./model.js";

const LABEL = { chart: "Chart on screen", image: "Picture", trade: "Simulated trade", strategy: "Strategy", performance: "Practice results", challenge: "Challenge result", competition: "Competition result", achievement: "Achievement" };
const TFS = ["1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"];
const light = (a) => ({ ...a, data: { ...a.data, candles: undefined, chart: a.data.chart ? { ...a.data.chart, candles: undefined } : a.data.chart } });

/** The one unfinished post. It outlives the page that shows it. */
export function createDraft({ api, store }) {
  let d = loadDraft() ?? { ...EMPTY }, timer = 0, state = "", key = api.newKey(), saving = null;
  const subs = new Set(), tell = (s) => { state = s; for (const f of subs) f(s); };
  const forServer = () => ({ ...d, attachments: d.attachments.map((a) => a.id), draft_id: undefined });
  async function push() {
    if (isBlank(d) || !store.me?.joined || store.me.suspension) return;
    if (saving) return saving;
    const mine = d;
    saving = api.saveDraft(d.draft_id, forServer(), d.ai).then((r) => { if (d === mine || d.draft_id === mine.draft_id) { d.draft_id = r.id; saveDraft(d); } tell("Draft saved"); })
      .catch((x) => { if (x.code === "draft_not_found" || x.status === 404) d.draft_id = null; tell("Saved in this browser only"); }).finally(() => { saving = null; });
    return saving;
  }
  return {
    get data() { return d; }, get state() { return state; }, get key() { return key; },
    on(f) { subs.add(f); return () => subs.delete(f); },
    set(changes) { d = Object.assign(d, changes); saveDraft(d); tell("Saving…"); clearTimeout(timer); timer = setTimeout(push, 2500); },
    /** Begin something else. The old draft stays in the list of drafts. */
    async start(next = {}) { clearTimeout(timer); if (!isBlank(d)) await push(); await saving; d = { ...structuredClone(EMPTY), ...next }; key = api.newKey(); saveDraft(d); tell(""); },
    async done() { clearTimeout(timer); await saving; d = structuredClone(EMPTY); key = api.newKey(); saveDraft(d); tell(""); },
    flush() { clearTimeout(timer); return push(); }, newKey() { key = api.newKey(); },
    async open(row) { await this.start({ ...row.data, attachments: row.data.attachment_data ?? [], attachment_data: undefined, ai: row.ai || !!row.data.ai, draft_id: row.id }); },
  };
}

export async function composerPage(main, ctx) {
  const { api, store, draft, say } = ctx, cat = store.catalog, lim = cat.limits, closed = store.me?.limits ?? { closed_types: [] };
  const groups = store.me?.joined ? (await api.groups({})).mine.member.filter((g) => g.status === "active") : [];
  let preview = false, media = null, dead = false;
  if (closed.closed_types.includes(draft.data.type)) draft.set({ type: "discussion" });
  main.innerHTML = '<div class="cm-cols one"><div class="cm-main cm-form"></div></div>';
  const el = main.querySelector(".cm-main"), $ = (s) => el.querySelector(s);

  const field = (id, label, value, max, { big = false, hint = "" } = {}) => `<label class="f">${esc(label)}${hint ? `<span class="cm-help">${esc(hint)}</span>` : ""}<textarea name="${esc(id)}" maxlength="${max}"${big ? ' class="big"' : ""}>${esc(value ?? "")}</textarea></label>`;
  function draw() {
    media?.destroy(); media = null;
    const d = draft.data, t = typeOf(ctx, d.type), g = groups.find((x) => x.id === d.group_id), aud = d.group_id ? `g:${d.group_id}` : d.audience === "group" ? "public" : d.audience;
    if (preview) return drawPreview(t);
    el.innerHTML = `<div class="ch-row"><h2 class="grow">Create a post</h2><span class="jr-small jr-muted st" role="status">${esc(draft.state)}</span><button type="button" class="jr-ibtn drafts">My drafts</button><button type="button" class="jr-ibtn new">Start another</button></div>
      ${closed.active ? `<div class="cm-state" role="note">${esc(closed.text)}</div>` : ""}
      <div class="cm-types kinds" role="group" aria-label="Kind of post">${cat.types.map((x) => `<button type="button" data-type="${esc(x.id)}" aria-pressed="${x.id === d.type}"${closed.closed_types.includes(x.id) ? ' disabled title="Closed while you take part in a competition"' : ""}>${esc(x.name)}</button>`).join("")}</div>
      <p class="cm-help">${esc(t.hint ?? "")}</p>
      <label class="f">${d.type === "question" ? "Your question" : "Title"}<input name="title" maxlength="${lim.title}" value="${esc(d.title)}"></label>
      <div><div class="cm-tools" role="toolbar" aria-label="Text format" aria-controls="cm-body"><button type="button" data-f="**" aria-label="Bold"><b>B</b></button><button type="button" data-f="*" aria-label="Italic"><i>I</i></button><button type="button" data-l="## " aria-label="Heading">H</button><button type="button" data-l="- " aria-label="List">• List</button><button type="button" data-l="1. " aria-label="Numbered list">1. List</button></div>
        <label class="f"><span class="sr">Text</span><textarea class="big" id="cm-body" name="body" maxlength="${lim.body}" placeholder="${d.type === "question" ? "What have you tried or understood so far? (optional)" : "Write in your own words"}">${esc(d.body)}</textarea></label></div>
      ${t.fields.length ? `<h3 class="sec">Questions that help readers <span class="jr-muted" style="font-weight:400">(answer those that fit)</span></h3>${t.fields.map((f) => field(`f_${f.id}`, f.label, d.fields[f.id], lim.field, { hint: f.hint })).join("")}` : ""}
      ${d.type === "poll" ? `<fieldset class="opts"><legend class="cm-help">Answers, 2 to ${lim.poll_options}</legend>${d.options.map((o, i) => `<div class="ch-row" style="margin-top:6px"><input class="grow" name="o_${i}" maxlength="120" value="${esc(o)}" aria-label="Answer ${i + 1}">${d.options.length > 2 ? `<button type="button" class="jr-ibtn" data-off="${i}" aria-label="Remove answer ${i + 1}">Remove</button>` : ""}</div>`).join("")}${d.options.length < lim.poll_options ? '<button type="button" class="jr-ibtn addo" style="margin-top:6px">Add an answer</button>' : ""}</fieldset>` : ""}
      <h3 class="sec">Attachments${t.needs ? ' <span class="jr-muted" style="font-weight:400">(needed for this kind)</span>' : ""}</h3>
      <div class="cm-list">${d.attachments.map((a) => `<div class="cm-person"><div class="grow"><b>${esc(a.data.title ?? (a.kind === "chart" ? `${a.data.symbol}, ${a.data.tf}` : a.data.alt ?? KIND_NAMES[a.kind]))}</b><div class="jr-small jr-muted">${esc(KIND_NAMES[a.kind])}${a.verified ? ", checked by SOBA" : ""}</div></div><button type="button" class="jr-ibtn" data-see="${esc(a.id)}">Look</button><button type="button" class="jr-ibtn" data-drop="${esc(a.id)}">Remove</button></div>`).join("")}</div>
      <div class="ch-btns">${(t.attach ?? []).map((k) => `<button type="button" class="jr-ibtn" data-add="${k}">+ ${LABEL[k]}</button>`).join("")}</div>
      <h3 class="sec">So that the right people find it</h3>
      <div class="tagbox"><div class="cm-help" style="margin-bottom:5px">Topics, up to ${lim.tags}</div>${tagPicker(cat, d.tags)}</div>
      <div class="jr-grid2"><label class="f">Instrument<select name="symbol">${options(cat.instruments.map((i) => i.symbol), d.symbol, { blank: "None", label: (s) => `${s}, ${cat.instruments.find((i) => i.symbol === s).name}` })}</select></label><label class="f">Timeframe<select name="tf">${options([...new Set([...TFS, d.tf].filter(Boolean))], d.tf, { blank: "None", label: (x) => x })}</select></label></div>
      <label class="f">Academy lesson it belongs to<select name="lesson_id">${options(cat.lessons.map((l) => l.id), d.lesson_id, { blank: "None", label: (i) => cat.lessons.find((l) => l.id === i).title })}</select></label>
      <label class="cm-tick"><input type="checkbox" name="beginner"${d.beginner ? " checked" : ""}><span>Good for beginners</span></label>
      <label class="cm-tick"><input type="checkbox" name="ai"${d.ai ? " checked" : ""}><span>AI helped me write this<small>Readers see a short note.</small></span></label>
      <label class="f">Who can read it?<select name="aud"><option value="public"${aud === "public" ? " selected" : ""}>Everybody on SOBA</option><option value="followers"${aud === "followers" ? " selected" : ""}>People who follow you</option><option value="private"${aud === "private" ? " selected" : ""}>Only you</option>${groups.map((x) => `<option value="g:${esc(x.id)}"${aud === `g:${x.id}` ? " selected" : ""}>Group: ${esc(x.name)}</option>`).join("")}</select></label>
      ${g && ["admin", "owner"].includes(g.role) ? `<label class="cm-tick"><input type="checkbox" name="announcement"${d.announcement ? " checked" : ""}><span>Publish as an announcement<small>Every member gets a notification.</small></span></label>` : ""}
      <p class="jr-warn err" role="alert" hidden></p>
      <div class="ch-btns"><button type="button" class="jr-btn pv">Preview and publish</button><span class="cm-help">Nothing is public before the next step.</span></div>`;
    wire(t);
  }
  const fail = (text) => { const e = $(".err"); if (e) { e.hidden = !text; e.textContent = text ?? ""; } };
  const add = (a) => { draft.set({ attachments: [...draft.data.attachments, light(a)], ...(a.kind === "chart" && !draft.data.symbol ? { symbol: a.data.symbol, tf: a.data.tf } : {}) }); draw(); };

  function wire() {
    mentionBox($("#cm-body"), ctx);
    const read = (e) => {
      const n = e.target.name, v = e.target.type === "checkbox" ? e.target.checked : e.target.value, d = draft.data;
      if (e.target.closest(".tagbox")) return draft.set({ tags: pickedTags(el) });
      if (!n) return;
      if (n.startsWith("f_")) draft.set({ fields: { ...d.fields, [n.slice(2)]: v } });
      else if (n.startsWith("o_")) draft.set({ options: d.options.map((o, i) => (i === +n.slice(2) ? v : o)) });
      else if (n === "aud") { draft.set(v.startsWith("g:") ? { group_id: v.slice(2), audience: "group" } : { group_id: null, audience: v, announcement: false }); if (e.type === "change") draw(); }
      else draft.set({ [n]: ["symbol", "tf", "lesson_id"].includes(n) ? v || null : v });
      fail(null);
    };
    el.oninput = read; el.onchange = read;
    const area = $("#cm-body");
    el.querySelectorAll(".cm-tools button").forEach((b) => (b.onclick = () => {
      const [a, z] = [area.selectionStart, area.selectionEnd], v = area.value, f = b.dataset.f;
      if (f) { area.setRangeText(`${f}${v.slice(a, z) || "text"}${f}`, a, z, "select"); }
      else { const s = v.lastIndexOf("\n", a - 1) + 1; area.setRangeText(b.dataset.l, s, s, "end"); }
      area.focus(); draft.set({ body: area.value });
    }));
    el.querySelectorAll("[data-type]").forEach((b) => (b.onclick = () => {
      const t = typeOf(ctx, b.dataset.type), kept = draft.data.attachments.filter((a) => t.attach.includes(a.kind));
      if (kept.length < draft.data.attachments.length) say("Attachments that don't fit this kind were taken off the draft.");
      draft.set({ type: t.id, attachments: kept }); draw(); $(`[data-type="${t.id}"]`).focus();
    }));
    el.querySelectorAll("[data-add]").forEach((b) => (b.onclick = async () => {
      if (!(await ctx.need())) return;
      if (draft.data.attachments.length >= lim.attachments) return fail(`At most ${lim.attachments} attachments.`);
      const k = b.dataset.add;
      if (k === "chart") chartDialog(ctx, add); else if (k === "image") imageDialog(ctx, add); else recordDialog(ctx, k, add);
    }));
    el.querySelectorAll("[data-drop]").forEach((b) => (b.onclick = () => { draft.set({ attachments: draft.data.attachments.filter((a) => a.id !== b.dataset.drop) }); draw(); }));
    el.querySelectorAll("[data-see]").forEach((b) => (b.onclick = () => {
      let m = null; const dlg = openDialog("As others will see it", attachmentHtml(draft.data.attachments.find((a) => a.id === b.dataset.see), { big: true }), { wide: true, cancelLabel: "Close", onClose: () => m?.destroy() });
      m = fillMedia(dlg.root, ctx);
    }));
    el.querySelectorAll("[data-off]").forEach((b) => (b.onclick = () => { draft.set({ options: draft.data.options.filter((_, i) => i !== +b.dataset.off) }); draw(); }));
    if ($(".addo")) $(".addo").onclick = () => { draft.set({ options: [...draft.data.options, ""] }); draw(); };
    $(".new").onclick = async () => { await draft.start(); draw(); };
    $(".drafts").onclick = draftList;
    $(".pv").onclick = async () => {
      const m = missing(draft.data, typeOf(ctx, draft.data.type)); if (m) return fail(m);
      if (!(await ctx.need())) return;
      preview = true; draw(); ctx.scroller.scrollTop = 0;
    };
  }
  function drawPreview(t) {
    const d = draft.data, b = postBody(d, t), g = groups.find((x) => x.id === d.group_id), me = store.me;
    const p = { ...b, id: "preview", cut: false, author: { ...me.card, me: true }, group: g ? { id: g.id, name: g.name } : null, status: "published", lesson: b.lesson_id ? cat.lessons.find((l) => l.id === b.lesson_id) : null, attachments: d.attachments, updates: [], reactions: {}, my_reaction: null, comments: 0, saved: false, pinned: false, resolved: false, money_note: null, created_at: Date.now(), edited_at: null, can: {}, ...(b.options.length ? { poll: { options: b.options.map((text) => ({ text, votes: 0 })), total: 0, voted: null } } : {}) };
    const who = { public: "everybody on SOBA", followers: "people who follow you", private: "only you", group: `the members of ${g?.name}${g?.visibility === "public" ? " and everybody who opens this public group" : ""}` }[b.audience];
    const recs = d.attachments.filter((a) => a.kind !== "image");
    el.innerHTML = `<div class="ch-row"><h2 class="grow">This is what others will see</h2></div><div class="cm-preview">${postHtml(p, ctx, { full: true })}</div>
      <div class="jr-card"><h3>Before you publish</h3><ul><li>It can be read by <b>${esc(who)}</b>.</li>${recs.length ? "<li>Charts and records are frozen copies. Parts you didn't choose are not in them.</li>" : ""}<li>Your email, account balance and private journal are not part of it.</li><li>You can edit, hide or delete the post later.</li></ul></div>
      <p class="jr-warn err" role="alert" hidden></p><div class="ch-btns"><button type="button" class="jr-btn go">Publish</button><button type="button" class="jr-ibtn back">Back to editing</button></div>`;
    el.oninput = el.onchange = null;
    media = fillMedia(el, ctx);
    $(".back").onclick = () => { preview = false; draw(); };
    $(".go").onclick = async (e) => {
      e.target.disabled = true; fail(null);
      try {
        await draft.flush();
        const q = await api.publish(postBody(draft.data, t), draft.key);
        await draft.done(); store.emit("published", q);
        say(q.status === "pending" ? "Your post waits for a moderator. An automatic check held it back." : "Published.", q.status === "pending" ? "warn" : undefined);
        if (!dead) ctx.go("post", q.id);
      } catch (x) { if (x.code && x.code !== "network") draft.newKey(); fail(x.message); e.target.disabled = false; }
    };
    $(".go").focus();
  }
  async function draftList() {
    if (!(await ctx.need())) return;
    await draft.flush();
    const rows = (await api.drafts()).items;
    const dlg = openDialog("My drafts", rows.length ? `<p class="cm-help">Only you can read them.</p><div class="cm-list">${rows.map((r) => `<div class="cm-person"><div class="grow"><b>${esc(r.data.title || r.data.body?.slice(0, 60) || "Without a title")}</b><div class="jr-small jr-muted">${esc(typeOf(ctx, r.data.type).name)}, ${esc(ago(r.updated_at))}${r.ai ? ", with AI" : ""}</div></div><button type="button" class="jr-ibtn" data-o="${esc(r.id)}">Open</button><button type="button" class="jr-ibtn" data-d="${esc(r.id)}">Delete</button></div>`).join("")}</div>` : '<p class="cm-help">You have no drafts.</p>', { cancelLabel: "Close" });
    dlg.root.querySelectorAll("[data-o]").forEach((b) => (b.onclick = async () => { await draft.open(rows.find((r) => r.id === b.dataset.o)); dlg.close(); preview = false; draw(); }));
    dlg.root.querySelectorAll("[data-d]").forEach((b) => (b.onclick = async () => { if (!(await confirm("Delete this draft?", "It is gone for good.", "Delete"))) return; await api.deleteDraft(b.dataset.d); if (draft.data.draft_id === b.dataset.d) { await draft.done(); draw(); } b.closest(".cm-person").remove(); }));
  }
  const off = draft.on((s) => { const x = $(".st"); if (x) x.textContent = s; });
  draw();
  if (ctx.autoAdd) { const f = ctx.autoAdd; ctx.autoAdd = null; f(add); }
  return { destroy() { dead = true; off(); media?.destroy(); draft.flush(); } };
}
