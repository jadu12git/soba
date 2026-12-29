// The moderators' page: reports by urgency, the evidence as it was when somebody reported it, what
// can be done, appeals, the log, and totals about the health of the community. The server decides
// who is a moderator; for everybody else these routes don't exist.

import { openDialog, readFields } from "../journal/ui.js";
import { cap, esc, full, plural, richText, timeHtml } from "./model.js";
import { fillMedia, personRow } from "./views.js";

const LABEL = { dismiss: "No action", approve: "Publish it", restrict: "Hide until it is changed", remove: "Remove", restore: "Restore", warn: "Warn the person", suspend: "Suspend for some days", ban: "Suspend permanently", lift: "Lift the suspension", clear_profile: "Reset profile text and pictures", clear_name: "Reset the name" };
const evidence = (e) => `${e.title ? `<p><b>${esc(e.title)}</b></p>` : ""}${e.text ? `<div class="cm-txt">${richText(e.text)}</div>` : ""}${Object.values(e.fields ?? {}).map((v) => `<div class="cm-txt">${richText(v)}</div>`).join("")}${(e.attachments ?? []).map((a) => `<p class="cm-help">Attachment: ${esc(a.kind)}${a.title ? `, ${esc(a.title)}` : ""}${a.verified ? ", checked by SOBA" : ", not checked"}</p>${a.media ? `<div class="cm-pic-box" data-pic="${esc(a.media)}" data-alt="Reported picture"></div>` : ""}`).join("")}${(e.context ?? []).map((m) => `<p><span class="jr-muted">${esc(cap(m.from))}:</span> ${esc(m.text)}</p>`).join("")}`;

export async function moderationPage(main, ctx, arg) {
  const { api, store, say } = ctx, c = store.catalog;
  if (!store.me?.moderator) throw new Error("This page doesn't exist.");
  const [sec, kind, id] = String(arg ?? "queue").split("|");
  main.innerHTML = `<div class="cm-cols one"><div class="cm-main"><h2>Moderation</h2><div class="cm-tabs" role="group" aria-label="Moderation sections">${[["queue", "Reports"], ["appeals", "Appeals"], ["log", "Log"], ["health", "Health"]].map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${k === sec || (sec === "case" && k === "queue")}">${l}</button>`).join("")}</div><div class="tab"></div></div></div>`;
  main.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => ctx.go("moderation", b.dataset.t)));
  const tab = main.querySelector(".tab");
  main.firstElementChild.addEventListener("click", (e) => { const p = e.target.closest("[data-person]"); if (p) ctx.go("profile", p.dataset.person); });
  if (sec === "case") {
    const x = await api.case(kind, id);
    tab.innerHTML = `<div class="cm-form"><button type="button" class="ch-link bk" style="align-self:flex-start">All reports</button><div class="ch-row"><h3 class="sec grow">${esc(cap(x.kind))}, ${esc(x.status || "current")}</h3></div>${personRow(x.person)}${x.suspension ? `<div class="cm-state">Suspended ${x.suspension.until ? `until ${esc(full(x.suspension.until))}` : "permanently"}.</div>` : ""}
      <section class="jr-card"><h3>As it was when it was reported</h3>${evidence(x.evidence)}</section>${x.now && JSON.stringify(x.now) !== JSON.stringify(x.evidence) ? `<section class="jr-card"><h3>As it is now</h3>${evidence(x.now)}</section>` : x.now ? "" : '<p class="cm-help">It was deleted in the meantime.</p>'}
      <section class="jr-card"><h3>${plural(x.reports.length, "report")}</h3>${x.reports.map((r) => `<div class="cm-com"><b>${esc(c.reports[r.category])}</b><span class="cm-why">${r.by ? `by ${esc(r.by.name)}` : "by the automatic check"}, ${timeHtml(r.at)}, ${esc(r.status)}</span>${r.text ? `<div>${esc(r.text)}</div>` : ""}</div>`).join("")}</section>
      ${x.history.length ? `<section class="jr-card"><h3>Earlier decisions about this person</h3>${x.history.map((h) => `<p>${esc(c.actions[h.action] ?? h.action)}, ${esc(full(h.at))}: ${esc(h.reason)}</p>`).join("")}</section>` : ""}
      ${x.own ? '<div class="cm-state">This is about you. Another moderator has to decide.</div>' : `<form class="jr-card cm-form"><h3>Decision</h3><label class="f">What happens<select name="action">${x.actions.map((a) => `<option value="${a}">${esc(LABEL[a] ?? a)}</option>`).join("")}</select></label><label class="f dy" hidden>Days, 1 to 90<input name="days" type="number" min="1" max="90" value="7"></label><label class="f">Rule<select name="category">${Object.entries(c.reports).map(([k, l]) => `<option value="${esc(k)}"${k === x.reports[0]?.category ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label><label class="f">Reason for the person<textarea name="reason" maxlength="1000"></textarea></label><label class="f">Note for moderators (the person doesn't see it)<textarea name="note" maxlength="2000"></textarea></label><p class="jr-warn er" role="alert" hidden></p><button type="submit" class="jr-btn" style="align-self:flex-start">Decide</button></form>`}</div>`;
    fillMedia(tab, ctx); tab.querySelector(".bk").onclick = () => ctx.go("moderation");
    const f = tab.querySelector("form");
    if (f) {
      const act = f.elements.namedItem("action"), days = f.querySelector(".dy"); act.onchange = () => { days.hidden = act.value !== "suspend"; };
      f.onsubmit = async (e) => { e.preventDefault(); const v = readFields(f), er = f.querySelector(".er"); try { await api.act(kind, id, { action: v.action, category: v.category, reason: v.reason.trim(), note: v.note.trim(), ...(v.action === "suspend" ? { days: +v.days } : {}) }); say("Decided. It is in the log."); ctx.go("moderation"); } catch (y) { er.hidden = false; er.textContent = y.message; } };
    }
  } else if (sec === "appeals") {
    const items = (await api.appeals("open")).items;
    tab.innerHTML = items.length ? items.map((a) => `<section class="jr-card" data-a="${a.id}">${personRow(a.person)}<p><b>${esc(c.actions[a.action] ?? a.action)}</b> by ${esc(a.by?.name ?? "a moderator")}, ${esc(full(a.acted_at))}: ${esc(a.reason)}</p><div>${evidence(a.evidence)}</div><h3 class="sec">What they say</h3><div class="cm-txt">${richText(a.text)}</div>${a.can_decide ? '<div class="ch-btns" style="margin-top:8px"><button type="button" class="jr-btn" data-y="1">Accept the appeal</button><button type="button" class="jr-ibtn" data-y="">Keep the decision</button></div>' : '<p class="cm-help">Another moderator has to decide this one.</p>'}</section>`).join("") : '<p class="ch-empty">No open appeals.</p>';
    fillMedia(tab, ctx);
    tab.querySelectorAll("[data-y]").forEach((b) => (b.onclick = () => openDialog(b.dataset.y ? "Accept the appeal" : "Keep the decision", '<label class="f">Answer to the person<textarea name="n" maxlength="1000"></textarea></label>', { okLabel: "Send", onOk: async (r) => { await api.decide(b.closest("[data-a]").dataset.a, !!b.dataset.y, r.querySelector("textarea").value.trim()); ctx.reload(); } })));
  } else if (sec === "log") {
    let r = await api.log(); const row = (x) => `<tr style="cursor:default"><td>${esc(full(x.at))}</td><td>${esc(x.by?.name ?? "SOBA")}</td><td>${esc(x.action === "view" ? "Opened the case" : c.actions[x.action] ?? x.action)}</td><td>${esc(x.kind)} of ${esc(x.person?.name ?? "")}</td><td>${esc(x.reason)}${x.note ? `<br><span class="jr-muted">${esc(x.note)}</span>` : ""}</td></tr>`;
    tab.innerHTML = `<div class="ch-scroll"><table class="jr-table"><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">About</th><th scope="col">Reason</th></tr></thead><tbody>${r.items.map(row).join("")}</tbody></table></div><button type="button" class="jr-ibtn mr"${r.before ? "" : " hidden"}>Earlier</button>`;
    tab.querySelector(".mr").onclick = async (e) => { r = await api.log(r.before); tab.querySelector("tbody").insertAdjacentHTML("beforeend", r.items.map(row).join("")); e.target.hidden = !r.before; };
  } else if (sec === "health") {
    const h = await api.health();
    tab.innerHTML = `<p class="cm-help">Totals of the last ${h.days} days. No names, no texts, no trading data, and no time spent on the page.</p><table class="jr-table"><tbody>${h.rows.map((r) => `<tr style="cursor:default"><th scope="row">${esc(r.label)}</th><td>${r.value}</td></tr>`).join("")}<tr style="cursor:default"><th scope="row">Usual time until a report is decided</th><td>${h.median_response_ms === null ? "No reports yet" : h.median_response_ms < 60000 ? "Under a minute" : plural(Math.round(h.median_response_ms / 60000), "minute")}</td></tr></tbody></table>`;
  } else {
    const q = await api.queue("open");
    tab.innerHTML = `<p class="cm-help">${plural(q.open, "open case")}, ${plural(q.appeals, "open appeal")}. Urgent ones are first.</p>${q.items.length ? `<div class="cm-list">${q.items.map((x) => `<button type="button" class="cm-row" data-k="${esc(x.kind)}|${esc(x.id)}"><b>${x.urgent ? "Urgent: " : ""}${esc(x.excerpt || cap(x.kind))}</b><span>${esc(cap(x.kind))} by ${esc(x.person.name)}. ${esc(x.categories.map((k) => c.reports[k]).join(", "))}. ${x.automatic ? "Held back by the automatic check. " : ""}${plural(x.people, "person", "people")} reported it, ${timeHtml(x.first)}</span></button>`).join("")}</div>` : '<p class="ch-empty">Nothing is waiting.</p>'}`;
    tab.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => ctx.go("moderation", `case|${b.dataset.k}`)));
  }
  return null;
}
