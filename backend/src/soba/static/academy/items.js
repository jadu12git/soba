// Interactive lesson items: questions, chart and calculation exercises, reflections and
// calculators. Each widget sends only the learner's choice to the server and shows the server's
// result: verdict, the criteria met or missed, and (once earned) the explanation.

import { createEduChart } from "./chart.js";
import {
  esc, md, questionAnswer, answerReady, move, submission, readyToSubmit, CALCULATORS, LAB_SYMBOLS, eventText,
} from "./model.js";

const KIND = {
  single: "Multiple choice", multi: "Choose all that apply", truefalse: "True or false", numeric: "Numeric answer",
  ordering: "Put in order", matching: "Match the pairs",
};

export function resultHtml(r) {
  if (!r) return "";
  const ok = r.passed;
  const crit = (r.criteria ?? []).filter((c) => c.label);
  return `<div class="ac-fb ${ok ? "ok" : "no"}" role="status">
    <div class="v"><span aria-hidden="true">${ok ? "✓" : "✗"}</span> ${ok ? "Correct" : r.score > 0 ? `Partly right (${Math.round(r.score * 100)}%)` : "Not yet"}</div>
    ${r.submitted ? `<div class="jr-small jr-muted">${esc(r.submitted)}</div>` : ""}
    ${r.feedback ? `<div>${esc(r.feedback)}</div>` : ""}
    ${crit.length > 1 || (crit.length === 1 && crit[0].detail) ? `<ul class="crit">${crit.map((c) => `<li><span aria-hidden="true">${c.met === true ? "✓" : c.met === false ? "✗" : "–"}</span> ${esc(c.label)}${c.detail ? ` <span class="jr-muted">(${esc(c.detail)})</span>` : ""}</li>`).join("")}</ul>` : ""}
    ${r.expected ? `<div><b>Expected:</b> ${esc(r.expected)}</div>` : ""}
    ${r.explanation ? `<div class="expl">${md(r.explanation)}</div>` : ""}
    ${!ok && r.review ? `<div class="jr-small">Review: <button type="button" class="ac-link gl" data-g="${esc(r.review)}">${esc(r.review.replace(/-/g, " "))}</button></div>` : ""}
  </div>`;
}

function stateLine(st) {
  if (!st || !st.attempts) return "";
  return `<span class="jr-small jr-muted">${st.passed ? "✓ passed" : `${st.attempts} attempt${st.attempts === 1 ? "" : "s"}`}${st.best != null ? ` · best ${Math.round(st.best * 100)}%` : ""}</span>`;
}

/** Inputs for a question (no grading): HTML plus a reader. Used by lessons and assessments. */
export function questionInputs(q) {
  const name = `q_${q.ref.replace(/\W/g, "_")}`;
  let body = "";
  if (q.type === "single" || q.type === "multi") {
    const t = q.type === "single" ? "radio" : "checkbox";
    body = `<fieldset class="ac-choices"><legend class="sr">${esc(q.prompt)}</legend>${q.choices.map((c) => `<label><input type="${t}" name="${name}" value="${esc(c.id)}"> <span>${md(c.text).replace(/^<p>|<\/p>$/g, "")}</span></label>`).join("")}</fieldset>`;
  } else if (q.type === "truefalse") {
    body = `<fieldset class="ac-choices"><legend class="sr">${esc(q.prompt)}</legend><label><input type="radio" name="${name}" value="true"> True</label><label><input type="radio" name="${name}" value="false"> False</label></fieldset>`;
  } else if (q.type === "numeric") {
    body = `<label class="ac-row">Answer <input type="text" inputmode="decimal" class="num" size="12" aria-label="Answer${q.unit ? ` in ${esc(q.unit)}` : ""}"> ${esc(q.unit ?? "")}</label>`;
  } else if (q.type === "ordering") {
    body = '<ol class="ac-order"></ol><p class="jr-small jr-muted">Use the arrows to move items (keyboard: Tab to an arrow, Enter).</p>';
  } else if (q.type === "matching") {
    body = `<div class="ac-match">${q.left.map((l) => `<span>${esc(l.text)}</span><select data-l="${esc(l.id)}" aria-label="Match for ${esc(l.text)}"><option value="">Choose…</option>${q.right.map((r) => `<option value="${esc(r.id)}">${esc(r.text)}</option>`).join("")}</select>`).join("")}</div>`;
  }
  const form = { order: q.items?.map((i) => i.id), pairs: {} };
  return {
    html: body,
    /** Wire the ordering arrows inside `el`. */
    wire(el) {
      const ol = el.querySelector(".ac-order");
      if (!ol) return;
      const byId = Object.fromEntries(q.items.map((i) => [i.id, i]));
      const draw = () => {
        ol.innerHTML = form.order.map((id, i) => `<li><span>${esc(byId[id].text)}</span><button type="button" data-i="${i}" data-d="-1" aria-label="Move up: ${esc(byId[id].text)}">↑</button><button type="button" data-i="${i}" data-d="1" aria-label="Move down: ${esc(byId[id].text)}">↓</button></li>`).join("");
        ol.querySelectorAll("button").forEach((b) => (b.onclick = () => { form.order = move(form.order, +b.dataset.i, +b.dataset.d); draw(); ol.querySelector(`button[data-i="${+b.dataset.i + +b.dataset.d}"][data-d="${b.dataset.d}"]`)?.focus(); }));
      };
      draw();
    },
    read(el) {
      if (q.type === "single") form.choice = el.querySelector(`input[name=${name}]:checked`)?.value;
      if (q.type === "multi") form.choices = [...el.querySelectorAll(`input[name=${name}]:checked`)].map((i) => i.value);
      if (q.type === "truefalse") form.value = el.querySelector(`input[name=${name}]:checked`)?.value;
      if (q.type === "numeric") form.value = el.querySelector(".num").value;
      if (q.type === "matching") el.querySelectorAll("select[data-l]").forEach((s) => { if (s.value) form.pairs[s.dataset.l] = s.value; else delete form.pairs[s.dataset.l]; });
      return questionAnswer(q, form);
    },
  };
}

/** ctx: { api, toast(events), openGlossary(id), refresh() } */
export function renderQuestion(el, q, st, ctx) {
  const inp = questionInputs(q);
  const body = inp.html;
  el.innerHTML = `<div class="ac-q">
    <div class="kind">${esc(KIND[q.type] ?? q.type)}${q.formal ? ' <span class="ac-pill">check</span>' : ""} ${stateLine(st)}</div>
    <div class="prompt">${md(q.prompt)}</div>
    ${body}
    <div class="ac-actions">
      <button type="button" class="jr-btn submit">Check answer</button>
      ${q.hint_count && !q.formal ? '<button type="button" class="jr-ibtn hint">Hint</button>' : ""}
      <button type="button" class="jr-ibtn reveal" hidden>Show answer</button>
      <span class="err jr-small" role="alert"></span>
    </div>
    <div class="hints">${(st?.hints ?? []).map((h) => `<div class="ac-hint">💡 ${esc(h)}</div>`).join("")}</div>
    <div class="res">${st?.last && st.passed ? resultHtml(st.last) : ""}</div>
  </div>`;
  const $ = (s) => el.querySelector(s);
  const reveal = $(".reveal");
  reveal.hidden = !st?.can_reveal;
  inp.wire(el);
  const read = () => inp.read(el);
  $(".submit").onclick = async () => {
    const a = read();
    if (!answerReady(q, a)) { $(".err").textContent = "Choose or type an answer first."; return; }
    $(".err").textContent = "";
    $(".submit").disabled = true;
    try {
      const r = await ctx.api.answer(q.ref, a, ctx.context ?? "lesson");
      $(".res").innerHTML = resultHtml(r.result);
      reveal.hidden = !r.state?.can_reveal;
      wireGlossary(el, ctx);
      ctx.toast?.(r.events);
      ctx.onResult?.(q.ref, r);
    } catch (e) { $(".err").textContent = e.message; }
    finally { $(".submit").disabled = false; }
  };
  $(".hint")?.addEventListener("click", async () => {
    try {
      const h = await ctx.api.hint(q.ref);
      $(".hints").innerHTML = h.hints.map((x) => `<div class="ac-hint">💡 ${esc(x)}</div>`).join("");
      if (!h.remaining) $(".hint").disabled = true;
    } catch (e) { $(".err").textContent = e.message; }
  });
  reveal.onclick = async () => {
    try {
      const r = await ctx.api.reveal(q.ref);
      $(".res").insertAdjacentHTML("beforeend", `<div class="ac-fb no"><b>Answer:</b> ${esc(r.expected ?? "")}${r.explanation ? `<div class="expl">${md(r.explanation)}</div>` : ""}<div class="jr-small jr-muted">Revealed answers earn no XP for this item; a review later still counts toward mastery.</div></div>`);
      reveal.hidden = true;
    } catch (e) { $(".err").textContent = e.message; }
  };
  wireGlossary(el, ctx);
}

export function wireGlossary(el, ctx) {
  el.querySelectorAll(".gl").forEach((b) => (b.onclick = () => ctx.openGlossary?.(b.dataset.g)));
}

// --------------------------------------------------------------------------- exercises
const CHOICES = {
  trend: [["up", "Uptrend"], ["down", "Downtrend"], ["range", "Range (no clear trend)"]],
  direction: [["bullish", "Bullish"], ["bearish", "Bearish"]],
  breakout: [["yes", "Yes, a confirmed breakout"], ["no", "No, not confirmed"]],
};
const MODE = { swing_mark: "point", zone: "zone", trendline: "line" };

function radios(name, list, cur) {
  return `<div class="ac-choices" role="radiogroup">${list.map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}"${cur === v ? " checked" : ""}> ${esc(l)}</label>`).join("")}</div>`;
}

function infoGrid(rows) {
  return `<div class="ac-info">${rows.filter((r) => r[1] != null && r[1] !== "").map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>`;
}

/** Exercise widget. ex: public exercise (from the lesson); ctx adds { LC, contextId, startFn }. */
export function renderExercise(el, ex, st, ctx) {
  let attempt = null, chart = null;
  const form = {};
  el.innerHTML = `<div class="ac-q">
    <div class="kind">Exercise · ${esc(ex.title)} ${stateLine(st)}</div>
    <div class="prompt">${md(ex.prompt)}</div>
    <div class="stage"><button type="button" class="jr-btn start">Start exercise</button>
      <span class="jr-small jr-muted">Each start generates a new simulated scenario.</span></div>
    <div class="res">${st?.last && st.passed ? resultHtml(st.last) : ""}</div>
  </div>`;
  const $ = (s) => el.querySelector(s);
  $(".start").onclick = start;

  async function start() {
    $(".res").innerHTML = "";
    try {
      attempt = ctx.startFn ? await ctx.startFn() : await ctx.api.startExercise(ex.ref);
    } catch (e) { $(".stage").insertAdjacentHTML("beforeend", `<p class="jr-small" role="alert">${esc(e.message)}</p>`); return; }
    for (const k of Object.keys(form)) delete form[k];
    ex = { ...ex, ...attempt.exercise, ref: attempt.ref ?? ex.ref };
    $(".prompt").innerHTML = md(ex.prompt);
    draw();
  }

  function draw() {
    chart?.destroy(); chart = null;
    const sc = attempt.scenario, info = sc.info ?? {};
    const kind = ex.kind;
    let controls = "", pre = "";
    if (kind === "candle_ohlc") {
      const letters = (info.markers ?? []).map((m) => m.label);
      controls = `<div class="ac-match">${["open", "high", "low", "close"].map((p) => `<span>${p[0].toUpperCase() + p.slice(1)}</span><select data-p="${p}" aria-label="Marker for the ${p}"><option value="">Marker…</option>${letters.map((l) => `<option>${l}</option>`).join("")}</select>`).join("")}</div>
        <p style="margin:8px 0 4px">The candle is…</p>${radios("dir", CHOICES.direction)}`;
    } else if (kind === "trend_classify") {
      controls = radios("trend", CHOICES.trend);
    } else if (kind === "breakout_check") {
      pre = infoGrid([["Zone", info.zone ? `${info.zone.low} – ${info.zone.high}` : ""], ["ATR (14)", info.atr], ["Rule", info.rule]]);
      controls = radios("bo", CHOICES.breakout);
    } else if (kind === "position_size") {
      pre = infoGrid([["Instrument", `${info.symbol} · ${info.name ?? ""}`], ["Side", info.side], ["Account equity", `${info.equity} ${info.currency ?? ""}`], ["Risk per trade", `${info.risk_pct}%`], ["Entry", info.entry], ["Stop", info.stop], ["Tick size", info.tick_size], ["Tick value", info.tick_value], ["Multiplier", info.multiplier], ["Quantity step", `${info.quantity_step} ${info.quantity_unit ?? ""}`], ["Minimum quantity", info.min_quantity], ...(info.costs ? [["Commission / unit / side", info.commission_per_unit], ["Spread", info.spread]] : [])]);
      controls = `<label class="ac-row">Quantity <input type="text" inputmode="decimal" class="qty" size="12" aria-label="Quantity"></label>${info.allow_no_trade ? '<label class="ac-row" style="margin-top:6px"><input type="checkbox" class="nt"> The minimum size risks too much: don\'t trade</label>' : ""}`;
    } else if (kind === "reward_risk") {
      pre = infoGrid([["Side", info.side], ["Entry", info.entry], ["Stop", info.stop], ["Target", info.target]]);
      controls = '<label class="ac-row">Reward-to-risk <input type="text" inputmode="decimal" class="ans" size="10" aria-label="Reward to risk ratio"> : 1</label>';
    } else if (kind === "trade_stats") {
      const tr = info.trades ?? [];
      pre = `<div style="max-height:200px;overflow:auto"><table class="ac-trades"><thead><tr><th>#</th><th>Result (${esc(info.currency ?? "USD")})</th></tr></thead><tbody>${tr.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t.pnl ?? t)}</td></tr>`).join("")}</tbody></table></div>${info.start_equity ? `<p class="jr-small jr-muted">Starting equity ${esc(info.start_equity)}.</p>` : ""}`;
      controls = `<label class="ac-row">${esc({ win_rate: "Win rate (%)", expectancy: "Expectancy per trade", profit_factor: "Profit factor", payoff: "Payoff ratio", max_drawdown: "Maximum drawdown" }[info.metric] ?? info.metric)} <input type="text" inputmode="decimal" class="ans" size="10"></label>`;
    } else if (MODE[kind]) {
      controls = `<p class="jr-small jr-muted sel" aria-live="polite">${kind === "swing_mark" ? `Mark at least ${info.need ?? 3} confirmed swing ${info.side === "low" ? "lows" : "highs"}.` : kind === "zone" ? `Draw the ${info.side} zone.` : "Draw the trendline."}</p>`;
    }
    const hasChart = (sc.candles ?? []).length > 0;
    $(".stage").innerHTML = `${pre}${hasChart ? '<div class="cbox"></div>' : ""}${controls}
      <div class="ac-actions"><button type="button" class="jr-btn submit">Submit</button>
      ${ex.hint_count && !ex.formal ? '<button type="button" class="jr-ibtn hint">Hint</button>' : ""}
      <button type="button" class="jr-ibtn again">New scenario</button><span class="err jr-small" role="alert"></span></div><div class="hints"></div>`;
    if (hasChart) {
      chart = createEduChart($(".cbox"), ctx.LC, sc, {
        mode: MODE[kind] ?? "view", side: kind === "trendline" ? null : info.side === "low" ? "low" : info.side === "high" ? "high" : null,
        markers: info.markers, highlight: info.highlight, tall: true,
        annotations: info.zone ? { zones: [{ ...info.zone, label: "zone" }] } : sc.annotations,
        allowTypes: MODE[kind] || kind === "candle_ohlc" ? ["candles", "bars"] : null,
        label: `Exercise chart: ${sc.candles.length} simulated ${sc.timeframe} candles`,
        onChange: (s) => {
          Object.assign(form, s);
          const sel = $(".sel");
          if (sel) sel.textContent = kind === "swing_mark" ? `${s.points.length} point(s) marked: ${s.points.map((p) => p.price).join(", ") || "none"}`
            : kind === "zone" ? (s.low ? `Zone ${s.low} – ${s.high}` : s.clicks.length ? "Now click the other edge." : "")
            : s.p2 ? `Line from ${s.p1.price} to ${s.p2.price}` : s.p1 ? "Now click the second point." : "";
        },
      });
    }
    $(".submit").onclick = submit;
    $(".again").onclick = start;
    $(".hint")?.addEventListener("click", async () => {
      try {
        const h = await ctx.api.hint(ex.ref);
        $(".hints").innerHTML = h.hints.map((x) => `<div class="ac-hint">💡 ${esc(x)}</div>`).join("");
      } catch (e) { $(".err").textContent = e.message; }
    });
  }

  function read() {
    const k = ex.kind, s = el.querySelector.bind(el);
    if (k === "candle_ohlc") {
      el.querySelectorAll("select[data-p]").forEach((x) => { form[x.dataset.p] = x.value || null; });
      form.direction = s("input[name=dir]:checked")?.value;
    }
    if (k === "trend_classify") form.trend = s("input[name=trend]:checked")?.value;
    if (k === "breakout_check") form.answer = s("input[name=bo]:checked")?.value;
    if (k === "position_size") { form.quantity = s(".qty")?.value; form.no_trade = !!s(".nt")?.checked; }
    if (k === "reward_risk" || k === "trade_stats") form.answer = s(".ans")?.value;
    return form;
  }

  async function submit() {
    const f = read();
    const err = $(".err");
    if (!readyToSubmit(ex.kind, f)) { err.textContent = "Complete the task first."; return; }
    err.textContent = "";
    $(".submit").disabled = true;
    try {
      const r = await ctx.api.submitExercise(attempt.attempt_id, submission(ex.kind, f));
      $(".res").innerHTML = resultHtml(r.result) + (r.revealed_candles?.length ? '<p class="jr-small jr-muted">The faded candles show what happened next. They were not available when you answered, so they never change the grade.</p>' : "");
      wireGlossary(el, ctx);
      chart?.lock();
      if (r.revealed_candles?.length) chart?.reveal(r.revealed_candles);
      $(".submit").hidden = true;
      ctx.toast?.(r.events);
      ctx.onResult?.(ex.ref, r);
    } catch (e) { err.textContent = e.message; $(".submit").disabled = false; }
  }
}

// --------------------------------------------------------------------------- reflections
export function renderReflection(el, b, st, ctx) {
  const last = st?.last;
  el.innerHTML = `<div class="ac-q">
    <div class="kind">Reflection ${st?.completed ? '<span class="ac-status completed">✓ completed</span>' : ""}</div>
    <div class="prompt">${md(b.prompt)}</div>
    <textarea class="txt" aria-label="Your reflection" maxlength="4000">${esc(last?.text ?? "")}</textarea>
    <fieldset class="ac-choices" style="margin-top:8px"><legend class="jr-small jr-muted">Tick what your answer covers (self-assessed, not graded as right or wrong)</legend>
      ${b.rubric.map((r, i) => `<label><input type="checkbox" value="${i}"${(last?.checked ?? []).includes(i) ? " checked" : ""}> ${esc(r)}</label>`).join("")}</fieldset>
    <div class="ac-actions"><button type="button" class="jr-btn save">Save reflection</button><span class="err jr-small" role="alert"></span></div>
    <div class="res"></div>
    <p class="jr-small jr-muted">Reflections are private to you. They are never used to guess your feelings or to grade your trading.</p>
  </div>`;
  el.querySelector(".save").onclick = async () => {
    const text = el.querySelector(".txt").value;
    const checked = [...el.querySelectorAll("input[type=checkbox]:checked")].map((i) => +i.value);
    try {
      const r = await ctx.api.reflect(b.ref, text, checked);
      el.querySelector(".res").innerHTML = `<div class="ac-fb ${r.result.passed ? "ok" : "no"}">${esc(r.result.feedback)}</div>`;
      ctx.toast?.(r.events);
    } catch (e) { el.querySelector(".err").textContent = e.message; }
  };
}

// --------------------------------------------------------------------------- calculators
export function renderCalculator(el, name, preset, ctx, note = "") {
  const def = CALCULATORS[name];
  if (!def) { el.textContent = ""; return; }
  const p = preset ?? {};
  el.innerHTML = `<div class="ac-calc"><div class="ac-row"><b class="grow">🧮 ${esc(def.title)} calculator</b><span class="ac-pill sim">simulated instruments</span></div>
    <div class="fields" style="margin-top:8px">${def.fields.map(([k, label, t]) => t === "symbol"
      ? `<label>${esc(label)}<select data-k="${k}">${LAB_SYMBOLS.map((s) => `<option${(p[k] ?? "SBX") === s ? " selected" : ""}>${s}</option>`).join("")}</select></label>`
      : t === "side" ? `<label>${esc(label)}<select data-k="${k}"><option value="buy"${p[k] !== "sell" ? " selected" : ""}>Buy</option><option value="sell"${p[k] === "sell" ? " selected" : ""}>Sell</option></select></label>`
      : `<label>${esc(label)}<input data-k="${k}" type="text" inputmode="decimal" value="${esc(p[k] ?? "")}"></label>`).join("")}</div>
    <div class="ac-actions"><button type="button" class="jr-btn go">Calculate</button><span class="err jr-small" role="alert"></span></div>
    <div class="out" aria-live="polite"></div>${note ? `<p class="jr-small jr-muted">${esc(note)}</p>` : ""}</div>`;
  el.querySelector(".go").onclick = async () => {
    const inputs = {};
    el.querySelectorAll("[data-k]").forEach((i) => { if (i.value !== "") inputs[i.dataset.k] = i.value; });
    el.querySelector(".err").textContent = "";
    try {
      const r = await ctx.api.calculate(name, inputs);
      el.querySelector(".out").innerHTML = `<div class="ac-info">${Object.entries(r.result).map(([k, v]) => `<div><span>${esc(k.replace(/_/g, " "))}</span><b>${esc(v)}</b></div>`).join("")}</div>
        <ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>${r.warnings.map((w) => `<p class="jr-small">⚠ ${esc(w)}</p>`).join("")}<p class="jr-small jr-muted">${esc(r.note)}</p>`;
    } catch (e) { el.querySelector(".err").textContent = e.message; }
  };
}

export function toastEvents(events) {
  const texts = (events ?? []).map(eventText).filter(Boolean);
  if (!texts.length || typeof document === "undefined") return;
  let box = document.querySelector(".ac-toast");
  if (!box) { box = document.createElement("div"); box.className = "ac-toast"; box.setAttribute("role", "status"); box.setAttribute("aria-live", "polite"); document.body.appendChild(box); }
  for (const t of texts.slice(0, 4)) {
    const d = document.createElement("div");
    d.textContent = t;
    box.appendChild(d);
    setTimeout(() => d.remove(), 4200);
  }
}
