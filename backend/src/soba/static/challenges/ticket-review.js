// The challenge part of the order ticket: what this order would do to the challenge's own limits.
// The server's order preview runs the same rule engine that will judge the real order, and sends
// the result along; this only shows it. Estimates are called estimates.

import { esc, usd } from "./model.js";

/** `p` is the order preview. Returns "" for accounts without such rules. `of` names whose they are. */
export function ticketReviewHtml(p, of = "Challenge") {
  const c = p?.challenge;
  if (!c) return "";
  const mark = (x) => (x.ok ? '<span aria-hidden="true">✓</span><span class="sr">Within the rule. </span>' : '<span aria-hidden="true">✕</span><span class="sr">Breaks the rule. </span>');
  const s = c.scenario;
  return `<section class="ch-tk" aria-label="${of} rules for this order"><h3>${of} rules <small>(checked by the server)</small></h3>
    ${c.checks.length ? `<ul>${c.checks.map((x) => `<li class="${x.ok ? "" : "bad"}">${mark(x)} <b>${esc(x.title)}</b>: ${esc(x.message)}</li>`).join("")}</ul>` : "<p>No order rule applies to this order.</p>"}
    ${(c.warnings ?? []).map((w) => `<p class="warn">▲ ${esc(typeof w === "string" ? w : w.message)}</p>`).join("")}
    ${c.floors.length ? `<ul>${c.floors.map((f) => `<li>${esc(f.title)}: <b>${esc(usd(f.remaining))}</b> left now (breaks at ${esc(usd(f.threshold))} ${esc(f.measure)})</li>`).join("")}</ul>` : ""}
    ${s ? `<p>If the stop filled at its price: equity about <b>${esc(usd(s.equity_at_stop))}</b>.${s.breaches?.length ? ` <span class="bad">That would already break: ${esc(s.breaches.map((b) => b.title ?? b).join(", "))}. That limit can end the trade before your stop does.</span>` : ""}</p><p class="jr-small">${esc(s.label)}</p>` : '<p class="warn">No stop loss: the possible loss of this order can\'t be estimated.</p>'}
  </section>`;
}
