// Small helpers shared by the indicator definition files (trend.js, momentum.js, ...).

import { source } from "./math.js";

export const lengthInput = (def = 14, label = "Length", key = "length", max = 500) =>
  ({ key, label, type: "int", default: def, min: 1, max, step: 1 });
export const sourceInput = (def = "close") => ({ key: "source", label: "Source", type: "source", default: def });

/**
 * Build a calculator from one function that does the math for a candle.
 *   step(bar, value, commit): `value(block, x)` returns block.push(x) when committing a closed
 *   candle and block.peek(x) for the forming one, so one piece of code serves both.
 */
export function calculator(step) {
  const push = (block, x) => block.push(x);
  const peek = (block, x) => block.peek(x);
  return {
    push: (bar) => step(bar, push, true),
    peek: (bar) => step(bar, peek, false),
  };
}

export { source };

/** a - b, or null if either is missing. */
export const diff = (a, b) => (a === null || b === null ? null : a - b);
