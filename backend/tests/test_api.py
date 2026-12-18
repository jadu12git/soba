from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from soba import main
from soba.config import Settings
from soba.main import create_app, static_version
from soba.market.instruments import DEFAULT_INSTRUMENTS, TradingSpec
from tests.conftest import SECRET, FakeWall


def make_settings(**kw: object) -> Settings:
    base: dict[str, object] = {
        "master_secret": SECRET,
        "preroll_hours": 6.0,
        # Fake wall starts at 2026-12-13 10:00 UTC; keep pre-roll short for fast tests.
        "genesis_ms": 1_797_156_000_000 - 6 * 3_600_000,
        "autostart": False,
        "coalesce_ms": 5,
        "heartbeat_s": 30.0,
        # Soba's four original instruments keep app start-up fast; tests that need the whole
        # catalog pass instruments=() (= all).
        "instruments": ("SBX", "ARCZEN", "KITE", "OREX"),
    }
    base.update(kw)
    return Settings(**base)  # type: ignore[arg-type]


@pytest.fixture
def client(fake_wall: FakeWall) -> Iterator[TestClient]:
    app = create_app(make_settings(), wall=fake_wall)
    with TestClient(app) as c:
        yield c


def test_health(client: TestClient) -> None:
    body = client.get("/v1/health").json()
    assert body["status"] == "ok"
    assert body["engine_version"]


def test_markets(client: TestClient, fake_wall: FakeWall) -> None:
    body = client.get("/v1/markets").json()
    assert body["simulated"] is True
    ids = {m["id"] for m in body["markets"]}
    assert ids == {"global", "practice-demo"}
    for m in body["markets"]:
        assert m["sim_now"] <= fake_wall.ms
        assert "seed" not in m and len(m["seed_commitment"]) == 64


def test_instruments_have_no_engine_params(fake_wall: FakeWall) -> None:
    app = create_app(make_settings(instruments=(), demo_markets=False), wall=fake_wall)
    with TestClient(app) as client:
        body = client.get("/v1/markets/global/instruments").json()
    symbols = [i["symbol"] for i in body["instruments"]]
    assert symbols == [s.symbol for s in DEFAULT_INSTRUMENTS]
    assert symbols[:4] == ["SBX", "ARCZEN", "KITE", "OREX"]
    assert {"EURUSD", "GBPUSD", "XAUUSD", "XAGUSD", "NAS100", "SPX500", "BTCUSD", "ETHUSD"} <= set(
        symbols
    )
    for inst in body["instruments"]:
        keys = {
            "symbol", "name", "asset_class", "category", "description", "profile",
            "profile_label", "base_currency", "quote_currency", "tick_size", "precision",
            "trading", "tradable", "trading_hours", "simulated",
        }  # fmt: skip
        assert set(inst) == keys
        assert "simulated" not in inst["name"].lower()  # the app-wide banner says it once
        assert inst["simulated"] is True and inst["description"] and inst["profile_label"]
        text = str(inst).lower()
        assert "seed" not in text and "annual_vol" not in text and "regime" not in text
    sbx = body["instruments"][0]["trading"]
    assert sbx["contract_multiplier"] == "10"
    assert sbx["tick_value"] == "1.0"  # 0.1 tick x 10 per point


def test_candles_and_paging(client: TestClient, fake_wall: FakeWall) -> None:
    body = client.get("/v1/markets/global/instruments/SBX/candles?tf=1h&limit=3").json()
    assert body["tf"] == "1h"
    assert len(body["candles"]) == 3
    assert body["forming"]["t"] <= fake_wall.ms
    c = body["candles"][0]
    assert set(c) == {"t", "o", "h", "l", "c", "v", "n", "bv"}
    assert 0 <= c["bv"] <= c["v"]  # simulated buy volume is part of the total
    assert c["o"].count(".") == 1 and len(c["o"].split(".")[1]) == 1  # 0.1 tick -> 1 decimal
    older = client.get(
        f"/v1/markets/global/instruments/SBX/candles?tf=1h&limit=2&before={body['candles'][0]['t']}"
    ).json()
    assert older["forming"] is None
    assert [x["t"] for x in older["candles"]] == [
        body["candles"][0]["t"] - 2 * 3_600_000,
        body["candles"][0]["t"] - 3_600_000,
    ]


def test_quote(client: TestClient, fake_wall: FakeWall) -> None:
    q = client.get("/v1/markets/global/instruments/ARCZEN/quote").json()["quote"]
    assert q["t"] == fake_wall.ms
    assert float(q["bid"]) < float(q["mid"]) < float(q["ask"])
    assert len(q["bid"].split(".")[1]) == 5


def test_depth(client: TestClient) -> None:
    body = client.get("/v1/markets/global/instruments/SBX/depth").json()
    quote = client.get("/v1/markets/global/instruments/SBX/quote").json()["quote"]
    d = body["depth"]
    assert body["simulated"] is True
    assert len(d["bids"]) == len(d["asks"]) == 10
    # Level 0 is the touch: best bid and ask are the quote's own prices.
    assert d["bids"][0]["price"] == quote["bid"]
    assert d["asks"][0]["price"] == quote["ask"]
    bids = [Decimal(x["price"]) for x in d["bids"]]
    asks = [Decimal(x["price"]) for x in d["asks"]]
    assert bids == sorted(bids, reverse=True) and asks == sorted(asks)
    assert all(Decimal(x["size"]) > 0 for x in d["bids"] + d["asks"])
    again = client.get("/v1/markets/global/instruments/SBX/depth").json()["depth"]
    assert again == d  # same tick, same book


@pytest.mark.parametrize(
    ("path", "status", "code"),
    [
        ("/v1/markets/nope/instruments", 404, "unknown_market"),
        ("/v1/markets/global/instruments/NOPE/quote", 404, "unknown_symbol"),
        ("/v1/markets/global/instruments/NOPE/depth", 404, "unknown_symbol"),
        ("/v1/markets/global/instruments/SBX/candles?tf=2m", 422, "unknown_timeframe"),
        ("/v1/markets/global/instruments/SBX/candles?limit=0", 422, "invalid_request"),
        ("/v1/markets/global/instruments/SBX/candles?limit=5000", 422, "invalid_request"),
    ],
)
def test_errors_are_problem_json(client: TestClient, path: str, status: int, code: str) -> None:
    r = client.get(path)
    assert r.status_code == status
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["code"] == code


def test_demo_page(client: TestClient) -> None:
    r = client.get("/demo")
    assert r.status_code == 200
    assert "SIMULATED" in r.text


def test_demo_page_loads_chart_view_controls(client: TestClient) -> None:
    html = client.get("/demo").text
    assert f'from "/static/v/{static_version()}/chart-view-controls.js"' in html
    assert "addChartViewControls(chart" in html


def test_chart_view_controls_script_is_served(client: TestClient) -> None:
    r = client.get("/static/chart-view-controls.js")
    assert r.status_code == 200
    assert "javascript" in r.headers["content-type"]
    for control in ("zoom-in", "zoom-out", "scroll-left", "scroll-right", "reset-view"):
        assert f'id="{control}"' in r.text


def test_demo_page_loads_chart_type_picker(client: TestClient) -> None:
    html = client.get("/demo").text
    assert f'from "/static/v/{static_version()}/chart-type-picker.js"' in html
    assert f'from "/static/v/{static_version()}/chart-series.js"' in html
    assert 'id="ct-picker"' in html


def test_chart_type_scripts_are_served(client: TestClient) -> None:
    for name in ("chart-types.js", "chart-series.js", "chart-type-picker.js"):
        r = client.get(f"/static/{name}")
        assert r.status_code == 200, name
        assert "javascript" in r.headers["content-type"], name


def test_orderflow(client: TestClient) -> None:
    candles = client.get("/v1/markets/global/instruments/KITE/candles?tf=15m&limit=4").json()
    body = client.get("/v1/markets/global/instruments/KITE/orderflow?tf=15m&limit=4").json()
    assert body["simulated"] is True and body["row"] >= 1
    assert [f["t"] for f in body["footprints"]] == [c["t"] for c in candles["candles"]]
    for f, c in zip(body["footprints"], candles["candles"], strict=True):
        assert sum(r[1] + r[2] for r in f["rows"]) == c["v"]
    bad = client.get("/v1/markets/global/instruments/KITE/orderflow?tf=7m")
    assert bad.status_code == 422


def test_frontend_files_are_rechecked_on_every_load(client: TestClient) -> None:
    # So a `git pull` + restart always shows the new chart code, never a cached old copy.
    for path in ("/demo", "/static/chart-types.js", "/static/order-flow.js"):
        r = client.get(path)
        assert r.status_code == 200, path
        assert r.headers["cache-control"] == "no-cache", path
    assert "cache-control" not in client.get("/v1/health").headers


def test_demo_loads_scripts_from_a_versioned_folder(client: TestClient) -> None:
    # A new version of any static file gives new script URLs, so browsers can't reuse old copies.
    html = client.get("/demo").text
    v = static_version()
    assert '"/static/chart' not in html  # every script goes through the versioned folder
    for name in ("chart-types.js", "order-flow.js", "chart-series.js"):
        r = client.get(f"/static/v/{v}/{name}")
        assert r.status_code == 200, name
        assert r.text == client.get(f"/static/{name}").text
    assert client.get("/static/v/000000000000/chart-types.js").status_code == 404


def test_static_version_changes_when_a_file_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "a.js").write_text("one")
    monkeypatch.setattr(main, "STATIC", tmp_path)
    first = main.static_version()
    assert main.static_version() == first
    (tmp_path / "a.js").write_text("two")
    assert main.static_version() != first


def test_root_redirects_to_demo(client: TestClient) -> None:
    r = client.get("/", follow_redirects=False)
    assert r.status_code in (302, 307) and r.headers["location"] == "/demo"


def test_trading_spec_validation() -> None:
    for spec in DEFAULT_INSTRUMENTS:
        t = spec.trading
        assert t.min_quantity % t.quantity_step == 0
        assert 0 < t.margin_rate <= 1
    with pytest.raises(ValueError):
        TradingSpec(contract_multiplier=Decimal("0"))
    with pytest.raises(ValueError):
        TradingSpec(quantity_step=Decimal("3"), min_quantity=Decimal("4"))
    with pytest.raises(ValueError):
        TradingSpec(margin_rate=Decimal("1.5"))
    with pytest.raises(ValueError):
        TradingSpec(commission_rate=Decimal("-0.1"))


def test_instrument_selection(fake_wall: FakeWall) -> None:
    assert main.select_instruments(()) == DEFAULT_INSTRUMENTS
    assert [s.symbol for s in main.select_instruments(("XAUUSD", "SBX", "XAUUSD"))] == [
        "XAUUSD",
        "SBX",
    ]
    with pytest.raises(ValueError, match="NOPE"):
        main.select_instruments(("NOPE",))
