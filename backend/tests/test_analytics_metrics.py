"""Performance analytics: pure calculations, checked by hand."""

from __future__ import annotations

from decimal import Decimal as D

import pytest

from soba.analytics import metrics as mx


def nets(*xs: str) -> list[D]:
    return [D(x) for x in xs]


def test_core_trade_statistics_by_hand() -> None:
    s = mx.trade_stats(nets("100", "-50", "0", "30", "-20"))
    assert (s.n, s.wins, s.losses, s.breakeven) == (5, 2, 2, 1)
    assert s.net == D(60)
    assert (s.gross_profit, s.gross_loss) == (D(130), D(70))
    # win, loss and break-even rates use the same denominator and add up to 100%
    assert (s.win_rate, s.loss_rate, s.breakeven_rate) == (D("40.0"), D("40.0"), D("20.0"))
    assert (s.avg_win, s.avg_loss) == (D(65), D(35))
    assert s.profit_factor == D(130) / D(70)
    assert s.payoff == D(65) / D(35)
    assert s.expectancy == D(12)
    # both expectancy definitions reconcile with break-evens in the sample
    assert s.expectancy_check() == s.expectancy
    assert s.median == D(0)
    assert (s.largest_win, s.largest_loss) == (D(100), D(-50))


def test_empty_one_trade_and_no_losses() -> None:
    e = mx.trade_stats([])
    assert e.n == 0 and e.win_rate is None and e.expectancy is None and e.profit_factor is None
    assert e.median is None and e.payoff is None
    one = mx.trade_stats(nets("25"))
    assert one.win_rate == D("100.0") and one.expectancy == D(25)
    assert one.profit_factor is None  # no losing trade: unavailable, never "infinite"
    assert one.avg_loss is None and one.payoff is None


def test_streaks_break_even_ends_both_kinds() -> None:
    s = mx.trade_stats(nets("1", "2", "3", "0", "4", "-1", "-1", "0", "-1", "-1", "-1"))
    assert s.longest_win_streak == 3
    assert s.longest_loss_streak == 3
    assert s.current_streak == ("loss", 3)


def test_percentiles_median_and_intervals() -> None:
    xs = nets("1", "2", "3", "4")
    assert mx.median(xs) == D("2.5")
    assert mx.percentile(xs, 0) == 1 and mx.percentile(xs, 100) == 4
    assert mx.percentile(xs, 50) == D("2.5")
    assert mx.percentile(xs, 25) == D("1.75")
    with pytest.raises(ValueError):
        mx.percentile(xs, 101)
    # Wilson 95%: 3 wins in 5 trades -> about 23.1% to 88.2% (the example in definitions)
    assert mx.wilson(3, 5) == (23.1, 88.2)
    assert mx.wilson(0, 0) is None
    lo, hi = mx.wilson(0, 10) or (None, None)
    assert lo == 0.0 and hi is not None and 25 < hi < 35
    assert mx.mean_interval(nets(*["1"] * 9)) is None  # fewer than 10 trades
    ci = mx.mean_interval(nets(*([str(i) for i in range(10)])))
    assert ci is not None and ci[0] < D("4.5") < ci[1]


def test_r_buckets_do_not_overlap() -> None:
    labels = [b[0] for b in mx.R_BUCKETS]
    assert labels[mx.r_bucket(D("-2.01"))] == "below -2R"
    assert labels[mx.r_bucket(D("-2"))] == "-2R to -1R"
    assert labels[mx.r_bucket(D("-1"))] == "-1R to 0R"
    assert labels[mx.r_bucket(D("0"))] == "0R to 1R"
    assert labels[mx.r_bucket(D("1.99"))] == "1R to 2R"
    assert labels[mx.r_bucket(D("2"))] == "2R and above"


def test_drawdown_peak_decline_recovery() -> None:
    pts = [
        mx.Point(t, D(v))
        for t, v in [(0, 100), (10, 120), (20, 90), (30, 110), (40, 130), (50, 117)]
    ]
    d = mx.drawdown(pts)
    assert d.max == D(30) and d.max_pct == D("25.00")
    assert (d.current, d.current_pct) == (D(13), D("10.00"))
    assert d.peak == D(130) and d.low == D(90)
    first, second = sorted(d.periods, key=lambda p: p.start)
    assert (first.start, first.trough, first.end) == (10, 20, 40)
    assert first.depth == D(30) and first.end is not None
    assert second.end is None and second.trough == 50  # still below the peak
    # step rule: each observed value holds until the next observation, so the account was
    # below its peak from t=20 to t=40 (20 of 50 observed ms); the last point has no duration
    assert d.underwater_share == D("40.0")
    assert d.avg_pct == ((D("25.00") + D("10.00")) / 2).quantize(D("0.01"))


def test_drawdown_no_points_and_nonpositive_peak() -> None:
    assert mx.drawdown([]).max is None
    d = mx.drawdown([mx.Point(0, D(0)), mx.Point(1, D(-5))])
    assert d.max_pct == D(0)  # a non-positive peak gives no percentage


def test_reset_does_not_erase_an_earlier_drawdown() -> None:
    # Period 1: 10,000 -> 8,000 (20% down). Reset with fresh 10,000 virtual capital, then 10,500.
    pts = [
        mx.Point(0, D(10000)),
        mx.Point(1, D(8000)),
        mx.Point(2, D(10000), boundary=True),
        mx.Point(3, D(10500)),
    ]
    d = mx.drawdown(pts)
    idx = mx.return_index(pts)
    assert idx == [D(1), D("0.8"), D("0.8"), D("0.84")]
    assert d.max_pct == D("20.00")
    assert d.current_pct == D("16.00")  # still 16% below the peak of the chained index
    # the fresh capital is not a gain: the time-weighted return is -16%
    assert (idx[-1] - 1) * 100 == D(-16)


def test_cash_flows_are_not_returns() -> None:
    pts = [mx.Point(0, D(100)), mx.Point(1, D(200), flow=D(100)), mx.Point(2, D(190))]
    idx = mx.return_index(pts)
    assert idx[1] == D(1)  # a deposit isn't profit
    assert idx[2] == D("0.95")


def test_risk_adjusted_samples_and_zero_volatility() -> None:
    few = mx.risk_adjusted([0.01] * 5)
    assert few.sharpe is None and few.reason and "20" in few.reason
    flat = mx.risk_adjusted([0.0] * 30)
    assert flat.sharpe is None and flat.sortino is None and flat.reason
    rets = [0.01, -0.005] * 15
    ra = mx.risk_adjusted(rets)
    m = sum(rets) / 30
    assert ra.sharpe == round(m / (mx.stdev(rets) or 1), 3)
    dd = (sum(min(0.0, r) ** 2 for r in rets) / 30) ** 0.5
    assert ra.sortino == round(m / dd, 3)


def test_change_percentage_points_vs_relative() -> None:
    ch = mx.change(D(45), D(55), rate=True)
    assert ch["abs"] == D(10) and ch["unit"] == "pp"
    assert ch["rel_pct"] == D("22.2")
    zero = mx.change(D(0), D(5), rate=False)
    assert zero["abs"] == D(5) and zero["rel_pct"] is None
    flip = mx.change(D(-10), D(10), rate=False)
    assert flip["rel_pct"] is None  # a sign change has no meaningful relative change


def test_concentration_example() -> None:
    c = mx.concentration(nets("800", "150", "100", "-50"))
    assert c["net"] == D(1000)
    assert c["largest_win_share_of_net"] == D("80.0")
    assert c["net_without_largest_win"] == D(200)
    assert c["net_without_largest_loss"] == D(1050)
    shares = mx.group_shares({"A": D(800), "B": D(200), "C": D(-50)})
    assert shares[0] == {"key": "A", "net": D(800), "share_of_profits": D("80.0")}
    assert shares[-1]["share_of_profits"] is None


def test_block_bootstrap_is_deterministic_and_bounded() -> None:
    rs = [1.0, -1.0, 2.0, -1.0, 0.5] * 8
    a = mx.block_bootstrap(rs, risk_pct=1, trades=50, paths=200, block=5, seed=7)
    b = mx.block_bootstrap(rs, risk_pct=1, trades=50, paths=200, block=5, seed=7)
    assert a == b
    p = a["final_return_pct"]
    assert p["p5"] <= p["p50"] <= p["p95"]
    assert 0 <= a["max_drawdown_pct"]["p50"] <= 100
    big = mx.block_bootstrap(rs, risk_pct=2, trades=50, paths=200, block=5, seed=7)
    assert big["max_drawdown_pct"]["p50"] > a["max_drawdown_pct"]["p50"]


def test_histogram_includes_maximum() -> None:
    h = mx.histogram(nets("0", "5", "10"), 2)
    assert [b["count"] for b in h] == [1, 2]
    assert mx.histogram(nets("3", "3"))[0]["count"] == 2
