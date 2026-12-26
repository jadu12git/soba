// The indicator above the chart. While a competition account is on screen it names the
// competition, the place, the score and the time left the whole time, so it can't be mistaken for
// the practice account. While a competition is running and the practice account is on screen
// instead, it says exactly that and offers the way back.

import { PODIUM } from "./styles.js";
import { accountTitle, esc, fmtMoney, left, liveSummary, ordinal, score, timeLeft } from "./model.js";

export function createBar(host, ctx) {
  host.classList.add("ch-bar");
  host.hidden = true;
  host.setAttribute("role", "region");
  host.setAttribute("aria-label", "Competition account");
  let key = "", said = "";

  function render() {
    const { accounts, store } = ctx;
    const c = accounts.current(), away = c ? null : accounts.active().find((x) => x.me?.market_id);
    host.hidden = !c && !away;
    if (host.hidden) { key = ""; return; }
    host.classList.toggle("quiet", !c);
    if (!c) {
      const k = `away:${away.id}`;
      if (k !== key) {
        key = k;
        host.innerHTML = `<span class="ti">${PODIUM}<span>${esc(away.name)} is running</span></span><span role="status">You are looking at another account. Orders placed here don't count in the competition.</span><span class="grow"></span><span class="bt"><button type="button" class="jr-btn go">Open competition account</button></span>`;
        host.querySelector(".go").onclick = () => ctx.act("enter", away);
      }
      return;
    }
    const live = accounts.live(c), acc = accounts.account(c), running = c.me?.status === "active" && accounts.onScreen(c);
    const sum = liveSummary(c, live, { connected: ctx.connected() });
    const k = [c.id, c.me?.round, c.me?.status, running].join();
    if (k !== key) {                 // buttons are rebuilt only when they change: focus stays put
      key = k;
      host.innerHTML = `<span class="ti">${PODIUM}<span class="nm"></span></span><span class="ch-st sum"></span><span class="sr say" role="status"></span>
        <span class="num pl"></span><span class="num sc"></span><span class="num opt eq"></span><span class="num tl"></span><span class="grow"></span>
        <span class="bt"><button type="button" class="jr-ibtn dash">${running ? "Standings and rules" : "View result"}</button><button type="button" class="jr-ibtn back">Practice account</button></span>`;
      host.querySelector(".dash").onclick = () => (running || !c.me?.participant_id ? ctx.openWorkspace("competition", c.id) : ctx.openWorkspace("result", c.me.participant_id));
      host.querySelector(".back").onclick = () => accounts.leave().catch((e) => ctx.say(e.message, "warn"));
    }
    host.querySelector(".nm").textContent = accountTitle(c, live);
    const el = host.querySelector(".sum");
    el.className = `ch-st sum ${sum.tone}`;
    el.innerHTML = `<span aria-hidden="true">${sum.icon}</span><span style="white-space:normal">${esc(sum.text)}</span>`;
    const st = running ? live?.standing : null, t = running ? timeLeft(c, live, store.clock.now()) : null;
    host.querySelector(".pl").innerHTML = c.mode === "solo" || !running ? "" : `Place <b>${st?.place ? `${ordinal(st.place)} of ${st.of}` : "not yet"}</b>`;
    host.querySelector(".sc").innerHTML = running && live ? `Score <b>${score(live.score)}</b>` : "";
    host.querySelector(".eq").innerHTML = running && acc ? `Equity <b>${esc(fmtMoney(acc.equity))}</b>` : "";
    host.querySelector(".tl").innerHTML = t !== null ? `<b>${esc(left(t))}</b> left` : "";
    const news = `${c.me?.status}:${sum.icon}`;
    if (news !== said) { said = news; host.querySelector(".say").textContent = sum.text; }
  }
  return { render };
}
