// Private messages. Off until somebody turns them on. A first message is a request: one text
// without links that the other person accepts or declines.

import { avatar } from "./styles.js";
import { confirm, empty, fillMedia, menu, reportDialog } from "./views.js";
import { esc, merge, plainText, richText, timeHtml } from "./model.js";

export async function messagesPage(main, ctx, arg) {
  const { api, store, say } = ctx, c = store.catalog;
  if (!store.me?.joined || !store.me.messages_enabled) {
    main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Messages</h2>${empty("Private messages are off", c.message_note, '<button type="button" class="jr-btn on">Turn on messages</button>')}</div></div>`;
    main.querySelector(".on").onclick = async () => { try { if (!(await ctx.need())) return; if (!store.me.messages_enabled) { if (!(await confirm("Turn on private messages?", `${c.message_note} By continuing you confirm that you are 18 or older.`, "I am 18 or older, turn on"))) return; store.set(await api.allowMessages(true)); } ctx.go("messages", arg); } catch (x) { say(x.message, "warn"); } };
    return null;
  }
  const to = arg && typeof arg === "object" ? arg.to : null; // somebody I have no conversation with yet
  let open = typeof arg === "string" ? arg : null, rows = [], conv = null, dead = false, key = api.newKey();
  main.innerHTML = `<h2>Messages</h2><p class="cm-help">${esc(c.message_note)}</p><div class="cm-msgs"><div class="l" role="group" aria-label="Conversations"></div><div class="r"></div></div>`;
  const box = main.querySelector(".cm-msgs"), left = main.querySelector(".l"), right = main.querySelector(".r");
  function drawList() {
    left.innerHTML = rows.map((r) => `<button type="button" class="cm-conv" data-c="${esc(r.id)}" aria-current="${r.id === open}">${avatar(r.person)}<span class="grow"><b>${esc(r.person.name)}</b>${r.muted ? ' <span class="jr-muted">(muted)</span>' : ""}<span class="last">${r.state === "request" ? "Would like to write to you" : `${r.last?.mine ? "You: " : ""}${esc(plainText(r.last?.text ?? "", 60))}`}</span></span>${r.unread ? `<span class="cm-n" aria-label="${r.unread} unread">${r.unread}</span>` : ""}</button>`).join("") || '<p class="ch-empty">No conversations. Open somebody\'s profile and press “Message”.</p>';
    left.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => show(b.dataset.c)));
    fillMedia(left, ctx);
  }
  const list = async () => { rows = (await api.conversations()).items; if (!dead) drawList(); };
  const msg = (m) => `<div class="cm-msg${m.mine ? " me" : ""}" data-m="${esc(m.id)}">${m.status !== "sent" ? '<i class="jr-muted">Message deleted</i>' : richText(m.body)}${m.post ? (m.post.id ? `<button type="button" class="ch-link" data-p="${esc(m.post.id)}">Post: ${esc(m.post.title)}</button>` : '<i class="jr-muted">A post you can\'t see</i>') : ""}<div class="meta">${timeHtml(m.at)}${m.status === "sent" ? `<button type="button" class="ch-link" data-x="${m.mine ? "del" : "rep"}">${m.mine ? "Delete" : "Report"}</button>` : ""}</div></div>`;
  function drawConv(bottom = true) {
    const p = conv.person, text = right.querySelector("textarea")?.value ?? "", state = conv.state;
    right.innerHTML = `<div class="ch-row" style="padding:8px 12px;border-bottom:1px solid var(--bg5)"><button type="button" class="jr-ibtn bk" aria-label="Back to the list">←</button>${avatar(p, "s")}<button type="button" class="cm-name grow pf">${esc(p.name)}</button>${conv.id ? '<button type="button" class="jr-ibtn mo" aria-haspopup="menu">More</button>' : ""}</div>
      <div class="cm-talk" tabindex="0" role="log" aria-label="Messages with ${esc(p.name)}">${conv.before ? '<button type="button" class="jr-ibtn old">Earlier messages</button>' : ""}${conv.items.map(msg).join("")}</div>
      <div style="padding:10px 12px;border-top:1px solid var(--bg5)">${state === "request" ? `<p style="margin-bottom:8px">${esc(p.name)} would like to write to you. They only learn about it if you accept.</p><div class="ch-btns"><button type="button" class="jr-btn ac">Accept</button><button type="button" class="jr-ibtn dc">Decline</button><button type="button" class="jr-ibtn bl">Block</button></div>` : state === "waiting" ? '<p class="cm-help">Your request was sent. You can write more when it is accepted.</p>' : state === "closed" ? '<p class="cm-help">You can\'t write in this conversation.</p>' : `<form class="cm-write"><label><span class="sr">Message to ${esc(p.name)}</span><textarea name="b" rows="2" style="min-height:44px" maxlength="${c.limits.message}" placeholder="${conv.id ? "Write a message" : "Say in one message, without links, why you write"}">${esc(text)}</textarea></label><div class="ch-btns"><button type="submit" class="jr-btn">${conv.id ? "Send" : "Send request"}</button><span class="cm-help">Never share passwords or pay anybody.</span></div></form>`}</div>`;
    const $ = (s) => right.querySelector(s), talk = $(".cm-talk"); if (bottom) talk.scrollTop = talk.scrollHeight;
    fillMedia(right, ctx); $(".bk").onclick = () => { open = null; box.classList.remove("open"); drawList(); }; $(".pf").onclick = () => ctx.go("profile", p.handle);
    const on = (s, f) => { const b = $(s); if (b) b.onclick = async () => { try { await f(); } catch (x) { say(x.message, "warn"); } }; };
    on(".old", async () => { const r = await api.conversation(conv.id, conv.before); conv = { ...conv, items: [...r.items, ...conv.items], before: r.before }; const h = talk.scrollHeight; drawConv(false); const t2 = right.querySelector(".cm-talk"); t2.scrollTop = t2.scrollHeight - h; });
    on(".ac", async () => { conv = await api.answerMessageRequest(conv.id, true); if (!conv?.items) await show(conv?.id ?? open); else drawConv(); list(); });
    on(".dc", async () => { await api.answerMessageRequest(conv.id, false); open = null; right.replaceChildren(); box.classList.remove("open"); list(); });
    on(".bl", block); on(".mo", () => menu($(".mo"), [[conv.muted ? "Unmute" : "Mute", async () => { await api.muteConversation(conv.id, !conv.muted); conv.muted = !conv.muted; list(); }], ["Block", () => block().catch((x) => say(x.message, "warn"))]]));
    async function block() { if (!(await confirm(`Block ${p.name}?`, "They can't write to you or see your profile and posts. They aren't told.", "Block"))) return; await api.block(p.handle, true); open = null; right.replaceChildren(); box.classList.remove("open"); list(); }
    talk.onclick = async (e) => {
      const b = e.target.closest("button"); if (!b) return; const m = b.closest("[data-m]")?.dataset.m;
      if (b.dataset.p) return ctx.go("post", b.dataset.p); if (b.classList.contains("cm-men")) return ctx.openName(b.dataset.name);
      try { if (b.dataset.x === "rep") reportDialog(ctx, "message", m); if (b.dataset.x === "del" && (await confirm("Delete this message?", "It disappears for both of you.", "Delete"))) { await api.deleteMessage(m); show(conv.id); } } catch (x) { say(x.message, "warn"); }
    };
    const form = $("form");
    if (form) {
      form.b.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
      form.onsubmit = async (e) => { e.preventDefault(); const body = form.b.value.trim(), b = form.querySelector("[type=submit]"); if (!body || b.disabled) return; b.disabled = true; try { const r = conv.id ? await api.send(conv.id, { body }, key) : await api.write(conv.person.handle, { body }, key); key = api.newKey(); form.b.value = ""; open = r.id ?? open; conv = r.items ? r : await api.conversation(open); drawConv(); right.querySelector("textarea")?.focus(); list(); } catch (x) { say(x.message, "warn"); if (x.code !== "network") key = api.newKey(); b.disabled = false; } };
    }
  }
  async function show(id) {
    open = id; const r = await api.conversation(id); if (dead || open !== id) return;
    conv = conv?.id === id ? { ...r, items: merge(conv.items.filter((m) => m.seq < (r.items[0]?.seq ?? 0)), r.items), before: conv.items[0]?.seq < r.items[0]?.seq ? conv.before : r.before } : r;
    box.classList.add("open"); drawConv(); api.readConversation(id).then(() => { store.load().catch(() => {}); return list(); }).catch(() => {});
  }
  await list();
  if (open) await show(open);
  else if (to) { const known = rows.find((r) => r.person.handle === to.handle); if (known) await show(known.id); else { conv = { id: null, person: to, state: "open", items: [], before: null }; box.classList.add("open"); drawConv(); right.querySelector("textarea").focus(); } }
  const off = store.on((w, ev) => { if (w === "message" || w === "again") { if (open && (w === "again" || ev.conversation === open)) show(open).catch(() => {}); else list().catch(() => {}); } if (w === "access" && open) show(open).catch(() => {}); });
  return { destroy() { dead = true; off(); } };
}
