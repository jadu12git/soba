// Loads every indicator definition file so they register themselves. Import this once.
// To add a category file, import it here.
import "./trend.js";
import "./momentum.js";
import "./volatility.js";
import "./volume.js";

export * from "./registry.js";
