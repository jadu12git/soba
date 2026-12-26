// The account indicator above the chart. It is there the whole time a challenge account is on
// screen, on every screen size, and names the challenge and phase, so a challenge can't be
// mistaken for the practice account. It is also the quickest way to pause, change speed, open the
// dashboard or go back.

import { TROPHY } from "./styles.js";
import { accountTitle, esc, fmtMoney, isOpen, liveSummary } from "./model.js";

export function createBar(host, ctx) {
  host.classList.add("ch-bar");
  host.hidden = true;
  host.setAttribute("role", "region");
  host.setAttribute("aria-label", "Challenge account");
  let key = "", said = "";

  function render() {
    const a = ctx.accounts.current();
    host.hidden = !a;
    if (!a) { key = ""; return; }
    const live = ctx.accounts.live(a), acc = ctx.accounts.account(a), p = ctx.accounts.phaseOf(a);
    const sum = liveSummary(a, live, { connected: ctx.connected() });
    // The buttons are rebuilt only when they change, so a price update never steals the focus.
    const k = [a.id, a.phase, a.status, p?.speed, p?.paused].join();
    if (k !== key) {
      key = k;
      const clock = a.detail.clock;
      host.innerHTML = `<span class="ti">${TROPHY}<span>${esc(accountTitle(a))}</span></span>
        <span class="ch-st sum"></span><span class="sr say" role="status"></span><span class="num opt eq"></span><span class="grow"></span>
        <span class="bt">${a.status === "active" && clock.speeds.length > 1 ? `<label><span class="opt">Speed</span><select class="speed" aria-label="Simulation speed">${clock.speeds.map((s) => `<option value="${s}"${s === p.speed ? " selected" : ""}>${s}x</option>`).join("")}</select></label>` : ""}
          ${a.status === "active" && clock.suspend !== "never" ? '<button type="button" class="jr-ibtn pause">Pause</button>' : ""}
          ${a.status === "suspended" ? '<button type="button" class="jr-btn resume">Resume</button>' : ""}${a.status === "ready" ? '<button type="button" class="jr-btn begin">Begin</button>' : ""}
          <button type="button" class="jr-ibtn dash">${isOpen(a) ? "Rules and limits" : "View report"}</button><button type="button" class="jr-ibtn back">Practice account</button></span>`;
      const on = (s, fn) => host.querySelector(s)?.addEventListener("click", fn);
      on(".pause", () => ctx.act(a, "suspend")); on(".resume", () => ctx.act(a, "resume")); on(".begin", () => ctx.act(a, "begin"));
      on(".dash", () => ctx.openWorkspace("attempt", a.id)); on(".back", () => ctx.accounts.leave().catch((e) => ctx.say(e.message, "warn")));
      host.querySelector(".speed")?.addEventListener("change", (e) => ctx.act(a, "speed", +e.target.value));
    }
    const el = host.querySelector(".sum");
    el.className = `ch-st sum ${sum.tone}`;
    el.innerHTML = `<span aria-hidden="true">${sum.icon}</span><span style="white-space:normal">${esc(sum.text)}</span>`;
    host.querySelector(".eq").innerHTML = acc && isOpen(a) ? `Equity <b>${esc(fmtMoney(acc.equity))}</b>` : "";
    // Screen readers hear a change of state, not every price update.
    const news = `${a.status}:${sum.icon}`;
    if (news !== said) { said = news; host.querySelector(".say").textContent = sum.text; }
  }
  return { render };
}
