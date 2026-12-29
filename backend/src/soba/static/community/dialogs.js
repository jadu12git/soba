// The community's dialogs: joining, editing, updates, audience, collections, and choosing what to
// share. Before a record is shared you always see what others will see and what stays private.

import { openDialog, options, readFields } from "../journal/ui.js";
import { esc, fmtSimShort, plural, richText } from "./model.js";
import { attachmentHtml, typeOf } from "./views.js";

export const guidelinesHtml = (c) => `<ol style="padding-left:20px;margin:0;line-height:1.55">${c.rules.map((r) => `<li style="margin-bottom:6px"><b>${esc(r.title)}.</b> ${esc(r.text)}</li>`).join("")}</ol>`;

/** Resolves true when there is a profile afterwards. */
export function joinDialog(ctx) {
  const c = ctx.store.catalog, me = ctx.store.me;
  return new Promise((resolve) => {
    let ok = false;
    openDialog("Join the community", `<p class="cm-help" style="margin-bottom:10px">You can read everything public without a profile. To write, follow or save, choose a name. Your email, accounts, trades and journal stay private unless you share a part of them yourself.</p>
      <div class="cm-form"><label class="f">User name<input name="username" maxlength="20" autocomplete="off" value="${esc(me?.username ?? "")}" ${me?.username && !me.can_rename ? "readonly" : ""}></label>
      <p class="cm-help">3 to 20 letters, numbers or underscores. It doesn't have to be your real name.${me?.username ? " This is the name you use in competitions too." : ""}</p>
      <label class="cm-tick"><input type="checkbox" name="beginner"><span>I am new to trading<small>You see more explanations and questions for beginners.</small></span></label>
      <h3 style="margin:4px 0 0;font-size:calc(13.5px*var(--fs,1))">How we treat each other</h3>${guidelinesHtml(c)}
      <label class="cm-tick"><input type="checkbox" name="agree"><span>I have read this and agree</span></label></div>`, {
      okLabel: "Join", wide: true, onClose: () => resolve(ok),
      onOk: async (r) => {
        const f = readFields(r); if (!f.agree) throw new Error("Please read the guidelines and tick the box.");
        ctx.store.set(await ctx.api.join({ username: f.username.trim(), guidelines: c.guidelines_version, beginner: f.beginner })); ok = true;
      },
    });
  });
}

export function editDialog(ctx, p, done) {
  const t = typeOf(ctx, p.type), c = ctx.store.catalog;
  openDialog("Edit post", `<p class="cm-help" style="margin-bottom:8px">Readers see that it was edited and can read the earlier version. A frozen chart or checked record can't be changed.</p><div class="cm-form"><label class="f">Title<input name="title" maxlength="${c.limits.title}" value="${esc(p.title)}"></label>
    <label class="f">Text<textarea class="big" name="body" maxlength="${c.limits.body}">${esc(p.body)}</textarea></label>${t.fields.map((f) => `<label class="f">${esc(f.label)}<textarea name="f_${esc(f.id)}" maxlength="${c.limits.field}">${esc(p.fields[f.id] ?? "")}</textarea></label>`).join("")}
    <div><div class="cm-help" style="margin-bottom:5px">Topics, up to ${c.limits.tags}</div>${tagPicker(c, p.tags)}</div><label class="cm-tick"><input type="checkbox" name="beginner"${p.beginner ? " checked" : ""}><span>Good for beginners</span></label></div>`, {
    wide: true, onOk: async (r) => {
      const f = readFields(r);
      done(await ctx.api.edit(p.id, { title: f.title.trim(), body: f.body.trim(), fields: Object.fromEntries(t.fields.map((x) => [x.id, f[`f_${x.id}`].trim()]).filter(([, v]) => v)), tags: pickedTags(r), beginner: f.beginner, ai: p.ai }));
    },
  });
}
export const tagPicker = (c, on = []) => `<div class="cm-types tags">${c.tags.map((t) => `<button type="button" data-t="${esc(t.id)}" aria-pressed="${on.includes(t.id)}" title="${esc(t.about)}" onclick="">${esc(t.name)}</button>`).join("").replaceAll(' onclick=""', "")}</div>`;
export const pickedTags = (r) => [...r.querySelectorAll(".tags [aria-pressed=true]")].map((b) => b.dataset.t);
// One listener for every topic picker, in dialogs and pages.
let tagsWired = false;
export function wireTags() {
  if (tagsWired) return; tagsWired = true;
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.(".cm-types.tags [data-t]"); if (!b) return;
    const on = b.getAttribute("aria-pressed") !== "true", max = +(b.closest(".tags").dataset.max ?? 5);
    if (on && b.closest(".tags").querySelectorAll("[aria-pressed=true]").length >= max) return;
    b.setAttribute("aria-pressed", String(on)); b.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export function updateDialog(ctx, p, done) {
  const c = ctx.store.catalog; let att = null;
  const d = openDialog("Add an update", `<p class="cm-help" style="margin-bottom:8px">The original stays exactly as it was. Your update appears below it with the time. Updates can't be edited afterwards, so others can trust them.</p><div class="cm-form"><label class="f">What kind of update?<select name="kind">${Object.entries(c.update_kinds).map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join("")}</select></label>
    <label class="f">What happened, and what do you think now?<textarea name="body" rows="5" maxlength="${c.limits.field}"></textarea></label><div class="ch-btns"><button type="button" class="jr-ibtn ch">Add the chart as it is now</button><span class="cm-help st" role="status"></span></div></div>`, {
    okLabel: "Publish update", onOk: async (r) => { const f = readFields(r); if (!f.body.trim()) throw new Error("Write what changed."); done(await ctx.api.followUp(p.id, { kind: f.kind, body: f.body.trim(), attachment: att })); },
  });
  d.root.querySelector(".ch").onclick = async (e) => { e.target.disabled = true; try { const a = await ctx.api.attach("chart", ctx.page.chart({})); att = a.id; d.root.querySelector(".st").textContent = `✓ ${a.data.symbol}, ${a.data.tf} added`; } catch (x) { e.target.disabled = false; d.root.querySelector(".st").textContent = x.message; } };
}
export function audienceDialog(ctx, p, done) {
  openDialog("Who can read this post?", `<div class="cm-pick" role="radiogroup" aria-label="Audience">${[["public", "Everybody on SOBA", ""], ["followers", "People who follow you", ""], ["private", "Only you", "It disappears for everybody else at once."]].map(([v, l, s]) => `<label><input type="radio" name="a" value="${v}"${p.audience === v ? " checked" : ""}><span>${l}${s ? `<small>${s}</small>` : ""}</span></label>`).join("")}</div>`, { onOk: async (r) => done(await ctx.api.audience(p.id, r.querySelector("[name=a]:checked").value)) });
}
export async function collectionDialog(ctx, p) {
  const cols = (await ctx.api.saved({})).collections;
  openDialog("Save to a collection", `<div class="cm-pick" role="radiogroup" aria-label="Collection"><label><input type="radio" name="c" value=""${p.collection ? "" : " checked"}><span>Saved, no collection</span></label>${cols.map((c) => `<label><input type="radio" name="c" value="${esc(c.id)}"${p.collection === c.id ? " checked" : ""}><span>${esc(c.name)}<small>${plural(c.posts, "post")}</small></span></label>`).join("")}</div><label class="f" style="margin-top:10px">Or a new collection<input name="n" maxlength="60" placeholder="For example: Risk management"></label><p class="cm-help">Only you can see your collections.</p>`, {
    onOk: async (r) => { const n = r.querySelector("[name=n]").value.trim(); const id = n ? (await ctx.api.addCollection(n)).id : r.querySelector("[name=c]:checked").value || null; await ctx.api.save(p.id, true, id); ctx.say("Saved."); },
  });
}

// ---- choosing what to share ---------------------------------------------------------------------------
const TITLES = { trade: "Share a simulated trade", strategy: "Share a strategy", performance: "Share practice results", challenge: "Share a challenge result", competition: "Share a competition result", achievement: "Share an achievement" };
const NONE = { trade: "You have no finished trades yet. Open positions and waiting orders can't be shared.", strategy: "You have no strategy in your playbook yet. Write one in the Trading Journal first.", performance: "You have no practice account yet.", challenge: "You have no finished challenge yet.", competition: "You have no final competition result yet.", achievement: "You haven't earned an Academy achievement yet." };

/** Pick a record, pick its parts, look at the result as others will see it. done(attachment). */
export async function recordDialog(ctx, kind, done, ref = null) {
  let s;
  try { s = await ctx.api.shareable(kind); } catch (x) { return ctx.say(x.message, "warn"); }
  if (ref && !s.items.some((i) => i.ref === ref)) s.items.unshift({ ref, label: "The record you opened", texts: kind === "trade" ? (await ctx.api.journalTexts(ref).catch(() => ({ items: [] }))).items.map((t) => t.id) : [] });
  if (!s.items.length) return void openDialog(TITLES[kind], `<p class="cm-help">${NONE[kind]}</p>`, { cancelLabel: "Close" });
  let pick = s.items.find((i) => i.ref === ref) ?? s.items[0];
  const sub = (i) => [i.outcome && String(i.outcome).replaceAll("_", " "), i.sim_t && fmtSimShort(i.sim_t)].filter(Boolean).join(", ");
  const parts = () => s.fields.filter((f) => !pick.parts || pick.parts.includes(f.id)).map((f) => [f.id, f.label, f.on]).concat((pick.texts ?? []).map((t) => [t, s.texts[t], false]));
  const d = openDialog(TITLES[kind], `<div class="cm-form"><div class="cm-pick items" role="radiogroup" aria-label="Which one">${s.items.map((i) => `<label><input type="radio" name="ref" value="${esc(i.ref)}"${i === pick ? " checked" : ""}><span>${esc(i.label)}${sub(i) ? `<small>${esc(sub(i))}</small>` : ""}</span></label>`).join("")}</div>
    ${s.fields.length ? '<div><div class="cm-help" style="margin-bottom:4px">Choose what others may see. Everything else stays private.</div><div class="cm-pick parts"></div></div>' : ""}
    ${kind === "strategy" ? '<label class="cm-tick"><input type="checkbox" name="copy"><span>Others may copy it to their playbook<small>Your name stays on every copy. Their changes don\'t touch yours.</small></span></label>' : ""}
    ${kind === "performance" ? '<label class="cm-tick"><input type="checkbox" name="all"><span>The whole history of the account, not only the current period</span></label>' : ""}
    <div class="ch-btns"><button type="button" class="jr-ibtn see">Preview as others see it</button></div><div class="pv"></div></div>`, {
    okLabel: "Add to the post", wide: true, onOk: async () => done(made ?? (await make())),
  });
  const r = d.root, $ = (q) => r.querySelector(q);
  let made = null;
  const body = () => ({ ref: pick.ref, fields: s.fields.length ? [...r.querySelectorAll(".parts input:checked")].map((x) => x.value) : [], ...(kind === "strategy" ? { allow_copy: $("[name=copy]").checked } : {}), ...(kind === "performance" ? { period: $("[name=all]").checked ? "all" : "current" } : {}) });
  const make = async () => (made = await ctx.api.attach(kind, body()));
  const drawParts = () => { const el = $(".parts"); if (el) el.innerHTML = parts().map(([id, l, on]) => `<label><input type="checkbox" value="${esc(id)}"${on ? " checked" : ""}><span>${esc(l)}</span></label>`).join(""); };
  drawParts();
  r.addEventListener("change", (e) => { if (e.target.name === "ref") { pick = s.items.find((i) => i.ref === e.target.value); drawParts(); } made = null; $(".pv").innerHTML = ""; });
  $(".see").onclick = async () => { try { await make(); $(".pv").innerHTML = attachmentHtml({ ...made, data: { ...made.data, chart: null } }) + (made.data.chart ? '<p class="cm-help" style="margin-top:6px">Together with the frozen chart of the trade.</p>' : ""); $(".pv").scrollIntoView({ block: "nearest" }); } catch (x) { $(".err").textContent = x.message; } };
}

/** The chart on screen: which drawings go with it, how far back, up to when, labels on candles. */
export function chartDialog(ctx, done) {
  const page = ctx.page; if (!page.ready()) return ctx.say("Open a chart first.", "warn");
  const now = page.now(), draws = page.drawings(), inds = page.indicatorNames();
  openDialog("Share the chart on screen", `<div class="cm-form"><p class="cm-help"><b>${esc(now.symbol)}, ${esc(now.tf)}</b>. SOBA saves the simulated candles as they are at this moment. Readers never see later prices on it, and nobody can change it afterwards.</p>
    <label class="f">Which part?<select name="part"><option value="view">What I see now</option><option value="last">The last 120 candles</option></select></label>
    ${inds.length ? `<label class="cm-tick"><input type="checkbox" name="ind" checked><span>Indicators<small>${esc(inds.join(", "))}</small></span></label>` : ""}
    ${draws.length ? `<div><div class="cm-help" style="margin-bottom:4px">Which drawings? Position sizes and account numbers are taken out.</div><div class="cm-pick">${draws.map((d) => `<label><input type="checkbox" name="d" value="${esc(d.id)}" checked><span>${esc(d.label)}</span></label>`).join("")}</div></div>` : '<p class="cm-help">There are no drawings on this chart. You can close this and draw first; your draft is kept.</p>'}
    <label class="f">Label on the last candle (optional)<input name="note" maxlength="140" placeholder="For example: third touch of the range"></label></div>`, {
    okLabel: "Freeze and add", onOk: async (r) => {
      const f = readFields(r), ids = [...r.querySelectorAll("[name=d]:checked")].map((x) => x.value);
      done(await ctx.api.attach("chart", page.chart({ part: f.part, indicators: f.ind !== false, drawings: ids, note: f.note?.trim() })));
    },
  });
}
export function imageDialog(ctx, done) {
  openDialog("Add a picture", `<div class="cm-form"><label class="f">Picture (PNG, JPEG, WebP or GIF, up to 6 MB)<input type="file" name="f" accept="image/png,image/jpeg,image/webp,image/gif"></label><label class="f">What does it show?<input name="alt" maxlength="300" placeholder="People who can't see it read this"></label><p class="cm-help">Hidden data such as the place and camera is removed. Please don't upload pictures with private details or other people's work.</p></div>`, {
    okLabel: "Upload", onOk: async (r) => {
      const file = r.querySelector("[name=f]").files[0], alt = r.querySelector("[name=alt]").value.trim();
      if (!file) throw new Error("Choose a picture."); if (!alt) throw new Error("Describe the picture in a few words.");
      const m = await ctx.api.upload(file); done(await ctx.api.attach("image", { ref: m.id, alt }));
    },
  });
}
export { options, richText };
