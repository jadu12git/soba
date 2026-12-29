// Coach Settings: how it answers, what it may look up, what it remembers, how long conversations
// stay, quiet reminders, and today's allowance. For administrators also the totals of the
// installation (never who asked what).

import { num } from "../format.js";
import { esc, duration, plural, usageText } from "./model.js";
import { CATEGORIES, toggleHtml } from "./dialogs.js";

const NOTES = [["session_reviews", "A finished session can be reviewed"], ["weekly_reviews", "Last week can be reviewed"], ["plan_reminders", "A plan is due for a look back"], ["learning_notes", "Your next Academy lesson"]];
const sel = (name, list, v) => `<select name="${name}">${list.map(([k, l]) => `<option value="${k}"${String(k) === String(v) ? " selected" : ""}>${l}</option>`).join("")}</select>`;

export function settingsPage({ ctx, main, reload }) {
  const { api, session, say } = ctx;
  return async (_arg, live) => {
    const [o, mem] = await Promise.all([session.refresh(), api.memory()]);
    const admin = o.admin ? await api.adminUsage(30) : null;
    if (!live()) return;
    const p = o.prefs, u = o.usage;
    main.innerHTML = `<h2>Coach Settings</h2><p class="sav jr-muted" role="status"></p>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Answers</h3><div class="co-form"><label>Explanations for${sel("depth", [["beginner", "Beginners"], ["intermediate", "Intermediate"], ["advanced", "Advanced"]], p.depth)}</label><label>The coach should${sel("style", [["explain", "explain directly"], ["socratic", "ask me questions first"]], p.style)}</label><label>Read answers aloud (screen reader)${sel("announce", [["sentences", "sentence by sentence"], ["end", "when complete"]], p.announce)}</label></div>
          ${toggleHtml("suggestions", p.suggestions, "Show suggested questions")}${toggleHtml("larger_text", p.larger_text, "Larger text in conversations")}</div>
        <div class="jr-card"><h3>Today's allowance</h3><p>${esc(usageText(u))}.</p><div class="co-meter" role="img" aria-label="${u.left_pct}% left" style="margin:8px 0"><i style="width:${u.left_pct}%"></i></div><p class="co-hint">${plural(u.answers, "answer")} today. It starts again at midnight UTC. Checklists, calculators, reviews and plans don't use it.</p>
          <p style="margin-top:8px">${o.available ? `Answers are written by ${esc(o.provider)}.` : esc(o.reason)}</p><p class="co-hint">${esc(o.assistance.title)}. ${esc(o.assistance.text)}</p></div>
        <div class="jr-card"><h3>Quiet reminders</h3><p class="co-hint">Shown only inside the coach. Nothing pops up and nothing is sent.</p>${NOTES.map(([k, l]) => toggleHtml(k, p[k], l)).join("")}</div>
      </div>
      <div class="jr-card"><h3>What the coach may look up by itself</h3><p class="co-hint">With everything off it still sees what you attach to a question. Running ranked events limit it further, whatever you choose here.</p><div class="cons">${o.scopes.map((s) => toggleHtml(s.id, o.consents[s.id], s.title, s.about)).join("")}</div></div>
      <div class="jr-card"><h3>What the coach remembers</h3>${toggleHtml("memory_on", p.memory_on, "Use coaching memory", "Off: nothing is used and nothing new is proposed. The list stays until you delete it.")}
        ${mem.memories.length ? `<ul class="co-list">${mem.memories.map((m) => `<li><span class="o" style="cursor:default;white-space:normal">${esc(m.content)}<br><span class="co-hint">${esc(m.category_title)}, ${m.source === "coach" ? (m.basis === "records" ? "from your records, you agreed" : "from something you said, you agreed") : "written by you"}${m.archived ? ", not used" : ""}</span></span><button type="button" class="m" data-ed="${esc(m.id)}">Change</button><button type="button" class="m" data-ar="${esc(m.id)}">${m.archived ? "Use again" : "Don't use"}</button><button type="button" class="m" data-rm="${esc(m.id)}" aria-label="Delete: ${esc(m.content)}">Delete</button></li>`).join("")}</ul>` : '<p class="jr-muted">Nothing.</p>'}
        <div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn addm">Add something</button>${mem.memories.length ? '<button type="button" class="jr-ibtn clr">Delete everything it remembers</button>' : ""}</div></div>
      <div class="jr-card"><h3>Conversations</h3><div class="co-form"><label>Keep them${sel("retention_days", [[0, "until I delete them"], [30, "30 days after the last message"], [90, "90 days after the last message"], [365, "a year after the last message"]], p.retention_days)}</label></div><p class="co-hint" style="margin-top:6px">Saved answers go with their conversation. What the AI provider keeps, and for how long, is set by its own terms.</p><div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-ibtn wipe">Delete all conversations</button><button type="button" class="jr-ibtn intro">Change what I told the coach about me</button><button type="button" class="jr-ibtn share">What is shared, and with whom</button></div></div>
      ${admin ? adminHtml(admin) : ""}`;
    const $ = (q) => main.querySelector(q), saved = (t = "Saved.") => { $(".sav").textContent = t; };
    const act = async (fn, again = false) => { try { await fn(); if (again) reload(); else saved(); } catch (e) { say(e.message, "warn"); reload(); } };
    for (const k of ["depth", "style", "announce", "retention_days"]) $(`[name=${k}]`).onchange = (e) => act(() => ctx.setPrefs({ [k]: k === "retention_days" ? +e.target.value : e.target.value }));
    for (const k of ["suggestions", "larger_text", "memory_on", ...NOTES.map(([x]) => x)]) $(`[name=${k}]`).onchange = (e) => act(() => ctx.setPrefs({ [k]: e.target.checked }));
    main.querySelectorAll(".cons input").forEach((x) => (x.onchange = () => act(() => ctx.setConsents({ [x.name]: x.checked }))));
    const of = (id) => mem.memories.find((m) => m.id === id), on = (a, fn) => main.querySelectorAll(`[data-${a}]`).forEach((b) => (b.onclick = () => fn(b.dataset[a])));
    on("ed", (id) => ctx.memoryDialog(of(id), async (c) => { await api.editMemory(id, c); reload(); }));
    on("ar", (id) => act(() => api.editMemory(id, { archived: !of(id).archived }), true));
    on("rm", (id) => act(() => api.deleteMemory(id), true));
    $(".addm").onclick = () => ctx.memoryDialog({ category: CATEGORIES[0][0], content: "" }, async (c) => { await api.addMemory(c.category, c.content); reload(); }, { title: "Something the coach should remember" });
    const sure = (b, text, fn) => { if (b) b.onclick = () => { if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = text; return; } act(fn, true); }; };
    sure($(".clr"), "Press again to delete everything", () => api.clearMemory());
    sure($(".wipe"), "Press again to delete all conversations", async () => { await api.removeAll(); session.start(); });
    $(".intro").onclick = () => ctx.onboarding(reload);
    $(".share").onclick = () => ctx.showNotice();
  };
}

function adminHtml(a) {
  const n = (x) => num(Number(x ?? 0));
  return `<div class="jr-card"><h3>This installation, last ${a.days} days (administrators only)</h3><p class="co-hint">Totals. No names, no questions and no answers.</p>
    ${a.rows.length ? `<div class="ch-scroll" tabindex="0" role="region" aria-label="Usage table"><table class="jr-table"><thead><tr>${["Model", "Mode", "Answers", "Failed", "Tokens in", "Tokens out", "First words", "Complete", "Cost"].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${a.rows.map((r) => `<tr style="cursor:default"><td>${esc(r.model)}</td><td>${esc(r.mode)}</td><td>${n(r.answers)}</td><td>${n(r.failed)}</td><td>${n(r.input_tokens)}</td><td>${n(r.output_tokens)}</td><td>${duration(r.first_text_ms)}</td><td>${duration(r.total_ms)}</td><td>${r.cost === null ? "no price set" : `$${esc(r.cost)}`}</td></tr>`).join("")}</tbody></table></div>` : "<p>No answers yet.</p>"}
    ${a.errors.length ? `<p>Failures: ${a.errors.map((e) => `${esc(e.error)} (${e.count})`).join(", ")}.</p>` : ""}${a.feedback.length ? `<p>Feedback: ${a.feedback.map((e) => `${esc(e.kind)} (${e.count})`).join(", ")}.</p>` : ""}</div>`;
}
