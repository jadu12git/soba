// "Share" and "Discuss" buttons for the rest of the app. A page only includes the button;
// community/index.js listens. A click opens a draft with the record picked: you see what others
// would get, choose the parts, and nothing is public until you press Publish.

import { esc } from "../journal/model.js";

export const SHARES = {
  chart: { type: "idea", attach: "chart", label: "Share chart" },
  trade: { type: "trade", attach: "trade", label: "Share trade" },
  lessonlearned: { type: "lesson", attach: "trade", label: "Share my lesson" },
  strategy: { type: "strategy", attach: "strategy", label: "Share" },
  performance: { type: "achievement", attach: "performance", label: "Share results" },
  challenge: { type: "challenge", attach: "challenge", label: "Share result" },
  competition: { type: "challenge", attach: "competition", label: "Share result" },
  achievement: { type: "achievement", attach: "achievement", label: "Share" },
  lesson: { label: "Discuss" },
};
export const shareButton = (kind, ref = "") => `<button type="button" class="jr-ibtn cm-share" data-cm-share="${esc(kind)}" data-cm-ref="${esc(ref)}" title="${kind === "lesson" ? "Opens the community's discussion of this lesson" : "Opens a draft. Nothing is public until you publish it."}">${SHARES[kind].label}</button>`;
