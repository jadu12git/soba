// Chart symbols: the icons you can stamp on the chart from the Symbols menu.
//
// Each symbol is one SVG path in a 24x24 box. The SAME path draws the menu icon (as SVG) and the
// symbol on the chart (as a canvas Path2D), so they always look identical.
//   filled: true  -> the shape is filled with the symbol's color
//   filled: false -> the shape is outlined (stroked)
//
// These are YOUR annotations. When Soba gets real (simulated) order execution, executed trades
// will be drawn by the trading code with their own markers, linked to the trade records, and
// will never be confused with these.

export const SYMBOL_CATEGORIES = [
  { id: "direction", name: "Direction" },
  { id: "analysis", name: "Analysis" },
  { id: "shapes", name: "Shapes" },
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
  const paint = sym.filled ? `fill="${sym.color}" stroke="none"` : `fill="none" stroke="${sym.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="${sym.path}" ${paint} fill-rule="evenodd"/></svg>`;
}
