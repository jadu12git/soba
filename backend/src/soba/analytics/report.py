"""Performance reports: JSON (``soba-analytics/1``), CSV, Markdown and a printable HTML page
(print it to PDF from the browser). Generated on request from the same views as the pages, so a
report can never show a number the dashboard doesn't.

Private information (emotions, your written lessons) is included only when you select the
``emotions`` or ``reflections`` section. Every format carries the simulated-trading notice.
"""

from __future__ import annotations

import csv
import html
import io
import json
from typing import TYPE_CHECKING, Any

from soba.analytics import definitions as defs
from soba.analytics.common import money, ratio

if TYPE_CHECKING:
    from soba.analytics.service import Analytics

SECTIONS = (
    "summary", "equity", "risk", "strategy", "instruments", "behavior", "learning",
    "definitions", "trades", "emotions", "reflections",
)  # fmt: skip
DEFAULT_SECTIONS = (
    "summary",
    "equity",
    "risk",
    "strategy",
    "instruments",
    "behavior",
    "learning",
    "definitions",
)
PRIVATE = ("emotions", "reflections")
FORMULA = ("=", "+", "-", "@", "\t", "\r")


def _csv_safe(v: Any) -> str:
    s = "" if v is None else str(v)
    return "'" + s if s.startswith(FORMULA) and not _is_number(s) else s


def _is_number(s: str) -> bool:
    try:
        float(s)
        return True
    except ValueError:
        return False


def build(svc: Analytics, user: str, q: dict[str, Any], sections: list[str]) -> dict[str, Any]:
    bad = [s for s in sections if s not in SECTIONS]
    if bad:
        from soba.analytics.filters import bad as err

        raise err(f"unknown report sections: {', '.join(bad)}")
    secs = sections or list(DEFAULT_SECTIONS)
    ov = svc.overview(user, q)
    out: dict[str, Any] = {
        "format": "soba-analytics/1",
        "simulated": True,
        "notice": defs.SIMULATED_NOTE,
        "meta": ov["meta"],
        "sections": secs,
    }
    if "summary" in secs:
        out["summary"] = {
            k: ov[k]
            for k in ("live", "account_return", "history", "stats", "periods", "recovery_factor")
        }
        out["insights"] = svc.insights(user, q)["items"]
    if "equity" in secs:
        e = svc.equity(user, q)
        out["equity"] = {
            k: e.get(k) for k in ("available", "reason", "equity", "balance", "drawdown", "markers")
        }
    if "risk" in secs:
        r = svc.risk(user, q)
        out["risk"] = {
            k: r[k] for k in ("planned", "violations", "stops", "losses", "r", "risk_adjusted")
        }
    if "strategy" in secs:
        s = svc.strategy(user, q)
        out["strategy"] = {k: s[k] for k in ("setups", "strategies", "direction", "robustness")}
    if "instruments" in secs:
        m = svc.market(user, q)
        out["instruments"] = {k: m[k] for k in ("instruments", "asset_classes", "conditions")}
    if "behavior" in secs or "emotions" in secs:
        b = svc.behavior(user, q)
        if "behavior" in secs:
            out["behavior"] = {
                k: b[k]
                for k in ("mistakes", "positives", "any_mistake", "objective", "process", "matrix")
            }
        if "emotions" in secs:
            out["emotions"] = b["emotions"]
    if "learning" in secs:
        lr = svc.learning(user, q)
        out["learning"] = {k: lr[k] for k in ("comparison", "objectives", "sessions", "trend")}
    if "definitions" in secs:
        out["definitions"] = defs.DEFS
    if "trades" in secs or "reflections" in secs:
        c = svc._ctx(user, q)
        rows = []
        for t in c.trades:
            row: dict[str, Any] = {
                "entry_id": t.entry_id,
                "symbol": t.symbol,
                "direction": t.direction,
                "quantity": str(t.quantity),
                "opened_sim": t.opened_sim,
                "closed_sim": t.closed_sim,
                "closed_at": t.closed_at,
                "practice_day": t.practice_day,
                "gross": money(t.gross),
                "commission": money(t.commission),
                "financing": money(t.financing),
                "net": money(t.net),
                "planned_risk": money(t.planned_risk),
                "r": ratio(t.r),
                "exit_reason": t.exit_reason,
                "review": t.status,
                "setup": c.ds.setups.get(t.setup_id or "", {}).get("name"),
                "process": t.process["text"],
            }
            if "reflections" in secs:
                row["lesson"] = t.review.get("lesson")
                row["did_well"] = t.review.get("did_well")
                row["improve"] = t.review.get("improve")
            rows.append(row)
        out["trades"] = rows
    return out


GROUP_COLS = (
    "label", "trades", "net", "win_rate", "profit_factor", "expectancy", "avg_win", "avg_loss",
    "avg_r", "r_trades", "largest_loss", "review_rate",
)  # fmt: skip


def to_csv(rep: dict[str, Any]) -> str:
    """One CSV file with a titled table per selected section (blank line between tables)."""
    buf = io.StringIO()
    w = csv.writer(buf)

    def table(title: str, cols: tuple[str, ...] | list[str], rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        w.writerow([f"# {title}"])
        w.writerow(cols)
        for r in rows:
            w.writerow([_csv_safe(r.get(c)) for c in cols])
        w.writerow([])

    w.writerow(["# SOBA performance report (simulated practice, not real money)"])
    w.writerow(["# " + rep["meta"]["scope"] + " · " + rep["meta"]["period"]["label"]])
    w.writerow(["# definitions " + str(rep["meta"].get("version", ""))])
    w.writerow([])
    summ = rep.get("summary") or {}
    st = summ.get("stats")
    if st:
        flat = [
            {"metric": k, "value": v}
            for k, v in st.items()
            if not isinstance(v, (dict, list)) and k != "sample"
        ]
        live = summ.get("live") or {}
        flat += [
            {"metric": f"account_{k}", "value": v}
            for k, v in live.items()
            if not isinstance(v, (dict, list))
        ]
        table("Summary", ("metric", "value"), flat)
    eq = rep.get("equity") or {}
    if eq.get("available"):
        src = eq["equity"] if (eq.get("equity") or {}).get("available") else eq.get("balance")
        table(
            "Equity" if src is eq.get("equity") else "Balance (realized)",
            ("t", "v"),
            (src or {}).get("points") or [],
        )
    risk = rep.get("risk") or {}
    if risk.get("r"):
        table("R-multiple buckets", ("label", "count", "share"), risk["r"]["buckets"])
    strat = rep.get("strategy") or {}
    table("Setups", GROUP_COLS, strat.get("setups") or [])
    table("Long vs short", GROUP_COLS, strat.get("direction") or [])
    inst = rep.get("instruments") or {}
    table("Instruments", GROUP_COLS, inst.get("instruments") or [])
    beh = rep.get("behavior") or {}
    tag_cols = ("label", "kind", "count", "of", "frequency", "combined_net", "avg_net", "avg_r")
    table("Mistake tags", tag_cols, beh.get("mistakes") or [])
    table("Positive tags", tag_cols, beh.get("positives") or [])
    learn = rep.get("learning") or {}
    if learn.get("comparison"):
        table(
            "Comparison: "
            + learn["comparison"]["previous_label"]
            + " vs "
            + learn["comparison"]["current_label"],
            ("label", "previous", "current", "abs_change", "change_unit", "rel_change_pct"),
            learn["comparison"]["rows"],
        )
    emo = rep.get("emotions") or {}
    for ph in emo.get("phases") or []:
        table(
            "Emotions (private): " + ph["label"],
            ("emotion", "trades", "avg_net", "avg_planned_risk", "followed_plan"),
            ph["rows"],
        )
    trades = rep.get("trades") or []
    if trades:
        table("Trades", list(trades[0]), trades)
    return buf.getvalue()


def _md_escape(s: Any) -> str:
    return str("" if s is None else s).replace("|", "\\|").replace("\n", " ")


def to_markdown(rep: dict[str, Any]) -> str:
    m = rep["meta"]
    out = [
        "# SOBA performance report",
        "",
        f"> {rep['notice']}",
        "",
        f"- Scope: {m['scope']}",
        f"- Period: {m['period']['label']} ({m['basis_label']})",
        f"- Calculated: version {m['version']}",
    ]
    if m.get("subset_note"):
        out.append(f"- {m['subset_note']}")
    st = (rep.get("summary") or {}).get("stats")
    if st:
        out += ["", "## Performance", "", "| Metric | Value |", "|---|---|"]
        for label, k in (
            ("Completed trades", "trades"),
            ("Net P&L", "net"),
            ("Win rate %", "win_rate"),
            ("Profit factor", "profit_factor"),
            ("Expectancy", "expectancy"),
            ("Average win", "avg_win"),
            ("Average loss", "avg_loss"),
            ("Average R", "avg_r"),
            ("Review completion %", "review_rate"),
            ("Costs", "costs"),
        ):
            out.append(f"| {label} | {_md_escape(st.get(k) if st.get(k) is not None else '—')} |")
    for ins in rep.get("insights") or []:
        if ins is (rep.get("insights") or [None])[0]:
            out += ["", "## Observations", ""]
        out.append(f"- {_md_escape(ins['text'])} (sample {ins['sample']})")
    if rep.get("strategy"):
        out += [
            "",
            "## Setups",
            "",
            "| Setup | Trades | Net | Win rate | Avg R |",
            "|---|---|---|---|---|",
        ]
        for r in rep["strategy"]["setups"]:
            out.append(
                f"| {_md_escape(r['label'])} | {r['trades']} | {r['net']} | "
                f"{r['win_rate'] or '—'} | {r['avg_r'] or '—'} |"
            )
    if rep.get("instruments"):
        out += [
            "",
            "## Instruments",
            "",
            "| Instrument | Trades | Net | Win rate |",
            "|---|---|---|---|",
        ]
        for r in rep["instruments"]["instruments"]:
            wr = r["win_rate"] or "—"
            out.append(f"| {_md_escape(r['label'])} | {r['trades']} | {r['net']} | {wr} |")
    if rep.get("behavior"):
        out += ["", "## Recorded behaviours (reviewed trades)", ""]
        for r in rep["behavior"]["mistakes"] + rep["behavior"]["positives"]:
            out.append(f"- {_md_escape(r['text'])} Recorded in {r['count']} of {r['of']}.")
    if rep.get("definitions"):
        out += ["", "## Definitions", ""]
        for d in rep["definitions"].values():
            out.append(f"- **{d['label']}**: {d['how']}")
    out += ["", "_Generated by SOBA. Simulated results; not verified brokerage performance._", ""]
    return "\n".join(out)


def to_html(rep: dict[str, Any]) -> str:
    """A printable page. Every value is escaped; no scripts."""
    e = html.escape
    md = to_markdown(rep)
    rows = []
    for line in md.splitlines():
        if line.startswith("# "):
            rows.append(f"<h1>{e(line[2:])}</h1>")
        elif line.startswith("## "):
            rows.append(f"<h2>{e(line[3:])}</h2>")
        elif line.startswith("> "):
            rows.append(f"<p class=note>{e(line[2:])}</p>")
        elif line.startswith("|"):
            if set(line) <= {"|", "-"}:
                continue
            cells = [c.strip().replace("\\|", "|") for c in line.strip("|").split(" | ")]
            rows.append("<tr>" + "".join(f"<td>{e(c)}</td>" for c in cells) + "</tr>")
        elif line.startswith("- "):
            rows.append(f"<li>{e(line[2:]).replace('**', '')}</li>")
        elif line.strip():
            rows.append(f"<p>{e(line.strip('_'))}</p>")
    body = _wrap(_wrap("\n".join(rows), "<tr>", "table"), "<li>", "ul")
    eq = (rep.get("equity") or {}).get("balance", {}).get("points") or []
    spark = _spark(eq)
    return (
        "<!DOCTYPE html><html lang=en><head><meta charset=utf-8>"
        "<title>SOBA performance report (simulated)</title>"
        "<style>body{font:14px/1.45 system-ui,sans-serif;color:#1d2330;max-width:860px;"
        "margin:24px auto;padding:0 16px}h1{color:#c2540a}h2{border-bottom:2px solid #ff7a1a;"
        "padding-bottom:2px;margin-top:28px}table{border-collapse:collapse;width:100%}"
        "td{border:1px solid #d8dbe2;padding:4px 8px}tr:first-child td{font-weight:600;"
        "background:#fff3ea}.note{background:#fff3ea;border-left:4px solid #ff7a1a;"
        "padding:8px}@media print{h2{break-after:avoid}}</style></head><body>"
        + body
        + (f"<h2>Balance (ledger)</h2>{spark}" if spark else "")
        + "</body></html>"
    )


def _wrap(body: str, start: str, tag: str) -> str:
    """Put runs of lines starting with ``start`` inside <tag>...</tag>."""
    out, inside = [], False
    for line in body.split("\n"):
        if line.startswith(start) and not inside:
            out.append(f"<{tag}>")
            inside = True
        if not line.startswith(start) and inside:
            out.append(f"</{tag}>")
            inside = False
        out.append(line)
    if inside:
        out.append(f"</{tag}>")
    return "\n".join(out)


def _spark(points: list[dict[str, Any]]) -> str:
    if len(points) < 2:
        return ""
    vs = [float(p["v"]) for p in points]
    ts = [p["t"] for p in points]
    lo, hi = min(vs), max(vs)
    t0, t1 = ts[0], ts[-1]
    w, h = 800, 160

    def x(t: int) -> float:
        return 0 if t1 == t0 else (t - t0) / (t1 - t0) * w

    def y(v: float) -> float:
        return h / 2 if hi == lo else h - (v - lo) / (hi - lo) * (h - 10) - 5

    path = " ".join(f"{x(t):.1f},{y(v):.1f}" for t, v in zip(ts, vs, strict=True))
    return (
        f'<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="Balance from '
        f'{lo:.2f} to {hi:.2f}"><polyline fill="none" stroke="#ff7a1a" stroke-width="2" '
        f'points="{path}"/></svg><p>Low {lo:.2f} · High {hi:.2f}</p>'
    )


def dumps(rep: dict[str, Any]) -> str:
    return json.dumps(rep, indent=2, default=str)
