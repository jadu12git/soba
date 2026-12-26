// The coach in the right sidebar: a compact conversation. History, reviews, plans and settings
// are in the workspace; "Expand" opens it with the same conversation.

import { createChat } from "./chat.js";

export function createPanel(el, ctx) {
  el.classList.add("ch", "co");
  el.innerHTML = `<div class="ch-head"><h2>AI Coach</h2><button type="button" class="jr-ibtn new" title="New conversation">New</button><button type="button" class="jr-ibtn hist">History</button><button type="button" class="jr-ibtn exp" title="Open the coaching workspace" aria-label="Expand to the workspace">Expand</button></div>`;
  el.querySelector(".new").onclick = () => { ctx.session.start({ mode: "general" }); chat.focus(); };
  el.querySelector(".hist").onclick = () => ctx.historyDialog();
  el.querySelector(".exp").onclick = () => ctx.openWorkspace("chat");
  const chat = createChat(el, ctx);
  return { chat };
}
