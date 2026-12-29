// The setup guide: five questions, each can be skipped, nothing is needed to trade. The answers
// only set ordinary settings; the last step shows them before anything changes.

import { esc } from "../marketwatch/ui.js";
import { openDialog } from "../journal/ui.js";
import { valueText } from "./controls.js";
import { PRESETS } from "./workspaces.js";

export const QUESTIONS = [
  { id: "level", q: "How well do you know trading?", o: [["new", "I'm new to it", { "general.learning_assist": true, "coach.depth": "beginner", "analytics.layout": "beginner", "trading.confirm_submit": true }], ["some", "I know the basics", { "general.learning_assist": true, "coach.depth": "intermediate", "analytics.layout": "beginner" }], ["pro", "I'm experienced", { "general.learning_assist": false, "coach.depth": "advanced", "analytics.layout": "advanced" }]] },
  { id: "style", q: "What do you want to do first?", o: [["beginner", "Look around and learn"], ["price-action", "Read price and draw"], ["technical", "Work with indicators"], ["day-trading", "Trade short moves"], ["swing", "Trade slow moves"]] },
  { id: "theme", q: "Light or dark?", o: [["dark", "Dark", { "appearance.theme": "dark" }], ["light", "Light", { "appearance.theme": "light" }], ["system", "Like my device", { "appearance.theme": "system" }]] },
  { id: "read", q: "How do you like to read?", o: [["std", "Normal text", { "appearance.font_scale": 100 }], ["big", "Bigger text, more space", { "appearance.font_scale": 115, "appearance.density": "spacious" }], ["dense", "As much as possible on screen", { "appearance.font_scale": 100, "appearance.density": "compact" }]] },
  { id: "color", q: "Can you tell green from red easily?", o: [["yes", "Yes", { "accessibility.pnl_colors": "standard" }], ["no", "Not always: use blue and orange", { "accessibility.pnl_colors": "deuteranopia" }]] },
];
/** Answers -> settings and the workspace. Unanswered questions change nothing. */
export function result(answers) {
  const values = {};
  for (const q of QUESTIONS) Object.assign(values, q.o.find(([k]) => k === answers[q.id])?.[2] ?? {});
  return { values, workspace: answers.style ? `preset:${answers.style}` : null };
}

export function openGuide(env) {
  const { store, ws } = env, answers = {};
  let step = 0;
  const { root, close } = openDialog("Set SOBA up", '<div class="g st"></div>', { cancelLabel: "Not now", onClose: () => { if (!store.get("app.onboarding")) store.set({ "app.onboarding": "skipped" }); } });
  const g = root.querySelector(".g");
  function draw() {
    if (step < QUESTIONS.length) {
      const q = QUESTIONS[step];
      g.innerHTML = `<p class="st-small">Question ${step + 1} of ${QUESTIONS.length}</p><h3 tabindex="-1" style="margin:4px 0 10px;font-size:calc(15px*var(--fs,1))">${esc(q.q)}</h3><div class="st-btns" style="flex-direction:column;align-items:stretch">${q.o.map(([k, l]) => `<button type="button" class="jr-ibtn" data-k="${k}" aria-pressed="${answers[q.id] === k}" style="padding:10px;text-align:left${answers[q.id] === k ? ";border-color:var(--accent)" : ""}">${esc(l)}</button>`).join("")}</div>
        <div class="st-btns">${step ? '<button type="button" class="jr-ibtn" data-k="_back">Back</button>' : ""}<button type="button" class="jr-ibtn" data-k="_skip">Skip this question</button></div>`;
    } else {
      const r = result(answers), rows = Object.entries(r.values).filter(([k, v]) => store.get(k) !== v), p = PRESETS.find((x) => `preset:${x.id}` === r.workspace);
      g.innerHTML = `<h3 tabindex="-1" style="margin:4px 0 10px;font-size:calc(15px*var(--fs,1))">This is what changes</h3>${rows.length || p ? `<table class="st-tab"><tbody>${p ? `<tr><th scope="row">Workspace</th><td>${esc(p.name)}: ${esc(p.about)}</td></tr>` : ""}${rows.map(([k, v]) => `<tr><th scope="row">${esc(store.defs.get(k).label)}</th><td>${esc(valueText(store.defs.get(k), v))}</td></tr>`).join("")}</tbody></table>` : "<p>Nothing: SOBA already looks like that.</p>"}<p class="st-small">You can change all of it later: the gear at the bottom right. Your limits against big losses are under Risk Management.</p>
        <div class="st-btns"><button type="button" class="jr-btn" data-k="_done">Use it</button><button type="button" class="jr-ibtn" data-k="_back">Back</button></div>`;
    }
    g.querySelector("h3").focus();
  }
  g.onclick = async (e) => {
    const k = e.target.closest("[data-k]")?.dataset.k;
    if (!k) return;
    if (k === "_back") step--;
    else if (k === "_skip") { delete answers[QUESTIONS[step].id]; step++; }
    else if (k === "_done") {
      const r = result(answers);
      await store.set({ ...r.values, "app.onboarding": "done" });
      if (r.workspace) await ws.open(r.workspace);
      // Answers come before the workspace's own density.
      await store.set(r.values);
      close(); env.closePage(); env.say("SOBA is set up. The gear at the bottom right has everything else."); return;
    } else { answers[QUESTIONS[step].id] = k; step++; }
    draw();
  };
  draw();
}
