// Chart symbols: the icons you can stamp on the chart from the Symbols menu.
//
// Each symbol is one SVG path in a 24x24 box. The SAME path draws the menu icon (as SVG) and the
// symbol on the chart (as a canvas Path2D), so they always look identical.
//   filled: true  -> the shape is filled with the symbol's color
//   filled: false -> the shape is outlined (stroked)
//   label: "BUY"  -> a text badge instead of a path (trade plan marks)
//
// These are YOUR annotations. When Soba gets real (simulated) order execution, executed trades
// will be drawn by the trading code with their own markers, linked to the trade records, and
// will never be confused with these. That's why the trade plan badges are drawn dashed and
// hollow: they mark a PLAN ("I would buy here"), not an order, and nothing is sent anywhere.

export const SYMBOL_CATEGORIES = [
  { id: "direction", name: "Direction" },
  { id: "analysis", name: "Analysis" },
  { id: "shapes", name: "Shapes" },
  { id: "plan", name: "Trade plan (marks only, not orders)" },
  { id: "learning", name: "Learning" },
];

export const SYMBOLS = [
  { id: "arrowUp", name: "Up arrow", cat: "direction", color: "#26a69a", filled: true, path: "M12 3 20 13h-5v8H9v-8H4z" },
  { id: "arrowDown", name: "Down arrow", cat: "direction", color: "#ef5350", filled: true, path: "M12 21 4 11h5V3h6v8h5z" },
  { id: "arrowLeft", name: "Left arrow", cat: "direction", color: "#ff7a1a", filled: true, path: "M3 12 13 4v5h8v6h-8v5z" },
  { id: "arrowRight", name: "Right arrow", cat: "direction", color: "#ff7a1a", filled: true, path: "M21 12 11 20v-5H3V9h8V4z" },
  { id: "flag", name: "Flag", cat: "analysis", color: "#ff7a1a", filled: true, path: "M5 2h2v20H5zM7 3h12l-3 4.5 3 4.5H7z" },
  { id: "pin", name: "Pin", cat: "analysis", color: "#ff7a1a", filled: true, path: "M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zm0 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" },
  { id: "check", name: "Check mark", cat: "analysis", color: "#26a69a", filled: false, path: "M4 12.5 9.5 18 20 6" },
  { id: "cross", name: "Cross mark", cat: "analysis", color: "#ef5350", filled: false, path: "M5 5l14 14M19 5 5 19" },
  { id: "question", name: "Question mark", cat: "analysis", color: "#6ea8ff", filled: false, path: "M8.5 8.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v1M12 19v.5" },
  { id: "warning", name: "Warning", cat: "analysis", color: "#f5b942", filled: true, path: "M12 2 23 21H1zm-1 7v6h2V9zm0 8v2h2v-2z" },
  { id: "star", name: "Star", cat: "shapes", color: "#f5b942", filled: true, path: "M12 2l2.9 6.9 7.1.6-5.4 4.7 1.7 7.3L12 17.6 5.7 21.5l1.7-7.3L2 9.5l7.1-.6z" },
  { id: "circle", name: "Circle", cat: "shapes", color: "#ff7a1a", filled: false, path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z" },
  { id: "square", name: "Square", cat: "shapes", color: "#ff7a1a", filled: false, path: "M4 4h16v16H4z" },
  { id: "diamond", name: "Diamond", cat: "shapes", color: "#ff7a1a", filled: false, path: "M12 2 22 12 12 22 2 12z" },
  { id: "triangle", name: "Triangle", cat: "shapes", color: "#ff7a1a", filled: false, path: "M12 3 22 21H2z" },
  { id: "dot", name: "Dot", cat: "shapes", color: "#ff7a1a", filled: true, path: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z" },
  { id: "eye", name: "Watch this", cat: "analysis", color: "#6ea8ff", filled: false, path: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" },
  { id: "lightning", name: "Sharp move", cat: "analysis", color: "#f5b942", filled: true, path: "M13 2 4 14h6l-1 8 9-12h-6z" },
  { id: "clock", name: "Time", cat: "analysis", color: "#c9ced6", filled: false, path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2" },
  { id: "target", name: "Target", cat: "analysis", color: "#ff7a1a", filled: false, path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 1v4M12 19v4M1 12h4M19 12h4" },
  { id: "magnifier", name: "Look closer", cat: "analysis", color: "#c9ced6", filled: false, path: "M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM14.5 14.5 21 21" },
  { id: "planBuy", name: "Planned buy", cat: "plan", color: "#26a69a", label: "BUY" },
  { id: "planSell", name: "Planned sell", cat: "plan", color: "#ef5350", label: "SELL" },
  { id: "planEntry", name: "Planned entry", cat: "plan", color: "#ff7a1a", label: "ENTRY" },
  { id: "planExit", name: "Planned exit", cat: "plan", color: "#c9ced6", label: "EXIT" },
  { id: "planStop", name: "Planned stop", cat: "plan", color: "#ef5350", label: "STOP" },
  { id: "planTarget", name: "Planned target", cat: "plan", color: "#26a69a", label: "TARGET" },
  { id: "idea", name: "Idea", cat: "learning", color: "#f5b942", filled: false, path: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" },
  { id: "lesson", name: "Lesson", cat: "learning", color: "#6ea8ff", filled: false, path: "M4 5c3-1 6-1 8 1 2-2 5-2 8-1v14c-3-1-6-1-8 1-2-2-5-2-8-1zM12 6v14" },
  { id: "learned", name: "Learned", cat: "learning", color: "#ff7a1a", filled: true, path: "M12 4 1 9l11 5 9-4.1V16h2V9zM6 12.6V17c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.4l-6 2.7z" },
  { id: "info", name: "Info", cat: "learning", color: "#6ea8ff", filled: false, path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5" },
];

export const getSymbol = (id) => SYMBOLS.find((s) => s.id === id) ?? null;

/** Symbols whose name, id or category matches the search text. */
export function searchSymbols(q) {
  const s = (q ?? "").trim().toLowerCase();
  if (!s) return SYMBOLS;
  return SYMBOLS.filter((x) => x.name.toLowerCase().includes(s) || x.id.toLowerCase().includes(s) || x.cat.includes(s));
}

/** SVG markup for a symbol's menu icon. */
export function symbolSvg(sym, size = 20) {
  if (sym.label) {
    const fs = sym.label.length > 4 ? 5.2 : 6.5;
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><rect x="1" y="6.5" width="22" height="11" rx="3" fill="none" stroke="${sym.color}" stroke-width="1.4" stroke-dasharray="2.5 1.6"/>` +
      `<text x="12" y="14.3" font-size="${fs}" font-weight="700" text-anchor="middle" fill="${sym.color}" font-family="system-ui,sans-serif">${sym.label}</text></svg>`;
  }
  const paint = sym.filled ? `fill="${sym.color}" stroke="none"` : `fill="none" stroke="${sym.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="${sym.path}" ${paint} fill-rule="evenodd"/></svg>`;
}
