// One journaled trade, in full: what the broker recorded (read-only), your plan and how the
// trade compared to it, the process checks (separate from the money result), the timeline, the
// chart and replay, screenshots, and your review.
//
// Three kinds of information are kept visibly apart:
//   Broker record   prices, fills, P&L, costs: facts, never editable here
//   Your journal    plan, notes, review, tags, emotions: yours to write and change
//   Soba's checks   rule-based process checks and observations, each with its evidence

import { askButton } from "../coach/ask.js";
import { shareButton } from "../community/share.js";
import { LEARN, cap, cmpValue, esc, firstTradeSteps, fmtDuration, fmtMoney, fmtPractice, fmtR, fmtSignedMoney, fmtSim, outcomeHtml, renderMarkdown, statusHtml } from "./model.js";
import { renderReviewForm } from "./review-form.js";
import { mountHistoryChart } from "./history-chart.js";
import { openDialog, showImage } from "./ui.js";

const EXIT = { manual: "You closed it", stop_loss: "Stop loss", take_profit: "Take profit", liquidation: "Liquidation (margin)", reversal: "Reversed", market_reset: "Market reset", market_ended: "Practice market ended",
  challenge_breach: "Closed by a loss limit", challenge_rule: "Closed by a rule", challenge_end: "Challenge or competition ended" };
const MARK = { met: "✓", not_met: "✗", unavailable: "–" };
const kv = (rows) => `<dl class="jr-kv">${rows.filter(Boolean).map(([k, v, title]) => `<dt${title ? ` title="${esc(title)}"` : ""}>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

export function renderTradeDetail(el, ctx) {
  const { api } = ctx;
  let e = ctx.entry, chart = null, form = null;

  function planHtml(p) {
    if (!p) return '<p class="jr-muted">No plan was saved before this trade. Use "Plan this trade" in the order ticket next time: it only takes a minute.</p>';
    const show = (x) => kv([
      ["Reason", esc(x.reason ?? "—")], ["Strategy", esc(x.strategy ?? "—")],
      ["Entry", esc(x.entry ?? "—")], ["Stop loss", esc(x.stop_loss ?? "—")], ["Take profit", esc(x.take_profit ?? "—")],
      ["Quantity", esc(x.quantity ?? "—")], ["Max risk", x.max_risk ? fmtMoney(x.max_risk) : "—"], ["Reward/risk", esc(x.reward_risk ?? "—")],
      ["Invalidation", esc(x.invalidation ?? "—")], ["Confidence", esc(x.confidence ?? "—")], ["Emotion", esc(cap(x.emotion ?? "") || "—")],
    ]);
    const cl = (p.original.checklist ?? []).length ? `<div class="jr-small">${p.original.checklist.map((c) => `${c.checked ? "☑" : "☐"} ${esc(c.text)}`).join("<br>")}</div>` : "";
    return `<div class="jr-small jr-muted">Saved ${fmtSim(p.created_sim)} · original kept unchanged</div>${show(p.original)}${cl}` +
      (p.revisions?.length ? `<details><summary>${p.revisions.length} revision${p.revisions.length > 1 ? "s" : ""}</summary>${p.revisions.map((r) => `<div class="jr-small" style="margin-top:6px"><b>${fmtSim(r.sim_t)}</b> ${esc(r.reason || "")}</div>${show(r.plan)}`).join("")}</details>` : "");
  }

  async function loadAttachments() {
    const box = el.querySelector(".thumbs");
    if (!box) return;
    const items = e.attachments ?? [];
    box.innerHTML = items.length ? items.map((a) => `<figure data-id="${esc(a.id)}"><img alt="${esc(`${a.phase} screenshot`)}"><figcaption>${esc(cap(a.phase))} · ${esc(a.source === "auto" ? "automatic" : a.source)}${a.meta?.reconstructed ? " · reconstructed" : ""}
      <button type="button" class="jr-ibtn del" style="padding:0 5px" aria-label="Delete image">✕</button></figcaption></figure>`).join("") : '<span class="jr-muted jr-small">No screenshots yet.</span>';
    for (const fig of box.querySelectorAll("figure")) {
      const id = fig.dataset.id, img = fig.querySelector("img");
      const a = items.find((x) => x.id === id);
      api.imageUrl(id, !!a.has_thumb).then((u) => { img.src = u; }).catch(() => { img.alt = "Image unavailable"; });
      img.onclick = async () => showImage(await api.imageUrl(id), `${cap(a.phase)} screenshot`);
      fig.querySelector(".del").onclick = () => openDialog("Delete screenshot?", "<p>This removes the image from your journal. The trade itself is not affected.</p>", {
        okLabel: "Delete", onOk: async () => { await api.deleteAttachment(id); e.attachments = items.filter((x) => x.id !== id); loadAttachments(); },
      });
    }
  }

  function render() {
    const f = e.facts, a = e.assessment ?? {};
    const steps = e.first_trade && ctx.learning() ? `<div class="jr-card"><h3>Your first reviewed trade</h3><ol class="jr-small">${firstTradeSteps(f).map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
      ${f.outcome === "loss" ? `<p class="jr-learn">${esc(LEARN.loss)}</p>` : ""}</div>` : "";
    const sub = (a.subjective ?? []).map((s) => `<li>${esc(s.question)} <b>${esc(cap(s.answer.replace("_", " ")))}</b></li>`).join("");
    el.innerHTML = `
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button type="button" class="jr-ibtn backbtn">← Back</button>
        <h2>${esc(f.symbol)} ${esc(f.direction === "long" ? "Long" : "Short")} ${esc(f.quantity)}</h2>
        ${outcomeHtml(f)} <span>${fmtR(f.r_multiple)}</span> ${statusHtml(e.status)}
        <span class="jr-pill sim">Simulated</span>
        ${e.account?.archived_period ? '<span class="jr-pill">Earlier practice period</span>' : ""}
        <span class="grow" style="flex:1"></span>
        ${askButton("trade", e.id)}${askButton("journal", e.id)}${shareButton("lessonlearned", e.id)}<button type="button" class="jr-ibtn revs">History of edits</button>
      </div>
      ${steps}
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Broker record <span class="jr-pill" title="Comes from the broker's fills; can't be edited">read-only</span></h3>
          ${kv([
            ["Average entry", esc(f.entry_price)], ["Average exit", esc(f.exit_price)],
            ["Gross P&L", fmtSignedMoney(f.gross_pnl)], ["Commission", fmtMoney(f.commission)], ["Financing", fmtMoney(f.financing)],
            ["Net P&L", outcomeHtml(f)],
            ["Planned risk (1R)", f.planned_risk ? fmtMoney(f.planned_risk) : "Unavailable", f.planned_risk_note],
            ["R-multiple", f.r_multiple != null ? fmtR(f.r_multiple) : "Unavailable", f.r_note ?? LEARN.r],
            ["Best point (MFE)", f.mfe ? `${esc(f.mfe.price)} · ${fmtSignedMoney(f.mfe.pnl)}${f.mfe.r != null ? ` · ${fmtR(f.mfe.r)}` : ""}` : "—", LEARN.mfe],
            ["Worst point (MAE)", f.mae ? `${esc(f.mae.price)} · ${fmtSignedMoney(f.mae.pnl)}${f.mae.r != null ? ` · ${fmtR(f.mae.r)}` : ""}` : "—", LEARN.mae],
            ["Held for", fmtDuration(f.holding_ms) + " (sim)"], ["Exit", esc(EXIT[f.exit_reason] ?? f.exit_reason)],
            ["Opened", fmtSim(f.opened_sim)], ["Closed", fmtSim(f.closed_sim)], ["Practice date", esc(e.practice_day)],
            f.increases ? ["Added to", `${f.increases}×`] : null, f.partial_closes ? ["Partial closes", String(f.partial_closes)] : null,
            f.reversed ? ["Reversed", "Yes: the position flipped direction"] : null,
            ["Stop loss", `${esc(f.initial_stop_loss ?? "none")}${f.final_stop_loss && f.final_stop_loss !== f.initial_stop_loss ? ` → ${esc(f.final_stop_loss)}` : ""}`],
          ])}
          ${ctx.learning() ? `<p class="jr-learn">${esc(LEARN.r)}</p>` : ""}</div>
        <div class="jr-card"><h3>Process checks <span class="grow"></span><span class="jr-small" style="text-transform:none">${esc(a.summary?.text ?? "")}</span></h3>
          ${(a.checks ?? []).map((c) => `<div class="jr-check ${esc(c.result)}"><span class="mark" aria-hidden="true">${MARK[c.result] ?? "?"}</span><div><span class="sr">${esc(c.result.replace("_", " "))}: </span>${esc(c.label)}<div class="ev">${esc(c.evidence)}</div></div></div>`).join("")}
          <p class="jr-small jr-muted">${esc(LEARN.process)} Unavailable checks are left out of the count, never counted as failures.</p>
          <h3 style="margin-top:8px">Your assessment</h3>${sub ? `<ul class="jr-small">${sub}</ul>` : '<p class="jr-muted jr-small">Answer the detailed review to add your own assessment.</p>'}
          <h3 style="margin-top:8px">Result</h3><div>${outcomeHtml(f)} · ${fmtR(f.r_multiple)}</div>
          ${(e.observations ?? []).length ? `<h3 style="margin-top:8px">Observations</h3><ul class="jr-small">${e.observations.map((o) => `<li${o.level === "warn" ? ' class="jr-warn" style="list-style:none;margin:3px 0"' : ""}>${esc(o.text)}</li>`).join("")}</ul>` : ""}
        </div>
      </div>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Your plan</h3>${planHtml(e.plan)}</div>
        <div class="jr-card"><h3>Planned vs actual</h3>
          ${(e.comparison ?? []).length ? `<table class="jr-table"><thead><tr><th>Item</th><th>Planned</th><th>Actual</th></tr></thead><tbody>${e.comparison.map((c) => `<tr style="cursor:default"><td>${esc(c.item)}<div class="jr-small jr-muted">${esc(c.explanation ?? "")}</div></td><td>${esc(cmpValue(c.planned))}</td><td>${esc(cmpValue(c.actual))}</td></tr>`).join("")}</tbody></table>` : '<p class="jr-muted jr-small">Nothing to compare.</p>'}
          <p class="jr-small jr-muted">Spread, slippage and partial fills are market effects, not your mistakes.</p></div>
      </div>
      <div class="jr-card"><h3>Chart and replay</h3><div class="chartbox"><button type="button" class="jr-ibtn loadchart">Show the trade on its chart</button></div></div>
      <div class="jr-ws-cols">
        <div class="jr-card"><h3>Timeline</h3><ol class="jr-tl">${(e.timeline ?? []).map((t) => `<li class="${esc(t.source)}"><span class="src">${esc(t.source === "broker" ? "Broker record" : "Your journal")}</span> · <span class="jr-small jr-muted">${fmtSim(t.sim_t)}${t.price ? ` · price ${esc(t.price)}` : ""}${t.emotion ? ` · feeling ${esc(t.emotion)}` : ""}</span><div>${esc(t.text)}</div></li>`).join("")}</ol></div>
        <div class="jr-card"><h3>Screenshots <span class="grow"></span><label class="jr-ibtn" style="flex-direction:row;cursor:pointer">Add image<input type="file" accept="image/png,image/jpeg,image/webp" class="upl" hidden></label></h3>
          <div class="jr-thumbs thumbs"></div>
          <p class="jr-small jr-muted">PNG, JPEG or WebP, up to 3 MB. Images stay private to you.</p></div>
      </div>
      <div class="jr-card"><h3>Review ${e.reviewed_at ? `<span class="jr-small jr-muted" style="text-transform:none">· reviewed ${fmtPractice(e.reviewed_at)}</span>` : ""}</h3>
        ${e.review?.notes ? `<div class="jr-md">${renderMarkdown(e.review.notes)}</div>` : ""}<div class="form"></div></div>`;

    el.querySelector(".backbtn").onclick = () => ctx.onBack?.();
    el.querySelector(".loadchart").onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        const data = await api.chart(e.id);
        chart?.destroy();
        chart = mountHistoryChart(el.querySelector(".chartbox"), {
          LC: ctx.LC, data,
          onReflect: (c, text) => api.addNote({ kind: "replay", body: `[${c.kind.replace("_", " ")}] ${text}`, position_id: f.position_id, sim_t: c.cursor }),
        });
      } catch (err) { el.querySelector(".chartbox").innerHTML = `<div class="jr-warn">${esc(err.message)}</div>`; }
    };
    el.querySelector(".revs").onclick = async () => {
      const revs = await api.revisions(e.id);
      openDialog("Earlier versions of this review", revs.length ? revs.map((r) => `<div class="jr-card" style="margin-bottom:6px"><div class="jr-small jr-muted">${fmtPractice(r.created_at)} · ${esc(r.status ?? "")}</div><pre style="white-space:pre-wrap;margin:4px 0 0;font:inherit;font-size:calc(12px*var(--fs,1))">${esc(Object.entries(r.review ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n"))}</pre></div>`).join("") : '<p class="jr-muted">No earlier versions.</p>', { cancelLabel: "Close", wide: true });
    };
    el.querySelector(".upl").onchange = async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const att = await ctx.uploadImage(file, { position_id: f.position_id, phase: "manual", source: "upload" });
        e.attachments = [...(e.attachments ?? []), att];
        loadAttachments();
      } catch (err) { ctx.say?.(err.message); }
      ev.target.value = "";
    };
    form = renderReviewForm(el.querySelector(".form"), {
      entry: e, catalog: ctx.catalog, tags: ctx.tags(), setups: ctx.setups(), api, say: ctx.say,
      mode: e.status === "reviewed" ? "detailed" : undefined,
      onTag: (t) => ctx.onTag?.(t),
      onSaved: (saved, complete) => { e = saved; ctx.onChanged?.(saved); ctx.say?.(complete ? "Review saved. Well done for reviewing." : "Saved. You can finish it later."); render(); },
    });
    loadAttachments();
  }

  render();
  return { destroy() { chart?.destroy(); form?.flush(); } };
}
