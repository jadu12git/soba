// Chart screenshots for the journal.
//
// A screenshot is a picture of YOUR live chart at that moment (Lightweight Charts draws it from
// the chart's own canvas), so it is never made up. Automatic screenshots are taken when a
// position opens and when it closes, but only if the chart is showing that instrument right
// then; otherwise none is taken (the journal can still redraw the trade from market history,
// and labels that chart as reconstructed).

const THUMB_W = 320;

function toBlob(canvas, type = "image/jpeg", quality = 0.86) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode the image"))), type, quality));
}

export async function thumbnail(source) {
  const bmp = source instanceof Blob ? await createImageBitmap(source) : source;
  const scale = Math.min(1, THUMB_W / bmp.width);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return toBlob(c, "image/jpeg", 0.75);
}

/**
 * createCapture({ api, chart, getSymbol, getMarket, prefs() })
 */
export function createCapture({ api, chart, getSymbol, getMarket, prefs }) {
  async function upload(blob, target) {
    const att = await api.upload(blob, target);
    try { await api.setThumbnail(att.id, await thumbnail(blob)); att.has_thumb = true; } catch { /* the full image is enough */ }
    return att;
  }

  async function shot(target) {
    const canvas = chart.takeScreenshot();
    const blob = await toBlob(canvas);
    return upload(blob, { source: "screenshot", ...target, meta: { symbol: getSymbol(), market: getMarket(), w: canvas.width, h: canvas.height, ...(target.meta ?? {}) } });
  }

  return {
    upload,
    /** Screenshot of the live chart now, attached to a position, a day or a setup. */
    shot,
    /** From the broker's account events: automatic screenshots at open and close. */
    async onAccountEvent(ev) {
      if (!prefs().auto_screenshots || !ev?.position_id) return;
      if (ev.type !== "position.opened" && ev.type !== "position.closed") return;
      if (ev.data?.symbol !== getSymbol()) return;   // the chart shows something else: no picture
      try {
        await shot({ position_id: ev.position_id, phase: ev.type === "position.opened" ? "during" : "after", source: "auto", meta: { moment: ev.type === "position.opened" ? "entry" : "exit", sim_t: ev.sim_t } });
      } catch { /* screenshots are a convenience; trading never waits for them */ }
    },
  };
}
