"""Helpers for Academy tests: an in-memory Academy and a "perfect learner" that builds the
correct submission for any exercise scenario from the server-side key."""

from __future__ import annotations

from itertools import combinations
from typing import Any

from soba.academy import evaluate as ev
from soba.academy.catalog import Catalog
from soba.academy.labs import LabEnvironment
from soba.academy.scenarios import Scenario
from soba.academy.schema import Exercise
from soba.academy.service import Academy
from soba.broker.store import Store

SECRET = b"a" * 32
_CATALOG: Catalog | None = None


def catalog() -> Catalog:
    global _CATALOG
    if _CATALOG is None:
        _CATALOG = Catalog.load()
    return _CATALOG


class Clock:
    def __init__(self, t: int = 1_797_552_000_000) -> None:  # 2026-12-18 00:00 UTC
        self.t = t

    def __call__(self) -> int:
        return self.t

    def days(self, n: float) -> None:
        self.t += int(n * 86_400_000)


def make(users: tuple[str, ...] = ("usr_a", "usr_b")) -> tuple[Academy, Clock]:
    clock = Clock()
    store = Store(":memory:")
    for i, u in enumerate(users):
        store.add_user(u, f"h{i}", 1)
    labs = LabEnvironment(SECRET, ":memory:", clock)
    return Academy(store, catalog(), labs, SECRET, clock), clock


def _pt(sc: Scenario, i: int, side: str) -> dict[str, Any]:
    b = sc.bars[i]
    return {"time": b.t // 1000, "price": sc.price(b.h if side == "high" else b.l)}


def solve(x: Exercise, sc: Scenario) -> dict[str, Any]:
    """A correct submission for ``sc`` (or AssertionError if the scenario has none)."""
    k = sc.key
    if x.kind == "candle_ohlc":
        return {p: k[p] for p in ("open", "high", "low", "close", "direction")}
    if x.kind == "trend_classify":
        return {"trend": k["trend"]}
    if x.kind == "swing_mark":
        need = int(sc.info.get("need", 3))
        return {"points": [_pt(sc, i, k["side"]) for i in k["points"][:need]]}
    if x.kind == "zone":
        z = k["zones"][0]
        return {"low": sc.price(z["low"]), "high": sc.price(z["high"])}
    if x.kind == "trendline":
        side = "low" if k["direction"] == "up" else "high"
        for i, j in combinations(sorted(k["anchors"]), 2):
            sub = {"p1": _pt(sc, i, side), "p2": _pt(sc, j, side)}
            if ev.exercise(x, sc, sub).passed:
                return sub
        raise AssertionError("no valid trendline in scenario")
    if x.kind == "breakout_check":
        return {"answer": k["breakout"]}
    if x.kind == "position_size":
        return {"no_trade": True} if k["no_trade"] else {"quantity": k["quantity"]}
    if x.kind == "reward_risk":
        return {"answer": k["rr"]}
    if x.kind == "trade_stats":
        return {"answer": k["value"]}
    raise AssertionError(f"no solver for {x.kind}")


def wrong(x: Exercise, sc: Scenario) -> dict[str, Any]:
    """A clearly wrong submission of the right shape."""
    k = sc.key
    if x.kind == "candle_ohlc":
        good = solve(x, sc)
        return good | {"open": good["close"], "close": good["open"]}
    if x.kind == "trend_classify":
        return {"trend": "range" if k["trend"] != "range" else "up"}
    if x.kind == "swing_mark":
        side = "low" if k["side"] == "high" else "high"
        return {"points": [_pt(sc, i, side) for i in range(0, 9, 3)]}
    if x.kind == "zone":
        lo = min(b.l for b in sc.bars)
        hi = max(b.h for b in sc.bars)
        return {"low": sc.price(lo), "high": sc.price(hi)}
    if x.kind == "trendline":
        n = len(sc.bars)
        if k["direction"] == "up":
            return {
                "p1": _pt(sc, 2, "high"),
                "p2": {"time": sc.bars[n - 3].t // 1000, "price": sc.price(sc.bars[2].h - 500)},
            }
        return {
            "p1": _pt(sc, 2, "low"),
            "p2": {"time": sc.bars[n - 3].t // 1000, "price": sc.price(sc.bars[2].l + 500)},
        }
    if x.kind == "breakout_check":
        return {"answer": "no" if k["breakout"] == "yes" else "yes"}
    if x.kind == "position_size":
        q = int(k["quantity"]) if not k["no_trade"] else 0
        return {"quantity": str(q * 3 + 7)}
    if x.kind == "reward_risk":
        return {"answer": str(float(k["rr"]) * 3 + 1)}
    if x.kind == "trade_stats":
        return {"answer": str(float(k["value"]) * 2 + 37)}
    raise AssertionError(f"no wrong answer for {x.kind}")


def correct_answer(q: Any) -> Any:
    """The correct answer for a question model (any type)."""
    if hasattr(q, "answer"):
        return q.answer
    raise AssertionError(type(q).__name__)
