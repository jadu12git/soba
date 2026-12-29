// The lesson player: one section at a time (Introduction ... Summary), with a step bar, saved
// position, the interactive items, notes and a bookmark. It renders the server's typed content
// blocks; there is no lesson-specific code, so new lessons are content only.

import { realTime } from "../format.js";
import { askButton } from "../coach/ask.js";
import { shareButton } from "../community/share.js";
import { createEduChart } from "./chart.js";
import { diagram } from "./diagrams.js";
import { renderQuestion, renderExercise, renderReflection, renderCalculator, toastEvents, wireGlossary } from "./items.js";
import { esc, md, STAGE_LABEL, statusHtml } from "./model.js";

const TONE = { info: ["ℹ", "Note"], caution: ["⚠", "Caution"], key: ["★", "Key idea"], simulated: ["◆", "Simulated market"] };

/** ctx: { api, LC, openGlossary(id), openLesson(id), openLab(id), back(), onProgress() } */
export async function openLesson(el, lessonId, ctx) {
  el.innerHTML = '<p class="jr-muted">Loading lesson…</p>';
  let les;
  try { les = await ctx.api.lesson(lessonId); }
  catch (e) { el.innerHTML = `<p role="alert">${esc(e.message)}</p><button type="button" class="jr-ibtn back">Back</button>`; el.querySelector(".back").onclick = ctx.back; return; }
  let idx = Math.min(les.progress.position ?? 0, les.sections.length - 1);
  const charts = [];
  const itx = { ...ctx, toast: (ev) => { toastEvents(ev); }, onResult: () => {} };

  function shell() {
    el.innerHTML = `<article class="ac-lesson" aria-labelledby="ac-lt">
      <div class="ac-lesson-top">
        <button type="button" class="jr-ibtn back">← Back</button>
        <span class="ac-pill">${esc(les.module)}</span><span class="ac-pill">${esc(les.difficulty)}</span><span class="ac-pill">≈ ${les.minutes} min</span>
        <span class="ac-pill sim">simulated markets</span>
        <span class="grow" style="flex:1"></span>
        <span class="st">${statusHtml(les.progress.status)}</span>
        <button type="button" class="jr-ibtn bm" aria-pressed="${les.bookmarked}">${les.bookmarked ? "★ Saved" : "☆ Save"}</button>
        ${askButton("lesson", les.id)}${shareButton("lesson", les.id)}<button type="button" class="jr-ibtn nt">Notes (${les.notes.length})</button>
      </div>
      <h1 id="ac-lt" style="margin:4px 0 2px;font-size:calc(22px*var(--fs,1))">${esc(les.title)}</h1>
      <p class="jr-muted" style="margin:0">${esc(les.description)}</p>
      <nav class="ac-steps" aria-label="Lesson sections">${les.sections.map((s, i) => `<button type="button" data-i="${i}" aria-label="${i + 1}. ${esc(STAGE_LABEL[s.stage] ?? s.stage)}: ${esc(s.title)}"></button>`).join("")}</nav>
      <div class="sec"></div>
      <div class="ac-nav-foot"><button type="button" class="jr-ibtn prev">← Previous</button><span class="grow jr-small jr-muted pos" aria-live="polite"></span><button type="button" class="jr-btn next">Next →</button></div>
      <div class="notes" hidden></div>
    </article>`;
    el.querySelector(".back").onclick = ctx.back;
    el.querySelectorAll(".ac-steps button").forEach((b) => (b.onclick = () => go(+b.dataset.i)));
    el.querySelector(".prev").onclick = () => go(idx - 1);
    el.querySelector(".next").onclick = () => (idx < les.sections.length - 1 ? go(idx + 1) : finish());
    el.querySelector(".bm").onclick = toggleBookmark;
    el.querySelector(".nt").onclick = toggleNotes;
  }

  async function toggleBookmark() {
    const b = el.querySelector(".bm");
    try {
      await ctx.api.bookmark("lesson", les.id, !les.bookmarked);
      les.bookmarked = !les.bookmarked;
      b.textContent = les.bookmarked ? "★ Saved" : "☆ Save";
      b.setAttribute("aria-pressed", String(les.bookmarked));
    } catch (e) { toastEvents([]); b.title = e.message; }
  }

  function toggleNotes() {
    const box = el.querySelector(".notes");
    box.hidden = !box.hidden;
    if (box.hidden) return;
    const draw = () => {
      box.innerHTML = `<div class="jr-card" style="margin-top:14px"><h3>Your notes on this lesson</h3>
        ${les.notes.map((n) => `<div class="jr-note" data-id="${esc(n.id)}"><div>${md(n.body)}</div><div class="when">${realTime(n.updated_at)} · <button type="button" class="ac-link del">Delete</button></div></div>`).join("") || '<p class="jr-muted jr-small">No notes yet.</p>'}
        <textarea class="nb" aria-label="New note" placeholder="Write a note (only you can see it)" style="width:100%;min-height:60px;margin-top:8px"></textarea>
        <div class="ac-actions"><button type="button" class="jr-btn add">Add note</button><span class="err jr-small" role="alert"></span></div></div>`;
      box.querySelector(".add").onclick = async () => {
        const v = box.querySelector(".nb").value.trim();
        if (!v) return;
        try { les.notes.unshift(await ctx.api.addNote(v, les.id)); draw(); el.querySelector(".nt").textContent = `Notes (${les.notes.length})`; }
        catch (e) { box.querySelector(".err").textContent = e.message; }
      };
      box.querySelectorAll(".del").forEach((b) => (b.onclick = async () => {
        const id = b.closest("[data-id]").dataset.id;
        try { await ctx.api.deleteNote(id); les.notes = les.notes.filter((n) => n.id !== id); draw(); el.querySelector(".nt").textContent = `Notes (${les.notes.length})`; }
        catch (e) { box.querySelector(".err").textContent = e.message; }
      }));
    };
    draw();
    box.querySelector(".nb").focus();
  }

  function blockHtml(b, i) {
    const k = `b${i}`;
    switch (b.type) {
      case "heading": return `<h3 class="ac-block">${esc(b.text)}</h3>`;
      case "text": return `<div class="ac-block">${md(b.md)}</div>`;
      case "definition": return `<dl class="ac-block ac-def"><dt>${esc(b.term)}</dt><dd>${md(b.md)}${b.glossary ? `<button type="button" class="ac-link gl" data-g="${esc(b.glossary)}">Glossary</button>` : ""}</dd></dl>`;
      case "formula": return `<div class="ac-block ac-formula"><b>${esc(b.title)}</b><div class="expr">${esc(b.expr)}</div>${(b.where ?? []).length ? `<table><tbody>${b.where.map((w) => `<tr><td><code>${esc(w.symbol)}</code></td><td>${esc(w.meaning)}</td></tr>`).join("")}</tbody></table>` : ""}${b.example ? `<div class="jr-small" style="margin-top:6px"><b>Example:</b> ${md(b.example).replace(/^<p>|<\/p>$/g, "")}</div>` : ""}</div>`;
      case "callout": { const [ic, label] = TONE[b.tone] ?? TONE.info; return `<div class="ac-block ac-callout ${esc(b.tone)}" role="note"><span class="ic" aria-hidden="true">${ic}</span><div><span class="sr">${label}: </span>${md(b.md)}</div></div>`; }
      case "misconception": return `<div class="ac-block ac-mis"><div class="wrong"><span aria-hidden="true">✗</span> <b>Misconception:</b> ${esc(b.myth)}</div><div class="right" style="margin-top:4px"><span aria-hidden="true">✓</span> <b>Better:</b> ${md(b.reality).replace(/^<p>|<\/p>$/g, "")}</div></div>`;
      case "diagram": return `<figure class="ac-block ac-diagram" role="group" aria-label="${esc(b.describe)}">${diagram(b.name)}<figcaption>${esc(b.caption)}<span class="sr"> ${esc(b.describe)}</span></figcaption></figure>`;
      case "chart": return `<figure class="ac-block ac-chartbox" aria-label="${esc(b.describe)}"><div class="cx" data-k="${k}"></div><figcaption>${esc(b.caption)}</figcaption></figure>`;
      case "calculator": return `<div class="ac-block calc" data-k="${k}"></div>`;
      case "reflection": return `<div class="ac-block refl" data-k="${k}"></div>`;
      case "summary": return `<div class="ac-block ac-summary"><b>Summary</b><ul>${b.points.map((p) => `<li>${md(p).replace(/^<p>|<\/p>$/g, "")}</li>`).join("")}</ul></div>`;
      case "exercise": return `<div class="ac-block ex" data-k="${k}"></div>`;
      default: return b.ref ? `<div class="ac-block qq" data-k="${k}"></div>` : "";
    }
  }

  function render() {
    for (const c of charts.splice(0)) c.destroy();
    const s = les.sections[idx];
    const sec = el.querySelector(".sec");
    sec.innerHTML = `<section class="ac-section" aria-labelledby="ac-st"><div class="ac-stage">${esc(STAGE_LABEL[s.stage] ?? s.stage)} · ${idx + 1} of ${les.sections.length}</div><h2 id="ac-st" tabindex="-1">${esc(s.title)}</h2>${s.blocks.map(blockHtml).join("")}${idx === les.sections.length - 1 ? endHtml() : ""}</section>`;
    s.blocks.forEach((b, i) => {
      const host = sec.querySelector(`[data-k="b${i}"]`);
      if (!host) return;
      if (b.type === "chart") charts.push(createEduChart(host, ctx.LC, b.data, { allowTypes: b.allow_types ? null : ["candles"], timeframes: b.allow_timeframes ? [b.data.timeframe, "15m", "1h"].filter((f, i, a) => a.indexOf(f) === i) : null, annotations: b.data.annotations, highlight: b.data.info?.highlight, label: b.describe }));
      else if (b.type === "calculator") renderCalculator(host, b.calc, b.preset, itx, b.note);
      else if (b.type === "reflection") renderReflection(host, { ...b, ref: `${les.id}/${b.id}` }, les.reflections[`${les.id}/${b.id}`], itx);
      else if (b.type === "exercise") renderExercise(host, b, les.items[b.ref], itx);
      else if (b.ref) renderQuestion(host, b, les.items[b.ref], itx);
    });
    wireGlossary(sec, ctx);
    sec.querySelectorAll(".lnk").forEach((x) => (x.onclick = () => (x.dataset.lab ? ctx.openLab(x.dataset.lab) : ctx.openLesson(x.dataset.l))));
    el.querySelectorAll(".ac-steps button").forEach((b, i) => {
      b.classList.toggle("done", i < Math.max(idx, les.progress.section ?? 0));
      if (i === idx) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    });
    el.querySelector(".prev").disabled = idx === 0;
    el.querySelector(".next").textContent = idx === les.sections.length - 1 ? "Finish lesson" : "Next →";
    el.querySelector(".pos").textContent = `Section ${idx + 1} of ${les.sections.length}`;
  }

  function endHtml() {
    const p = les.progress;
    return `<div class="jr-card endbox" style="margin-top:12px"><h3>Lesson completion</h3><p class="jr-small">${esc(p.requirements)}</p>
      <p>Your score on the “Your turn” items: <b>${p.score == null ? "—" : `${p.score}%`}</b> (needed ${p.pass_pct}%).</p>
      ${les.reviewed ? `<p class="jr-small jr-muted">Content status: ${esc(les.reviewed)}</p>` : ""}
      ${(les.sources ?? []).length ? `<p class="jr-small jr-muted">Sources: ${les.sources.map(esc).join("; ")}</p>` : ""}
      <div class="ac-btns">${les.next ? `<button type="button" class="jr-ibtn lnk" data-l="${esc(les.next.id)}">Next lesson: ${esc(les.next.title)} →</button>` : ""}
      ${(les.labs ?? []).map((l) => `<button type="button" class="jr-ibtn lnk" data-lab="${esc(l)}">Practise in the lab</button>`).join("")}</div></div>`;
  }

  async function save() {
    try {
      const r = await ctx.api.position(les.id, idx);
      les.progress = r.progress;
      el.querySelector(".st").innerHTML = statusHtml(r.progress.status);
      toastEvents(r.events);
      ctx.onProgress?.();
      return r;
    } catch { return null; }
  }

  async function go(i) {
    if (i < 0 || i >= les.sections.length) return;
    idx = i;
    render();
    el.querySelector("#ac-st")?.focus({ preventScroll: true });
    el.closest(".ac-page")?.scrollTo({ top: 0 });
    await save();
  }

  async function finish() {
    // Refresh the score (items answered on this page) and try to complete.
    try { les = { ...les, ...(await ctx.api.lesson(les.id)) }; } catch { /* keep */ }
    const r = await save();
    render();
    const box = el.querySelector(".endbox");
    if (box && r) box.insertAdjacentHTML("afterbegin", r.progress.status === "completed"
      ? '<div class="ac-fb ok" role="status"><div class="v">✓ Lesson completed</div></div>'
      : '<div class="ac-fb no" role="status"><div class="v">Not completed yet</div>Score at least the pass mark on the “Your turn” items, then press Finish again. Nothing is locked: you can move on and come back.</div>');
  }

  shell();
  render();
  if ((les.progress.status ?? "not_started") === "not_started") save();
  return { destroy() { for (const c of charts.splice(0)) c.destroy(); } };
}
