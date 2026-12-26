// "What does this number mean?" Every metric has a (?) button that opens its definition from the
// server's catalogue (/v1/analytics/definitions): what it is, how it's calculated, why it
// matters and its limits. The same text is used in reports, so the page and the files agree.

import { askButton } from "../coach/ask.js";
import { esc } from "./model.js";
import { openDialog } from "../journal/ui.js";

export const qBtn = (key, label = "") =>
  `<button type="button" class="an-q" data-def="${esc(key)}" aria-label="What is ${esc(label || key.replace(/_/g, " "))}?" title="What does this mean?">?</button>`;

export async function explain(api, key) {
  let defs;
  try { defs = await api.definitions(); } catch (e) { openDialog("Definition", `<p class="jr-warn">${esc(e.message)}</p>`, { cancelLabel: "Close" }); return; }
  const d = defs.metrics[key] ?? defs.learn?.[key];
  if (!d) return;
  const kind = { fact: "Fact from the broker's records", calculated: "Calculated from those facts", journal: "From your journal", sensitivity: "Sensitivity check" }[d.kind] ?? d.kind;
  const row = (h, t) => (t ? `<h3 class="jr-small jr-muted" style="margin:10px 0 2px">${h}</h3><p style="margin:0;line-height:1.5">${esc(t)}</p>` : "");
  // A "Learn in the Academy" link when the Academy has a lesson for this metric.
  const learnKey = `analytics:${key}`;
  const label = await window.soba?.academy?.learnLabel?.(learnKey).catch?.(() => null);
  const dlg = openDialog(d.label ?? d.title ?? key, `${kind ? `<span class="jr-pill">${esc(kind)}</span>` : ""}
    ${row("What it is", d.what ?? d.text)}${row("How it's calculated", d.how)}${row("Why it matters", d.why)}${row("Limits", d.limits)}
    ${d.examples ? `<ul>${d.examples.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}${d.note ? `<p class="jr-small jr-muted">${esc(d.note)}</p>` : ""}
    <p class="jr-small jr-muted" style="margin-top:12px">${esc(defs.simulated)} Definitions version ${esc(defs.version)}.</p>`, {
    cancelLabel: "Close",
    extra: (defs.metrics[key] ? askButton("metric", key) : "") + (label ? `<button type="button" class="jr-ibtn learn">🎓 ${esc(label)}</button>` : ""),
  });
  dlg.root.querySelector(".learn")?.addEventListener("click", () => {
    dlg.close();
    window.dispatchEvent(new CustomEvent("soba:learn", { detail: { key: learnKey } }));
  });
}

/** Wire every (?) button inside root. */
export function wireExplain(root, api) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-def]");
    if (!b || !root.contains(b)) return;
    e.preventDefault(); e.stopPropagation();
    explain(api, b.dataset.def);
  });
}
