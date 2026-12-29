// A practice room, shown next to the live chart: everybody watches the same simulated market with
// an account of their own. Annotations of others are a second, read-only layer on your chart; they
// never become your drawings and nobody can move yours. Answers stay hidden until you gave your
// own, so nobody copies.

import { createCoords } from "../drawings/coords.js";
import { createDrawingLayer } from "../drawings/layer.js";
import { getTool } from "../drawings/registry.js";
import { tradingSpec } from "../drawings/risk.js";
import { fmtSim } from "../journal/model.js";
import { openDialog } from "../journal/ui.js";
import { esc, plural, richText } from "./model.js";
import { createTalk } from "./post.js";
import { confirm, personHtml, reportDialog } from "./views.js";

/** The layer of shared annotations on the live chart. show(room, hidden) / show(null). */
export function createRoomLayer({ wrap, chart, drawings, getSeries, page }) {
  let room = null, off = new Set(), series = null, timer = 0;
  const model = { enabled: true, hidden: false, drawings: [], preview: null, transient: null, selected: new Set(), snap: null, dot: null };
  const bars = () => drawings.bars();
  const coords = createCoords({ chart, series: getSeries, bars });
  const info = () => page.instrument();
  const layer = createDrawingLayer({ coords, getModel: () => model, getApi: () => { const b = bars(), i = info(); return { tick: i.tick, precision: i.precision, candles: { times: b.times, volumes: b.times.map(() => 0), tfSec: b.tfSec, bars: b.candles ?? [] }, fmtPrice: (p) => (+p).toFixed(i.precision), fmtTime: (t) => fmtSim(t * 1000), trading: tradingSpec({}), spread: 0 }; } });
  const bar = document.createElement("div"); bar.className = "cm-roombar"; bar.hidden = true; bar.setAttribute("role", "status"); wrap.append(bar);
  for (const e of ["pointerdown", "mousedown", "touchstart", "dblclick"]) bar.addEventListener(e, (x) => x.stopPropagation());
  function sync() {
    const now = page.now(), here = room && now.market === room.market && now.symbol === room.symbol;
    model.drawings = here ? room.notes.filter((n) => !off.has(n.id) && getTool(n.drawing.type)).map((n) => { const t = getTool(n.drawing.type); return { visible: true, ...n.drawing, id: n.id, settings: { ...t.settings, ...(n.drawing.settings ?? {}) }, style: { ...t.style, ...(n.drawing.style ?? {}) } }; }).filter((d) => !d.tfs || d.tfs.includes(now.tf)) : [];
    const want = room ? getSeries() : null;
    if (want !== series) { try { layer.detach?.(); } catch { /* that series is gone */ } series = want; if (want) layer.attach(want); }
    layer.update();
    const html = !room ? "" : here ? `<span>Practice room: ${esc(room.title)}</span>${model.drawings.length ? `<span>${plural(model.drawings.length, "shared drawing")}</span>` : ""}` : `<span>The room looks at ${esc(room.symbol)}, ${esc(room.tf)}.</span><button type="button" class="jr-ibtn">Show that chart</button>`;
    if (bar.dataset.h !== html) { bar.dataset.h = html; bar.innerHTML = html; const b = bar.querySelector("button"); if (b) b.onclick = () => page.openMarket(room.market, room.symbol, room.tf); }
    bar.hidden = !room;
  }
  return {
    show(r) { room = r; clearInterval(timer); if (r) timer = setInterval(sync, 500); else off = new Set(); sync(); },
    toggle(id) { if (off.has(id)) off.delete(id); else off.add(id); sync(); }, isOff: (id) => off.has(id),
    get drawn() { return model.drawings.length; },
  };
}

export async function roomView(el, ctx, id, layer) {
  const { api, say, store } = ctx; let r = await api.room(id, true), talk = null, dead = false, noteTalk = null;
  if (ctx.page.now().market === r.market) ctx.page.openMarket(r.market, r.symbol, r.tf);
  el.innerHTML = `<div class="cm-room"><div class="top"></div><div class="ans"></div><section class="notes"></section><section class="talk" style="margin-top:14px"></section></div>`;
  const $ = (s) => el.querySelector(s);
  const run = (f) => async () => { try { if (await ctx.need()) { const x = await f(); if (x?.id === id) { r = x; draw(); } } } catch (x) { say(x.message, "warn"); } };
  function draw() {
    $(".top").innerHTML = `<div class="ch-row"><h3 class="sec grow">${esc(r.title)}</h3><button type="button" class="jr-ibtn lv">Leave</button></div>${personHtml(r.host, "", "Host")}${r.open ? "" : '<div class="cm-state" role="note">This room is closed. You can still read it.</div>'}
      ${r.question ? `<div class="cm-txt" style="margin:8px 0">${richText(r.question)}</div>` : ""}<p class="cm-help">${esc(r.note)}</p><p class="cm-help">${plural(r.here.length, "person", "people")} here${r.here.length ? `: ${esc(r.here.slice(0, 6).map((p) => p.name).join(", "))}` : ""}. ${plural(r.answered, "answer")} so far.</p>
      ${r.can_manage && r.open ? `<div class="ch-btns">${r.revealed_at ? "" : '<button type="button" class="jr-ibtn rv">Show all answers</button>'}<button type="button" class="jr-ibtn cl">Close the room</button></div>` : ""}`;
    $(".lv").onclick = () => ctx.leaveRoom();
    if ($(".rv")) $(".rv").onclick = run(async () => ((await confirm("Show all answers now?", "Everybody sees them, and nobody can answer any more.", "Show answers")) ? api.reveal(id) : null));
    if ($(".cl")) $(".cl").onclick = run(async () => ((await confirm("Close the room?", "Everybody can still read it. Nobody can add to it.", "Close the room")) ? api.closeRoom(id) : null));
    const mine = r.my_answer, old = $(".ans form");
    const keep = old ? { v: old.querySelector("[name=v]:checked")?.value, w: old.w.value, i: old.i.value } : null;
    $(".ans").innerHTML = !mine && r.open && !r.revealed_at ? `<form class="jr-card" style="margin-top:10px"><h3>Your own view first</h3><p class="cm-help">You see the others' answers after yours. An answer can't be changed, so you can compare it later.</p><div class="cm-pick" role="radiogroup" aria-label="How do you read the chart?">${Object.entries(r.views).map(([k, l]) => `<label><input type="radio" name="v" value="${k}"${keep?.v === k ? " checked" : ""}><span>${esc(l)}</span></label>`).join("")}</div><label class="f">Why? What do you see?<textarea name="w" rows="3" maxlength="2000">${esc(keep?.w ?? "")}</textarea></label><label class="f">What would prove you wrong?<textarea name="i" rows="2" maxlength="1000">${esc(keep?.i ?? "")}</textarea></label><button type="submit" class="jr-btn">Give my answer</button></form>`
      : r.answers.length ? `<section class="jr-card" style="margin-top:10px"><h3>Answers</h3><p class="cm-help">Different views are fine. Look at the reasons.</p>${r.answers.map((a) => `<div class="cm-com">${personHtml(a.author, "", `${esc(r.views[a.view])}, at ${esc(fmtSim(a.sim_t))} simulated time`)}<div class="cm-txt">${richText(a.reasoning)}</div>${a.invalidation ? `<p class="cm-help">Wrong if: ${esc(a.invalidation)}</p>` : ""}</div>`).join("")}</section>` : "";
    const form = $(".ans form");
    if (form) form.onsubmit = (e) => { e.preventDefault(); const v = form.querySelector("[name=v]:checked")?.value; if (!v) return say("Choose how you read the chart.", "warn"); run(() => api.answer(id, { view: v, reasoning: form.w.value.trim(), invalidation: form.i.value.trim() }))(); };
    $(".notes").innerHTML = `<div class="ch-row" style="margin-top:12px"><h3 class="sec grow">Shared drawings</h3>${r.open ? '<button type="button" class="jr-ibtn sh">Share a drawing</button>' : ""}</div>${r.notes.length ? r.notes.map((n) => `<div class="cm-com" data-note="${esc(n.id)}">${personHtml(n.author, "", `${esc(getTool(n.drawing.type)?.name ?? "Drawing")}, drawn at ${esc(fmtSim(n.sim_t))}`)}<div>${esc(n.label)}</div><div class="ft"><button type="button" class="cm-act" data-a="tg" aria-pressed="${!layer.isOff(n.id)}">${layer.isOff(n.id) ? "Hidden" : "✓ On my chart"}</button><button type="button" class="cm-act" data-a="ta">Discuss</button>${n.can_remove ? '<button type="button" class="cm-act" data-a="rm">Remove</button>' : ""}${n.mine ? "" : '<button type="button" class="cm-act" data-a="rp">Report</button>'}</div><div class="nt"></div></div>`).join("") : '<p class="cm-help">Draw on your chart, select the drawing, and share it with a short label.</p>'}`;
    if ($(".sh")) $(".sh").onclick = run(async () => share());
    $(".notes").querySelectorAll("[data-a]").forEach((b) => (b.onclick = () => {
      const box = b.closest("[data-note]"), n = r.notes.find((x) => x.id === box.dataset.note);
      if (b.dataset.a === "tg") { layer.toggle(n.id); draw(); }
      if (b.dataset.a === "rm") run(() => api.removeNote(id, n.id))();
      if (b.dataset.a === "rp") run(async () => { reportDialog(ctx, "note", n.id); })();
      if (b.dataset.a === "ta") { noteTalk?.destroy(); el.querySelectorAll(".nt").forEach((x) => x.replaceChildren()); noteTalk = createTalk(box.querySelector(".nt"), ctx, { id, type: "room", author: r.host }, { noteId: n.id, focus: true }); }
    }));
    ctx.fill(el); layer.show(r);
  }
  function share() {
    const d = ctx.page.selected(); if (!d) return say("Select one of your drawings on the chart first.", "warn");
    openDialog("Share this drawing", `<p class="cm-help">Everybody in the room sees “${esc(d.label)}” on their chart. Your own drawing stays yours.</p><label class="f">What does it show?<input name="l" maxlength="200"></label>`, { okLabel: "Share", onOk: async (x) => { const l = x.querySelector("input").value.trim(); if (!l) throw new Error("Write a short label."); r = await api.addNote(id, l, ctx.page.shareable([d.id])[0]); draw(); } });
  }
  draw();
  talk = createTalk($(".talk"), ctx, { id, type: "room", author: r.host });
  store.watch(`post:${id}`);
  const load = async (enter = false) => { try { const x = await api.room(id, enter); if (!dead) { const busy = noteTalk?.text; r = x; if (!busy) draw(); else layer.show(r); } } catch (x) { if (!dead && x.status === 404) { say("This room isn't available to you any more.", "warn"); ctx.leaveRoom(); } } };
  const off = store.on((w, ev) => { if (w === "again" || w === "access" || (w === "post" && ev.post === id && !ev.comment && !ev.reaction)) load(); });
  const t = setInterval(() => { if (!document.hidden) load(true); }, 60_000);
  return { destroy() { dead = true; off(); clearInterval(t); talk?.destroy(); noteTalk?.destroy(); layer.show(null); store.watch(null); } };
}
