// Trading Academy: the graduation-cap icon in the right sidebar (after Market Watch, the Journal
// and Analytics), the compact Academy panel and the full Academy workspace.
//
//   model.js      pure helpers (formatting, chart coordinates, submissions): tested in Node
//   api.js        REST calls (/v1/academy/...)
//   chart.js      the educational chart (its own Lightweight Charts instance, never the live one)
//   diagrams.js   static teaching diagrams (SVG)
//   items.js      questions, exercises, reflections, calculators and result feedback
//   lesson.js     the lesson player (typed content blocks, one section at a time)
//   labs.js       SOBA Labs (exercise labs, and broker labs on an isolated lab account)
//   panel.js      the compact sidebar panel
//   workspace.js  the full workspace (Overview ... Glossary)
//
// The server grades everything, awards XP once per milestone and estimates mastery from graded
// evidence only. Opening the Academy never pauses the market or touches positions.

import { createAcademyApi } from "./api.js";
import { createAcademyPanel, CAP_ICON } from "./panel.js";
import { createAcademyWorkspace } from "./workspace.js";
import { injectAcademyCss } from "./styles.js";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** opts: { sidebar, client (trading client), LC, say(text) } */
export function addAcademy(opts) {
  injectAcademyCss();
  const api = createAcademyApi(opts.client);
  let panel = null, workspace = null, contexts = null;

  function ws() {
    workspace ??= createAcademyWorkspace({ api, LC: opts.LC, onClose: () => panel?.refresh() });
    return workspace;
  }
  async function openWorkspace(section = "overview", arg = null) {
    try { await api.ensure(); } catch (e) { opts.say?.(`Academy unavailable: ${e.message}`); return; }
    ws().open(section, arg);
  }

  opts.sidebar.register({
    id: "academy",
    label: "Trading Academy",
    shortcut: `${IS_MAC ? "⌥" : "Alt+"}A`,
    icon: CAP_ICON,
    width: 340,
    mount(el) { panel = createAcademyPanel(el, { api, openWorkspace }); },
    onShow() { panel?.onShow(); },
    onHide() { panel?.onHide(); },
  });

  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyA") return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    opts.sidebar.toggle("academy");
  });

  /** Open what a part of the app links to (e.g. "analytics:expectancy"). */
  async function learn(key) {
    try {
      await api.ensure();
      const c = await api.context(key);
      if (c.lesson?.status === "published") return openWorkspace("lesson", c.lesson.id);
      if (c.lab) return openWorkspace("lab", c.lab.id);
      if (c.glossary) return openWorkspace("glossary", c.glossary.id);
    } catch (e) { opts.say?.(`Academy: ${e.message}`); }
  }
  // Other modules ask without importing the Academy: dispatch a "soba:learn" event.
  window.addEventListener("soba:learn", (e) => { if (e.detail?.key) learn(e.detail.key); });

  async function loadContexts() {
    try {
      const [c, p] = await Promise.all([api.contexts(), api.profile()]);
      contexts = p.prefs?.contextual === false ? {} : c.contexts;
    } catch { contexts = {}; }
    return contexts;
  }

  return {
    api,
    get panel() { return panel; },
    get workspace() { return workspace; },
    openWorkspace,
    learn,
    /** Label for a contextual "Learn" link, or null (none, or turned off in the settings). */
    async learnLabel(key) { return ((contexts ?? (await loadContexts()))[key]) ?? null; },
  };
}
