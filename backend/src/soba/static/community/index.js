// Social & Community: the two people in the right sidebar (after the AI Coach), the compact lists
// next to the chart, and the workspace.
//
//   model.js        pure helpers (safe text, times, drafts, what a chart shares): tested in Node
//   api.js          REST calls (/v1/community/...); store.js what the page knows and live updates
//   views.js        people, posts and records; chart.js a frozen shared chart; post.js one post
//   composer.js     writing a post; dialogs.js joining and choosing what to share
//   pages.js, people.js, groups.js, messages.js, moderation.js, room.js   the pages
//   panel.js, workspace.js   the two frames; share.js the buttons in the rest of SOBA
//
// Every permission is decided by the server for every request. This folder reads the live chart to
// share it, and paints a practice room's annotations over it. It never creates the chart again,
// never places an order, and when the community is down the rest of the page doesn't notice.

import { registerShortcut } from "../shortcuts.js";
import { TF_SECONDS } from "../drawings/index.js";
import { getTool } from "../drawings/registry.js";
import { getIndicator } from "../indicators/registry.js";
import { getChartType } from "../chart-types.js";
import { createCommunityApi } from "./api.js";
import { createStore } from "./store.js";
import { createDraft } from "./composer.js";
import { createPanel } from "./panel.js";
import { createWorkspace } from "./workspace.js";
import { createRoomLayer, roomView } from "./room.js";
import { audienceDialog, collectionDialog, editDialog, joinDialog, recordDialog, updateDialog, chartDialog, wireTags } from "./dialogs.js";
import { SHARES } from "./share.js";
import { fillMedia } from "./views.js";
import { chartPayload } from "./model.js";
import { COMMUNITY_ICON, injectCommunityCss } from "./styles.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const OTHER = ".jr-ws, .an-ws, .ac-ws, .ch-ws"; // full pages that cover the sidebar

/** What may be read from the live chart. It only reads; openMarket() uses the page's own switch. */
export function createPage({ state, chart, view, indicators, drawings, typePicker, openMarket, openSymbol }) {
  const scope = () => ({ workspace: "default", market: state.market, instance: state.markets[state.market]?.seed_commitment ?? "", symbol: state.symbol });
  const list = () => (drawings.controller.model().hidden ? [] : drawings.store.inScope(scope()).filter((d) => d.visible && (!d.tfs || d.tfs.includes(state.tf))));
  const label = (d) => d.name || getTool(d.type)?.name || d.type;
  const pick = (ids) => list().filter((d) => ids.includes(d.id));
  return {
    ready: () => !!(state.market && state.symbol && drawings.bars().times.length),
    now: () => ({ market: state.market, symbol: state.symbol, tf: state.tf }),
    instrument: () => { const i = state.instruments[state.symbol]; return { tick: +(i?.tick_size ?? 0.01), precision: i?.precision ?? 2 }; },
    drawings: () => list().map((d) => ({ id: d.id, label: label(d) })),
    selected() { const ids = drawings.controller.selected, d = ids.length === 1 ? drawings.store.get(ids[0]) : null; return d ? { id: d.id, label: label(d) } : null; },
    shareable: (ids) => chartPayload({ ...scope(), tf: state.tf, drawings: pick(ids) }).drawings,
    indicatorNames: () => indicators.state.instances.filter((i) => i.visible !== false && !i.calcTf && (!i.timeframes || i.timeframes.includes(state.tf))).map((i) => getIndicator(i.id)?.label(i.params) ?? i.id),
    chart({ part = "view", indicators: withInd = true, drawings: ids = [], note = "" }) {
      const { times } = drawings.bars(), tfSec = TF_SECONDS[state.tf] ?? 60, last = times.at(-1);
      let from = times.at(-120) ?? times[0], to = null, end = last;
      const r = part === "view" && getChartType(view().type)?.kind === "time" ? chart.timeScale().getVisibleRange() : null;
      if (r && typeof r.from === "number") { from = r.from; if (r.to < last) { end = r.to; to = (r.to + tfSec) * 1000; } }
      return chartPayload({
        ...scope(), tf: state.tf, from: from * 1000, to, chartType: view().type, chartOptions: typePicker.optionsFor(view().type), drawings: pick(ids), notes: note ? [{ t: end * 1000, text: note }] : [],
        instances: withInd ? indicators.state.instances : [], panes: withInd ? indicators.state.panes ?? [] : [],
      });
    },
    async openMarket(market, symbol, tf) { if (market !== state.market) await openMarket(market); openSymbol(symbol, tf); },
  };
}

/**
 * opts: { sidebar, trading, chart, LC, wrap, state, view(), indicators, drawings, typePicker, send,
 *         openMarket(id), openSymbol(symbol, tf), journal, academy, challenges, competitions, coach, say }
 */
export function addCommunity(opts) {
  injectCommunityCss(); wireTags();
  const { sidebar, trading, wrap, chart, drawings, say } = opts;
  const api = createCommunityApi(trading.client), store = createStore({ api, send: opts.send }), page = createPage(opts);
  const draft = createDraft({ api, store });
  const layer = createRoomLayer({ wrap, chart, drawings, getSeries: () => opts.view().series, page });
  let panel = null, workspace = null;
  const leave = () => workspace?.close();
  const closeOthers = () => { for (const m of [opts.journal, opts.academy, opts.challenges, opts.competitions]) if (m.workspace?.isOpen) m.workspace.close(); };

  const ctx = {
    api, store, page, draft, say, LC: opts.LC, memory: {}, autoAdd: null,
    go: (sec, arg = null, o = {}) => { workspace ??= createWorkspace(ctx); return workspace.isOpen ? workspace.show(sec, arg, o) : workspace.open(sec, arg, o); },
    back: () => workspace?.back(), reload: () => workspace?.reload(),
    openWorkspace: (sec, arg) => { workspace ??= createWorkspace(ctx); return workspace.open(sec, arg); },
    /** Writing needs a profile: asks once, in a dialog, at the moment it is needed. */
    async need() {
      if (!store.me || !store.catalog) await store.load();
      if (store.me.joined && store.me.guidelines_accepted) return true;
      return joinDialog(ctx);
    },
    async openName(name) {
      const p = (await api.suggest(name).catch(() => ({ items: [] }))).items.find((x) => x.username.toLowerCase() === name.toLowerCase());
      if (p) ctx.go("profile", p.handle); else say(`There is no @${name} you can see.`, "warn");
    },
    openLesson: (id) => { leave(); opts.academy.openWorkspace("lesson", id); },
    openPlaybook: (id) => { leave(); opts.journal.openWorkspace("setup", id); },
    openOther: (what) => { leave(); opts[what].openWorkspace(); },
    openCompare: (id) => ctx.go("compare", id),
    async openComposer(d) { if (d) await draft.start(d); ctx.go("compose"); },
    openRoom(id) { leave(); closeOthers(); sidebar.show("community"); panel.openRoom(id); },
    leaveRoom: () => panel?.leaveRoom(),
    writeTo: (p) => ctx.go("messages", { to: { handle: p.handle, name: p.name, username: p.username, avatar: p.avatar, picture: p.picture, official: p.official } }),
    collectionDialog: (p) => collectionDialog(ctx, p), editDialog: (p, f) => editDialog(ctx, p, f), updateDialog: (p, f) => updateDialog(ctx, p, f), audienceDialog: (p, f) => audienceDialog(ctx, p, f),
    askAi(p) { leave(); opts.coach.ask({ mode: "general", text: `Please read the community post “${p.title}” (${p.id}) and summarise the discussion. Which points do people agree on, and what is still open?` }); },
    fill: (el) => fillMedia(el, ctx),
    onClose() { panel?.visible(true); },
  };

  sidebar.register({
    id: "community", label: "Community", shortcut: `${IS_MAC ? "⌥" : "Alt+"}U`, icon: COMMUNITY_ICON, width: 380,
    mount(el) { panel = createPanel(el, ctx, layer, roomView); },
    onShow() { panel?.visible(true); if (store.me) store.load().catch(() => {}); }, onHide() { panel?.visible(false); },
  });
  const covered = () => [...document.querySelectorAll(OTHER)].some((x) => !x.hidden);
  registerShortcut({ id: "panel.community", label: "Community", group: "Panels", keys: "Alt+KeyU", typingIn: ".cm", run: () => { if (!covered()) sidebar.toggle("community"); } });

  async function share(kind, ref = "") {
    const s = SHARES[kind];
    try {
      if (kind === "lesson") return ctx.go("lesson", ref);
      if (!(await ctx.need())) return;
      if (store.me.limits.closed_types.includes(s.type)) return say(store.me.limits.text, "warn");
      await draft.start({ type: s.type });
      ctx.autoAdd = (add) => (s.attach === "chart" ? chartDialog(ctx, add) : recordDialog(ctx, s.attach, add, ref));
      ctx.go("compose");
    } catch (x) { say(x.message, "warn"); }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-cm-share]"); if (!b) return;
    b.closest(".jr-dlg-back")?.querySelector(".cancel")?.click();
    share(b.dataset.cmShare, b.dataset.cmRef);
  });

  // A link to a post: .../#community/post/<id>
  const link = () => { const m = /^#community\/post\/([\w-]{4,60})$/.exec(location.hash); if (m) { history.replaceState(null, "", location.pathname + location.search); ctx.go("post", m[1]); } };
  addEventListener("hashchange", link); setTimeout(link, 0);

  return {
    api, store, page, draft, share, openWorkspace: ctx.openWorkspace, openRoom: ctx.openRoom, onMessage: store.onMessage, onWsOpen: store.onWsOpen,
    /** A draft the AI Coach prepared, after the user accepted it. */
    async openDraft(id) { try { if (!(await ctx.need())) return; const row = (await api.drafts()).items.find((d) => d.id === id); if (!row) return say("That draft was published or deleted.", "warn"); await draft.open(row); ctx.go("compose"); } catch (x) { say(x.message, "warn"); } },
    get panel() { return panel; }, get workspace() { return workspace; }, roomLayer: layer,
    /** The settings changed something here. */
    async refresh() { if (store.me) await store.load(); },
    /** Make a profile, after a question. Resolves true when there is one. */
    join: () => ctx.need(),
  };
}
