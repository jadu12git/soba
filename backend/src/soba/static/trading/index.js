// Trading: the one function the page calls. It connects the pieces:
//
//   client.js       the brokerage API, the guest token and your practice accounts (localStorage)
//   model.js        pure helpers: formatting, the page's copy of the account, chart lines, tables
//   ticket.js       the order ticket (estimates come from the server's preview)
//   chart-layer.js  position / order lines you can drag, and fill markers
//   panel.js        the trading panel under the chart
//   history.js      the Performance tab and the order detail view
//   coach.js        Learning Assist: pre-trade review, post-trade review, journal, practice rules
//
//   import { addTrading } from "/static/trading/index.js";
//   const trading = addTrading(chart, LC, {
//     wrap, chartEl, panelHost, quickHost,      // where things go
//     getSeries, getChartKind, getTimeframe,    // the chart
//     getMarket, getSymbol,                     // what you're looking at
//     send,                                     // send a message on the page's WebSocket
//   });
//   trading.onWsOpen();          // after the WebSocket (re)connects
//   trading.onMessage(m);        // every WebSocket message; returns true if it was ours
//   trading.onQuote(q);          // the latest quote of the selected instrument
//   trading.refresh();           // after a market, instrument, timeframe or chart type change
//   trading.prepareOrder(plan);  // from the Long / Short position tool
//
// All money comes from the server. If the page and the server ever disagree, the server wins:
// a missing event (gap in the account's sequence numbers) makes the page fetch a fresh snapshot.
// After a reconnect or a gap the page also asks for the events it missed (/events?after=) and
// tells you the important ones ("While you were away: stop loss filled ...").

import { createClient } from "./client.js";
import { emptyAccount, applySnapshot, noteEvent, eventMessage, describeOrder, fmtMoney, catchUp, barRange } from "./model.js";
import { createTicket, esc } from "./ticket.js";
import { createDepthLadder } from "./depth.js";
import { PILL_CSS } from "./order-pills.js";
import { createChartLayer } from "./chart-layer.js";
import { createPanel } from "./panel.js";
import { orderDetailHtml } from "./history.js";
import { tradeReview, tradeReviewHtml, loadJournal, saveJournalEntry, riskRulesHtml, parseRiskRules } from "./coach.js";

const GUIDES = {
  market: "Market order: fills at the next available price (buys at the ask, sells at the bid). The fill can differ from the price you see now.",
  limit: "Limit order: fills only at your price or better (a buy at or below it, a sell at or above it). It may never fill if the market doesn't get there.",
  stop: "Stop order: waits until the price reaches your trigger, then fills at the next available price, which can be worse than the trigger after a jump.",
  stop_limit: "Stop limit: when the trigger is reached it becomes a limit order at your limit price. If the market runs past the limit, it can stay unfilled.",
};

export function addTrading(chart, LC, opts) {
  injectCss();
  const client = createClient();
  let st = emptyAccount();
  let account = null;          // { id, market }
  let quote = null;
  let shownKey = null;         // market:symbol the ticket and quote belong to
  let subId = null, subSeq = 0;
  const symbol = () => opts.getSymbol();
  const instruments = {};      // market -> symbol -> spec
  const instrument = () => instruments[opts.getMarket()]?.[symbol()] ?? null;
  const accountId = () => (account && account.market === opts.getMarket() ? account.id : null);

  // ---- notifications ---------------------------------------------------------------------------
  const toasts = document.createElement("div");
  toasts.className = "trd-toasts";
  toasts.setAttribute("role", "status");
  toasts.setAttribute("aria-live", "polite");
  opts.wrap.appendChild(toasts);
  function say(text, level = "info") {
    const t = document.createElement("div");
    t.className = `trd-toast ${level}`;
    t.textContent = text;
    toasts.appendChild(t);
    setTimeout(() => t.remove(), level === "warn" ? 9000 : 5000);
    while (toasts.children.length > 4) toasts.firstChild.remove();
  }

  // ---- small dialogs (in the page: no browser pop-ups) ----------------------------------------
  function dialog(html, onOk, okLabel = "OK") {
    const back = document.createElement("div");
    back.className = "trd-modal";
    back.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}<div class="btns"><button type="button" class="cancel">Cancel</button><button type="button" class="ok">${esc(okLabel)}</button></div></div>`;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.querySelector(".cancel").onclick = close;
    back.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    back.querySelector(".ok").onclick = async () => {
      try { await onOk(back); close(); }
      catch (e) { const p = back.querySelector(".err") ?? back.querySelector(".box").appendChild(Object.assign(document.createElement("p"), { className: "err" })); p.textContent = e.message; }
    };
    (back.querySelector("input") ?? back.querySelector(".ok")).focus();
    return back;
  }
  const confirmBox = (text, okLabel, fn) => dialog(`<p>${esc(text)}</p>`, fn, okLabel);
  function infoBox(html) {
    const back = dialog(html, () => {}, "Close");
    back.querySelector(".cancel").remove();
    back.querySelector(".box").classList.add("wide");
    return back;
  }

  // ---- pieces ------------------------------------------------------------------------------------
  const learning = () => {
    try { return JSON.parse(localStorage.getItem("soba.drawingPrefs.v1") ?? "{}").learning !== false; } catch { return true; }
  };
  let layer = null;   // created below; the ticket redraws its draft lines through it
  let book = null;    // the order book ladder inside the ticket (depth.js)
  const ticket = createTicket(opts.wrap, {
    client, symbol, instrument, accountId, learning,
    guide: (t) => GUIDES[t] ?? "",
    simNow: () => quote?.t ?? null,
    quote: () => quote,
    say: (text, level) => say(text, level),
    challengeReview: opts.challengeReview ?? null,
    accountLabel: opts.accountLabel ?? null,
    planTrade: opts.planTrade ? (d) => opts.planTrade({ ...d, accountId: accountId() }) : null,
    beforeSubmit: opts.beforeSubmit ? (b) => opts.beforeSubmit({ ...b, accountId: accountId() }) : null,
    // How far prices typically move per bar on the chart you're looking at (for default SL/TP).
    range: () => { try { return barRange(opts.getSeries()?.data?.() ?? []); } catch { return null; } },
    onChange: () => {
      layer?.render();
      const d = ticket?.draft(), p = ticket?.preview;
      book?.markUse(d?.side, p?.valid ? p.book_levels ?? 0 : 0);
    },
  });
  book = createDepthLadder(ticket.el.querySelector(".book-slot"), {
    load: () => client.depth(opts.getMarket(), symbol()),
  });
  layer = createChartLayer(chart, LC, {
    wrap: opts.wrap, chartEl: opts.chartEl,
    getSeries: opts.getSeries, getChartKind: opts.getChartKind, getTimeframe: opts.getTimeframe,
    symbol, instrument, state: () => st, prefs: () => client.prefs, say,
    draft: () => ticket.draft(),
    draftPreview: () => ticket.preview,
    onDraftDrag: (field, price) => ticket.setField(field, price),
    draftBounds: () => ticket.bounds(),
    onPillAction: (line, action) => { if (action === "submit") ticket.submitNow(); },
    pillObstacles: () => [...opts.wrap.querySelectorAll(".trd-quick")],
    onPillCancel: (line) => pillCancel(line).catch((err) => say(`Not done: ${err.message}`, "warn")),
    onDragRequest: async (req) => {
      const aid = accountId();
      if (!req || !aid) throw new Error("not connected");
      if (req.kind === "protection") await client.protect(aid, req.positionId, req.body);
      else await client.modify(aid, req.orderId, req.body);
      await resync();
    },
  });
  /** The (–) button on a chart pill: remove a draft stop/target, cancel an order, close a position. */
  async function pillCancel(line) {
    if (line.kind === "draft_entry") { ticket.close(); return; }
    if (line.kind === "draft_sl" || line.kind === "draft_tp") { ticket.setField(line.field, ""); return; }
    const aid = accountId();
    if (!aid) throw new Error("not connected");
    if (line.kind === "stop_loss" || line.kind === "take_profit") {
      await client.protect(aid, line.ref.position_id, { [line.kind]: null });
      say(line.kind === "stop_loss" ? "Stop loss removed." : "Take profit removed.");
    } else if (line.kind === "pending") {
      await client.cancel(aid, line.ref.id);
      say("Order cancelled.");
    } else if (line.kind === "position") {
      const p = line.ref;
      confirmBox(`Close your ${p.direction} ${p.quantity} ${p.symbol} at the market price now?`, "Close position", async () => {
        try { await client.close(aid, p.id); say(`Close order sent for ${p.symbol}.`); await resync(); }
        catch (err) { say(`Not closed: ${err.message}`, "warn"); }
      });
      return;
    }
    await resync();
  }
  const panel = createPanel(opts.panelHost, {
    client, accountId, state: () => st,
    onResize: () => opts.onResize?.(),
    confirm: confirmBox,
    action: (act, id) => action(act, id),
    closeAll: async () => { await client.closeAll(accountId()); say("Close orders sent for all positions."); },
    resetDialog: () => resetDialog(),
    orderDetail: (id) => orderDetail(id),
    journal: () => opts.reviewedPositions?.() ?? loadJournal(),
    reviewTrade: (t, done) => (opts.openReview ? opts.openReview(t) : reviewTrade(t, done)),
    riskDialog: () => riskDialog(),
    downloadCsv: async (period) => {
      const r = await fetch(`/v1/accounts/${accountId()}/trades.csv?period=${encodeURIComponent(period || st.account?.period_id || "")}`, { headers: { Authorization: `Bearer ${client.token}` } });
      const blob = await r.blob();
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `soba-trades-${accountId()}.csv` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  });

  // ---- reset and order detail ----------------------------------------------------------------
  const LEVERAGES = [1, 2, 5, 10, 20, 50, 100];   // the server's choices (broker/service.py)
  function resetDialog() {
    const a = st.account;
    if (!a) return;
    dialog(`<h3>Reset practice account</h3>
      <p>Open positions close at the latest price, pending orders are cancelled, and you start a new period with fresh virtual money. Your old trades stay in the history (pick the period in the panel).</p>
      <label>Starting balance (${esc(a.currency ?? "USD")}) <input name="bal" value="${esc(String(+a.initial_balance))}" inputmode="decimal"></label>
      <label>Leverage <select name="lev">${LEVERAGES.map((l) => `<option value="${l}"${l === +a.leverage ? " selected" : ""}>1:${l}</option>`).join("")}</select></label>
      <p class="hint">Between 100 and 10,000,000. Higher leverage needs less margin per trade, so losses can grow faster.</p>`, async (box) => {
      const bal = box.querySelector("[name=bal]").value.trim().replaceAll(",", "");
      const lev = +box.querySelector("[name=lev]").value;
      const snap = await client.reset(accountId(), { initial_balance: bal, leverage: lev });
      st = applySnapshot(st, snap); layer.setExecutions([]); panel.periodsChanged(); renderAll();
      say("Practice account reset. Your earlier trades are kept in the archived period.");
    }, "Reset");
  }
  function reviewTrade(t, done) {
    if (!t) return;
    const box = dialog(tradeReviewHtml(t, tradeReview(t), loadJournal()[t.id]), (b) => {
      saveJournalEntry(t.id, { note: b.querySelector("[name=note]").value, rating: b.querySelector("[name=rating]").value });
      done?.();
    }, "Save to journal");
    box.querySelector(".box").classList.add("wide");
  }
  function riskDialog() {
    const a = st.account;
    if (!a) return;
    dialog(riskRulesHtml(a.risk_settings ?? {}), async (box) => {
      const values = {};
      for (const i of box.querySelectorAll("input")) values[i.name] = i.type === "checkbox" ? i.checked : i.value;
      const summary = await client.riskSettings(accountId(), parseRiskRules(values));
      st = { ...st, account: { ...st.account, ...summary } };
      renderAll();
      say("Practice rules saved.");
    }, "Save");
  }
  async function orderDetail(id) {
    const aid = accountId();
    if (!aid) return;
    try { infoBox(orderDetailHtml(await client.req("GET", `/v1/accounts/${aid}/orders/${encodeURIComponent(id)}`))); }
    catch (e) { say(e.message, "warn"); }
  }

  // ---- Buy / Sell on the chart ---------------------------------------------------------------
  const quick = document.createElement("div");
  quick.className = "trd-quick";
  quick.setAttribute("role", "group");
  quick.setAttribute("aria-label", "Quick trade (simulated)");
  quick.innerHTML = `
    <button type="button" class="q sell" aria-label="Sell at the bid"><span>Sell</span><b class="bid">–</b></button>
    <div class="mid"><input class="qty" inputmode="decimal" aria-label="Quantity for quick trades"><small class="spr" title="Spread (ask - bid)">–</small></div>
    <button type="button" class="q buy" aria-label="Buy at the ask"><span>Buy</span><b class="ask">–</b></button>
    <label class="oc" title="One-click trading: a click sends a market order straight away"><input type="checkbox"> 1-click</label>`;
  (opts.quickHost ?? opts.wrap).appendChild(quick);
  for (const ev of ["pointerdown", "mousedown", "touchstart", "dblclick", "keydown"]) quick.addEventListener(ev, (e) => e.stopPropagation());
  const qtyIn = quick.querySelector(".qty");
  const oc = quick.querySelector(".oc input");
  let quickBusy = false;
  oc.checked = !!client.prefs.oneClick;
  oc.onchange = () => {
    if (!oc.checked) { client.setPrefs({ oneClick: false }); say("One-click trading is off."); return; }
    oc.checked = false;
    confirmBox("Turn on one-click trading? From now on, one click on Buy or Sell sends a market order straight away, with no ticket and no second check. It's still simulated, and the server still checks margin and your risk rules. You can turn it off at any time.", "Turn on", () => {
      client.setPrefs({ oneClick: true, oneClickAck: true }); oc.checked = true; say("One-click trading is on.");
    });
  };
  qtyIn.addEventListener("change", () => client.setPrefs({ quickQty: { ...client.prefs.quickQty, [symbol()]: qtyIn.value.trim() } }));
  for (const b of quick.querySelectorAll(".q")) {
    b.onclick = async () => {
      const side = b.classList.contains("buy") ? "buy" : "sell";
      const qty = qtyIn.value.trim();
      if (!client.prefs.oneClick) { ticket.open({ side, type: "market", quantity: qty, source: "chart", bracket: client.prefs.chartBrackets !== false }); return; }
      if (quickBusy) return;   // a fast double click sends ONE order
      quickBusy = true; quick.classList.add("busy");
      try {
        const r = await client.submit(accountId(), { symbol: symbol(), side, type: "market", quantity: qty, source: "one_click" }, crypto.randomUUID?.() ?? String(Math.random()));
        if (r.order.status === "rejected") say(`Rejected: ${r.order.reject_message}`, "warn");
        else say(`${describeOrder(r.order)} sent.`);
      } catch (e) { say(e.message, "warn"); }
      finally { quickBusy = false; quick.classList.remove("busy"); }
    };
  }

  // ---- actions from the panel -------------------------------------------------------------------
  async function action(act, id) {
    const aid = accountId();
    const pos = st.positions.find((p) => p.id === id);
    const ord = st.orders.find((o) => o.id === id);
    try {
      if (act === "close" && pos) { await client.close(aid, id); say(`Close order sent for ${pos.symbol}.`); }
      else if (act === "half" && pos) {
        const step = +(instruments[opts.getMarket()]?.[pos.symbol]?.quantity_step ?? 1);
        const half = Math.floor(+pos.quantity / 2 / step) * step;
        if (half <= 0) throw new Error("The position is too small to halve.");
        const dec = String(step).split(".")[1]?.length ?? 0;
        await client.close(aid, id, half.toFixed(dec)); say(`Closing ${half.toFixed(dec)} of ${pos.quantity} ${pos.symbol}.`);
      } else if (act === "be" && pos) { await client.protect(aid, id, { stop_loss: "breakeven" }); say("Stop loss moved to the entry price."); }
      else if (act === "protect" && pos) {
        dialog(`<h3>Protect ${esc(pos.symbol)} ${esc(pos.direction)} ${esc(pos.quantity)}</h3>
          <p class="hint">Current ${pos.direction === "long" ? "bid" : "ask"}: ${esc(pos.mark_price)}. Leave a box empty to remove that level.</p>
          <label>Stop loss <input name="sl" value="${esc(pos.stop_loss ?? "")}" inputmode="decimal"></label>
          <label>Take profit <input name="tp" value="${esc(pos.take_profit ?? "")}" inputmode="decimal"></label>`, async (box) => {
          const sl = box.querySelector("[name=sl]").value.trim(), tp = box.querySelector("[name=tp]").value.trim();
          await client.protect(aid, id, { stop_loss: sl || null, take_profit: tp || null });
          say("Protection updated.");
        }, "Save");
        return;
      } else if (act === "cancel" && ord) { await client.cancel(aid, id); say("Order cancelled."); }
      else if (act === "modify" && ord) {
        dialog(`<h3>Modify ${esc(describeOrder(ord))}</h3>
          <label>Quantity <input name="q" value="${esc(ord.quantity)}" inputmode="decimal"></label>
          ${ord.limit_price ? `<label>Limit price <input name="l" value="${esc(ord.limit_price)}" inputmode="decimal"></label>` : ""}
          ${ord.stop_price ? `<label>Stop price <input name="s" value="${esc(ord.stop_price)}" inputmode="decimal"></label>` : ""}`, async (box) => {
          const v = (n) => box.querySelector(`[name=${n}]`)?.value.trim();
          const body = { quantity: v("q") };
          if (v("l")) body.limit_price = v("l");
          if (v("s")) body.stop_price = v("s");
          await client.modify(aid, id, body);
          say("Order modified.");
        }, "Save");
        return;
      }
    } catch (e) { say(e.message, "warn"); }
    await resync();
  }

  // ---- account connection ---------------------------------------------------------------------
  let connecting = null;   // one connection attempt at a time, or a first visit could open two accounts
  function connectAccount() {
    const market = opts.getMarket();
    if (!market) return Promise.resolve();
    if (connecting?.market === market) return connecting.p;
    const p = doConnect(market).finally(() => { if (connecting?.p === p) connecting = null; });
    connecting = { market, p };
    return p;
  }
  async function doConnect(market) {
    try {
      if (!instruments[market]) {
        const specs = await client.specs(market);
        instruments[market] = Object.fromEntries(specs.instruments.map((i) => [i.symbol, i]));
      }
      const snap = await client.ensureAccount(market);
      if (market !== opts.getMarket()) return;   // you switched market meanwhile
      account = { id: snap.account.id, market };
      st = applySnapshot(st, snap);
      renderAll();
      subscribeAccount();
      loadExecutions();
    } catch (e) {
      say(`Trading isn't available: ${e.message}`, "warn");
    }
  }
  function subscribeAccount() {
    if (!account || !client.token) return;
    if (subId) opts.send({ op: "unsubscribe", id: subId });
    subId = "acct" + (++subSeq);
    opts.send({ op: "subscribe", channel: "account", id: subId, account: account.id, token: client.token });
  }
  async function resync() {
    const aid = accountId();
    if (!aid) return;
    const before = st.eventSeq;
    try { st = applySnapshot(st, await client.snapshot(aid)); renderAll(); } catch { return; /* the next event or reconnect fixes it */ }
    caughtUp(aid, before, st.eventSeq);
  }
  // Tell the user what happened between `from` and `to` (events the page never received).
  async function caughtUp(aid, from, to) {
    if (!from || to <= from) return;
    try {
      const { events } = await client.list(aid, "events", `?after=${from}&limit=200`);
      const r = catchUp(events.filter((e) => e.seq <= to), 3, messageFor);
      for (const m of r.messages) if (client.prefs.notify || m.always) say(`While you were away: ${m.text}`, m.level);
      if (r.more && client.prefs.notify) say(`…and ${r.more} more. See Order history and Fills.`);
      if (r.fills) { loadExecutions(); panel.historyChanged(); }
    } catch { /* the snapshot is already correct; this is only a notice */ }
  }
  async function loadExecutions() {
    const aid = accountId();
    if (!aid) return;
    try { layer.setExecutions((await client.list(aid, "executions", `?limit=500&period=${encodeURIComponent(st.account?.period_id ?? "")}`)).executions); } catch { /* markers are optional */ }
  }

  // Another module can word its own events (a challenge's rules and phases); `always` marks the
  // ones that are shown even with trade notifications off.
  const messageFor = (ev) => opts.eventNotice?.(ev) ?? eventMessage(ev);

  let historyTimer = 0;
  function onEvent(ev) {
    const r = noteEvent(st, ev);
    if (r.duplicate) return;
    st = r.state;
    if (r.gap) { resync(); return; }   // something was missed: the server's snapshot is the truth
    if (ev.type === "execution") layer.addExecution(ev.data);
    try { opts.onAccountEvent?.(ev, accountId()); } catch { /* the journal must never break trading */ }
    const m = messageFor(ev);
    if (m && (client.prefs.notify || m.always)) {
      say(ev.type === "trade.closed" && learning() ? `${m.text}. Review it in the Trades tab.` : m.text, m.level);
    }
    if (["execution", "ledger", "order", "account.reset"].includes(ev.type)) {
      clearTimeout(historyTimer);
      historyTimer = setTimeout(() => panel.historyChanged(), 400);
    }
  }

  function renderAll() {
    opts.onAccount?.(st.account);
    layer.render();
    panel.render();
    ticket.refresh();
    const inst = instrument();
    if (inst && document.activeElement !== qtyIn) qtyIn.value = client.prefs.quickQty?.[symbol()] ?? inst.min_quantity;
  }

  // ---- other tabs: settings changed there apply here too ---------------------------------------
  window.addEventListener("storage", (e) => {
    if (e.key !== "soba.trading.v1") return;
    client.reload?.();
    oc.checked = !!client.prefs.oneClick;
    renderAll();
  });

  // ---- keyboard: Shift+B buy ticket, Shift+S sell ticket ------------------------------------------
  window.addEventListener("keydown", (e) => {
    if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.code === "KeyB") { e.preventDefault(); ticket.open({ side: "buy" }); }
    else if (e.code === "KeyS") { e.preventDefault(); ticket.open({ side: "sell" }); }
  });

  return {
    onWsOpen() { subId = null; if (account && account.market === opts.getMarket()) subscribeAccount(); else connectAccount(); },
    /** Returns true if the message belonged to trading. */
    onMessage(m) {
      if (!subId || m.id !== subId) return false;
      if (m.type === "snapshot") {
        const before = st.account?.id === m.account?.id ? st.eventSeq : 0;
        st = applySnapshot(st, m); renderAll();
        caughtUp(accountId(), before, st.eventSeq);   // after a reconnect: what did we miss?
      }
      else if (m.type === "account_event") onEvent(m.event);
      else if (m.type === "account") {
        // A live summary: authoritative positions, orders and numbers.
        if ((m.event_seq ?? 0) >= st.eventSeq) st = { ...applySnapshot(st, m), eventSeq: Math.max(st.eventSeq, m.event_seq ?? 0) };
        renderAll();
      } else if (m.type === "error") say(`Account updates: ${m.message}`, "warn");
      return true;
    },
    onQuote(q) {
      quote = q;
      quick.querySelector(".bid").textContent = q.bid;
      quick.querySelector(".ask").textContent = q.ask;
      quick.querySelector(".spr").textContent = q.spread;
      ticket.setQuote(q);
      if (!ticket.el.hidden) {
        book.onQuote(q);
        if (!ticket.draft()?.entryField) layer.render();   // a market order's entry follows the price
      }
    },
    refresh() {
      book.clear();
      // Another instrument: an order being prepared for the old one must not carry over (its
      // prices belong to the old instrument), and the old quote is not this instrument's price.
      const key = `${opts.getMarket()}:${symbol()}`;
      if (key !== shownKey) {
        shownKey = key;
        quote = null;
        for (const c of [".bid", ".ask", ".spr"]) quick.querySelector(c).textContent = "—";
        if (!ticket.el.hidden) ticket.close();
      }
      if (!account || account.market !== opts.getMarket()) { st = emptyAccount(); connectAccount(); }
      else { renderAll(); loadExecutions(); }
    },
    /** "Prepare order" from a Long / Short position drawing: fills the ticket, never sends. */
    prepareOrder(plan) {
      const q = quote;
      const long = plan.side === "long";
      const entry = +plan.entry;
      let type = "limit", note = "Prepared from your position drawing. Check it, then submit yourself.";
      if (q) {
        const ask = +q.ask, bid = +q.bid;
        // A long below the ask is a buy limit; above it, a buy stop. Mirror image for shorts.
        if (long ? entry >= ask : entry <= bid) { type = "stop"; note = `Your planned entry is ${long ? "above the ask" : "below the bid"}, so this is a stop order that waits for the price to get there.`; }
        if (long ? entry === ask : entry === bid) { type = "market"; note = "Your planned entry is the current price, so this is a market order."; }
      }
      const inst = instrument();
      const p = (x) => (x === null || x === undefined ? undefined : (+x).toFixed(inst?.precision ?? 2));
      ticket.open({
        side: long ? "buy" : "sell", type, source: "position_tool",
        limit_price: type === "limit" ? p(entry) : undefined,
        stop_price: type === "stop" ? p(entry) : undefined,
        stop_loss: p(plan.stop), take_profit: p(plan.target),
        quantity: plan.qty > 0 ? String(plan.qty) : undefined,
        plan: { from: "position_tool", entry: p(entry), stop_loss: p(plan.stop), take_profit: p(plan.target), planned_loss: plan.loss ? plan.loss.toFixed(2) : null },
        note,
      });
    },
    get state() { return st; },
    /** The practice account of the market on screen (null while connecting). */
    get accountId() { return accountId(); },
    say,
    /** Market Watch: show the positions or orders tab underneath the chart. */
    showTab(k) { panel.showTab(k); },
    /** Open the order ticket (never sends anything by itself). */
    openTicket(side = "buy") { ticket.open({ side }); },
    client,
  };
}

const CSS = `
.trd-quick{position:absolute;top:8px;right:70px;z-index:6;display:flex;align-items:stretch;gap:4px;background:rgba(23,26,33,.92);border:1px solid #2e3442;border-radius:8px;padding:4px;font-variant-numeric:tabular-nums}
.trd-quick .q{display:flex;flex-direction:column;align-items:center;min-width:78px;padding:3px 10px;border-radius:6px;border:1px solid transparent;color:#fff;cursor:pointer;font:inherit}
.trd-quick .q span{font-size:10px;text-transform:uppercase;letter-spacing:.06em}
.trd-quick .q b{font-size:14px}
.trd-quick .sell{background:#b23a37}.trd-quick .buy{background:#1a7068}
.trd-quick .q:focus-visible,.trd-ticket :focus-visible,.trd-panel :focus-visible{outline:2px solid #ff7a1a;outline-offset:1px}
.trd-quick .mid{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
.trd-quick .qty{width:72px;text-align:center;background:#0f1115;color:#e6e8eb;border:1px solid #2e3442;border-radius:4px;padding:2px}
.trd-quick .spr{color:#8b93a1;font-size:11px}
.trd-quick .oc{white-space:nowrap;display:flex;align-items:center;gap:4px;color:#8b93a1;font-size:11px;padding:0 4px;cursor:pointer}
.trd-quick.busy .q{opacity:.6;pointer-events:none}
.trd-ticket{position:absolute;top:8px;left:8px;bottom:8px;z-index:8;width:300px;overflow:auto;background:#171a21;border:1px solid #2e3442;border-radius:10px;padding:10px 12px;box-shadow:0 8px 30px rgba(0,0,0,.45);font-size:13px}
.trd-ticket header{display:flex;flex-wrap:nowrap;padding:0 0 6px;justify-content:space-between;align-items:center}
.trd-ticket h2{font-size:15px;margin:0}.trd-ticket h2 small{color:#8b93a1;font-weight:400}
.trd-ticket .x{background:none;border:0;font-size:20px;color:#8b93a1;cursor:pointer}
.trd-ticket .quote{display:flex;justify-content:space-between;margin:8px 0;font-variant-numeric:tabular-nums;text-align:center}
.trd-ticket .quote span{display:block;font-size:10px;color:#8b93a1;text-transform:uppercase}
.trd-ticket .sides{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px}
.trd-ticket .side{padding:8px;border-radius:6px;border:1px solid #2e3442;background:#222733;color:#e6e8eb;font-weight:600;cursor:pointer}
.trd-ticket .side.sell[aria-pressed=true]{background:#b23a37;border-color:#b23a37}
.trd-ticket .side.buy[aria-pressed=true]{background:#1a7068;border-color:#1a7068}
.trd-ticket form{display:flex;flex-direction:column;gap:6px}
.trd-ticket label{display:flex;flex-direction:column;gap:2px;color:#c9ced6}
.trd-ticket label .unit{color:#8b93a1;font-size:11px}
.trd-ticket input,.trd-ticket select,.trd-modal input{background:#0f1115;color:#e6e8eb;border:1px solid #2e3442;border-radius:5px;padding:5px 7px;font:inherit}
.trd-ticket fieldset{border:1px solid #2e3442;border-radius:6px;display:flex;flex-direction:column;gap:6px;padding:6px 8px}
.trd-ticket legend{color:#8b93a1;font-size:12px}
.trd-ticket .guide{margin:0;padding:6px 8px;border-left:3px solid #ff7a1a;background:rgba(255,122,26,.08);color:#e6e8eb;font-size:12px}
.trd-ticket .est{background:#0f1115;border-radius:6px;padding:6px 8px}
.trd-book{margin:0 0 8px;font-size:11px}.trd-book summary{cursor:pointer;color:#c9d1d9}.trd-book summary small{color:#8b93a1}
.trd-book table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;margin-top:4px}
.trd-book th{font-weight:400;color:#8b93a1;text-align:right;padding:1px 4px}.trd-book th:first-child,.trd-book td:first-child{text-align:left}
.trd-book td{text-align:right;padding:1px 4px}
.trd-book tr.ask{background:linear-gradient(to left,rgba(242,54,69,.18) var(--w),transparent var(--w));color:#f7a1a8}
.trd-book tr.bid{background:linear-gradient(to left,rgba(38,166,154,.18) var(--w),transparent var(--w));color:#8fd8cf}
.trd-book tr.used td{outline:1px solid #ff7a1a;outline-offset:-1px;color:#fff}
.trd-book tr.mid td{text-align:center;color:#8b93a1;font-size:10px}.trd-book .empty{text-align:center;color:#8b93a1}
.trd-book .note{margin:4px 0 0;color:#8b93a1}
.trd-ticket .est h3{margin:0 0 4px;font-size:12px}.trd-ticket .est h3 small{color:#8b93a1;font-weight:400}
.trd-ticket dl{margin:0;display:grid;gap:2px}.trd-ticket dl div{display:flex;justify-content:space-between;gap:8px}
.trd-ticket dt{color:#8b93a1}.trd-ticket dd{margin:0;font-variant-numeric:tabular-nums}
.trd-ticket .warn{margin:6px 0 0;padding-left:18px;color:#f5b942;font-size:12px}
.trd-ticket .bad{color:#ff8a80;margin:0}.trd-ticket .ok{color:#8fd6c9}
.trd-ticket .go{padding:9px;border-radius:6px;border:0;color:#fff;font-weight:700;cursor:pointer}
.trd-ticket .go.buy{background:#1a7068}.trd-ticket .go.sell{background:#b23a37}.trd-ticket .go:disabled{opacity:.5;cursor:not-allowed}
.trd-ticket .result{margin:0;font-size:12px;min-height:1em}
.trd-ticket .jplan{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
.trd-ticket .planbtn{background:none;border:1px solid #ff7a1a;color:#ffb27a;border-radius:5px;padding:2px 8px;font:inherit;cursor:pointer}
.trd-ticket .plan-status{color:#8fd6c9}
.trd-toasts{position:absolute;right:64px;bottom:34px;z-index:9;display:flex;flex-direction:column;gap:6px;max-width:340px;pointer-events:none}
.trd-toast{background:#222733;border:1px solid #2e3442;border-left:3px solid #ff7a1a;border-radius:6px;padding:6px 10px;font-size:12px;color:#e6e8eb}
.trd-toast.warn{border-left-color:#ef5350}
.trd-modal{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:50;display:flex;align-items:center;justify-content:center}
.trd-modal .box{background:#171a21;border:1px solid #2e3442;border-radius:10px;padding:14px 16px;max-width:420px;display:flex;flex-direction:column;gap:8px}
.trd-modal h3{margin:0;font-size:15px}.trd-modal p{margin:0}.trd-modal .hint{color:#8b93a1;font-size:12px}
.trd-modal label{display:flex;flex-direction:column;gap:2px}
.trd-modal .btns{display:flex;justify-content:flex-end;gap:8px}.trd-modal .ok{background:#ff7a1a;color:#1b1b1b;border-color:#ff7a1a;font-weight:600}
.trd-modal .err{color:#ff8a80}
.trd-ticket legend{display:flex;align-items:center;gap:8px;width:100%}
.trd-ticket legend .onchart{margin-left:auto;background:none;border:1px solid #ff7a1a;color:#ffb27a;border-radius:5px;padding:1px 7px;font:inherit;font-size:11px;cursor:pointer}
.trd-ticket .review{border:1px solid #2e3442;border-radius:8px;padding:6px 8px;margin-top:6px}
.trd-ticket .review h4{margin:0 0 4px;font-size:12px;display:flex;gap:6px;align-items:center}
.trd-ticket .review ul,.trd-modal ul.coach{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px;font-size:12px}
.trd-ticket .review li.ok span{color:#26a69a}.trd-ticket .review li.warn span{color:#ff7a1a;font-weight:700}
.trd-ticket .review .tag,.trd-modal .tag{font-size:10px;padding:1px 6px;border-radius:9px;font-weight:600}
.trd-ticket .review .tag.warn{background:rgba(255,122,26,.18);color:#ffb27a}.trd-ticket .review .tag.ok{background:rgba(38,166,154,.18);color:#7fd8cf}
.trd-modal ul.coach li{padding-left:10px;border-left:3px solid #4a5160}.trd-modal ul.coach li.ok{border-color:#26a69a}.trd-modal ul.coach li.warn{border-color:#ff7a1a}.trd-modal ul.coach li.info{border-color:#5c8dff}
.trd-modal textarea{background:#0f1115;color:#e6e8eb;border:1px solid #2e3442;border-radius:5px;padding:5px 7px;font:inherit;resize:vertical}
.trd-modal label.chk{flex-direction:row;align-items:center;gap:6px}
.trd-modal select{background:#0f1115;color:#e6e8eb;border:1px solid #2e3442;border-radius:5px;padding:5px 7px;font:inherit}
.trd-modal .box.wide{max-width:min(620px,94vw);max-height:86vh;overflow:auto}
.trd-modal h4{margin:6px 0 0;font-size:13px;color:#c9ced6}
.trd-modal dl.detail{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px 12px;margin:0}
.trd-modal dl.detail dt{color:#8b93a1;font-size:11px}.trd-modal dl.detail dd{margin:0}
.trd-modal ol.steps{margin:0;padding-left:18px}.trd-modal ol.steps .t{color:#8b93a1;font-variant-numeric:tabular-nums}
.trd-modal table{border-collapse:collapse;font-size:12px}.trd-modal th,.trd-modal td{padding:3px 8px;text-align:left;border-bottom:1px solid #252a35}
.trd-modal .note{color:#8b93a1;font-size:12px}
.trd-panel button.link{background:none;border:0;padding:0;color:#ffa25c;text-decoration:underline;cursor:pointer;font:inherit}
.trd-panel .period{background:#0f1115;color:#e6e8eb;border:1px solid #2e3442;border-radius:5px;padding:3px 6px;font:inherit}
.trd-panel .archived{margin:0 0 6px;padding:5px 8px;border-radius:6px;background:rgba(255,122,26,.12);color:#ffc69c}
.trd-panel .perf{display:flex;flex-wrap:wrap;gap:12px 18px;align-items:flex-start;padding:8px 12px}
.trd-panel .perf .curve{margin:0;display:flex;flex-direction:column;gap:2px}
.trd-panel .perf .curve svg{background:#12151b;border:1px solid #252a35;border-radius:6px;max-width:100%;height:auto}
.trd-panel .perf .curve path{fill:none;stroke-width:1.6}.trd-panel .perf .curve path.up{stroke:#26a69a}.trd-panel .perf .curve path.down{stroke:#ef5350}
.trd-panel .perf .curve .base{stroke:#ff7a1a;stroke-dasharray:3 3;stroke-width:1;opacity:.7}
.trd-panel .perf figcaption{color:#8b93a1;font-size:11px}
.trd-panel .perf .summary{flex:1 1 420px;margin:0}
.trd-panel .perf .split{display:flex;gap:18px;flex-wrap:wrap}.trd-panel .perf h4{margin:0 0 4px;font-size:12px;color:#c9ced6}
.trd-panel .perf ul.exits{margin:0;padding-left:16px}
.trd-panel .perf .note{flex-basis:100%;margin:0;color:#8b93a1;font-size:11px}
.trd-panel{--h:240px;height:var(--h);display:flex;flex-direction:column;background:#171a21;border-top:1px solid #2e3442;min-height:0;position:relative}
.trd-panel.collapsed{height:auto}.trd-panel.collapsed .body{display:none}
.trd-panel .grip{position:absolute;top:-4px;left:0;right:0;height:8px;cursor:ns-resize;z-index:2}
.trd-panel .bar{display:flex;align-items:center;gap:8px;padding:4px 8px;border-bottom:1px solid #222733;flex-wrap:wrap}
.trd-panel .tabs{display:flex;gap:2px;overflow-x:auto}
.trd-panel [role=tab]{background:none;border:0;border-bottom:2px solid transparent;border-radius:0;padding:5px 8px;color:#8b93a1;cursor:pointer;white-space:nowrap}
.trd-panel [role=tab][aria-selected=true]{color:#e6e8eb;border-bottom-color:#ff7a1a}
.trd-panel .acct{margin-left:auto;font-size:12px;color:#c9ced6;display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.trd-panel .tag{background:#222733;border-radius:4px;padding:1px 5px;color:#8b93a1;font-size:11px}.trd-panel .tag.warn{background:#5a1f1e;color:#ffb4ab}
.trd-panel .q{width:120px;padding:3px 6px}
.trd-panel .tool{padding:3px 8px;font-size:12px}
.trd-panel .body{flex:1;overflow:auto;min-height:0}
.trd-panel table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
.trd-panel th{position:sticky;top:0;background:#171a21;text-align:left}
.trd-panel th button{background:none;border:0;padding:4px 6px;color:#8b93a1;font:inherit;cursor:pointer;white-space:nowrap}
.trd-panel td{padding:3px 6px;border-top:1px solid #222733;white-space:nowrap}
.trd-panel td.act button{padding:2px 6px;font-size:11px;margin-right:3px}
.trd-panel .pnl.profit{color:#4cc3b5}.trd-panel .pnl.loss{color:#ff7a75}
.trd-panel .dir.long,.trd-panel .dir.buy{color:#4cc3b5}.trd-panel .dir.short,.trd-panel .dir.sell{color:#ff7a75}
.trd-panel .empty{color:#8b93a1;padding:12px}
.trd-panel .summary{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px 16px;margin:8px 12px}
.trd-panel .summary dt{color:#8b93a1;font-size:11px}.trd-panel .summary dd{margin:0;font-size:14px}.trd-panel .summary small{color:#8b93a1;font-size:11px}
.trd-panel .note{margin:4px 12px;color:#8b93a1;font-size:12px}
.trd-panel .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@media (max-width:700px){
  .trd-ticket{left:4px;right:4px;width:auto;top:42%;bottom:4px}
  .trd-quick{top:auto;bottom:40px;right:auto;left:50%;transform:translateX(-50%)}
  .trd-quick .q{min-width:64px;padding:6px 8px}
  .trd-panel .acct{margin-left:0;width:100%}
  .trd-toasts{left:8px;right:8px;max-width:none}
}
`;

function injectCss() {
  if (document.getElementById("trading-css")) return;
  const s = document.createElement("style");
  s.id = "trading-css";
  s.textContent = CSS + PILL_CSS;
  document.head.appendChild(s);
}
