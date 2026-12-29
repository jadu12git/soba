// The order ticket: a panel on the right of the chart for building one order.
//
// Every estimate (fill price, margin, costs, loss at the stop, reward at the target, risk as a
// share of equity) comes from the server's preview endpoint, the same code that will check the
// real order. Nothing is worked out here, so the ticket and the broker can't disagree. The page
// only asks again (debounced) whenever you change a field.

import { preTradeChecks, preTradeHtml } from "./coach.js";
import { fmtMoney, newKey, defaultBracket, keepSide, wrongSide, fmtPrice, entryTypeFor } from "./model.js";

const TYPES = [["market", "Market"], ["limit", "Limit"], ["stop", "Stop"], ["stop_limit", "Stop limit"]];
const TIFS = [["gtc", "Good till cancelled"], ["gtd", "Good till (simulated) time"], ["ioc", "Immediate or cancel"], ["fok", "Fill or kill"]];

export function createTicket(wrap, ctx) {
  const el = document.createElement("section");
  el.className = "trd-ticket";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Order ticket");
  el.hidden = true;
  el.innerHTML = `
    <header><h2>Order ticket <small class="sym"></small></h2><button type="button" class="defs" data-settings="trading" title="What the ticket starts with, and which questions it asks">Defaults</button><button type="button" class="x" aria-label="Close order ticket">×</button></header>
    <div class="quote" aria-live="off"><div><span>Bid</span><b class="bid">–</b></div><div><span>Spread</span><b class="spr">–</b></div><div><span>Ask</span><b class="ask">–</b></div></div>
    <div class="book-slot"></div>
    <div class="sides" role="group" aria-label="Direction">
      <button type="button" class="side sell" data-side="sell" aria-pressed="false">Sell</button>
      <button type="button" class="side buy" data-side="buy" aria-pressed="true">Buy</button>
    </div>
    <form novalidate>
      <label>Order type <select name="type">${TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
      <p class="guide" aria-live="polite"></p>
      <label>Size by <select name="sizing">
        <option value="qty">Quantity</option><option value="risk_amount">Money at risk ($)</option><option value="risk_percent">% of equity at risk</option>
      </select></label>
      <label class="qty">Quantity <span class="unit"></span><input name="quantity" inputmode="decimal" autocomplete="off"></label>
      <label class="riskv" hidden>Risk <input name="risk" inputmode="decimal" autocomplete="off"></label>
      <label class="limit" hidden>Limit price <input name="limit_price" inputmode="decimal" autocomplete="off"></label>
      <label class="stop" hidden>Stop (trigger) price <input name="stop_price" inputmode="decimal" autocomplete="off"></label>
      <fieldset><legend>Protection <button type="button" class="onchart" title="Put a stop loss and a take profit on the chart, then drag them">Set SL/TP on chart</button></legend>
        <label>Stop loss <input name="stop_loss" inputmode="decimal" autocomplete="off" placeholder="none"></label>
        <label>Take profit <input name="take_profit" inputmode="decimal" autocomplete="off" placeholder="none"></label>
        <label>Trailing stop <select name="trail_mode"><option value="">Off</option><option value="ticks">Ticks</option><option value="price">Price distance</option><option value="percent">Percent</option></select></label>
        <label class="trailv" hidden>Trailing distance <input name="trail_value" inputmode="decimal" autocomplete="off"></label>
      </fieldset>
      <label>Time in force <select name="tif">${TIFS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
      <label class="gtd" hidden>Expires after (simulated minutes) <input name="gtd_min" inputmode="numeric" value="60"></label>
      <div class="jplan" hidden><button type="button" class="planbtn" title="Write down why, where you're wrong and how much you risk, before you send it (optional)">Plan this trade</button> <span class="plan-status" aria-live="polite"></span></div>
      <div class="est" aria-live="polite"></div>
      <button type="submit" class="go buy">Buy</button>
      <p class="result" role="status"></p>
    </form>`;
  wrap.appendChild(el);
  for (const ev of ["pointerdown", "mousedown", "touchstart", "wheel", "keydown"]) el.addEventListener(ev, (e) => e.stopPropagation());

  const f = el.querySelector("form");
  const $ = (s) => el.querySelector(s);
  let side = "buy", source = "ticket", timer = 0, inflight = false, previewSeq = 0, lastPreview = null, plan = null;
  let sent = false;          // the last press sent an order: close the ticket afterwards
  let reviewedFor = null;   // Learning Assist: the order (as JSON) whose review you've seen once
  const needsReview = () => ctx.learning() && preTradeChecks(lastPreview).some((c) => c.level === "warn") && reviewedFor !== JSON.stringify(body());

  function show(sel, on) { const n = $(sel); if (n) n.hidden = !on; }
  function setSide(s) {
    const changed = s !== side;
    side = s;
    for (const b of el.querySelectorAll(".side")) b.setAttribute("aria-pressed", String(b.dataset.side === s));
    $(".go").className = `go ${s}`;
    if (changed) fixBracket();   // a buy's target is above, a sell's below: flip them over
    schedule();
  }
  function layout() {
    const t = f.type.value;
    show(".limit", t === "limit" || t === "stop_limit");
    show(".stop", t === "stop" || t === "stop_limit");
    show(".qty", f.sizing.value === "qty");
    show(".riskv", f.sizing.value !== "qty");
    show(".trailv", !!f.trail_mode.value);
    show(".gtd", f.tif.value === "gtd");
    const g = ctx.learning() ? ctx.guide(t) : "";
    $(".guide").textContent = g; $(".guide").hidden = !g;
  }

  function body() {
    const v = (n) => (f[n].value ?? "").trim();
    const b = { symbol: ctx.symbol(), side, type: f.type.value, tif: f.tif.value, source };
    if (f.sizing.value === "qty") b.quantity = v("quantity");
    else b.sizing = { mode: f.sizing.value, value: v("risk") };
    if (f.type.value === "limit" || f.type.value === "stop_limit") b.limit_price = v("limit_price");
    if (f.type.value === "stop" || f.type.value === "stop_limit") b.stop_price = v("stop_price");
    if (v("stop_loss")) b.stop_loss = v("stop_loss");
    if (v("take_profit")) b.take_profit = v("take_profit");
    if (f.trail_mode.value && v("trail_value")) b.trailing = { mode: f.trail_mode.value, value: v("trail_value") };
    if (f.tif.value === "gtd") b.expire_at = Math.round((ctx.simNow() ?? 0) + Math.max(1, +v("gtd_min") || 0) * 60000);
    if (plan) b.plan = plan;
    for (const k of Object.keys(b)) if (b[k] === "") delete b[k];
    return b;
  }

  function schedule() {
    layout();
    ctx.onChange?.();
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; preview(); }, 250);
  }
  /**
   * The account or prices moved: check this order again. On a fast market (300x) these updates
   * come many times a second, so they never push back a check that is already waiting (or the
   * estimate would never appear), and ask at most about once a second.
   */
  function recheck() {
    ctx.onChange?.();
    if (!timer) timer = setTimeout(() => { timer = 0; preview(); }, lastPreview ? 1000 : 250);
  }

  async function preview() {
    if (el.hidden) return;
    const aid = ctx.accountId();
    const seq = ++previewSeq;
    const est = $(".est");
    if (!aid) { est.textContent = "Connecting your account…"; return; }
    try {
      const p = await ctx.client.preview(aid, body());
      if (seq !== previewSeq) return;   // an older answer arriving late
      lastPreview = p;
      renderPreview(p);
      ctx.onChange?.();   // the chart redraws the draft lines with the server's $ amounts
    } catch (e) {
      if (seq !== previewSeq) return;
      lastPreview = null;
      est.innerHTML = `<p class="bad">${esc(e.message)}</p>`;
      updateButton();
    }
  }

  function renderPreview(p) {
    const est = $(".est");
    if (!p.valid) {
      est.innerHTML = `<p class="bad"><b>${p.rule_id ? "A rule of this account refuses the order:" : "Can't place this order:"}</b> ${esc(p.message)}</p>`;
      updateButton();
      return;
    }
    const row = (k, v) => (v === undefined || v === null ? "" : `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`);
    est.innerHTML = `
      <h3>Estimates <small>(the fill can differ)</small></h3>
      <dl>
        ${row(`Price (${p.price_basis})`, p.estimated_price)}
        ${row("Average fill from the book", p.book_avg_price && p.book_avg_price !== p.estimated_price ? `${p.book_avg_price} (${p.book_levels} levels)` : undefined)}
        ${row("Fills right now", p.book_fill_now && p.book_fill_now !== p.quantity ? `${p.book_fill_now} of ${p.quantity}` : undefined)}
        ${row("Quantity", `${p.quantity} ${p.quantity_unit}${p.quantity === "1" ? "" : "s"}`)}
        ${row("Exposure", fmtMoney(p.notional))}
        ${row("Margin needed", fmtMoney(p.margin_required))}
        ${row("Commission (entry)", fmtMoney(p.commission_entry))}
        ${row("Spread cost", fmtMoney(p.spread_cost))}
        ${row("Loss at stop", p.loss_at_stop ? fmtMoney(p.loss_at_stop) : "no stop loss")}
        ${row("Reward at target", p.reward_at_target ? fmtMoney(p.reward_at_target) : undefined)}
        ${row("Reward : risk", p.risk_reward)}
        ${row("Equity at risk", p.risk_pct_of_equity ? `${p.risk_pct_of_equity}%` : undefined)}
        ${row("Free margin after", fmtMoney(p.free_margin_after))}
      </dl>
      ${ctx.challengeReview?.(p) ?? ""}
      ${ctx.learning() ? preTradeHtml(preTradeChecks(p)) : p.warnings?.length ? `<ul class="warn">${p.warnings.map((w) => `<li>${esc(w.message)}</li>`).join("")}</ul>` : ""}`;
    if (f.sizing.value !== "qty") $(".go").dataset.qty = p.quantity;
    updateButton();
  }

  function updateButton() {
    const go = $(".go");
    const ok = lastPreview?.valid && !inflight;
    go.disabled = !ok;
    const qty = f.sizing.value === "qty" ? f.quantity.value : (lastPreview?.quantity ?? "?");
    const t = TYPES.find(([v]) => v === f.type.value)?.[1].toLowerCase();
    go.textContent = inflight ? "Sending…" : `${side === "buy" ? "Buy" : "Sell"} ${qty || "?"} ${ctx.symbol()} (${t})`;
    if (!inflight && lastPreview?.valid && reviewedFor === JSON.stringify(body())) go.textContent = `Reviewed: ${go.textContent}`;
  }

  async function submit(e) {
    e.preventDefault();
    if (inflight || !lastPreview?.valid) return;
    if (needsReview()) {
      // First press with open points: point at the review instead of sending. A second press sends.
      reviewedFor = JSON.stringify(body());
      ctx.say?.(`Have a look at the pre-trade review in the order ticket, then press ${side === "buy" ? "Buy" : "Sell"} again to send it.`);
      $(".result").textContent = "Have a look at the pre-trade review above. Press the button again to send this order as it is.";
      $(".result").className = "result";
      $(".review")?.scrollIntoView?.({ block: "nearest" });
      updateButton();
      return;
    }
    // The journal's pre-trade checklist, when you turned it on (it only blocks if you asked it to).
    if (ctx.beforeSubmit && !(await ctx.beforeSubmit(body()))) return;
    if (ctx.setting?.("trading.confirm_submit") && ctx.confirm) {
      const p = lastPreview, b = body(), sent_ = JSON.stringify(b);
      ctx.confirm(`${side === "buy" ? "Buy" : "Sell"} ${p.quantity} ${b.symbol} (${TYPES.find(([v]) => v === b.type)[1].toLowerCase()})? Estimated price ${p.estimated_price}, ${b.stop_loss ? `stop loss ${b.stop_loss}, planned risk ${fmtMoney(p.loss_at_stop)}` : "no stop loss"}. Virtual money.`,
        "Send order", async () => { if (JSON.stringify(body()) !== sent_ && b.tif !== "gtd") throw new Error("The order changed meanwhile. Check it and send it again."); await send(); });
      return;
    }
    await send();
  }
  async function send() {
    if (inflight) return;
    const aid = ctx.accountId();
    inflight = true; updateButton();
    const key = newKey();   // one click = one order, even if the request is retried
    try {
      const r = await ctx.client.submit(aid, body(), key);
      const o = r.order;
      $(".result").textContent = o.status === "rejected" ? `Rejected: ${o.reject_message}` : `Sent. Order ${o.id} is ${o.status}; you'll see the fill when it happens.`;
      $(".result").className = `result ${o.status === "rejected" ? "bad" : "ok"}`;
      ctx.onSubmitted?.(r);
      if (o.status !== "rejected") {
        // Done: the draft lines go away and only the real order / position stays on the chart.
        ctx.say?.(`Sent: ${side} ${o.quantity ?? ""} ${o.symbol ?? ctx.symbol()} (${o.type ?? f.type.value}).`.replace(/\s+/g, " "));
        sent = true;
      }
    } catch (err) {
      $(".result").textContent = err.message; $(".result").className = "result bad";
    } finally {
      inflight = false; plan = null; showPlan();
      if (sent) { sent = false; close(); } else { updateButton(); schedule(); }
    }
  }

  f.addEventListener("input", schedule);
  f.addEventListener("change", (e) => {
    if (["type", "limit_price", "stop_price"].includes(e.target.name)) fixBracket();
    schedule();
  });
  f.addEventListener("submit", submit);
  for (const b of el.querySelectorAll(".side")) b.onclick = () => setSide(b.dataset.side);
  $(".x").onclick = () => close();
  el.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  function open(pre = {}) {
    const inst = ctx.instrument();
    const fresh = el.hidden;
    el.hidden = false;
    // A new ticket starts clean: an old stop or target from an earlier order (maybe at another
    // price, or for the other side) would be misleading.
    if (fresh) for (const k of ["stop_loss", "take_profit"]) if (pre[k] === undefined) f[k].value = "";
    $(".sym").textContent = `${ctx.symbol()} · ${ctx.accountLabel?.() ?? "simulated"}`;
    $(".unit").textContent = inst?.quantity_unit ? `(${inst.quantity_unit}s, step ${inst.quantity_step})` : "";
    if (pre.side) setSide(pre.side);
    source = pre.source ?? "ticket";
    plan = pre.plan ?? null;
    showPlan();
    // A new ticket starts with your defaults (Settings > Trading Preferences). The server checks them
    // like anything you type.
    const def = (k) => ctx.setting?.(`trading.${k}`);
    if (fresh && !pre.type && def("order_type")) f.type.value = def("order_type");
    else f.type.value = pre.type ?? f.type.value ?? "market";
    if (fresh) {
      if (def("tif")) f.tif.value = def("tif");
      const size = def("sizing");
      if (size && !pre.quantity && !pre.sizing) { f.sizing.value = size === "quantity" ? "qty" : size; if (size !== "quantity") f.risk.value = String(def(size)); }
      else if (pre.quantity) f.sizing.value = "qty";
      const q = ctx.quote?.(), px = q ? (side === "buy" ? q.ask : q.bid) : "";
      for (const k of ["limit_price", "stop_price"]) if (pre[k] === undefined) f[k].value = px;
    }
    if (!f.quantity.value || pre.quantity) f.quantity.value = pre.quantity ?? inst?.min_quantity ?? "1";
    for (const k of ["limit_price", "stop_price", "stop_loss", "take_profit"]) if (pre[k] !== undefined) f[k].value = pre[k] ?? "";
    if (pre.sizing) { f.sizing.value = pre.sizing.mode; f.risk.value = pre.sizing.value; }
    $(".result").textContent = pre.note ?? "";
    $(".result").className = "result";
    lastPreview = null;   // nothing can be sent until the server has checked this exact order
    if (pre.bracket) setOnChart(false);   // chart order: start with SL/TP lines to drag
    $(".est").textContent = "Checking with the server…";
    updateButton();
    schedule();
    (pre.focus === false ? null : f.quantity)?.focus();
  }
  function close() { el.hidden = true; lastPreview = null; ctx.onClose?.(); ctx.onChange?.(); }

  // ---- chart orders: the draft's entry / SL / TP as lines you can drag ----------------------------
  function entryField() {
    const t = f.type.value;
    return t === "limit" ? "limit_price" : t === "stop" || t === "stop_limit" ? "stop_price" : null;
  }
  /** Where the order would enter: its limit/stop price, or the current ask/bid for a market order. */
  function entryPrice() {
    const fld = entryField();
    if (fld && f[fld].value.trim()) return f[fld].value.trim();
    const q = ctx.quote?.();
    return q ? (side === "buy" ? q.ask : q.bid) : null;
  }
  function setOnChart(force = false) {
    const inst = ctx.instrument(), q = ctx.quote?.();
    if (!inst || (!force && (f.stop_loss.value || f.take_profit.value))) return;
    const br = defaultBracket(side, entryPrice(), { tick: inst.tick_size, precision: inst.precision, spread: q ? +q.ask - +q.bid : 0, range: ctx.range?.() });
    if (!br) return;
    if (!f.stop_loss.value || force) f.stop_loss.value = br.stop_loss;
    if (!f.take_profit.value || force) f.take_profit.value = br.take_profit;
    schedule();
  }
  $(".onchart").onclick = () => setOnChart(true);

  // ---- the journal's pre-trade plan (optional) ---------------------------------------------------
  function showPlan() {
    const has = !!ctx.planTrade;
    $(".jplan").hidden = !has;
    if (!has) return;
    $(".planbtn").textContent = plan?.journal_plan_id ? "Edit plan" : "Plan this trade";
    $(".plan-status").textContent = plan?.journal_plan_id ? "✓ Plan attached: it's saved with the order." : "";
  }
  $(".planbtn").onclick = async () => {
    const b = body();
    const est = lastPreview?.valid ? lastPreview : null;
    const r = await ctx.planTrade?.({
      symbol: b.symbol, side: b.side, quantity: b.quantity ?? est?.quantity ?? "",
      entry: b.limit_price ?? b.stop_price ?? est?.estimated_price ?? "",
      stop_loss: b.stop_loss ?? "", take_profit: b.take_profit ?? "",
      max_risk: est?.loss_at_stop ?? "", reward_risk: est?.risk_reward ?? "",
      plan_id: plan?.journal_plan_id ?? null,
    });
    if (r?.id) { plan = { ...(plan ?? {}), journal_plan_id: r.id }; showPlan(); }
  };
  /**
   * The entry line was dragged to `price`: pick the order type that waits for that price (limit
   * or stop; market at the current price) and move the SL / TP along with it, so the risk and
   * reward stay the same distance away.
   */
  function moveEntry(price) {
    const inst = ctx.instrument(), q = ctx.quote?.();
    if (el.hidden || !inst || !q) return;
    const old = entryPrice();
    const p = +price;
    if (!Number.isFinite(p) || p <= 0) return;
    if (f.type.value === "stop_limit") {
      // keep the type; the limit keeps its distance from the trigger
      const d = p - +f.stop_price.value;
      f.stop_price.value = fmtPrice(p, inst.precision);
      if (f.limit_price.value) f.limit_price.value = fmtPrice(+f.limit_price.value + d, inst.precision);
    } else {
      const t = entryTypeFor(side, fmtPrice(p, inst.precision), q.bid, q.ask);
      f.type.value = t;
      if (t === "limit") f.limit_price.value = fmtPrice(p, inst.precision);
      if (t === "stop") f.stop_price.value = fmtPrice(p, inst.precision);
    }
    const d = old === null || old === "" ? 0 : p - +old;
    for (const k of ["stop_loss", "take_profit"]) {
      if (f[k].value.trim() && d) f[k].value = fmtPrice(+f[k].value + d, inst.precision);
    }
    schedule();
  }
  /** After a side or entry change: if the stop or target is now on the wrong side, start them again. */
  function fixBracket() {
    const e = entryPrice();
    if (e === null || e === undefined || e === "") return;
    const sl = f.stop_loss.value.trim(), tp = f.take_profit.value.trim();
    if (!sl && !tp) return;
    if (wrongSide("stop_loss", side, e, sl) || wrongSide("take_profit", side, e, tp)) setOnChart(true);
  }

  return {
    el, open, close,
    get open_() { return !el.hidden; },
    setQuote(q) { if (!q) return; $(".bid").textContent = q.bid; $(".ask").textContent = q.ask; $(".spr").textContent = q.spread; },
    refresh() { if (!el.hidden) recheck(); },
    /** The order being prepared, for the chart's draft lines (null when the ticket is closed). */
    draft() {
      if (el.hidden) return null;
      const fld = entryField();
      return { side, type: f.type.value, quantity: f.sizing.value === "qty" ? f.quantity.value.trim() : null, entryField: fld,
        entry: fld ? f[fld].value.trim() : "", marketPrice: fld ? null : entryPrice(),
        stop_loss: f.stop_loss.value.trim(), take_profit: f.take_profit.value.trim() };
    },
    get preview() { return lastPreview; },
    /** The journal plan attached to the order being prepared (null if none). */
    get planId() { return plan?.journal_plan_id ?? null; },
    /** The Buy / Sell badge on the chart: the same as pressing the ticket's button. */
    submitNow() {
      if (el.hidden) return;
      if (!lastPreview?.valid) { ctx.say?.(lastPreview?.message ? `Can't place this order: ${lastPreview.message}` : "Still checking this order with the server…", "warn"); return; }
      submit({ preventDefault() {} });
    },
    /** Where the stop / target may go: the entry price the clamp uses, and the side. */
    bounds() { return el.hidden ? null : { side, entry: entryPrice() }; },
    /** A draft line was dragged on the chart: put the price in the ticket and re-check it. */
    setField(name, value) {
      if (name === "entry") { moveEntry(value); return; }
      if (el.hidden || !f[name]) return;
      const inst = ctx.instrument(), e = entryPrice();
      if ((name === "stop_loss" || name === "take_profit") && value !== "" && inst && e !== null && e !== "") {
        // A buy's stop stays below the entry and its target above (a sell: the other way round).
        value = fmtPrice(keepSide(name, side, e, value, inst.tick_size), inst.precision);
      }
      f[name].value = value;
      if (name === "stop_loss" && f.trail_mode.value) { /* a dragged stop is a fixed stop */ f.trail_mode.value = ""; }
      schedule();
    },
  };
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
