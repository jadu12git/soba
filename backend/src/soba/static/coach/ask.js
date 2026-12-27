// "Ask AI" buttons for the rest of the app: the journal, the analytics, the Academy, challenges,
// competitions. A page only includes the button; coach/index.js listens for the click, adds the
// record to a new question and waits. Nothing is sent until the learner presses Send.

import { esc } from "../journal/model.js";

/** What each button asks at first. The text can be changed before sending. */
export const ASKS = {
  trade: { mode: "trade", text: "Please review this trade with me.", label: "Ask AI" },
  journal: { mode: "trade", text: "What can I learn from what I wrote about this trade?", label: "Ask AI about my notes" },
  lesson: { mode: "general", text: "I would like help with this lesson. Can you explain the main idea with an example?", label: "Ask AI" },
  challenge: { mode: "challenge", text: "Please go through this attempt with me: what happened, and what should I practise?", label: "Ask AI" },
  competition: { mode: "competition", text: "Please go through this result with me. What does each part of the score tell me?", label: "Ask AI" },
  metric: { mode: "performance", text: "What does this number mean for my trading, and what can't it tell me?", label: "Ask AI", also: [["performance", "last:50"]] },
};

export const askButton = (kind, ref) =>
  `<button type="button" class="jr-ibtn ai-ask" data-ai-kind="${esc(kind)}" data-ai-ref="${esc(ref)}" title="Opens the AI Coach with this added to your question. Nothing is sent yet.">✦ ${esc(ASKS[kind].label)}</button>`;
