// Autosave for journal text (reviews, daily journal, plans...).
//
// Every change is written to this browser's storage at once, so a refresh, a closed panel or a
// lost connection loses nothing. The server copy is saved a moment after you stop typing. The
// state you see is always one of: "Unsaved changes", "Saving…", "Saved", "Saved on this device
// (offline)" or "Couldn't save". Nothing here touches trading: it only stores your words.

import { saveLocalDraft } from "./model.js";

export const SAVE_TEXT = {
  idle: "",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  local: "Saved on this device (offline). It will be sent when the server is back.",
  failed: "Couldn't save",
};

/**
 * createAutosave({ key, save(value) -> Promise, delay, onState(state, error), storage, timers })
 * change(value) after each edit; flush() to save now (e.g. before closing).
 */
export function createAutosave({ key, save, delay = 900, onState, storage, timers = globalThis }) {
  let timer = null, pending = null, running = null, state = "idle";
  const set = (s, err) => { state = s; onState?.(s, err); };

  async function run() {
    timer = null;
    if (pending === null) return;
    if (running) { await running.catch(() => {}); if (pending === null) return; }
    const value = pending; pending = null;
    set("saving");
    running = (async () => save(value))();
    try {
      await running;
      if (key) saveLocalDraft(key, null, storage);   // the server has it now
      set(pending === null ? "saved" : "dirty");
    } catch (e) {
      // Offline (status 0) keeps the copy on this device and tries again later; anything else is
      // a real refusal (too long, not allowed) and is shown as an error.
      if (pending === null) pending = value;
      if (e?.status === 0) { set("local", e); timer = timers.setTimeout(run, 8000); }
      else set("failed", e);
    } finally { running = null; }
  }

  return {
    get state() { return state; },
    change(value) {
      pending = value;
      if (key) saveLocalDraft(key, value, storage);
      set("dirty");
      if (timer) timers.clearTimeout(timer);
      timer = timers.setTimeout(run, delay);
    },
    async flush() {
      if (timer) { timers.clearTimeout(timer); timer = null; }
      await run();
    },
    cancel() { if (timer) timers.clearTimeout(timer); timer = null; pending = null; if (key) saveLocalDraft(key, null, storage); set("idle"); },
  };
}
