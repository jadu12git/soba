// The compact Academy panel in the right sidebar: level and XP, the lesson to continue, the next
// recommended step, skill progress, daily practice, saved items and a button for the full Academy.
// Everything comes from one request (/v1/academy/home). No pop-ups; the market keeps running.

import { esc, levelProgress, bandHtml, pct, plural } from "./model.js";

export const CAP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/><path d="M22 9v6"/></svg>';

/** opts: { api, openWorkspace(section, arg) } */
export function createAcademyPanel(el, opts) {
  el.innerHTML = '<div class="ac"><div class="jr-head"><h2>Academy</h2><button type="button" class="jr-ibtn full">Open full Academy</button></div><div class="ac-body" aria-live="polite"><p class="jr-muted">Loading…</p></div></div>';
  const body = el.querySelector(".ac-body");
  el.querySelector(".full").onclick = () => opts.openWorkspace("overview");
  let visible = false, data = null;

  function lessonBtn(l, label) {
    return `<button type="button" class="ac-item" data-l="${esc(l.id)}"><span class="grow"><span class="t">${esc(l.title)}</span><br><span class="m">${esc(label)} · ≈ ${l.minutes} min</span></span><span aria-hidden="true">→</span></button>`;
  }

  function draw() {
    const h = data;
    const lp = levelProgress(h.level, h.xp);
    const skills = (h.skills ?? []).filter((s) => s.estimate != null).slice(0, 4);
    const rec = (h.recommendations ?? [])[0];
    body.innerHTML = `
      ${!h.profile.onboarded ? `<div class="jr-card"><h3>Welcome to the Academy</h3><p class="jr-small" style="margin:0 0 8px">Short lessons, practice on simulated charts, and labs with a separate practice account. Choose a starting point, or just start.</p><div class="ac-btns"><button type="button" class="jr-btn onb">Choose my path</button><button type="button" class="jr-ibtn skip">Skip</button></div></div>` : ""}
      <div class="jr-card"><div class="ac-level"><span class="badge">${"<svg viewBox='0 0 24 24'><path d='M2 9l10-5 10 5-10 5z'/><path d='M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5'/></svg>"}</span>
        <div class="grow" style="flex:1"><b>${esc(h.level.current.title)}</b><span class="jr-small jr-muted">${h.xp} XP · ${esc(lp.text)}</span>
        <div class="ac-bar" role="progressbar" aria-label="Progress to the next level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(lp.pct)}"><i style="width:${lp.pct}%"></i></div></div></div>
        <p class="jr-small" style="margin:8px 0 0">${h.progress.completed} of ${h.progress.published} published lessons completed (${pct(h.progress.pct)})${h.streak?.enabled && h.streak.current ? ` · ${plural(h.streak.current, "learning day")} in a row` : ""}.</p></div>
      ${h.current ? `<div class="jr-card"><h3>Continue</h3>${lessonBtn(h.current, "In progress")}</div>` : ""}
      ${h.next ? `<div class="jr-card"><h3>${h.current ? "Next in your path" : "Start here"}</h3>${lessonBtn(h.next, h.next.module)}</div>` : ""}
      ${rec ? `<div class="jr-card"><h3>Recommended</h3><div class="ac-rec"><b>${esc(rec.target?.title ?? rec.target_id)}</b><span class="why">${esc(rec.explanation)}</span><div class="ac-btns"><button type="button" class="jr-ibtn go-rec" data-k="${esc(rec.target_kind)}" data-id="${esc(rec.target_id)}">Open</button></div></div></div>` : ""}
      ${h.practice ? `<div class="jr-card"><h3>Daily practice</h3><button type="button" class="ac-item prac" data-l="${esc(h.practice.ref.split("/")[0])}"><span class="grow"><span class="t">${esc(h.practice.title)}</span><br><span class="m">${esc(h.practice.lesson)}</span></span><span aria-hidden="true">→</span></button>${h.review_due ? `<p class="jr-small" style="margin:6px 0 0">${plural(h.review_due, "question")} due for review. <button type="button" class="ac-link rev">Review now</button></p>` : ""}</div>` : ""}
      ${skills.length ? `<div class="jr-card"><h3>Skills</h3>${skills.map((s) => `<div class="ac-row"><span class="grow">${esc(s.title)}</span>${bandHtml(s.band)}</div><div class="ac-bar ok" aria-hidden="true"><i style="width:${s.estimate}%"></i></div>`).join("")}<button type="button" class="ac-link mas" style="margin-top:6px">All skills</button></div>` : ""}
      ${(h.saved ?? []).length ? `<div class="jr-card"><h3>Saved</h3><ul class="ac-list">${h.saved.slice(0, 4).map((s) => `<li><button type="button" class="ac-link sv" data-k="${esc(s.kind)}" data-r="${esc(s.ref)}">${esc(s.title ?? s.ref)}</button></li>`).join("")}</ul></div>` : ""}
      <div class="ac-btns"><button type="button" class="jr-ibtn" data-s="labs">SOBA Labs</button><button type="button" class="jr-ibtn" data-s="glossary">Glossary</button><button type="button" class="jr-ibtn" data-s="achievements">Achievements</button></div>
      <p class="jr-small jr-muted">Educational simulation: lessons teach concepts with simulated markets. Nothing here is financial advice or a prediction.</p>`;
    body.querySelectorAll("[data-l]").forEach((b) => (b.onclick = () => opts.openWorkspace("lesson", b.dataset.l)));
    body.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => opts.openWorkspace(b.dataset.s)));
    body.querySelector(".onb")?.addEventListener("click", () => opts.openWorkspace("onboarding"));
    body.querySelector(".skip")?.addEventListener("click", async () => { await opts.api.onboard({ skip: true }); refresh(); });
    body.querySelector(".rev")?.addEventListener("click", () => opts.openWorkspace("review"));
    body.querySelector(".mas")?.addEventListener("click", () => opts.openWorkspace("mastery"));
    body.querySelector(".go-rec")?.addEventListener("click", (e) => {
      const { k, id } = e.currentTarget.dataset;
      opts.openWorkspace(k === "lesson" ? "lesson" : k === "lab" ? "lab" : "review", id);
    });
    body.querySelectorAll(".sv").forEach((b) => (b.onclick = () => {
      const { k, r } = b.dataset;
      opts.openWorkspace(k === "lesson" ? "lesson" : k === "lab" ? "lab" : "glossary", r);
    }));
  }

  async function refresh() {
    try {
      await opts.api.ensure();
      data = await opts.api.home();
      draw();
    } catch (e) {
      body.innerHTML = `<p role="alert">Academy unavailable: ${esc(e.message)}</p><button type="button" class="jr-ibtn retry">Try again</button>`;
      body.querySelector(".retry").onclick = refresh;
    }
  }

  return {
    refresh,
    onShow() { visible = true; refresh(); },
    onHide() { visible = false; },
    get visible() { return visible; },
  };
}
