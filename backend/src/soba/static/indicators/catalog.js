// Loads every indicator definition file so they register themselves. Import this once.
// To add a category file, import it here.
import "./trend.js";
import "./momentum.js";
import "./volatility.js";
import "./volume.js";
import "./structure.js";
import "./levels.js";
import "./patterns.js";
import "./profile.js";

export * from "./registry.js";
