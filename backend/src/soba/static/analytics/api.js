// Performance Analytics REST calls (/v1/analytics/...). JSON goes through the trading client's
// req() (same guest token). Reports are files, so they use fetch() with the same token and are
// handed to the browser as a download (or printed from a hidden frame for "Save as PDF").
// Analytics is read-only: none of these calls can change a trade, an order or a balance.

import { query } from "../journal/model.js";

const A = "/v1/analytics";

export function createAnalyticsApi(client) {
  const req = (m, p, b) => client.req(m, A + p, b);
  let defs = null;

  async function file(path) {
    await client.ensureToken();
    const r = await fetch(A + path, { headers: { Authorization: `Bearer ${client.token}` } });
    if (!r.ok) {
      let msg = `Report failed (${r.status})`;
      try { msg = (await r.json()).detail ?? msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    return r;
  }

  return {
    view: (name, q) => req("GET", `/${name}` + query(q)),
    trades: (q) => req("GET", "/trades" + query(q)),
    /** Metric definitions, fetched once per page. */
    definitions() {
      defs ??= req("GET", "/definitions");
      defs.catch(() => { defs = null; });
      return defs;
    },
    prefs: () => req("GET", "/prefs"),
    setPrefs: (p) => req("PATCH", "/prefs", p),
    simulate: (body) => req("POST", "/simulate", body),

    /** Download a report in json | csv | md | html. */
    async download(format, q, sections) {
      const r = await file("/report" + query({ ...q, format, sections: sections.join(",") }));
      const name = /filename="?([^";]+)/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? `soba-analytics.${format}`;
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
    /** Printable report: the HTML report in a hidden frame, then the browser's print dialog
     *  (where "Save as PDF" makes the PDF). The frame is sandboxed and has no scripts. */
    async print(q, sections) {
      const r = await file("/report" + query({ ...q, format: "html", sections: sections.join(",") }));
      const html = await r.text();
      const f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-modals allow-same-origin");
      f.setAttribute("aria-hidden", "true");
      f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      f.srcdoc = html;
      document.body.appendChild(f);
      await new Promise((ok) => { f.onload = ok; });
      f.contentWindow.focus();
      f.contentWindow.print();
      setTimeout(() => f.remove(), 60_000);
    },
  };
}
