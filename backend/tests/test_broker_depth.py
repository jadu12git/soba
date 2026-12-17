"""Order book depth: size impact, partial fills, IOC/FOK and shared liquidity.

The fake market's book has hand-written sizes one tick apart from the best price, so every
fill price and amount below can be worked out by hand. SBX: 10 per point, commission 2.00 per
contract each side, tick 0.1.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

from soba.market.depth import build_depth, depth_json
from soba.market.instruments import DEFAULT_INSTRUMENTS
from tests.brokerkit import OTHER, USER, DepthMarket, Sim

SBX = next(s for s in DEFAULT_INSTRUMENTS if s.symbol == "SBX")


def sim(*sizes: str) -> Sim:
    return Sim(market=DepthMarket({"SBX": list(sizes), "OREX": ["100"]}))


def fills(s: Sim, aid: str, user: str = USER) -> list[tuple[str, str]]:
    rows = s.broker.executions(user, aid, None, 100, 0)
    return [(r["quantity"], r["price"]) for r in reversed(rows)]


def test_a_bigger_market_order_walks_the_book() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    o = s.order(aid, symbol="SBX", side="buy", type="market", quantity=6)["order"]
    s.tick("SBX", "4800.0", "4800.2")
    assert fills(s, aid) == [("3", "4800.2"), ("3", "4800.3")]
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["quantity"] == "6"
    assert Decimal(pos["avg_entry_price"]) == Decimal("4800.25")  # (3 x 4800.2 + 3 x 4800.3) / 6
    assert s.summary(aid)["balance"] == "99988.00"  # commission 6 x 2.00
    done = s.broker.order_detail(USER, aid, o["id"])
    assert done["status"] == "filled" and Decimal(done["avg_fill_price"]) == Decimal("4800.25")


def test_market_order_bigger_than_the_book_fills_the_rest_on_the_next_quote() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    o = s.order(aid, symbol="SBX", side="buy", type="market", quantity=20)["order"]
    s.tick("SBX", "4800.0", "4800.2")  # 18 available: 3 + 5 + 10
    d = s.broker.order_detail(USER, aid, o["id"])
    assert (d["status"], d["filled_quantity"], d["remaining_quantity"]) == (
        "partially_filled",
        "18",
        "2",
    )
    s.tick("SBX", "4801.0", "4801.2")  # a fresh book: the last 2 at the new best ask
    assert fills(s, aid) == [("3", "4800.2"), ("5", "4800.3"), ("10", "4800.4"), ("2", "4801.2")]
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["quantity"] == "20"
    # (3 x 4800.2 + 5 x 4800.3 + 10 x 4800.4 + 2 x 4801.2) / 20 = 96,008.5 / 20
    assert Decimal(pos["avg_entry_price"]) == Decimal("4800.425")
    assert s.broker.order_detail(USER, aid, o["id"])["status"] == "filled"


def test_limit_order_takes_only_levels_at_its_price_or_better() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    o = s.order(aid, symbol="SBX", side="buy", type="limit", quantity=10, limit_price="4800.3")
    s.tick("SBX", "4800.0", "4800.2")
    assert fills(s, aid) == [("3", "4800.2"), ("5", "4800.3")]  # 4800.4 is above the limit
    d = s.broker.order_detail(USER, aid, o["order"]["id"])
    assert d["status"] == "partially_filled" and d["remaining_quantity"] == "2"
    s.tick("SBX", "4800.0", "4800.2")
    assert fills(s, aid)[-1] == ("2", "4800.2")
    assert s.broker.order_detail(USER, aid, o["order"]["id"])["status"] == "filled"


def test_ioc_cancels_what_cannot_fill_now_and_fok_is_all_or_nothing() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    body = {"symbol": "SBX", "side": "buy", "type": "limit", "limit_price": "4800.3"}
    ioc = s.order(aid, quantity=10, tif="ioc", **body)["order"]
    s.tick("SBX", "4800.0", "4800.2")
    d = s.broker.order_detail(USER, aid, ioc["id"])
    assert (d["status"], d["filled_quantity"]) == ("cancelled", "8")
    fok = s.order(aid, quantity=10, tif="fok", **body)["order"]
    s.tick("SBX", "4800.0", "4800.2")
    d = s.broker.order_detail(USER, aid, fok["id"])
    assert (d["status"], d["filled_quantity"]) == ("cancelled", "0")
    fok8 = s.order(aid, quantity=8, tif="fok", **body)["order"]
    s.tick("SBX", "4800.0", "4800.2")
    assert s.broker.order_detail(USER, aid, fok8["id"])["status"] == "filled"
    assert s.position(aid, "SBX")["quantity"] == "16"  # type: ignore[index]


def test_accounts_share_the_same_liquidity() -> None:
    s = sim("3", "5")
    a = s.account()
    b = s.account(user=OTHER)
    s.tick("SBX", "4800.0", "4800.2")
    s.order(a, symbol="SBX", side="buy", type="market", quantity=3)
    s.order(b, user=OTHER, symbol="SBX", side="buy", type="market", quantity=3)
    s.tick("SBX", "4800.0", "4800.2")
    got = sorted(fills(s, a) + fills(s, b, OTHER))
    assert got == [("3", "4800.2"), ("3", "4800.3")]  # one took the best level, one the next


def test_stop_loss_closes_across_levels_and_the_books_balance() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=10, stop_loss="4790.0")
    s.tick("SBX", "4800.0", "4800.2")  # 3 @ 4800.2, 5 @ 4800.3, 2 @ 4800.4: average 4800.29
    s.tick("SBX", "4789.0", "4789.2")  # stop: 3 @ 4789.0, 5 @ 4788.9, 2 @ 4788.8
    assert fills(s, aid)[3:] == [("3", "4789.0"), ("5", "4788.9"), ("2", "4788.8")]
    assert s.position(aid, "SBX") is None
    trades = s.trades(aid)
    assert [t["exit_reason"] for t in trades] == ["stop_loss"] * 3
    # gross: 3 x -11.29 x 10 + 5 x -11.39 x 10 + 2 x -11.49 x 10 = -1,138.00; commissions 40.00
    assert sum(Decimal(t["gross_pnl"]) for t in trades) == Decimal("-1138.00")
    assert s.summary(aid)["balance"] == "98822.00"
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_partly_filled_stop_keeps_covering_the_rest_of_the_position() -> None:
    s = sim("2", "2")
    m = s.market
    assert isinstance(m, DepthMarket)
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(
        aid,
        symbol="SBX",
        side="buy",
        type="market",
        quantity=4,
        stop_loss="4790.0",
        take_profit="4830.0",
    )
    s.tick("SBX", "4800.0", "4800.2")  # 2 @ 4800.2, 2 @ 4800.3
    m.sizes["SBX"] = [Decimal("1"), Decimal("1")]  # the book gets thin
    s.tick("SBX", "4789.0", "4789.2")  # the stop sells 1 @ 4789.0 and 1 @ 4788.9
    pos = s.position(aid, "SBX")
    assert pos is not None and pos["quantity"] == "2"
    orders = {o["role"]: o for o in s.snap(aid)["orders"]}
    sl, tp = orders["stop_loss"], orders["take_profit"]
    assert (sl["status"], sl["filled_quantity"], sl["remaining_quantity"]) == (
        "partially_filled",
        "2",
        "2",
    )
    assert tp["quantity"] == "2"  # the target now covers only what is still open
    s.tick("SBX", "4788.0", "4788.2")  # the rest: 1 @ 4788.0, 1 @ 4787.9
    assert s.position(aid, "SBX") is None
    assert s.snap(aid)["orders"] == []  # stop filled, target cancelled with the position
    assert fills(s, aid)[2:] == [
        ("1", "4789.0"),
        ("1", "4788.9"),
        ("1", "4788.0"),
        ("1", "4787.9"),
    ]
    assert s.broker.reconcile(USER, aid)["balanced"]


def test_preview_shows_the_average_price_and_warns_about_size() -> None:
    s = sim("3", "5", "10")
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    from soba.broker.requests import OrderRequest

    def pv(q: int) -> dict[str, object]:
        req = OrderRequest(symbol="SBX", side="buy", type="market", quantity=Decimal(q))
        out: dict[str, object] = s.broker.preview(USER, aid, req)
        return out

    p = pv(6)
    assert (p["book_avg_price"], p["book_fill_now"], p["book_levels"]) == ("4800.25", "6", 2)
    assert "size_impact" in [w["code"] for w in p["warnings"]]  # type: ignore[index, union-attr]
    p = pv(20)
    assert p["book_fill_now"] == "18"
    assert "thin_book" in [w["code"] for w in p["warnings"]]  # type: ignore[index, union-attr]
    p = pv(2)
    assert p["book_levels"] == 1
    assert p["warnings"] == [] or all(
        w["code"] not in ("size_impact", "thin_book")
        for w in p["warnings"]  # type: ignore[union-attr]
    )


# ------------------------------------------------------------------ the depth model itself
KEY = b"k" * 32


def test_depth_is_deterministic_starts_at_the_quote_and_respects_the_step() -> None:
    a = build_depth(SBX, KEY, 7, 48000, 48004)
    assert a == build_depth(SBX, KEY, 7, 48000, 48004)
    assert a != build_depth(SBX, KEY, 8, 48000, 48004)  # a new tick, a new book
    assert a != build_depth(SBX, b"x" * 32, 7, 48000, 48004)  # another market seed
    assert a.bids[0].price == 48000 and a.asks[0].price == 48004
    assert [lv.price for lv in a.asks[:3]] == [48004, 48005, 48006]  # gap = max(1, 4 // 4)
    assert len(a.bids) == len(a.asks) == SBX.trading.depth_levels
    for lv in a.bids + a.asks:
        assert lv.size >= 1 and lv.size % SBX.trading.quantity_step == 0


def test_a_wider_spread_means_a_thinner_book_with_wider_steps() -> None:
    normal = build_depth(SBX, KEY, 7, 48000, 48004)  # SBX normal spread: 4 ticks
    wide = build_depth(SBX, KEY, 7, 48000, 48040)  # 10x wider (liquidity factor 0.15)
    assert sum(lv.size for lv in wide.asks) < sum(lv.size for lv in normal.asks) / 4
    assert wide.asks[1].price - wide.asks[0].price == 10  # gap = 40 // 4


def test_depth_json_formats_prices() -> None:
    j = depth_json(build_depth(SBX, KEY, 1, 48000, 48002), SBX)
    assert j["bids"][0]["price"] == "4800.0"  # type: ignore[index]
    assert j["asks"][0]["price"] == "4800.2"  # type: ignore[index]


def test_old_databases_are_upgraded_to_allow_fills_at_several_levels(tmp_path: Path) -> None:
    import sqlite3

    from soba.broker.store import SCHEMA_VERSION, Store

    path = tmp_path / "old.db"
    Store(path).close()
    # Turn it into a version 1 database: the old rule, one fill per order per quote.
    db = sqlite3.connect(path)
    db.executescript(
        "PRAGMA foreign_keys = OFF;"
        "CREATE TABLE x AS SELECT * FROM executions; DROP TABLE executions;"
        "CREATE TABLE executions (id TEXT PRIMARY KEY, order_id TEXT, account_id TEXT,"
        " period_id TEXT, symbol TEXT, side TEXT, quantity TEXT, price_ticks INTEGER,"
        " commission TEXT, sim_t INTEGER, quote_seq INTEGER, position_id TEXT, realized TEXT,"
        " slippage_ticks INTEGER, reason TEXT, created_at INTEGER, UNIQUE (order_id, quote_seq));"
        "DROP TABLE x; UPDATE schema_version SET version = 1;"
    )
    db.close()
    s = Sim(Store(path), DepthMarket({"SBX": ["3", "5"]}))
    aid = s.account(balance="100000")
    s.tick("SBX", "4800.0", "4800.2")
    s.order(aid, symbol="SBX", side="buy", type="market", quantity=6)
    s.tick("SBX", "4800.0", "4800.2")
    assert fills(s, aid) == [("3", "4800.2"), ("3", "4800.3")]  # two fills, one quote
    # upgraded all the way to the current version (3 = depth fills, 4 = journal tables)
    assert s.store._one("SELECT version FROM schema_version")[0] == SCHEMA_VERSION  # type: ignore[index]
