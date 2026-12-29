// The coach's dialogs: what is shared and with whom (asked once, before the first question), the
// optional introduction, attaching context, looking inside an attachment, plans, memories, and the
// checklists that work without AI.

import { openDialog, options } from "../journal/ui.js";
import { renderCalculator } from "../academy/items.js";
import { CALCULATORS } from "../academy/model.js";
import { esc, plural } from "./model.js";

export const toggleHtml = (name, on, title, about, attr = "") =>
  `<label class="co-tog"><input type="checkbox" name="${esc(name)}"${on ? " checked" : ""}${attr}><span>${esc(title)}${about ? `<small>${esc(about)}</small>` : ""}</span></label>`;
const lines = (t) => t.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

export function noticeHtml(o) {
  return `<div class="co-p"><p>Your question, the context you attach and the last messages of this conversation go to <b>${esc(o.provider ?? "the AI provider that this SOBA installation uses")}</b>, which writes the answer. The key stays on SOBA's server.</p>
    <ul><li>The coach reads only what you attach or allow below, and only your own records.</li><li>It can't place, change or close orders, and it gives no buy or sell signals.</li><li>Figures come from SOBA's own calculations. The words come from a language model and can be wrong.</li><li>All money and markets here are simulated. Please don't write real financial or other sensitive details.</li></ul></div>`;
}

/** Resolves true once accepted, false when closed. */
export function askNotice(ctx, o) {
  return new Promise((resolve) => {
    let ok = false;
    openDialog("Before you ask the coach", `${noticeHtml(o)}
      <h3 style="margin:12px 0 2px;font-size:calc(13.5px*var(--fs,1))">What may the coach look up by itself?</h3><p class="jr-small jr-muted" style="margin:0">All off is fine: then it sees only what you attach. Change it any time in Coach Settings.</p>
      ${o.scopes.map((s) => toggleHtml(s.id, o.consents[s.id], s.title, s.about)).join("")}`, {
      okLabel: "I understand, continue", cancelLabel: "Not now", wide: true, onClose: () => resolve(ok),
      onOk: async (r) => {
        const changes = Object.fromEntries(o.scopes.map((s) => [s.id, r.querySelector(`[name="${s.id}"]`).checked]).filter(([k, v]) => v !== o.consents[k]));
        await ctx.acceptNotice(changes);
        ok = true;
      },
    });
  });
}
export function showNotice(ctx, o) {
  const on = o.scopes.filter((s) => o.consents[s.id]);
  const d = openDialog("What is shared", `${noticeHtml(o)}<p class="co-p" style="margin-top:10px"><b>Allowed now:</b> ${on.length ? esc(on.map((s) => s.title).join(", ")) : "nothing, only what you attach"}.</p>`, { cancelLabel: "Close", extra: '<button type="button" class="jr-ibtn set">Change permissions</button>' });
  d.root.querySelector(".set").onclick = () => { d.close(); ctx.openWorkspace("settings"); };
}

/** The optional introduction. Everything can be left empty; nothing asks about real money. */
export function askOnboarding(ctx, o) {
  const p = o.prefs.onboarding ?? {}, join = (v) => esc((v ?? []).join(", "));
  const pick = (name, list, sel) => `<select name="${name}">${options(list.map((x) => x[0]), sel ?? "", { blank: "Rather not say", label: (v) => list.find((x) => x[0] === v)[1] })}</select>`;
  let answered = false;
  openDialog("Help the coach fit you (optional)", `<p class="co-p">A few answers make explanations fit better. Skip it if you like: the coach works the same. Don't enter real financial details.</p>
    <div class="co-form" style="margin-top:10px">
      <label>Your trading experience${pick("experience", [["new", "New to trading"], ["some", "Some practice"], ["regular", "I trade or practise regularly"]], p.experience)}</label>
      <label>Risk management${pick("familiarity", [["none", "New to me"], ["basics", "I know the basics"], ["comfortable", "I am comfortable with it"]], p.familiarity)}</label>
      <label>Answers should be<select name="depth">${options(["beginner", "intermediate", "advanced"], o.prefs.depth, { blank: null })}</select></label>
      <label>The coach should<select name="style"><option value="explain">explain directly</option><option value="socratic"${o.prefs.style === "socratic" ? " selected" : ""}>ask me questions first</option></select></label>
      <label>Instruments you like<input name="instruments" maxlength="200" value="${join(p.instruments)}" placeholder="SBX, EURUSD"></label>
      <label>Trading styles you want to learn<input name="styles" maxlength="200" value="${join(p.styles)}" placeholder="day trading"></label>
      <label>What you want to achieve here<input name="objectives" maxlength="400" value="${join(p.objectives)}"></label>
      <label>Ideas you find difficult<input name="difficult" maxlength="400" value="${join(p.difficult)}" placeholder="position size, drawdown"></label>
      <label>Minutes you want to practise per week<input name="practice_minutes" type="number" min="5" max="600" value="${esc(p.practice_minutes ?? "")}"></label></div>`, {
    okLabel: "Save", cancelLabel: "Skip", wide: true,
    onClose: () => { if (!answered && o.prefs.onboarding === null) ctx.onboard({}, {}).catch(() => {}); },
    onOk: async (r) => {
      const v = (n) => r.querySelector(`[name=${n}]`).value.trim(), out = {};
      for (const k of ["experience", "familiarity"]) if (v(k)) out[k] = v(k);
      for (const k of ["instruments", "styles", "objectives", "difficult"]) if (lines(v(k)).length) out[k] = lines(v(k));
      if (v("practice_minutes")) out.practice_minutes = +v("practice_minutes");
      await ctx.onboard(out, { depth: v("depth"), style: v("style") });
      answered = true;
    },
  });
}

const GROUPS = [["trades", "trade", "Finished trades"], ["sessions", "session", "Sessions"], ["strategies", "strategy", "Your playbook"], ["challenges", "challenge", "Challenge attempts"], ["competitions", "competition", "Competition results"], ["lessons", "lesson", "Academy lessons"]];

export async function attachDialog(ctx) {
  let r;
  try { r = await ctx.api.attachable(); } catch (e) { return ctx.say(e.message, "warn"); }
  const now = ctx.page.ready() ? ctx.page.now() : null, sel = ctx.selectedDrawing();
  const perf = [["last:20", "Last 20 trades"], ["last:50", "Last 50 trades"], ["all", "All trades"]];
  const d = openDialog("Add context", `<p class="co-p jr-muted">Nothing is sent now. It is added to your question, where you can look at it and remove it before you press Send.</p>
    <div class="ch-btns" style="margin:10px 0">${now ? `<button type="button" class="jr-ibtn" data-k="chart">Chart on screen: ${esc(now.symbol)} ${esc(now.tf)}</button>` : ""}${sel ? '<button type="button" class="jr-ibtn" data-k="drawing">The selected drawing</button>' : ""}</div>
    <div class="co-form">${GROUPS.map(([key, kind, title]) => { const l = r[key] ?? []; return `<label>${title}<select data-kind="${kind}"${l.length ? "" : " disabled"}><option value="">${l.length ? `Choose from ${l.length}` : "None yet"}</option>${l.map((x) => `<option value="${esc(x.ref)}">${esc(x.label)}</option>`).join("")}</select></label>`; }).join("")}
      <label>Performance figures<select data-kind="performance"${r.trade_count ? "" : " disabled"}><option value="">${r.trade_count ? "Choose a period" : "No trades yet"}</option>${perf.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label></div>`, { cancelLabel: "Close", wide: true });
  const add = async (fn) => { try { await fn(); d.close(); } catch (e) { d.root.querySelector(".err").textContent = e.message; } };
  d.root.querySelector('[data-k="chart"]')?.addEventListener("click", () => add(() => ctx.session.attach("chart", "", ctx.page.chart())));
  d.root.querySelector('[data-k="drawing"]')?.addEventListener("click", () => add(() => ctx.session.attach("drawing", "", ctx.page.drawing(sel.id))));
  d.root.querySelectorAll("select[data-kind]").forEach((x) => (x.onchange = () => { if (x.value) add(() => ctx.session.attach(x.dataset.kind, x.value)); }));
}

/** Exactly what an attachment shares. */
export function inspect(ctx, a, { sent = false } = {}) {
  const chart = a.data && Object.keys(a.data).length;
  const d = openDialog(a.label, `${a.shares ? `<p class="co-p">${sent ? "Shared:" : "Would be shared when you press Send:"}</p><ul>${a.shares.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : `<p class="co-p">${sent ? "Shared with this question." : ""}</p>`}
    ${chart ? `<details><summary>Exactly what your browser sends</summary><pre class="co-pre" tabindex="0">${esc(JSON.stringify(a.data, null, 1))}</pre></details>` : `<p class="jr-small jr-muted">Your browser sends only which record you mean. SOBA's server reads it from your own records.</p>`}`,
  { cancelLabel: "Close", wide: true, extra: sent ? "" : '<button type="button" class="jr-ibtn rm">Remove from my question</button>' });
  const rm = d.root.querySelector(".rm");
  if (rm) rm.onclick = () => { ctx.session.detach(a); d.close(); };
}

/** Change a proposed plan, or write one yourself. */
export async function planDialog(ctx, plan, onSave, { title = "Change the plan", okLabel = "Accept the plan" } = {}) {
  let ms = [];
  try { ms = (await ctx.api.plans()).measures; } catch (e) { return ctx.say(e.message, "warn"); }
  const p = plan ?? { objective: "", measure: ms[0].id, target_pct: 80, trades: 10, review_days: 14, practice: "" };
  openDialog(title, `<label class="f">Your goal, in your own words<input name="objective" maxlength="200" value="${esc(p.objective)}" placeholder="Keep every loss within my limit"></label>
    <label class="f">How SOBA measures it<select name="measure">${ms.map((m) => `<option value="${esc(m.id)}"${m.id === p.measure ? " selected" : ""}>${esc(m.title)}</option>`).join("")}</select></label>
    <div class="co-form"><label>Target, in % of trades<input name="target_pct" type="number" min="50" max="100" value="${esc(p.target_pct)}"></label><label>Over how many trades<input name="trades" type="number" min="5" max="50" value="${esc(p.trades)}"></label><label>Look back after (days)<input name="review_days" type="number" min="3" max="60" value="${esc(p.review_days)}"></label></div>
    <label class="f" style="margin-top:8px">What you will practise (optional)<textarea name="practice" rows="2" maxlength="400">${esc(p.practice ?? "")}</textarea></label><p class="jr-small jr-muted">Goals are about how you trade, never about profit.</p>`, {
    okLabel, wide: true,
    onOk: async (r) => {
      const v = (n) => r.querySelector(`[name=${n}]`).value.trim();
      const out = { objective: v("objective"), measure: v("measure"), target_pct: +v("target_pct"), trades: +v("trades"), review_days: +v("review_days") };
      if (v("practice")) out.practice = v("practice");
      await onSave(out);
    },
  });
}

export const CATEGORIES = [["goal", "Learning goal"], ["preference", "How you like to learn"], ["difficulty", "Something you find difficult"], ["strategy", "How you trade"], ["progress", "Progress you made"]];
export function memoryDialog(ctx, m, onSave, { title = "Change what the coach remembers" } = {}) {
  openDialog(title, `<label class="f">Kind<select name="category">${CATEGORIES.map(([k, l]) => `<option value="${k}"${k === m?.category ? " selected" : ""}>${l}</option>`).join("")}</select></label>
    <label class="f">What to remember<textarea name="content" rows="3" maxlength="300">${esc(m?.content ?? "")}</textarea></label>`, {
    okLabel: "Remember this",
    onOk: (r) => onSave({ category: r.querySelector("[name=category]").value, content: r.querySelector("[name=content]").value.trim() }),
  });
}

export async function utilitiesDialog(ctx) {
  let u;
  try { u = await ctx.api.utilities(); } catch (e) { return ctx.say(e.message, "warn"); }
  const d = openDialog("Checklists and explanations", `<p class="co-p jr-muted">${esc(u.note)}</p>
    ${u.checklists.map((c) => `<details style="margin-top:8px"><summary>${esc(c.title)} (${plural(c.items.length, "point")})</summary>${c.items.map((t) => `<label class="ch-check" style="margin:5px 0"><input type="checkbox"> <span>${esc(t)}</span></label>`).join("")}</details>`).join("")}
    ${u.explanations.map((x) => `<details style="margin-top:8px"><summary>${esc(x.title)}</summary><p class="co-p" style="margin:5px 0">${esc(x.text)}</p>${x.lesson ? `<button type="button" class="ch-link" data-lesson="${esc(x.lesson)}">Lesson: ${esc(x.lesson_title)}</button>` : ""}</details>`).join("")}
    <div class="ch-btns" style="margin-top:12px"><button type="button" class="jr-ibtn" data-calc="1">Risk calculators</button><button type="button" class="jr-ibtn" data-gloss="1">Glossary</button></div>`, { cancelLabel: "Close", wide: true });
  d.root.querySelectorAll("[data-lesson]").forEach((b) => (b.onclick = () => { d.close(); ctx.openRef({ kind: "lesson", id: b.dataset.lesson }); }));
  d.root.querySelector("[data-calc]").onclick = () => { d.close(); calculatorDialog(ctx); };
  d.root.querySelector("[data-gloss]").onclick = () => { d.close(); ctx.openAcademy("glossary"); };
}

/** SOBA's own calculators (the Academy's), one at a time. */
export function calculatorDialog(ctx, name = "position_size") {
  const d = openDialog("Calculators", `<label class="f">What do you want to work out?<select name="c">${Object.entries(CALCULATORS).map(([k, c]) => `<option value="${k}"${k === name ? " selected" : ""}>${esc(c.title)}</option>`).join("")}</select></label><div class="calc"></div>`, { cancelLabel: "Close", wide: true });
  const sel = d.root.querySelector("[name=c]"), draw = () => renderCalculator(d.root.querySelector(".calc"), sel.value, null, { api: ctx.academyApi });
  sel.onchange = draw; draw();
}
