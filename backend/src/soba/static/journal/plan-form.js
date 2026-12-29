// Pre-trade plan ("Plan this trade" in the order ticket) and the optional pre-trade checklist.
//
// A plan is saved in the journal BEFORE the order is sent and travels with the order, so the
// journal can compare what you planned with what happened. The first version is kept unchanged;
// editing it later adds a revision. Planning is optional and never blocks an order, unless you
// switch on "require the checklist" yourself.

import { EMOTIONS, cap, esc } from "./model.js";
import { openDialog, options, readFields } from "./ui.js";

const RATING = ["1", "2", "3", "4", "5"];

/**
 * openPlanDialog(d, ctx) -> Promise<{ id } | null>
 * d: { symbol, side, quantity, entry, stop_loss, take_profit, max_risk, reward_risk, plan_id, accountId }
 * ctx: { api, prefs(), templates(), setups() }
 */
export function openPlanDialog(d, ctx) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    if (!d.accountId) { ctx.say?.("The practice account isn't connected yet."); finish(null); return; }
    const prefs = ctx.prefs();
    const tpl = ctx.templates();
    const all = [...tpl.mine.filter((t) => !t.archived), ...tpl.starters.filter((t) => !t.hidden)];
    const setups = ctx.setups();
    const checklist = prefs.checklist ?? [];
    const html = `
      <p class="jr-small jr-muted">${esc(d.side === "buy" ? "Buy" : "Sell")} ${esc(d.quantity || "")} ${esc(d.symbol)} · simulated market. The numbers come from your order ticket; change them in the ticket.</p>
      <dl class="jr-kv jr-small" style="margin-bottom:10px">
        <dt>Entry</dt><dd>${esc(d.entry || "market")}</dd><dt>Stop loss</dt><dd>${esc(d.stop_loss || "none")}</dd>
        <dt>Take profit</dt><dd>${esc(d.take_profit || "none")}</dd><dt>Loss at stop</dt><dd>${d.max_risk ? "$" + esc(d.max_risk) : "—"}</dd>
        <dt>Reward / risk</dt><dd>${esc(d.reward_risk || "—")}</dd></dl>
      ${all.length ? `<label class="f">Template<select name="template">${options(all.map((t) => t.id ?? t.key), "", { blank: "None", label: (k) => all.find((t) => (t.id ?? t.key) === k)?.name ?? k })}</select></label>` : ""}
      ${setups.length ? `<label class="f">Playbook setup<select name="setup_id">${options(setups.map((s) => s.id), "", { blank: "None", label: (k) => setups.find((s) => s.id === k)?.name ?? k })}</select></label>` : ""}
      <label class="f">Why are you taking this trade?<textarea name="reason" rows="2" maxlength="4000" placeholder="What do you see on the chart?"></textarea></label>
      <label class="f">Strategy<input name="strategy" maxlength="100"></label>
      <label class="f">What would prove this idea wrong?<textarea name="invalidation" rows="2" maxlength="4000"></textarea></label>
      <div class="jr-grid2">
        <label class="f">Confidence (1–5)<select name="confidence">${options(RATING, "")}</select></label>
        <label class="f">How do you feel?<select name="emotion">${options(EMOTIONS, "")}</select></label>
      </div>
      ${checklist.length ? `<fieldset style="border:1px solid var(--bg6);border-radius:8px;padding:6px 10px"><legend class="jr-small jr-muted">Checklist</legend>
        <div class="cl">${checklist.map((c, i) => `<label style="flex-direction:row;gap:6px;color:var(--tx0);display:flex;align-items:flex-start"><input type="checkbox" data-cl="${i}"> ${esc(c)}</label>`).join("")}</div></fieldset>` : ""}
      <label class="f" style="margin-top:8px">Notes<textarea name="notes" rows="2" maxlength="4000"></textarea></label>
      <p class="jr-small jr-muted">Saving a plan doesn't send the order. You still press Buy or Sell yourself.</p>`;
    const dlg = openDialog(d.plan_id ? "Update your trade plan" : "Plan this trade", html, {
      okLabel: "Save plan", onClose: () => finish(null),
      onOk: async (root) => {
        const f = readFields(root);
        const items = [...root.querySelectorAll("[data-cl]")].map((b) => ({ text: checklist[+b.dataset.cl] ?? b.parentElement.textContent.trim(), checked: b.checked }));
        const t = all.find((x) => (x.id ?? x.key) === f.template);
        const plan = {
          reason: f.reason, strategy: f.strategy || t?.strategy || t?.name || "", invalidation: f.invalidation, notes: f.notes,
          confidence: f.confidence ? +f.confidence : null, emotion: f.emotion || null,
          entry: d.entry || null, stop_loss: d.stop_loss || null, take_profit: d.take_profit || null,
          quantity: d.quantity || null, max_risk: d.max_risk || null, reward_risk: d.reward_risk || null,
          checklist: items, template_id: t?.id ?? null, template_key: t?.key ?? null, setup_id: f.setup_id || null,
        };
        for (const k of Object.keys(plan)) if (plan[k] === "" || plan[k] === null) delete plan[k];
        const r = d.plan_id
          ? await ctx.api.revisePlan(d.plan_id, plan, "Edited before sending")
          : await ctx.api.createPlan({ account_id: d.accountId, symbol: d.symbol, side: d.side, plan });
        finish({ id: r.id });
        ctx.say?.("Plan saved. It will be attached to this order when you send it.");
      },
    });
    // Picking a template fills in its checklist (you still tick each item yourself).
    dlg.root.querySelector("[name=template]")?.addEventListener("change", (e) => {
      const t = all.find((x) => (x.id ?? x.key) === e.target.value);
      const box = dlg.root.querySelector(".cl");
      const items = t?.checklist?.length ? t.checklist : checklist;
      if (box) box.innerHTML = items.map((c, i) => `<label style="flex-direction:row;gap:6px;color:var(--tx0);display:flex"><input type="checkbox" data-cl="${i}"> ${esc(c)}</label>`).join("");
      checklist.splice(0, checklist.length, ...items);
      const st = dlg.root.querySelector("[name=strategy]");
      if (t && !st.value) st.value = t.strategy ?? t.name;
    });
  });
}

/**
 * Called by the ticket right before an order is sent. With checklist_mode "prompt" it shows your
 * checklist; it returns false only if you cancel, or if you required every item and didn't tick
 * them all. Otherwise (the default) it returns true at once.
 */
export function confirmChecklist(body, prefs) {
  if (prefs.checklist_mode !== "prompt" || !(prefs.checklist ?? []).length) return Promise.resolve(true);
  if (body?.plan?.journal_plan_id) return Promise.resolve(true);   // you went through it in the plan
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const req = !!prefs.checklist_required;
    const html = `<p class="jr-small jr-muted">${esc(cap(body.side))} ${esc(body.quantity ?? "")} ${esc(body.symbol)}. ${req ? "You asked to tick every item before sending." : "This is a reminder: you can send without ticking."}</p>
      ${prefs.checklist.map((c, i) => `<label style="display:flex;gap:6px;margin:6px 0"><input type="checkbox" data-i="${i}"> ${esc(c)}</label>`).join("")}`;
    const dlg = openDialog("Pre-trade checklist", html, {
      okLabel: "Send order", onClose: () => finish(false),
      onOk: async (root) => {
        if (req && [...root.querySelectorAll("[data-i]")].some((b) => !b.checked)) throw new Error("Tick every item first, or cancel.");
        finish(true);
      },
    });
    void dlg;
  });
}
