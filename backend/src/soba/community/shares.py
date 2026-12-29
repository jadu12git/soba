"""What people attach to a post: charts, finished trades, strategies, results.

The page only names a record and the parts to show. SOBA reads the facts itself, builds the public
copy and stores it once; a database trigger refuses every later change. So a number with the mark
"From SOBA's records" can't have been typed by anybody, and what the preview shows is byte for byte
what gets published.

``verified`` means one thing: the figures equal SOBA's simulated records at that moment. It says
nothing about real trading or about anybody's skill.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Iterable
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from soba.coach.candles import forming
from soba.community import catalog as cat
from soba.community.db import Row, dumps, new_id
from soba.community.errors import conflict, invalid, not_found
from soba.community.safety import check
from soba.journal import text as tx
from soba.market.candles import Candle, Timeframe
from soba.market.runtime import MarketRuntime
from soba.streaming.protocol import candle_json

if TYPE_CHECKING:
    from soba.community.access import Viewer
    from soba.community.service import Community

WARMUP = 250  # earlier candles, so indicators have the same values as on the author's chart
SIMULATED = "Simulated trading on SOBA. No real money was involved."
MEANING = (
    "The figures come from SOBA's own simulated records. This says nothing about real trading or "
    "about professional qualifications."
)
CHART_TYPES = re.compile(r"^[A-Za-z0-9_-]{1,30}$")
WORD = re.compile(r"^[A-Za-z0-9_.:-]{1,60}$")
COLOR = re.compile(r"^(#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s%]{5,40}\)|[a-z]{3,20})$")
# Settings of a position drawing that would tell the size of somebody's account.
MONEY_KEYS = frozenset(
    ("balance", "riskAmount", "riskPercent", "riskLimit", "qty", "quantity", "sizing", "account",
     "practiceBalance")
)  # fmt: skip

Fact = dict[str, Any]


def fact(id_: str, label: str, value: Any, fmt: str = "text") -> Fact:
    if isinstance(value, Decimal):
        value = str(value)
    return {"id": id_, "label": label, "value": value, "format": fmt}


# ------------------------------------------------------------------------- what can be selected
# id -> (label, on by default). Money and the size of a position are off until somebody asks.
TRADE_FIELDS = {
    "prices": ("Entry and exit price", True),
    "levels": ("Stop loss and take profit at entry", True),
    "times": ("When it was opened and closed (simulated time)", True),
    "duration": ("How long it was open", True),
    "r": ("Result as a multiple of the planned risk (R)", True),
    "outcome": ("Profit or loss, without the amount", True),
    "exit": ("How it was closed", True),
    "quantity": ("Position size", False),
    "pnl": ("Simulated profit or loss in dollars", False),
    "chart": ("The chart of the trade", True),
}
TRADE_TEXTS = {  # the author's private words, each one off by default
    "plan.reason": "My plan: reason",
    "plan.market_structure": "My plan: market structure",
    "plan.entry_conditions": "My plan: conditions for the entry",
    "plan.invalidation": "My plan: what would prove it wrong",
    "review.reasoning": "My review: reasoning",
    "review.did_well": "My review: what I did well",
    "review.improve": "My review: what I could improve",
    "review.lesson": "My review: lesson",
    "review.improvement_action": "My review: next step",
}
STRATEGY_FIELDS = {
    "description": ("Description", "text"),
    "market_conditions": ("Intended market conditions", "text"),
    "instruments": ("Instruments", "list"),
    "timeframes": ("Timeframes", "list"),
    "indicators": ("Indicators", "list"),
    "entry_criteria": ("Entry criteria", "list"),
    "entry_conditions": ("Entry conditions", "list"),
    "confirmation": ("Confirmation", "list"),
    "invalidation": ("What ends the idea", "list"),
    "exit_criteria": ("Exit criteria", "list"),
    "exit_conditions": ("Exit conditions", "list"),
    "risk_rules": ("Risk rules", "list"),
    "common_mistakes": ("Common mistakes", "list"),
    "checklist": ("Checklist", "list"),
    "strategy_rules": ("Detailed rules", "text"),
    "observations": ("My observations", "text"),
}
STRATEGY_OFF = ("observations",)
PERFORMANCE_FIELDS = {
    "win_rate": ("Win rate", True),
    "avg_r": ("Average result in R", True),
    "profit_factor": ("Profit factor", True),
    "drawdown": ("Largest drawdown", True),
    "risk": ("Trades with a planned stop", True),
    "reviewed": ("Reviewed trades", True),
    "net": ("Simulated profit or loss in dollars", False),
}
RESULT_FIELDS = {
    "outcome": ("Outcome", True),
    "objectives": ("Objectives reached", True),
    "score": ("Learning score", True),
    "reason": ("Why it ended", True),
    "net": ("Simulated profit or loss in dollars", False),
}
COMPETITION_FIELDS = {
    "place": ("Final place", True),
    "score": ("Score", True),
    "outcome": ("Outcome", True),
    "return": ("Return in percent", False),
    "drawdown": ("Drawdown in percent", False),
}
FIELDS: dict[str, dict[str, tuple[str, bool]]] = {
    "trade": TRADE_FIELDS,
    "performance": PERFORMANCE_FIELDS,
    "challenge": RESULT_FIELDS,
    "competition": COMPETITION_FIELDS,
    "strategy": {k: (v[0], k not in STRATEGY_OFF) for k, v in STRATEGY_FIELDS.items()},
}


class Shares:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db
        self.makers: dict[str, Callable[[Viewer, dict[str, Any]], dict[str, Any]]] = {
            "chart": self._chart,
            "trade": self._trade,
            "strategy": self._strategy,
            "performance": self._performance,
            "challenge": self._challenge,
            "competition": self._competition,
            "achievement": self._achievement,
            "image": self._image,
        }

    # -------------------------------------------------------------------------------- creating
    def create(self, w: Viewer, kind: str, body: dict[str, Any]) -> dict[str, Any]:
        """Builds the public copy. Nobody but the owner sees it until it is on a post."""
        self.svc.access.writer(w.user)
        if kind not in self.makers:
            raise invalid("unknown_kind", "This can't be attached")
        self.svc.guard.rate(w.user, "chart")
        x = self.makers[kind](w, body)
        data = {
            "v": 1, "kind": kind, "simulated": kind not in ("image", "achievement"),
            "captured_at": self.svc.wall(), **x["data"],
        }  # fmt: skip
        if x["verified"]:
            data |= {"simulated_note": SIMULATED, "verified_note": MEANING}
        raw = dumps(data)
        aid = new_id("att")
        self.db.run(
            "INSERT INTO attachments VALUES (?,?,NULL,0,?,?,?,?,?,?,?,?)",
            aid, w.user, kind, x.get("ref", ""), x.get("market"), raw, int(x["verified"]),
            hashlib.sha256(raw.encode()).hexdigest(), x.get("media"), self.svc.wall(),
        )  # fmt: skip
        r = self.db.row("SELECT * FROM attachments WHERE id = ?", aid)
        assert r is not None
        return self.to_json(r)

    @staticmethod
    def to_json(r: Row, full: bool = True) -> dict[str, Any]:
        """For readers. The private source record and the market id stay on the server."""
        data = json.loads(r["data"])
        if not full:
            data.pop("candles", None)
            if isinstance(data.get("chart"), dict):
                data["chart"] = {k: v for k, v in data["chart"].items() if k != "candles"}
        return {
            "id": r["id"],
            "kind": r["kind"],
            "verified": bool(r["verified"]),
            "media": r["media_id"],
            "full": full,
            "data": data,
        }

    def unbound(self, user: str, ids: Iterable[str]) -> list[Row]:
        out = []
        for i in dict.fromkeys(ids):
            r = self.db.row(
                "SELECT * FROM attachments WHERE id = ? AND owner_id = ? AND post_id IS NULL",
                i, user,
            )  # fmt: skip
            if r is None:
                raise invalid("unknown_attachment", "An attachment is no longer available")
            out.append(r)
        return out

    def recheck(self, w: Viewer, r: Row) -> None:
        """Between making the preview and publishing, a competition may have started."""
        if r["market_id"]:
            self.svc.integrity.check_market(w.user, r["market_id"], w.limits)

    def clean(self) -> int:
        return self.db.run(
            "DELETE FROM attachments WHERE post_id IS NULL AND created_at < ? AND id NOT IN "
            "(SELECT j.value FROM drafts d, json_each(d.data, '$.attachments') j)",
            self.svc.wall() - 2 * cat.DAY,
        ).rowcount

    # ---------------------------------------------------------------------------------- charts
    def _chart(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        market, symbol = b["market"], b["symbol"]
        self.svc.check_market(w.user, market, symbol)
        self.svc.integrity.check_market(w.user, market, w.limits)
        self.svc.integrity.check_text(w.limits, (), symbol)
        rt = self.svc.registry.get(market)
        if rt is None:
            raise not_found("market")
        return {
            "ref": f"{market}:{symbol}",
            "market": market,
            "verified": True,
            "data": self.snapshot(w, rt, symbol, b),
        }

    def snapshot(
        self, w: Viewer, rt: MarketRuntime, symbol: str, b: dict[str, Any]
    ) -> dict[str, Any]:
        """The chart as SOBA had it at one moment. The page says what to show, never which
        prices: candles are read here and end at the observed time."""
        try:
            tf = Timeframe.parse(b["tf"])
        except ValueError:
            raise invalid("unknown_timeframe", "Unknown timeframe") from None
        now = rt.sim_now_ms
        to = b.get("to") or now
        if to > now:
            raise invalid("future", "A chart can't contain candles from the future")
        start = b.get("from")
        if start is not None and start >= to:
            raise invalid("bad_range", "The range is empty")
        n = cat.LIMITS["chart_bars"]
        bars = self._closed(rt, symbol, tf, to, n + WARMUP)
        last = forming(rt, symbol, tf, to)
        if not bars and last is None:
            raise invalid("no_history", "There is no history for this range")
        inside = [c for c in bars if start is None or c.t >= start][-n:]
        first = inside[0].t if inside else bars[-1].t if bars else to
        keep = [c for c in bars if c.t >= first]
        warm = [c for c in bars if c.t < first][-WARMUP:]
        spec = rt.specs[symbol]
        fmt = spec.price_format
        kind = b.get("chart_type") or "candles"
        if not CHART_TYPES.match(kind):
            raise invalid("unknown_chart_type", "Unknown chart type")
        notes = [
            {"t": self._time(x["t"], to), "text": tx.line(x["text"], "Annotation", 200, True)}
            for x in (b.get("annotations") or [])[: cat.LIMITS["annotations"]]
        ]
        drawings = self.drawings(b.get("drawings") or [])
        texts = [str(x["text"]) for x in notes] + list(_strings(drawings))
        if texts:
            v = self.svc.guard.text(w, texts, links=0)
            if v.hold is not None:
                raise invalid("not_allowed", "Text on a chart can't contain offers or promises")
        return {
            "symbol": symbol,
            "name": spec.name,
            "asset_class": spec.asset_class,
            "tick_size": str(spec.tick_size),
            "market": self.svc.market_label(rt.market_id),
            "tf": tf.code,
            "chart_type": kind,
            "chart_options": self._options(b.get("chart_options") or {}),
            "observed": to,
            "from": first,
            "candles": [candle_json(c, fmt) for c in [*warm, *keep]]
            + ([candle_json(last, fmt)] if last is not None else []),
            "last_open": last is not None,
            "indicators": self._indicators(b.get("indicators") or []),
            "panes": self._panes(b.get("panes") or []),
            "drawings": drawings,
            "annotations": notes,
            "note": "Shown exactly as it was at the observed time. It never changes, and what "
            "happened later is not part of it.",
        }

    @staticmethod
    def _closed(
        rt: MarketRuntime, symbol: str, tf: Timeframe, cutoff: int, limit: int
    ) -> list[Candle]:
        """Complete candles only. The market moves in another thread; if it closes a candle in
        the middle of the copy, Python says so and the copy starts again."""
        for _ in range(20):
            try:
                got = rt.closed_candles(symbol, tf, limit + 1, cutoff)
            except RuntimeError:
                continue
            return [c for c in got if c.t + tf.ms <= cutoff][-limit:]
        raise conflict("busy", "The market is moving fast. Try again.")

    @staticmethod
    def _time(t: int, to: int) -> int:
        if t > to:
            raise invalid("future", "An annotation can't be later than the observed time")
        return t

    @staticmethod
    def _options(raw: dict[str, Any]) -> dict[str, Any]:
        return {
            k: v
            for k, v in list(raw.items())[:20]
            if WORD.match(k) and (isinstance(v, (bool, int, float)) or (
                isinstance(v, str) and WORD.match(v)))
        }  # fmt: skip

    @staticmethod
    def _indicators(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Which indicators with which settings. Values are not accepted: the reader's page
        calculates them from the stored candles, like the author's page did."""
        if len(raw) > cat.LIMITS["indicators"]:
            raise invalid("too_many_indicators", f"At most {cat.LIMITS['indicators']} indicators")
        out = []
        allowed = {"uid", "id", "params", "style", "visible", "pane", "timeframes", "calcTf",
                   "mtfProvisional"}  # fmt: skip
        for x in raw:
            if set(x) - allowed or not WORD.match(str(x.get("id", ""))) or len(dumps(x)) > 6000:
                raise invalid("bad_indicator", "An indicator can't be shared")
            _plain(x, "indicator")
            out.append(x)
        return out

    @staticmethod
    def _panes(raw: list[Any]) -> list[Any]:
        if len(raw) > 12 or len(dumps(raw)) > 4000:
            raise invalid("bad_panes", "The layout can't be shared")
        _plain(raw, "layout")
        return raw

    @staticmethod
    def drawings(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Only the drawings that were picked. Numbers that reveal an account are taken out."""
        if len(raw) > cat.LIMITS["drawings"]:
            raise invalid("too_many_drawings", f"At most {cat.LIMITS['drawings']} drawings")
        keep = ("id", "schema", "type", "anchors", "style", "settings", "name", "visible", "z",
                "tfs", "text")  # fmt: skip
        out = []
        for d in raw:
            x = {k: d[k] for k in keep if k in d}
            if not WORD.match(str(x.get("type", ""))) or not isinstance(x.get("anchors"), list):
                raise invalid("bad_drawing", "A drawing can't be shared")
            if len(x["anchors"]) > 500 or len(dumps(x)) > 20_000:
                raise invalid("bad_drawing", "A drawing is too large to share")
            _plain(x, "drawing")
            for a in x["anchors"]:
                if not isinstance(a, dict) or not all(
                    isinstance(a.get(k), (int, float)) and not isinstance(a.get(k), bool)
                    for k in ("t", "p")
                ):
                    raise invalid("bad_drawing", "A drawing has no valid points")
            st = x.get("settings")
            if isinstance(st, dict) and MONEY_KEYS & set(st):
                x["settings"] = {k: v for k, v in st.items() if k not in MONEY_KEYS} | {
                    "compact": True
                }
            x["locked"] = True
            out.append(x)
        return out

    # ---------------------------------------------------------------------------------- trades
    def _pick(self, kind: str, b: dict[str, Any]) -> set[str]:
        got = set(b.get("fields") or [])
        extra = set(TRADE_TEXTS) if kind == "trade" else set()
        if got - set(FIELDS[kind]) - extra:
            raise invalid("unknown_field", "Unknown part of the record")
        return got

    def _trade(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        """A finished trade. Open positions and waiting orders are not in the journal, so they
        can't be chosen here."""
        on = self._pick("trade", b)
        e = self.svc.journal.entry(w.user, b["ref"])
        f = e["facts"]
        self.svc.integrity.check_market(w.user, f["market_id"], w.limits)
        self.svc.integrity.check_text(w.limits, (), f["symbol"])
        facts = [
            fact("symbol", "Instrument", f["symbol"]),
            fact("direction", "Direction", "Long (bought first)" if f["direction"] == "long"
                 else "Short (sold first)"),
        ]  # fmt: skip
        hidden: list[str] = []

        def add(field: str, *rows: Fact) -> None:
            if field in on:
                facts.extend(r for r in rows if r["value"] is not None)
            else:
                hidden.append(TRADE_FIELDS[field][0])

        add("prices", fact("entry", "Entry price", f["entry_price"], "price"),
            fact("exit", "Exit price", f["exit_price"], "price"))  # fmt: skip
        add("levels", fact("stop", "Stop loss at entry", f["initial_stop_loss"] or "Not set",
                           "price"),
            fact("target", "Take profit at entry", f["initial_take_profit"] or "Not set",
                 "price"))  # fmt: skip
        add("times", fact("opened", "Opened", f["opened_sim"], "sim"),
            fact("closed", "Closed", f["closed_sim"], "sim"))  # fmt: skip
        add("duration", fact("holding", "Open for", f["holding_ms"], "duration"))
        add("quantity", fact("quantity", "Position size", f["quantity"], "number"))
        add("r", fact("r", "Result in R", f["r_multiple"] if f["r_multiple"] is not None
                      else "Unknown: no stop loss was set", "r"))  # fmt: skip
        words = {"profit": "Profit", "loss": "Loss", "breakeven": "Break-even"}
        add("outcome", fact("outcome", "Outcome", words[f["outcome"]]))
        add("pnl", fact("pnl", "Simulated result after costs", f["net_pnl"], "money"),
            fact("costs", "of which commission", f["commission"], "money"))  # fmt: skip
        reason = str(f["exit_reason"] or "").replace("_", " ") or None
        add("exit", fact("exit_reason", "Closed by", reason))
        chart = None
        if "chart" in on:
            raw = self.svc.journal.chart(w.user, b["ref"])
            if raw["available"]:
                chart = self._trade_chart(raw, f, on)
        else:
            hidden.append(TRADE_FIELDS["chart"][0])
        texts = self._texts(e, on)
        self._own_words(w, [t["text"] for t in texts])
        kind = str(e["account"]["type"]).replace("_", " ")
        return {
            "ref": b["ref"],
            "market": f["market_id"],
            "verified": True,
            "data": {
                "title": f"{f['symbol']} trade",
                "source": f"SOBA's order records ({kind} account)",
                "symbol": f["symbol"],
                "facts": facts,
                "not_shared": hidden,
                "author_text": texts,
                "chart": chart,
            },
        }

    def _trade_chart(self, raw: dict[str, Any], f: dict[str, Any], on: set[str]) -> dict[str, Any]:
        levels = "levels" in on
        return {
            "symbol": f["symbol"],
            "name": self.svc.instruments[f["symbol"]],
            "tick_size": self.svc.tick_sizes[f["symbol"]],
            "tf": raw["tf"],
            "candles": raw["candles"],
            "observed": raw["closed_sim"],
            "from": raw["candles"][0]["t"] if raw["candles"] else raw["start"],
            "markers": [
                {k: m[k] for k in ("sim_t", "side", "kind")}
                | ({"price": m["price"]} if "prices" in on else {})
                for m in raw["markers"]
            ],
            "stop": f["initial_stop_loss"] if levels else None,
            "target": f["initial_take_profit"] if levels else None,
        }

    @staticmethod
    def _texts(e: dict[str, Any], on: set[str]) -> list[dict[str, str]]:
        out = []
        for key, label in TRADE_TEXTS.items():
            if key not in on:
                continue
            where, _, name = key.partition(".")
            # The plan as it was first saved, not a later revision.
            src = (e["plan"] or {}).get("original") if where == "plan" else e["review"]
            v = (src or {}).get(name)
            if isinstance(v, str) and v.strip():
                out.append({"id": key, "label": label, "text": v.strip()})
        return out

    def _own_words(self, w: Viewer, texts: list[str]) -> None:
        if texts and self.svc.guard.text(w, texts, links=0).hold is not None:
            raise invalid("not_allowed", "This text can't contain offers or promises of profit")

    # -------------------------------------------------------------------------------- strategy
    def _strategy(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        on = self._pick("strategy", b)
        mine = self.svc.journal.templates(w.user, "setup", True)["mine"]
        s = next((x for x in mine if x["id"] == b["ref"]), None)
        if s is None:
            raise not_found("strategy")
        parts = [
            {"id": k, "label": label, "format": kind, "value": s[k]}
            for k, (label, kind) in STRATEGY_FIELDS.items()
            if k in on and s.get(k)
        ]
        if not parts:
            raise invalid("empty", "Choose at least one part of the strategy that has text")
        self._own_words(w, [s["name"], *_strings(parts)])
        src = self.db.row(
            "SELECT * FROM strategy_copies WHERE user_id = ? AND setup_id = ?", w.user, s["id"]
        )
        forked = None
        if src is not None:
            forked = {"author": self.svc.people.card(src["author_id"]), "post": src["post_id"],
                      "name": json.loads(src["original"])["name"]}  # fmt: skip
        version = 1 + len(self.svc.journal.setup_detail(w.user, s["id"])["revisions"])
        return {
            "ref": s["id"],
            "verified": False,
            "data": {
                "title": s["name"],
                "source": "Written by the author",
                "version": version,
                "kind_note": "A plan that a person follows by hand. It is not a program, SOBA "
                "never runs it, and saving or copying it never places a trade.",
                "parts": parts,
                "not_shared": [
                    label for k, (label, _) in STRATEGY_FIELDS.items() if s.get(k) and k not in on
                ],
                "allow_copy": bool(b.get("allow_copy")),
                "forked_from": forked,
            },
        }

    # --------------------------------------------------------------------------------- results
    def _performance(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        on = self._pick("performance", b)
        if w.limits.active:
            self.svc.integrity.check_market(w.user, "", w.limits)
        acc = self.svc.broker.accounts.get(b["ref"])
        if acc is None or acc.account.user_id != w.user:
            raise not_found("account")
        if acc.account.type.value in ("challenge", "competitive"):
            raise invalid("not_practice", "Share the result of the challenge or competition itself")
        whole = b.get("period") == "all"
        got = self.svc.analytics.summary(
            w.user, {"account_id": b["ref"], "period": "all" if whole else "current"}
        )
        s, m = got["stats"], got["meta"]
        if not s["trades"]:
            raise invalid("no_trades", "There are no finished trades in this period")
        facts = [fact("trades", "Finished trades (sample size)", s["trades"], "number")]
        hidden: list[str] = []

        def add(field: str, *rows: Fact) -> None:
            if field in on:
                facts.extend(r | {"value": "Not enough data" if r["value"] is None else
                                  r["value"]} for r in rows)  # fmt: skip
            else:
                hidden.append(PERFORMANCE_FIELDS[field][0])

        add("win_rate", fact("win_rate", "Win rate", s["win_rate"], "pct"))
        add("avg_r", fact("avg_r", "Average result in R", s["avg_r"], "r"),
            fact("r_trades", "Trades with a known R", s["r_trades"], "number"))  # fmt: skip
        add("profit_factor", fact("profit_factor", "Profit factor", s["profit_factor"], "number"))
        dd = got["drawdown"] or {}
        add("drawdown", fact("drawdown", "Largest drawdown", dd.get("max_pct"), "pct"))
        add("risk", fact("risk", "Trades with a stop from the start", s["r_coverage"], "pct"))
        add("reviewed", fact("reviewed", "Trades reviewed in the journal", s["reviewed"],
                             "number"))  # fmt: skip
        add("net", fact("net", "Simulated result after costs", s["net"], "money"))
        few = s["trades"] < 30
        periods = self.svc.analytics.overview(w.user, {"account_id": b["ref"], "period": "all"})[
            "periods"
        ]
        return {
            "ref": b["ref"],
            "verified": True,
            "data": {
                "title": "Practice results",
                "source": "SOBA's performance analytics",
                "scope": "The whole history of one practice account"
                if whole
                else f"Only the current period of one practice account ({len(periods)} "
                f"period{'s' if len(periods) != 1 else ''} in total)",
                "selected_period": not whole and len(periods) > 1,
                "account_type": str(acc.account.type.value),
                "period": m["period"],
                "facts": facts,
                "not_shared": hidden,
                "limits": [
                    *(["Fewer than 30 trades: chance can explain most of these figures."]
                      if few else []),
                    "Accounts differ in balance, leverage and period, so results of two people "
                    "can't be compared directly.",
                    "Past simulated results don't predict future results.",
                ],
            },
        }  # fmt: skip

    def _challenge(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        on = self._pick("challenge", b)
        rep = self.svc.challenges.report(w.user, b["ref"])  # refuses an attempt that still runs
        a = rep["attempt"]
        facts = [
            fact("name", "Challenge", a["name"]),
            fact("attempt", "Attempt", a["number"], "number"),
            fact("official", "Kind", "Official challenge" if a["official"] else
                 "Challenge built by a user"),
            fact("ended", "Ended", a["ended_at"], "date"),
        ]  # fmt: skip
        hidden: list[str] = []
        self._result(facts, hidden, on, RESULT_FIELDS, {
            "outcome": fact("outcome", "Outcome", str(a["outcome"]).replace("_", " ").capitalize()),
            "objectives": fact("objectives", "Objectives reached",
                               f"{a['objectives_met']} of {a['objectives_total']}"),
            "score": fact("score", "Learning score", a["score"], "number"),
            "reason": fact("reason", "Why it ended", a["reason"]),
            "net": fact("net", "Simulated result", a["net"], "money"),
        })  # fmt: skip
        return {"ref": b["ref"], "verified": True, "data": {
            "title": a["name"], "source": "SOBA's challenge records", "facts": facts,
            "not_shared": hidden}}  # fmt: skip

    def _competition(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        on = self._pick("competition", b)
        got = self.svc.competitions.views.result(w.user, b["ref"])
        s = got["summary"]
        if not s["final"]:
            raise conflict("not_final", "The result can be shared once it is final")
        fin = got["financial"] or {}
        place = f"{s['place']} of {s['of']}" if s["place"] else "Not placed"
        facts = [
            fact("name", "Competition", got["competition"]["name"]),
            fact("ended", "Ended", s["ended_at"], "date"),
        ]
        hidden: list[str] = []
        self._result(facts, hidden, on, COMPETITION_FIELDS, {
            "place": fact("place", "Final place", place),
            "score": fact("score", "Score", s["score"], "number"),
            "outcome": fact("outcome", "Outcome", str(s["outcome"] or "").capitalize()),
            "return": fact("return", "Return", fin.get("return_pct"), "pct"),
            "drawdown": fact("drawdown", "Drawdown", fin.get("drawdown_pct"), "pct"),
        })  # fmt: skip
        return {"ref": b["ref"], "verified": True, "data": {
            "title": got["competition"]["name"], "source": "SOBA's competition records",
            "facts": facts, "not_shared": hidden, "limits": [got["note"]]}}  # fmt: skip

    @staticmethod
    def _result(
        facts: list[Fact], hidden: list[str], on: set[str], fields: dict[str, tuple[str, bool]],
        rows: dict[str, Fact],
    ) -> None:  # fmt: skip
        for k, r in rows.items():
            if k not in on:
                hidden.append(fields[k][0])
            elif r["value"] not in (None, ""):
                facts.append(r)

    def _achievement(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        for a in self.svc.academy.achievements(w.user)["achievements"]:
            if a["id"] == b["ref"] and a["earned_at"] is not None:
                return {"ref": a["id"], "verified": True, "data": {
                    "title": a["title"], "source": "SOBA's learning records", "facts": [
                        fact("what", "What it took", a["description"]),
                        fact("earned", "Earned", a["earned_at"], "date")],
                    "not_shared": []}}  # fmt: skip
        raise not_found("achievement")

    def _image(self, w: Viewer, b: dict[str, Any]) -> dict[str, Any]:
        mid = self.svc.media.own(w.user, b["ref"], "post")
        alt = tx.line(b.get("alt"), "Description of the picture", 300, True)
        check(alt, 0)
        size = self.db.row("SELECT width, height FROM media WHERE id = ?", mid)
        assert size is not None
        return {"ref": mid, "media": mid, "verified": False, "data": {
            "title": "Picture", "alt": alt, "width": size["width"], "height": size["height"],
            "source": "Uploaded by the author. SOBA has not checked what it shows."}}  # fmt: skip

    # ------------------------------------------------------------------------- what can be shared
    def shareable(self, user: str, kind: str) -> dict[str, Any]:
        """The caller's own records to choose from, and the parts each of them has."""
        items: list[dict[str, Any]] = []
        if kind == "trade":
            for e in self.svc.journal.list_entries(user, {"limit": 100})["entries"]:
                f = e["facts"]
                items.append({"ref": e["id"], "label": f"{f['symbol']} {f['direction']}",
                              "outcome": f["outcome"], "r": f["r_multiple"],
                              "sim_t": f["closed_sim"], "at": e["closed_at"],
                              "texts": self._has_texts(user, e["id"])})  # fmt: skip
        elif kind == "strategy":
            for s in self.svc.journal.templates(user, "setup")["mine"]:
                items.append({"ref": s["id"], "label": s["name"],
                              "parts": [k for k in STRATEGY_FIELDS if s.get(k)]})  # fmt: skip
        elif kind == "performance":
            items = [
                {"ref": st.account.id, "label": st.account.name}
                for st in list(self.svc.broker.accounts.values())
                if st.account.user_id == user
                and st.account.type.value not in ("challenge", "competitive")
            ]
        elif kind == "challenge":
            items = [
                {"ref": a["id"], "label": a["name"], "outcome": a["outcome"], "at": a["ended_at"]}
                for a in self.svc.challenges.history(user)["attempts"]
            ]
        elif kind == "competition":
            items = [
                {"ref": c["participant_id"], "label": c["name"], "at": c["at"],
                 "outcome": c["outcome"]}
                for c in self.svc.competitions.views.history(user)["items"]
                if c["status"] == "finalized"
            ]  # fmt: skip
        elif kind == "achievement":
            items = [
                {"ref": a["id"], "label": a["title"], "at": a["earned_at"]}
                for a in self.svc.academy.achievements(user)["achievements"]
                if a["earned_at"] is not None
            ]
        else:
            raise not_found("kind")
        fields = [
            {"id": k, "label": label, "on": on} for k, (label, on) in FIELDS.get(kind, {}).items()
        ]
        return {"items": items, "fields": fields,
                "texts": TRADE_TEXTS if kind == "trade" else {}}  # fmt: skip

    def _has_texts(self, user: str, entry_id: str) -> list[str]:
        r = self.svc.store.row(
            "SELECT e.review, p.original AS plan FROM journal_entries e LEFT JOIN journal_plans p "
            "ON p.id = e.plan_id WHERE e.id = ? AND e.user_id = ?",
            (entry_id, user),
        )
        if r is None:
            return []
        have = {"plan": json.loads(r["plan"] or "{}"), "review": json.loads(r["review"] or "{}")}
        return [k for k in TRADE_TEXTS if (have[k.split(".")[0]] or {}).get(k.split(".")[1])]

    def journal_texts(self, user: str, entry_id: str) -> list[dict[str, str]]:
        """For "Share my lesson": the author's own words, so they can pick some of them. They
        only go into the text field; nothing is published here."""
        return self._texts(self.svc.journal.entry(user, entry_id), set(TRADE_TEXTS))


def _strings(x: Any) -> Iterable[str]:
    """Free text inside a nested structure (labels in drawings, strategy parts)."""
    if isinstance(x, str):
        if not COLOR.match(x) and not re.fullmatch(r"[A-Za-z0-9_.:%-]{0,24}", x):
            yield x
    elif isinstance(x, dict):
        for v in x.values():
            yield from _strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from _strings(v)


def _plain(x: Any, what: str, depth: int = 0) -> None:
    """Only plain, shallow JSON with short texts; nothing that names hidden market data."""
    if depth > 8:
        raise invalid("too_deep", f"The {what} is too complex to share")
    if isinstance(x, dict):
        for k, v in x.items():
            if re.search(r"seed|regime|instance|generator|secret|token", str(k), re.I):
                raise invalid("hidden_data", f"The {what} contains data that can't be shared")
            _plain(v, what, depth + 1)
    elif isinstance(x, list):
        for v in x:
            _plain(v, what, depth + 1)
    elif isinstance(x, str) and len(x) > 2000:
        raise invalid("too_long", f"A text in the {what} is too long")
    elif isinstance(x, float) and (x != x or x in (float("inf"), float("-inf"))):
        raise invalid("bad_number", f"The {what} contains an invalid number")
