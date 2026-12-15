"""Parameters of the synthetic price process.

These are server-only. They are never serialised to clients.
"""

from __future__ import annotations

from dataclasses import dataclass, field

RANGE, TREND_UP, TREND_DOWN, TURBULENT = 0, 1, 2, 3
REGIME_NAMES = ("range", "trend_up", "trend_down", "turbulent")


@dataclass(frozen=True, slots=True)
class ProcessParams:
    """Configuration of the regime-switching stochastic volatility process.

    Units: durations and half-lives are simulated seconds; volatilities are
    annualised over a 24/7 year; drift is expressed in base per-step sigmas.
    """

    annual_vol: float
    step_ms: int = 1000

    # Regimes: mean time spent in each before leaving it.
    mean_duration_s: tuple[float, float, float, float] = (3 * 3600, 2 * 3600, 2 * 3600, 1800)
    # Row i: probabilities of moving to regime j when leaving regime i (diagonal ignored).
    transitions: tuple[tuple[float, float, float, float], ...] = (
        (0.0, 0.42, 0.42, 0.16),
        (0.60, 0.0, 0.15, 0.25),
        (0.60, 0.15, 0.0, 0.25),
        (0.50, 0.25, 0.25, 0.0),
    )
    vol_mult: tuple[float, float, float, float] = (0.75, 1.0, 1.0, 1.8)
    # Pull of price towards the regime anchor (range centre or trend line).
    range_half_life_s: float = 1200.0
    trend_half_life_s: float = 2400.0
    # Typical trend drift per step, in base per-step sigmas; varies per trend.
    trend_drift_sigma: float = 0.008
    trend_drift_dispersion: float = 0.5
    # Chance that a short trend fails and price returns to the range it left.
    false_breakout_prob: float = 0.5
    false_breakout_window_s: float = 5400.0

    # Fast volatility clustering: standardised GARCH(1,1) per step.
    garch_alpha: float = 0.04
    garch_beta: float = 0.95
    # Slow volatility factor: log-vol Ornstein-Uhlenbeck.
    slow_vol_half_life_s: float = 4 * 3600
    slow_vol_sd: float = 0.35
    # Fat tails.
    student_df: float = 6.0

    # Shocks (simulated news events).
    shock_rate_per_day: float = 0.6
    shock_size_hourly_sigma: float = 1.5
    shock_impulse_half_life_s: float = 45.0
    shock_vol_boost: float = 4.0
    shock_liquidity_hit: float = 1.2
    shock_turbulent_prob: float = 0.6

    # Liquidity: drives spread and volume.
    liquidity_half_life_s: float = 3600.0
    liquidity_sd: float = 0.35
    base_half_spread_ticks: int = 1
    max_half_spread_ticks: int = 50
    base_volume: float = 20.0

    # Very weak pull towards the initial price so levels stay bounded over months.
    fundamental_half_life_days: float = 45.0

    # Intraday activity curve: (centre hour UTC, width hours, extra activity).
    activity_peaks: tuple[tuple[float, float, float], ...] = field(
        default=((8.0, 1.5, 0.35), (14.5, 1.5, 0.45))
    )
    activity_floor: float = 0.75

    def __post_init__(self) -> None:
        if self.annual_vol <= 0:
            raise ValueError("annual_vol must be positive")
        if self.step_ms <= 0 or 60_000 % self.step_ms != 0:
            raise ValueError("step_ms must be positive and divide one minute")
        if not 0 < self.garch_alpha + self.garch_beta < 1:
            raise ValueError("GARCH alpha + beta must be in (0, 1)")
        if self.student_df <= 2:
            raise ValueError("student_df must exceed 2 for finite variance")
        for i, row in enumerate(self.transitions):
            if len(row) != 4 or abs(sum(row) - 1.0) > 1e-9 or row[i] != 0.0:
                raise ValueError("each transition row must sum to 1 with a zero diagonal")
        if self.base_half_spread_ticks < 1:
            raise ValueError("base_half_spread_ticks must be at least 1")
