// The list of conversations: search, open, rename, archive, delete. Used beside the chat in the
// workspace and in a dialog from the sidebar panel.

import { openDialog } from "../journal/ui.js";
import { esc, groupByDay } from "./model.js";

/** opts.onOpen: after a conversation was chosen (the dialog closes itself). */
export function createHistoryList(el, ctx, { onOpen } = {}) {
  const { api, session, say } = ctx;
  el.classList.add("co-hist");
  el.innerHTML = `<button type="button" class="jr-btn new">New conversation</button><input type="search" class="q" placeholder="Search conversations" aria-label="Search conversations"><div class="rows" aria-live="polite"></div>
    <label class="ch-check"><input type="checkbox" class="arch"> <span>Show archived</span></label>`;
  const $ = (q) => el.querySelector(q);
  let timer = 0, my = 0, dead = false;
  $(".new").onclick = () => { session.start({ mode: "general" }); onOpen?.(); };
  $(".q").oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  $(".arch").onchange = () => load();

  async function load() {
    const n = ++my;
    let list;
    try { list = (await api.conversations($(".q").value, $(".arch").checked)).conversations; }
    catch (e) { if (n === my && !dead) $(".rows").innerHTML = `<p class="jr-warn">${esc(e.message)}</p>`; return; }
    if (n !== my || dead) return;
    const on = session.state.conversation?.id;
    $(".rows").innerHTML = list.length ? groupByDay(list).map(([g, cs]) => `<h2>${g}</h2><ul class="co-list">${cs.map((c) => `<li class="${c.id === on ? "on" : ""}"><button type="button" class="o" data-o="${esc(c.id)}" title="${esc(c.title)}"${c.id === on ? ' aria-current="true"' : ""}>${esc(c.title)}</button><button type="button" class="m" data-m="${esc(c.id)}" aria-label="Manage ${esc(c.title)}">⋯</button></li>`).join("")}</ul>`).join("")
      : `<p class="jr-empty">${$(".q").value ? "Nothing found." : "No conversations yet."}</p>`;
    el.querySelectorAll("[data-o]").forEach((b) => (b.onclick = () => { session.open(b.dataset.o); onOpen?.(); }));
    el.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => manage(list.find((c) => c.id === b.dataset.m))));
  }
  function manage(c) {
    const d = openDialog("Manage conversation", `<label class="f">Title<input name="t" maxlength="80" value="${esc(c.title)}"></label>`, {
      okLabel: "Rename", extra: `<button type="button" class="jr-ibtn del">Delete</button><button type="button" class="jr-ibtn ar">${c.archived ? "Put back" : "Archive"}</button>`,
      onOk: async (r) => { const x = await api.update(c.id, { title: r.querySelector("[name=t]").value }); if (session.state.conversation?.id === c.id) session.state.conversation.title = x.title; load(); },
    });
    const run = (fn) => async () => { try { await fn(); d.close(); load(); } catch (e) { d.root.querySelector(".err").textContent = e.message; } };
    d.root.querySelector(".ar").onclick = run(() => api.update(c.id, { archived: !c.archived }));
    const del = d.root.querySelector(".del");
    del.onclick = () => {
      if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Delete for good?"; say("Press again to delete this conversation, its cards and what was attached. Accepted plans, notes and drawings stay."); return; }
      run(async () => { await api.remove(c.id); if (session.state.conversation?.id === c.id) session.start(); })();
    };
  }
  const off = session.onChange((what) => { if (what === "conversation" || what === "finished") load(); });
  load();
  return { load, destroy() { dead = true; clearTimeout(timer); off(); } };
}
export function historyDialog(ctx) {
  let list = null;
  const d = openDialog("Conversations", '<div class="h" style="display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow:auto"></div>', { cancelLabel: "Close", onClose: () => list?.destroy() });
  list = createHistoryList(d.root.querySelector(".h"), ctx, { onOpen: () => d.close() });
}
