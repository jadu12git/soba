// The conversation view: messages, the composer and the context chips. The sidebar panel and the
// workspace each make one; both show the same session (session.js), so they always agree.

import { openDialog } from "../journal/ui.js";
import { cardHtml, wireCards } from "./cards.js";
import { STEP_STATE, answerHtml, esc, fmtSimTime, plainText, sentences, statusText, usageText } from "./model.js";

const NEAR = 60; // px from the end: still "at the end", so new text scrolls along

/** ctx: see index.js. Returns { el, focus(), destroy(), visible(on) } */
export function createChat(host, ctx, { big = false } = {}) {
  const { api, session, say } = ctx, s = session.state;
  const el = document.createElement("div");
  el.className = "co-chat";
  el.innerHTML = `<div class="co-log" tabindex="0" role="region" aria-label="Conversation with the coach"></div>
    <div class="sr live" aria-live="polite"></div>
    <form class="co-in" aria-label="Ask the coach"><div class="co-chips ctx" role="group" aria-label="What you share with this question"></div>
      <div class="co-box"><textarea rows="${big ? 3 : 2}" aria-label="Your question" title="Enter sends, Shift+Enter makes a new line" placeholder="Ask about a chart, a trade, your risk or a term"></textarea>
        <div class="co-bar"><button type="button" class="jr-ibtn add" aria-label="Add context" title="Add context: chart, trade, session, results…">+</button><button type="button" class="jr-ibtn chart" title="Attach the chart on screen">Chart</button>
          <select class="mode" aria-label="Coaching mode"></select><select class="style" aria-label="How the coach answers"><option value="explain">Explain</option><option value="socratic">Ask me</option></select>
          <span class="grow"></span><button type="submit" class="jr-btn send">Send</button><button type="button" class="jr-btn ghost stop" hidden>Stop</button></div></div>
      <p class="co-hint info"></p></form>`;
  host.appendChild(el);
  const $ = (q) => el.querySelector(q), log = $(".co-log"), box = $("textarea"), live = $(".live");
  let shown = true, frame = 0, spoken = 0, spokenRun = null, focusEnd = false;

  // ------------------------------------------------------------------------------ composer
  const size = () => { box.style.height = "auto"; box.style.height = `${Math.min(220, box.scrollHeight)}px`; };
  box.oninput = () => { session.setDraft(box.value); size(); controls(); };
  box.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } };
  $("form").onsubmit = (e) => { e.preventDefault(); submit(); };
  $(".stop").onclick = () => session.stop();
  $(".add").onclick = () => ctx.attachDialog();
  $(".chart").onclick = () => ctx.attachChart();
  $(".mode").onchange = (e) => session.setMode(e.target.value);
  $(".style").onchange = (e) => ctx.setPrefs({ style: e.target.value });

  async function submit() {
    if (s.run || s.sending || !box.value.trim()) return;
    if (!(await ctx.ensureNotice())) return;
    focusEnd = true;
    if (await session.send()) box.focus();
  }

  function controls() {
    const o = s.overview, busy = !!s.run || s.sending, off = !o || !o.available || (o.usage.left_pct <= 0);
    $(".send").hidden = !!s.run; $(".stop").hidden = !s.run;
    $(".stop").disabled = !!s.run?.stopping;
    $(".send").disabled = busy || off || !box.value.trim();
    const max = o?.limits.question ?? 4000, n = box.value.length;
    const info = $(".info");
    if (n > max) info.textContent = `Too long: ${n} of ${max} characters.`;
    else if (o && !o.available) info.textContent = "You can write and attach, but sending needs an AI provider.";
    else info.innerHTML = `${esc(usageText(o?.usage))}. AI can be wrong. <button type="button" class="ch-link priv">What is shared?</button>`;
    const p = info.querySelector(".priv"); if (p) p.onclick = () => ctx.showNotice();
  }
  function composer() {
    if (box.value !== s.draft) box.value = s.draft;
    size();
    const o = s.overview, mode = $(".mode");
    if (o) {
      const html = o.modes.map((m) => `<option value="${esc(m.id)}">${esc(m.title)}</option>`).join("");
      if (mode.dataset.html !== html) { mode.dataset.html = html; mode.innerHTML = html; }
      mode.value = s.mode; $(".style").value = o.prefs.style;
      mode.title = o.modes.find((m) => m.id === s.mode)?.about ?? "";
    }
    const chips = $(".ctx");
    chips.innerHTML = s.attachments.map((a, i) => `<span class="co-chip"><button type="button" class="v" data-i="${i}" title="See exactly what is shared">${esc(a.label)}</button><button type="button" class="x" data-x="${i}" aria-label="Remove ${esc(a.label)}">×</button></span>`).join("");
    chips.hidden = !s.attachments.length;
    chips.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => ctx.inspect(s.attachments[+b.dataset.i])));
    chips.querySelectorAll("[data-x]").forEach((b) => (b.onclick = () => { session.detach(s.attachments[+b.dataset.x]); box.focus(); }));
    controls();
  }

  // ------------------------------------------------------------------------------ messages
  const stepsHtml = (steps, open = false) => (steps?.length ? `<details class="co-steps"${open ? " open" : ""}><summary>What the coach looked at (${steps.length})</summary><ul>${steps.map((x) => {
    const [m, w] = STEP_STATE[x.state] ?? STEP_STATE.done;
    return `<li><span class="m" aria-hidden="true">${m}</span><span>${esc(x.label)}<span class="sr">, ${w}</span>${x.reason ? `: ${esc(x.reason)}` : ""}${x.as_of ? ` <span class="jr-muted">(up to ${fmtSimTime(x.as_of)})</span>` : ""}</span></li>`;
  }).join("")}</ul></details>` : "");

  function answerParts(m, last) {
    const d = m.data ?? {}, checks = d.checks ?? {}, odd = checks.numbers_not_from_soba ?? [];
    const scopes = (d.ask_for ?? []).filter((x) => !s.overview?.consents[x]);
    const title = (id) => s.overview?.scopes.find((x) => x.id === id)?.title ?? id;
    const err = d.error;
    return `<div class="txt jr-md">${answerHtml(m.text, d.refs)}</div>
      ${(m.cards ?? []).map((c) => cardHtml(c, ctx)).join("")}
      ${odd.length ? `<p class="co-hint">Not from SOBA's data, so check ${odd.length === 1 ? "it" : "them"} yourself: ${esc(odd.join(", "))}.</p>` : ""}
      ${checks.signals?.length ? '<p class="jr-warn">Part of this answer sounds like advice to buy or sell. SOBA\'s coach is for learning; please ignore that part.</p>' : ""}
      ${d.cut ? '<p class="co-hint">This answer reached its maximum length. Ask for the rest if you need it.</p>' : ""}
      ${m.status === "stopped" ? '<p class="co-hint">You stopped this answer.</p>' : ""}
      ${scopes.length ? `<div class="co-bann"><p>For a better answer the coach would like to read: <b>${esc(scopes.map(title).join(", "))}</b>. It works without it too.</p><div class="ch-btns" style="margin-top:7px"><button type="button" class="jr-btn" data-allow="${esc(scopes.join(","))}" data-mid="${esc(m.id)}">Allow and answer again</button><button type="button" class="jr-ibtn" data-perm="1">See all permissions</button></div></div>` : ""}
      ${err ? `<div class="co-err" role="alert"><span>${esc(err.message)}</span><div class="ch-btns">${last ? `<button type="button" class="jr-ibtn" data-retry="${esc(m.id)}">Try again</button>` : ""}<button type="button" class="jr-ibtn" data-tools="1">Checklists without AI</button></div></div>` : ""}
      ${stepsHtml(d.steps)}
      ${m.text || m.cards?.length ? `<div class="co-foot"><button type="button" data-copy="${esc(m.id)}">Copy</button><button type="button" data-save="${esc(m.id)}" aria-pressed="${m.saved}">${m.saved ? "★ Saved" : "☆ Save"}</button>${last && !err ? `<button type="button" data-retry="${esc(m.id)}">Answer again</button>` : ""}<button type="button" data-fb="${esc(m.id)}" aria-pressed="${!!m.feedback}">${m.feedback ? "Feedback sent" : "Feedback"}</button><span class="co-hint">AI-generated</span></div>` : ""}`;
  }
  const youHtml = (m) => `<div class="co-you" data-m="${esc(m.id)}"><span class="sr">You asked: </span>${esc(m.text)}${m.attachments?.length ? `<div class="co-chips">${m.attachments.map((a, i) => `<span class="co-chip"><button type="button" class="v" data-att="${esc(m.id)}:${i}">${esc(a.label)}</button></span>`).join("")}</div>` : ""}</div>`;

  function startHtml() {
    const o = s.overview;
    if (!o) return '<p class="ch-empty" role="status">Loading…</p>';
    const m = o.modes.find((x) => x.id === s.mode) ?? o.modes[0];
    return `<div class="co-start"><h3>${esc(m.title)}</h3><p>${esc(m.about)}</p>
      ${o.available ? "" : `<div class="co-err" role="status"><b>The AI coach isn't connected.</b><span>${esc(o.reason)}</span><span>Your plans, reviews, checklists and explanations below work without it.</span></div>`}
      ${o.notes.length ? `<div class="jr-card"><h3>For you</h3><ul class="co-list">${o.notes.map((n) => `<li><button type="button" class="o" data-note="${esc(n.kind)}:${esc(n.ref)}">${esc(n.text)}</button></li>`).join("")}</ul></div>` : ""}
      ${o.prefs.suggestions ? `<div class="co-ask" role="group" aria-label="Suggested questions">${m.ask.map((q) => `<button type="button" data-ask="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}
      <div class="ch-btns"><button type="button" class="ch-link" data-tools="1">Checklists and explanations without AI</button></div></div>`;
  }
  const banner = () => { const a = s.overview?.assistance; return a && a.level !== "full" ? `<div class="co-bann" role="note"><b>${esc(a.title)}</b><br>${esc(a.text)}</div>` : ""; };

  function render() {
    const c = s.conversation, atEnd = focusEnd || log.scrollHeight - log.scrollTop - log.clientHeight < NEAR, top = log.scrollTop;
    el.classList.toggle("big", !!s.overview?.prefs.larger_text);
    const open = new Set([...log.querySelectorAll("[data-m] details[open]")].map((x) => x.closest("[data-m]").dataset.m));
    if (s.loading) { log.innerHTML = '<p class="ch-empty" role="status">Opening the conversation…</p>'; return; }
    const ms = c?.messages ?? [];
    const lastId = ms.at(-1)?.id;
    log.innerHTML = banner() + (ms.length ? ms.map((m) => (m.role === "user" ? youHtml(m) : m.status === "running" ? `<div class="co-ans run" data-m="${esc(m.id)}"></div>` : `<div class="co-ans" data-m="${esc(m.id)}"><span class="sr">The coach answered:</span>${answerParts(m, m.id === lastId)}</div>`)).join("") : startHtml())
      + (s.error ? `<div class="co-err" role="alert"><span>${esc(s.error)}</span></div>` : "");
    for (const id of open) log.querySelector(`[data-m="${CSS.escape(id)}"] details`)?.setAttribute("open", "");
    if (s.run) runView();
    wire(ms);
    log.scrollTop = atEnd && ms.length ? log.scrollHeight : top;
    focusEnd = false;
  }
  /** The answer being written. Only this block changes while text arrives. */
  function runView() {
    const r = s.run, at = log.querySelector(".co-ans.run");
    if (!r || !at) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < NEAR;
    if (!at.firstChild) at.innerHTML = '<div class="txt jr-md"></div><div class="cards"></div><div class="co-now"></div><div class="st"></div>';
    // Only parts that changed are rewritten, so a card you are using keeps its focus and input.
    const put = (q, html) => { const x = at.querySelector(q); if (x.dataset.html === html) return false; x.dataset.html = html; x.innerHTML = html; return true; };
    put(".txt", answerHtml(r.text, [], { partial: true }));
    if (put(".cards", r.cards.map((c) => cardHtml(c, ctx)).join(""))) wireCards(at, r.cards, ctx);
    put(".co-now", esc(statusText(r)));
    put(".st", stepsHtml(r.steps.filter((x) => x.state !== "running"), at.querySelector(".co-steps")?.open));
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
  function announce(end = false) {
    if (!shown) return;
    if (end) {
      const m = s.conversation?.messages.at(-1);
      if (!m || m.role !== "coach") return;
      const all = s.overview?.prefs.announce === "end";
      live.textContent = m.data?.error ? "" : all ? `The coach answered. ${plainText(m.text, m.data?.refs)}` : plainText(m.text.slice(spoken), m.data?.refs) || "The answer is complete.";
      spoken = 0; spokenRun = null;
      return;
    }
    const r = s.run;
    if (!r) return;
    if (spokenRun !== r.id) { spokenRun = r.id; spoken = 0; live.textContent = "The coach is answering."; }
    if (s.overview?.prefs.announce !== "sentences") return;
    const x = sentences(r.text, spoken);
    if (x.say) { spoken = x.next; live.textContent = x.say; }
  }

  function wire(ms) {
    const by = (id) => ms.find((m) => m.id === id);
    const on = (attr, fn) => log.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = () => fn(b.dataset[attr], b)));
    wireCards(log, ms.flatMap((m) => m.cards ?? []), ctx);
    on("ask", (q) => { session.setDraft(q); composer(); box.focus(); });
    on("note", (v) => { const i = v.indexOf(":"); ctx.openNote(v.slice(0, i), v.slice(i + 1)); });
    on("tools", () => ctx.utilitiesDialog());
    on("att", (v) => { const i = v.lastIndexOf(":"); ctx.inspect(by(v.slice(0, i)).attachments[+v.slice(i + 1)], { sent: true }); });
    on("perm", () => ctx.openWorkspace("settings"));
    on("retry", (id) => { focusEnd = true; session.retry(id); });
    on("allow", async (v, b) => {
      b.disabled = true;
      try { await ctx.setConsents(Object.fromEntries(v.split(",").map((k) => [k, true]))); focusEnd = true; await session.retry(b.dataset.mid); }
      catch (e) { say(e.message, "warn"); b.disabled = false; }
    });
    on("copy", async (id, b) => { const m = by(id); try { await navigator.clipboard.writeText(plainText(m.text, m.data.refs)); b.textContent = "Copied"; } catch { say("This browser doesn't allow copying here.", "warn"); } });
    on("save", async (id) => { try { session.replaceMessage(await api.saveMessage(id, !by(id).saved)); } catch (e) { say(e.message, "warn"); } });
    on("fb", (id) => feedback(by(id)));
  }
  function feedback(m) {
    openDialog("Feedback about this answer", `<fieldset style="border:none;padding:0;margin:0"><legend class="jr-muted" style="margin-bottom:6px">What is it about?</legend>${s.overview.feedback.map((f) => `<label class="ch-check"><input type="radio" name="k" value="${esc(f.id)}"${m.feedback === f.id ? " checked" : ""}> <span>${esc(f.title)}</span></label>`).join("")}</fieldset>
      <label class="f" style="margin-top:8px">Anything else? (optional)<textarea name="t" rows="3" maxlength="1000"></textarea></label><p class="jr-small jr-muted">Stays in this SOBA installation. It isn't sent to the AI provider.</p>`, {
      okLabel: "Send feedback",
      onOk: async (r) => {
        const k = r.querySelector("[name=k]:checked")?.value;
        if (!k) throw new Error("Choose what it is about.");
        session.replaceMessage(await api.feedback(m.id, k, r.querySelector("[name=t]").value));
      },
    });
  }

  const off = session.onChange((what) => {
    if (what === "text" || what === "run") {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; runView(); announce(); controls(); });
      return;
    }
    composer();
    if (what !== "draft" || !s.conversation) render();
    if (what === "finished") announce(true);
  });
  composer(); render();

  return {
    el,
    focus() { box.focus(); box.setSelectionRange(box.value.length, box.value.length); },
    /** Only the view on screen speaks to a screen reader. */
    visible(on) { shown = on; if (on) { composer(); render(); } },
    destroy() { off(); cancelAnimationFrame(frame); el.remove(); },
  };
}
