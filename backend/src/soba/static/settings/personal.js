// Panels about you and your data: signed-in devices, history, what is stored, export, the settings
// file, reset, deleting everything, the public profile and the conversations with the coach.

import { esc } from "../marketwatch/ui.js";
import { openDialog } from "../journal/ui.js";
import { realTime } from "../format.js";
import { valueText } from "./controls.js";

const day = (ms) => realTime(ms, "full");
const KINDS = {
  "setting.changed": "Setting changed", "settings.reset": "Settings reset", "settings.import": "Settings file loaded", "settings.migration": "Settings updated to a new version", "trading.one_click": "One-click trading",
  "risk.changed": "Risk rules changed", "device.ended": "Device signed out", "device.ended_others": "All other devices signed out", "device.linked": "New device signed in", "data.export": "Data exported", "account.reset": "Virtual account reset", "account.archived": "Virtual account",
};

// ---------------------------------------------------------------------------------------- devices
export async function sessionsPanel(el, env) {
  const { req, say } = env;
  async function draw() {
    const list = (await req("GET", "/v1/devices")).devices;
    if (!el.isConnected) return;
    el.innerHTML = `<div class="st-list">${list.map((d) => `<div class="st-item${d.current ? " now" : ""}" data-id="${esc(d.id)}"><div class="grow"><b>${esc(d.name || `${d.browser}, ${d.device}`)}</b>${d.current ? ' <span class="st-tag">This device</span>' : ""}<br><small>${d.name ? `${esc(d.browser)}, ${esc(d.device)}. ` : ""}Signed in ${esc(day(d.created_at))}, last used ${esc(day(d.last_seen))}</small></div>
      <button type="button" class="jr-ibtn" data-a="name">Name it</button>${d.current ? "" : '<button type="button" class="jr-ibtn danger" data-a="end">Sign out</button>'}</div>`).join("")}</div>
      <div class="st-btns"><button type="button" class="jr-btn" data-a="code">Sign in another device</button>${list.length > 1 ? '<button type="button" class="jr-ibtn danger" data-a="others">Sign out all others</button>' : ""}</div>
      <p class="st-small">SOBA has no passwords and no e-mail address yet. This browser holds your sign-in, so <b>if you clear its data and no other device is signed in, your records can't be reached any more</b>. A second device or a data export is your safety net. Two-step sign-in isn't available.</p>
      <p class="st-small">Browser and device are guessed from what the browser says about itself. SOBA doesn't look up or show locations.</p>`;
    el._list = list;
  }
  el.onclick = async (e) => {
    const b = e.target.closest("button[data-a]"), d = el._list?.find((x) => x.id === b?.closest("[data-id]")?.dataset.id);
    if (!b) return;
    try {
      if (b.dataset.a === "code") await codeDialog(env);
      else if (b.dataset.a === "name") openDialog("Name this device", `<label class="f">Name<input type="text" name="n" maxlength="60" value="${esc(d.name)}"></label>`, { async onOk(r) { await req("PATCH", `/v1/devices/${d.id}`, { name: r.querySelector("[name=n]").value }); await draw(); } });
      else openDialog(b.dataset.a === "end" ? "Sign this device out?" : "Sign out all other devices?", "<p>It loses access at once, also in a page that is open there. Orders and positions stay as they are.</p>", { okLabel: "Sign out", async onOk() { if (b.dataset.a === "end") await req("DELETE", `/v1/devices/${d.id}`); else await req("POST", "/v1/devices/end-others"); say("Signed out."); await draw(); } });
    } catch (x) { say(x.message, "warn"); }
  };
  await draw();
}
async function codeDialog({ req }) {
  const c = await req("POST", "/v1/devices/code");
  openDialog("Sign in another device", `<ol><li>Open SOBA on the other device, at the same address.</li><li>There, choose the gear, <b>Account &amp; Security</b>, then <b>Use a code from another device</b>.</li><li>Enter this code:</li></ol><p style="font-size:26px;letter-spacing:.12em;text-align:center;user-select:all"><b>${esc(c.code)}</b></p>
    <div class="st-box warn">It works once, until ${esc(realTime(c.expires_at, "clock"))}. Whoever enters it gets your whole profile, so don't send it to anybody.</div>`, { cancelLabel: "Close" });
}
/** On the new device: use the code of another one. What this browser had stays with its own profile. */
export function useCode(env, { fresh = false } = {}) {
  openDialog("Use a code from another device", `<p>On a device that is signed in: gear, Account &amp; Security, Sign in another device.</p><label class="f">Code<input type="text" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="14"></label>
    ${fresh ? "" : '<div class="st-box warn">This browser then shows the other profile. The one you use here now can only be reached again from another device that is signed in to it.</div>'}`, {
    okLabel: "Sign in", async onOk(r) {
      const res = await fetch("/v1/auth/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: r.querySelector("[name=code]").value.trim() }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.detail ?? "The code didn't work.");
      env.signIn(d.token);
    },
  });
}
/** Signed out from elsewhere, or deleted: nothing here works any more, and the page says so. */
export function lostScreen(env, text) {
  if (document.querySelector(".st-lost")) return;
  const el = document.createElement("div");
  el.className = "st-lost st"; el.setAttribute("role", "alertdialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "Signed out");
  el.innerHTML = `<div><h2 style="margin:0">You are signed out here</h2><p style="margin:0">${esc(text)}</p><div class="st-btns"><button type="button" class="jr-btn code">Use a code from another device</button><button type="button" class="jr-ibtn new">Start new here</button></div><p class="st-small">Starting new makes a new, empty profile in this browser. It doesn't delete or bring back the old one.</p></div>`;
  document.body.append(el);
  el.querySelector(".code").onclick = () => useCode(env, { fresh: true });
  el.querySelector(".new").onclick = () => env.signIn(null);
  el.querySelector(".code").focus();
}

// ---------------------------------------------------------------------------------------- history
export async function historyPanel(el, env) {
  const { req, store } = env;
  let items = [], more = true;
  async function next() {
    const r = await req("GET", `/v1/settings/history${items.length ? `?before=${items.at(-1).id}` : ""}`);
    items = items.concat(r.items); more = r.more; draw();
  }
  const words = (i) => {
    const d = i.data;
    if (i.kind === "setting.changed") { const s = store.defs.get(d.key); return `${s?.label ?? d.key}: ${valueText(s, d.from)} → ${valueText(s, d.to)}`; }
    if (i.kind === "trading.one_click") return `${d.on ? "Switched on" : "Switched off"}${d.device ? ` (${d.device})` : ""}`;
    if (i.kind === "settings.reset") return `${d.changed} changed`;
    if (i.kind === "settings.import") return `${d.settings} settings, ${d.documents} workspaces and templates`;
    if (i.kind === "device.ended_others") return `${d.count} device${d.count === 1 ? "" : "s"}`;
    if (i.kind === "risk.changed") { const on = Object.values(d.modes ?? {}), n = (m) => on.filter((x) => x === m).length; return `${n("enforce")} enforced, ${n("warn")} with a warning, ${n("off")} off`; }
    if (i.kind === "account.archived") return d.on ? "Archived" : "Brought back";
    return d.name ?? "";
  };
  function draw() {
    if (!el.isConnected) return;
    el.innerHTML = items.length ? `<table class="st-tab"><thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Details</th></tr></thead><tbody>${items.map((i) => `<tr><td>${esc(day(i.at))}</td><td>${esc(KINDS[i.kind] ?? i.kind)}</td><td>${esc(words(i))}</td></tr>`).join("")}</tbody></table>${more ? '<div class="st-btns"><button type="button" class="jr-ibtn">Older</button></div>' : ""}` : '<p class="ch-empty">Nothing yet. Changes of privacy, permissions, risk rules and devices show up here.</p>';
    el.querySelector("button")?.addEventListener("click", next);
  }
  await next();
}

// ------------------------------------------------------------------------------------------- data
export async function dataPanel(el, env) {
  const d = await env.req("GET", "/v1/me/data");
  if (!el.isConnected) return;
  const row = (what, why, how) => `<tr><th scope="row">${what}</th><td>${why}</td><td>${how}</td></tr>`;
  const link = (p, l) => `<button type="button" class="jr-ibtn" data-go="${p}">${l}</button>`;
  el.innerHTML = `<table class="st-tab"><thead><tr><th scope="col">What</th><th scope="col">What it is for</th><th scope="col">Your control</th></tr></thead><tbody>
    ${row("A random sign-in key", "Knows you again without a name, e-mail address or password", link("sessions", "Devices"))}
    ${row("Virtual accounts, orders and trades", "Trading, statistics, challenges and competitions", link("accounts", "Accounts"))}
    ${row("Journal, plans and pictures", "Your own reviews. Private unless you share one", "Delete entries in the Journal")}
    ${row("Learning progress", "Lessons, reviews and points", "Stays private unless you show achievements")}
    ${row("Conversations with the coach", "Only if you use the coach. It reads nothing without your permission", link("conversations", "Conversations"))}
    ${row("Community profile, posts, messages", "Only if you joined. Messages aren't end-to-end encrypted", link("profile", "Profile"))}
    ${row("Settings and their history", "The same look on every device; proof of important changes", link("reset", "Reset"))}</tbody></table>
    <p class="st-small">SOBA uses no advertising, no tracking and no analytics service. It doesn't store your IP address or location in your records.</p>
    <details><summary>Exact numbers of records (${d.data.reduce((s, x) => s + x.count, 0)})</summary><table class="st-tab"><tbody>${d.data.filter((x) => x.count).map((x) => `<tr><th scope="row">${esc(x.label)}</th><td class="num">${x.count}</td></tr>`).join("") || "<tr><td>None yet.</td></tr>"}</tbody></table></details>`;
  el.onclick = (e) => { const p = e.target.closest("[data-go]")?.dataset.go; if (p) env.go({ panel: p }); };
}
export function exportPanel(el, env) {
  el.innerHTML = `<p>One zip file with everything of yours: accounts, orders, trades, journal and pictures, learning, challenges, competitions, community, conversations and settings. Each table comes as JSON (complete) and CSV (for a spreadsheet).</p>
    <div class="st-box">Keep the file private: it can contain your notes and messages. Sign-in keys and other people's private data are not in it.</div>
    <div class="st-btns"><button type="button" class="jr-btn">Download my data</button><small class="st-small" role="status"></small></div>`;
  const b = el.querySelector("button"), s = el.querySelector("[role=status]");
  b.onclick = async () => { b.disabled = true; s.textContent = "Collecting your records…"; try { await env.download("/v1/me/export", "POST", "soba-data.zip"); s.textContent = "Done. Look in your downloads."; } catch (e) { s.textContent = e.message; } finally { b.disabled = false; } };
}
export function transferPanel(el, env) {
  const { req, store, say } = env;
  el.innerHTML = `<p>The file holds your settings, workspaces and templates. It has no account, no record, no permission and no sign-in key, so it can be passed on.</p>
    <div class="st-btns"><button type="button" class="jr-ibtn" data-a="out">Save my settings as a file</button><label class="jr-ibtn" style="cursor:pointer">Load a file…<input type="file" accept=".json,application/json" class="sr"></label></div><div class="found"></div>`;
  el.querySelector("[data-a=out]").onclick = async () => { try { await store.flush(); env.save("soba-settings.json", await req("GET", "/v1/settings/export")); } catch (e) { say(e.message, "warn"); } };
  el.querySelector("input[type=file]").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) await importFile(env, f, el.querySelector(".found")); };
}
/** Read a file, show what it would change, and only then use it. */
export async function importFile(env, blob, box) {
  const { req, store, say } = env;
  const fail = (t) => { box.innerHTML = `<p class="st-e bad" role="alert">${esc(t)}</p>`; };
  if (blob.size > 1_000_000) return fail("This file is too large to be a settings file.");
  let file;
  try { file = JSON.parse(await blob.text()); } catch { return fail("This isn't a SOBA settings file: it can't be read."); }
  await store.flush();
  let p;
  try { p = await req("POST", "/v1/settings/import/preview", { file }); } catch (e) { return fail(`Not loaded: ${e.message}. Nothing was changed.`); }
  const cats = [...new Set(p.changes.map((c) => c.category))], title = (c) => env.registry.categories[c]?.title ?? c;
  if (!p.changes.length && !p.documents.length) { box.innerHTML = `<p role="status">Nothing in this file is different from what you have.</p>${skipped(p, store)}`; return; }
  box.innerHTML = `<h3>What this file would change</h3>${cats.map((c) => `<label class="ck" style="display:flex;gap:8px;margin-top:8px"><input type="checkbox" checked data-cat="${c}"> <b>${esc(title(c))}</b></label><table class="st-tab"><tbody>${p.changes.filter((x) => x.category === c).map((x) => `<tr><th scope="row">${esc(x.label)}</th><td>${esc(valueText(store.defs.get(x.key), x.from))}</td><td>→ ${esc(valueText(store.defs.get(x.key), x.to))}</td></tr>`).join("")}</tbody></table>`).join("")}
    ${p.documents.length ? `<label class="ck" style="display:flex;gap:8px;margin-top:8px"><input type="checkbox" checked data-docs> <span><b>Workspaces and templates</b>: ${p.documents.map((d) => esc(d.name)).join(", ")}. They are added; yours stay.</span></label>` : ""}${skipped(p, store)}
    <div class="st-btns"><button type="button" class="jr-btn">Use the ticked ones</button><button type="button" class="jr-ibtn no">Don't use it</button></div>`;
  box.querySelector(".no").onclick = () => { box.innerHTML = ""; };
  box.querySelector(".jr-btn").onclick = async (e) => {
    e.target.disabled = true;
    try {
      await req("POST", "/v1/settings/import", { file, preview: p.preview, categories: [...box.querySelectorAll("[data-cat]:checked")].map((x) => x.dataset.cat), documents: !!box.querySelector("[data-docs]:checked") });
      await store.load(); await env.ws.load();
      box.innerHTML = '<p role="status">Done. Your settings are in use.</p>'; say("The settings file was loaded.");
    } catch (x) { fail(`Not loaded: ${x.message}.`); }
  };
}
const skipped = (p, store) => (p.skipped.length ? `<details style="margin-top:8px"><summary>${p.skipped.length} left out</summary><ul>${p.skipped.map((s) => `<li>${esc(store.defs.get(s.key)?.label ?? s.key)}: ${esc(s.why)}</li>`).join("")}</ul></details>` : "");

export function resetPanel(el, env) {
  const { req, store, registry, say } = env;
  const cats = Object.entries(registry.categories).filter(([id]) => registry.settings.some((s) => s.category === id && !s.hidden));
  const changed = (id) => [...store.defs.values()].filter((d) => d.category === id && !d.hidden && !store.isDefault(d.id));
  const draw = () => {
    el.innerHTML = `<p>Accounts, trades, journal, drawings and learning progress are never touched by this.</p><div class="st-multi">${cats.map(([id, c]) => { const n = changed(id).length; return `<label><input type="checkbox" value="${id}"${n ? "" : " disabled"}> ${esc(c.title)} <small class="st-small">${n ? `${n} changed` : "default"}</small></label>`; }).join("")}</div>
      <div class="st-btns"><button type="button" class="jr-ibtn" data-a="all">Tick all</button><button type="button" class="jr-btn" data-a="go">Preview the reset</button></div>`;
  };
  el.onclick = async (e) => {
    const a = e.target.closest("button[data-a]")?.dataset.a;
    if (a === "all") for (const x of el.querySelectorAll("input:not(:disabled)")) x.checked = true;
    if (a !== "go") return;
    const ids = [...el.querySelectorAll("input:checked")].map((x) => x.value);
    if (!ids.length) return say("Tick what you want to reset.", "warn");
    try {
      await store.flush();
      const r = await req("POST", "/v1/settings/reset", { categories: ids, confirm: false });
      const dev = ids.flatMap(changed).filter((d) => d.scope === "device" && d.id !== "trading.one_click"), one = ids.includes("trading") && store.get("trading.one_click");
      openDialog("Back to the defaults?", `<table class="st-tab"><thead><tr><th scope="col">Setting</th><th scope="col">Now</th><th scope="col">Default</th></tr></thead><tbody>${[...r.changes.filter((c) => !store.defs.get(c.key)?.hidden).map((c) => [c.label, c.from, c.to, store.defs.get(c.key)]), ...dev.map((d) => [`${d.label} (this device)`, store.get(d.id), d.default, d]), ...(one ? [["One-click trading", true, false, store.defs.get("trading.one_click")]] : [])].map(([l, f, t, d]) => `<tr><th scope="row">${esc(l)}</th><td>${esc(valueText(d, f))}</td><td>${esc(valueText(d, t))}</td></tr>`).join("")}</tbody></table>
        <p class="st-small">Named workspaces, templates, saved styles and your risk rules stay. Reset them where they are listed.</p>`, {
        okLabel: "Reset these", async onOk() {
          await req("POST", "/v1/settings/reset", { categories: ids, confirm: true });
          await store.set(Object.fromEntries(dev.map((d) => [d.id, d.default])));
          if (one) await env.app.trading.setOneClick(false);
          await store.load(); draw(); say("Reset. The defaults are back.");
        },
      });
    } catch (x) { say(x.message, "warn"); }
  };
  draw();
}

const LOCAL = [
  [/^soba\.settings/, "A copy of your settings, so that the page starts with your colors"], [/^soba\.trading/, "Your sign-in key and ticket choices", true], [/^soba\.drawings/, "Drawings on charts. They exist only in this browser", true], [/^soba\.drawingPrefs/, "Drawing styles and tools"],
  [/^soba\.indicators/, "Indicators on the chart"], [/^soba\.(sidebar|chart|chartType|timeframe|tf)/, "What was open last"], [/^soba\.journal/, "Unsaved journal text", true], [/^soba\.workspace/, "The arrangement before the last switch", false, true], [/^soba\./, "Smaller choices of a panel"],
];
export function storagePanel(el, env) {
  const draw = () => {
    const rows = new Map();
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), d = LOCAL.find(([re]) => re.test(k)); if (d) rows.set(d, (rows.get(d) ?? 0) + (k.length + localStorage.getItem(k).length) * 2); }
    el.innerHTML = `<table class="st-tab"><thead><tr><th scope="col">What</th><th scope="col" class="num">Size</th></tr></thead><tbody>${[...rows].map(([d, n]) => `<tr><th scope="row">${esc(d[1])}</th><td class="num">${(n / 1024).toFixed(1)} KB</td></tr>`).join("")}</tbody></table>
      <p class="st-small">The browser keeps about 5 MB for a site. Your records are on the server; clearing the whole site data in the browser signs you out.</p><div class="st-btns"><button type="button" class="jr-ibtn">Clear what was open last</button></div>`;
    el.querySelector("button").onclick = () => {
      openDialog("Clear what was open last?", "<p>Which panel, timeframe, chart type and instrument were open. Sign-in, drawings, indicators and settings stay.</p>", { okLabel: "Clear", async onOk() { for (const k of Object.keys(localStorage)) if (/^soba\.(sidebar|chart|chartType|timeframe|tf|workspace|practice)/.test(k)) localStorage.removeItem(k); env.say("Cleared. You see it the next time SOBA opens."); draw(); } });
    };
  };
  draw();
}

export function deletePanel(el, env) {
  const { req, say } = env;
  el.innerHTML = `<p>Deletes your virtual accounts, trades, journal, learning, conversations, community profile and settings, and signs out every device. Nobody can bring them back.</p><div class="st-btns"><button type="button" class="jr-ibtn danger">Delete my account…</button></div>`;
  el.querySelector("button").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const d = await req("POST", "/v1/me/deletion"), n = (x, w) => `${x} ${w}${x === 1 ? "" : "s"}`;
      openDialog("Delete your account for good?", `<div class="st-box warn">This can't be undone. <button type="button" class="jr-ibtn exp">Download my data first</button></div>
        <ul><li>${n(d.accounts, "virtual account")}${d.open_positions ? `, with ${n(d.open_positions, "open position")}` : ""}</li>${d.challenges.length ? `<li>You leave: ${d.challenges.map((x) => esc(x.name ?? x)).join(", ")}</li>` : ""}${d.competitions.length ? `<li>You withdraw from: ${d.competitions.map((x) => esc(x.name ?? x)).join(", ")}</li>` : ""}${d.hosted.length ? `<li>Competitions you host: ${d.hosted.map((x) => esc(x.name ?? x)).join(", ")}</li>` : ""}<li>${n(d.devices, "signed-in device")}</li></ul>
        <p><b>What stays</b></p><ul>${d.kept.map((k) => `<li>${esc(k)}</li>`).join("")}</ul><label class="f">Type DELETE to confirm<input name="sure" autocomplete="off"></label><p class="st-small">This question is valid until ${esc(realTime(d.expires_at, "clock"))}.</p>`, {
        okLabel: "Delete everything", async onOk(r) {
          if (r.querySelector("[name=sure]").value.trim() !== "DELETE") throw new Error("Type DELETE in capital letters to confirm.");
          await req("POST", "/v1/me/deletion/confirm", { token: d.token, confirm: "DELETE" });
          for (const k of Object.keys(localStorage)) if (k.startsWith("soba.")) localStorage.removeItem(k);
          env.ended("Your account and its records are deleted.");
        },
      }).root.querySelector(".exp").onclick = () => env.download("/v1/me/export", "POST", "soba-data.zip").catch((x) => say(x.message, "warn"));
    } catch (x) { say(x.message, "warn"); } finally { e.target.disabled = false; }
  };
}

// ------------------------------------------------------------------------------ profile, coach
export async function profilePanel(el, env) {
  const { app } = env, me = await app.community.api.me();
  if (!el.isConnected) return;
  if (!me.joined) {
    el.innerHTML = '<p>You have no public profile. You trade as a guest and nobody can find you. A profile is only needed to write in the Community or to appear in public leaderboards under a name.</p><div class="st-btns"><button type="button" class="jr-btn">Create a profile</button></div>';
    el.querySelector("button").onclick = async () => { if (await env.app.community.join()) env.refresh(); };
    return;
  }
  const seen = await app.community.api.preview();
  if (!el.isConnected) return;
  const p = me.privacy, open = seen.open, on = (v) => (open && v ? "✓ Visible" : "Hidden");
  el.innerHTML = `<p>You are <b>@${esc(me.username)}</b>${me.display_name ? ` (${esc(me.display_name)})` : ""}.</p><div class="st-btns"><button type="button" class="jr-btn" data-a="open">Open and edit my profile</button></div>
    <h3>What a stranger sees now</h3><table class="st-tab"><tbody>${[["Name and picture", "✓ Visible"], ["About me and public posts", on(true)], ["Trading results I posted", on(p.performance)], ["Competition results", on(p.competitions)], ["Achievements", on(p.achievements)], ["Points for posts and answers", on(p.contributions)], ["Lists of followers", on(seen.lists)]].map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>
    <p class="st-small">The server builds this view with the same rules it uses for everybody else. Balances, orders and open positions are never on a profile.</p><div class="st-btns"><button type="button" class="jr-ibtn" data-a="privacy">Change what is visible</button></div>`;
  el.onclick = (e) => { const a = e.target.closest("[data-a]")?.dataset.a; if (a === "privacy") env.go({ category: "privacy" }); else if (a) { env.close(); app.community.openWorkspace("profile", me.card.handle); } };
}
export async function conversationsPanel(el, env) {
  const { app } = env;
  el.innerHTML = `<p>Conversations, memories, plans and reviews are listed in the coach. There you can export or delete each one, or everything at once.</p><div class="st-btns"><button type="button" class="jr-btn" data-s="history">Coaching history</button><button type="button" class="jr-ibtn" data-s="settings">Memory, export and delete</button></div>`;
  el.onclick = (e) => { const s = e.target.closest("[data-s]")?.dataset.s; if (s) { env.close(); app.coach.openWorkspace(s); } };
}
