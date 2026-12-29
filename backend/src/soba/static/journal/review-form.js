// The trade review form: a quick review (30-60 seconds) or a detailed one. It never shows or
// edits money: P&L, prices and fills come from the broker and are displayed elsewhere.
//
// Your answers autosave as a draft (this browser at once, the server a moment later). "Save"
// keeps the review in progress; "Mark reviewed" completes it. Both keep the previous version.

import { EMOTIONS, cap, cleanReview, esc, localDraft, loadDrafts, pickDraft, promptsFor, renderMarkdown, reviewProgress } from "./model.js";
import { createAutosave, SAVE_TEXT } from "./autosave.js";
import { options, tagChips, readFields } from "./ui.js";

const ADHERENCE = { followed: "Yes, I followed it", partly: "Partly", broke: "No, I broke it", no_plan: "I had no plan" };
const YES = ["yes", "partly", "no"];
const RATING = [1, 2, 3, 4, 5].map(String);

function field(label, html, hint) {
  return `<label>${esc(label)}${html}${hint ? `<span class="jr-small jr-muted">${esc(hint)}</span>` : ""}</label>`;
}
const sel = (name, values, v, label) => `<select name="${name}">${options(values, v ?? "", { label: label ?? cap })}</select>`;
const area = (name, v, ph = "", rows = 2) => `<textarea name="${name}" rows="${rows}" maxlength="4000" placeholder="${esc(ph)}">${esc(v ?? "")}</textarea>`;

/**
 * renderReviewForm(el, { entry, catalog, tags, setups, api, mode, onSaved(entry), onTag(tag), say })
 * Returns { flush(), mode }.
 */
export function renderReviewForm(el, ctx) {
  const { entry, catalog, api } = ctx;
  let tags = ctx.tags;
  const key = `entry:${entry.id}`;
  const base = { ...(entry.review ?? {}), tag_ids: entry.tag_ids ?? [], setup_id: entry.setup_id ?? "" };
  const local = loadDrafts()[key] ?? null;
  let value = { ...base, ...(pickDraft(entry.draft, entry.updated_at, local) ?? {}) };
  let mode = ctx.mode ?? value.mode ?? "quick";
  const prompts = promptsFor(entry, catalog?.prompts);

  const auto = createAutosave({
    key,
    save: (v) => api.saveDraft(entry.id, cleanReview(v)),
    onState: (s, err) => {
      const st = el.querySelector(".jr-save");
      if (st) { st.className = `jr-save ${s}`; st.textContent = s === "failed" ? `${SAVE_TEXT.failed}: ${err?.message ?? ""}` : SAVE_TEXT[s]; }
    },
  });

  function render() {
    const v = value;
    const quick = `
      ${field("Did you follow your plan?", sel("plan_adherence", Object.keys(ADHERENCE), v.plan_adherence, (x) => ADHERENCE[x]))}
      <div class="jr-grid2">
        ${field("Emotion before entry", sel("emotion_before", EMOTIONS, v.emotion_before))}
        ${field("Emotion after exit", sel("emotion_after", EMOTIONS, v.emotion_after))}
      </div>
      ${field("How strong was that feeling? (1 low – 5 high, optional)", sel("emotion_intensity", RATING, v.emotion_intensity != null ? String(v.emotion_intensity) : ""))}
      <div><div class="jr-small jr-muted">Mistakes (optional; only what you noticed yourself)</div>${tagChips(tags, v.tag_ids, "mistake")}
        <button type="button" class="jr-ibtn addtag" data-kind="mistake" style="margin-top:4px">+ Custom mistake</button></div>
      <div><div class="jr-small jr-muted">Things you did well</div>${tagChips(tags, v.tag_ids, "positive")}
        <button type="button" class="jr-ibtn addtag" data-kind="positive" style="margin-top:4px">+ Custom</button></div>
      ${field("Lesson (one sentence)", area("lesson", v.lesson, "What will you repeat or change next time?"))}`;
    const setups = ctx.setups ?? [];
    const detailed = mode !== "detailed" ? "" : `
      <hr style="border:none;border-top:1px solid var(--bg5);width:100%">
      ${setups.length ? field("Playbook setup", `<select name="setup_id"><option value="">None</option>${setups.map((s) => `<option value="${esc(s.id)}"${s.id === v.setup_id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>`) : ""}
      ${field("Strategy", `<input name="strategy" maxlength="100" value="${esc(v.strategy ?? "")}">`)}
      ${field("Why did you enter?", area("entry_reason", v.entry_reason, prompts[0] ?? ""))}
      ${field("Market conditions", area("market_condition", v.market_condition, "Trend, range, volatility…"))}
      ${field("Why did you exit?", area("exit_reason", v.exit_reason, "Plan, stop, target, fear, new information…"))}
      <div class="jr-grid2">
        ${field(catalog?.subjective?.entry_justified ?? "Entry justified?", sel("entry_justified", YES, v.entry_justified))}
        ${field(catalog?.subjective?.setup_conditions_met ?? "Setup conditions met?", sel("setup_conditions_met", ["yes", "partly", "no", "unsure"], v.setup_conditions_met))}
        ${field(catalog?.subjective?.exit_appropriate ?? "Exit appropriate?", sel("exit_appropriate", YES, v.exit_appropriate))}
        ${field(catalog?.subjective?.emotional_influence ?? "Emotionally influenced?", sel("emotional_influence", ["yes", "somewhat", "no"], v.emotional_influence))}
        ${field("Confidence before entry (1–5)", sel("confidence_before", RATING, v.confidence_before != null ? String(v.confidence_before) : ""))}
        ${field("Would you take this trade again?", sel("take_again", ["yes", "no", "unsure"], v.take_again))}
      </div>
      ${field("Risk: was the size and stop right for this trade?", area("risk_assessment", v.risk_assessment))}
      ${field("What did you do well?", area("did_well", v.did_well))}
      ${field("What would you improve?", area("improve", v.improve))}
      ${field("One action for next time", area("improvement_action", v.improvement_action, "e.g. wait for a candle close before entering"))}
      ${field("Emotions (private, optional)", area("emotional_reflection", v.emotional_reflection))}
      ${field("Notes (supports **bold**, *italic*, - lists, - [ ] checklists)", area("notes", v.notes, "", 4))}
      <div class="jr-md jr-small preview">${renderMarkdown(v.notes)}</div>`;
    const pct = Math.round(reviewProgress(v) * 100);
    el.innerHTML = `
      <div class="jr-chips" role="group" aria-label="Review type">
        <button type="button" class="jr-chip mode" data-mode="quick" aria-pressed="${mode === "quick"}">Quick review</button>
        <button type="button" class="jr-chip mode" data-mode="detailed" aria-pressed="${mode === "detailed"}">Detailed review</button>
      </div>
      ${prompts.length ? `<details class="jr-learn"><summary>Questions to think about</summary><ul>${prompts.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></details>` : ""}
      ${quick}${detailed}
      <div class="jr-bar" role="progressbar" aria-label="Review progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <button type="button" class="jr-btn done">Mark reviewed</button>
        <button type="button" class="jr-ibtn keep">Save, finish later</button>
        <span class="jr-save" aria-live="polite"></span>
      </div>`;
    el.style.display = "flex"; el.style.flexDirection = "column"; el.style.gap = "8px";
  }

  function collect() {
    const f = readFields(el);
    const tagIds = [...el.querySelectorAll(".jr-chip[data-tag][aria-pressed=true]")].map((b) => b.dataset.tag);
    value = { ...value, ...f, tag_ids: tagIds, mode };
    for (const k of ["emotion_intensity", "confidence_before"]) if (value[k] !== "" && value[k] != null) value[k] = +value[k];
    return value;
  }
  const changed = () => {
    auto.change(cleanReview(collect()));
    const prev = el.querySelector(".preview");
    if (prev) prev.innerHTML = renderMarkdown(value.notes);
    const pct = Math.round(reviewProgress(value) * 100);
    const bar = el.querySelector(".jr-bar");
    bar.setAttribute("aria-valuenow", pct); bar.firstElementChild.style.width = pct + "%";
  };

  el.addEventListener("input", changed);
  el.addEventListener("change", changed);
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.tag) { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); changed(); return; }
    if (b.classList.contains("mode")) { collect(); mode = b.dataset.mode; render(); return; }
    if (b.classList.contains("addtag")) {
      const kind = b.dataset.kind;
      const wrap = document.createElement("span");
      wrap.innerHTML = `<input class="newtag" maxlength="60" placeholder="Name, then Enter" aria-label="New ${kind} tag" style="width:180px;margin-top:4px">`;
      b.replaceWith(wrap);
      const inp = wrap.querySelector("input");
      inp.focus();
      inp.addEventListener("keydown", async (ev) => {
        if (ev.key === "Escape") { collect(); render(); }
        if (ev.key !== "Enter" || !inp.value.trim()) return;
        ev.preventDefault();
        try {
          const t = await api.createTag(kind, inp.value.trim());
          tags = [...tags, t];
          ctx.onTag?.(t);
          collect(); value.tag_ids = [...(value.tag_ids ?? []), t.id];
          render(); changed();
        } catch (err) { ctx.say?.(err.message); }
      });
      return;
    }
    if (b.classList.contains("done") || b.classList.contains("keep")) {
      const complete = b.classList.contains("done");
      b.disabled = true;
      try {
        auto.cancel();
        const saved = await api.saveReview(entry.id, cleanReview(collect()), complete);
        ctx.onSaved?.(saved, complete);
      } catch (err) {
        auto.change(cleanReview(value));   // kept as a draft
        const st = el.querySelector(".jr-save");
        st.className = "jr-save failed"; st.textContent = `${SAVE_TEXT.failed}: ${err.message}`;
      } finally { b.disabled = false; }
    }
  });

  render();
  if (localDraft(key)) { const st = el.querySelector(".jr-save"); st.textContent = "Restored your unsaved answers from this device."; }
  return { flush: () => auto.flush(), get mode() { return mode; } };
}
