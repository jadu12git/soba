"""Synthetic price process for one instrument.

The process works on the natural log of the mid price ``x`` and advances in
fixed simulated-time steps (``ProcessParams.step_ms``). Each step combines:

* a hidden Markov regime (range, trend up, trend down, turbulent) that sets
  drift, mean reversion towards an anchor (range centre or moving trend line)
  and a volatility multiplier;
* a chance that a short-lived trend fails and price returns to the range it
  broke out of (false breakouts emerge from this, nothing is scripted);
* volatility clustering from a slow log-volatility factor (hours) multiplied
  by a fast standardised GARCH(1,1) component (minutes);
* Student-t innovations for fat tails;
* Poisson shocks that release a decaying impulse, boost volatility, drain
  liquidity and often tip the market into the turbulent regime;
* a liquidity factor that widens spreads and thins volume;
* an intraday activity curve over the simulated UTC day;
* simulated order flow: each tick's volume is split into buyer-initiated and
  seller-initiated parts. The split follows the same step's price move (a
  push up is mostly buying, a push down mostly selling), so order flow and
  prices always tell the same story. It uses no extra random numbers, so
  prices are bit-for-bit what they were before this was added.

Output is quantised to integer ticks. Random numbers are drawn in fixed-size
blocks from a PCG64 generator in a fixed per-step layout, so the tick sequence
depends only on the seed, the parameters and the start time: never on how the
caller chunks calls to ``advance_to``. Nothing here is ever sent to clients
except the ``Tick`` values for times that have already happened.
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass, field
from typing import Any

from soba.market.instruments import InstrumentSpec
from soba.market.params import RANGE, TREND_DOWN, TREND_UP, TURBULENT
from soba.market.seeding import make_generator

BLOCK = 4096
# How strongly the price move tilts the buy/sell split: buyer share = 1 / (1 + exp(-k * move)),
# where move is the step's log-return in units of the instrument's base volatility.
FLOW_TILT = 0.9
MINUTE_MS = 60_000
DAY_MS = 86_400_000


@dataclass(frozen=True, slots=True)
class Tick:
    """One quote. Prices are integer ticks; ``t`` is simulated ms since the Unix epoch.

    ``buy_volume`` is the simulated buyer-initiated part of ``volume`` (traded at
    the ask); the rest, ``volume - buy_volume``, was seller-initiated.
    """

    seq: int
    t: int
    bid: int
    ask: int
    mid: int
    volume: int
    buy_volume: int = 0

    @property
    def sell_volume(self) -> int:
        return self.volume - self.buy_volume


@dataclass(slots=True)
class ProcessState:
    """Complete, server-only state of a process. Enough to resume exactly."""

    block_rng_state: dict[str, Any]
    block_pos: int
    seq: int
    next_t: int
    x: float
    anchor: float
    last_range_anchor: float | None
    regime: int
    regime_age: int
    drift: float
    g: float
    e_prev: float
    slow: float
    liq: float
    impulse: float
    visits: list[int] = field(default_factory=lambda: [1, 0, 0, 0])
    shocks: int = 0
    false_breakouts: int = 0


class PriceProcess:
    """Deterministic synthetic price generator for one instrument."""

    def __init__(
        self,
        spec: InstrumentSpec,
        seed: bytes,
        start_ms: int,
        state: ProcessState | None = None,
    ) -> None:
        p = spec.params
        if start_ms % p.step_ms != 0:
            raise ValueError("start_ms must be a multiple of the step size")
        self.spec = spec
        self._rng = make_generator(seed)
        self._precompute()

        if state is None:
            x0 = math.log(float(spec.initial_price))
            self._block_rng_state: dict[str, Any] = {}
            self._refill()
            self._pos = 0
            self._seq = 0
            self._next_t = start_ms + p.step_ms
            self._x = x0
            self._anchor = x0
            self._last_range_anchor: float | None = None
            self._regime = RANGE
            self._age = 0
            self._drift = 0.0
            self._g = 1.0
            self._e_prev = 0.0
            self._slow = 0.0
            self._liq = 0.0
            self._impulse = 0.0
            self._visits = [1, 0, 0, 0]
            self._shocks = 0
            self._false_breakouts = 0
        else:
            self._rng.bit_generator.state = copy.deepcopy(state.block_rng_state)
            self._refill()
            self._pos = state.block_pos
            self._seq = state.seq
            self._next_t = state.next_t
            self._x = state.x
            self._anchor = state.anchor
            self._last_range_anchor = state.last_range_anchor
            self._regime = state.regime
            self._age = state.regime_age
            self._drift = state.drift
            self._g = state.g
            self._e_prev = state.e_prev
            self._slow = state.slow
            self._liq = state.liq
            self._impulse = state.impulse
            self._visits = list(state.visits)
            self._shocks = state.shocks
            self._false_breakouts = state.false_breakouts

    # ------------------------------------------------------------------ setup
    def _precompute(self) -> None:
        p = self.spec.params
        step_s = p.step_ms / 1000.0
        steps_per_year = 365.0 * 86_400.0 / step_s
        self._step_ms = p.step_ms
        self._sig_base = p.annual_vol / math.sqrt(steps_per_year)
        self._hourly_sigma = self._sig_base * math.sqrt(3600.0 / step_s)
        self._hazard = tuple(min(1.0, step_s / d) for d in p.mean_duration_s)
        cum: list[tuple[float, ...]] = []
        for row in p.transitions:
            acc, c = 0.0, []
            for v in row:
                acc += v
                c.append(acc)
            c[-1] = 1.0 + 1e-12
            cum.append(tuple(c))
        self._cum = tuple(cum)

        def pull(half_life_s: float) -> float:
            return float(1.0 - 0.5 ** (step_s / half_life_s))

        self._k_range = pull(p.range_half_life_s)
        self._k_trend = pull(p.trend_half_life_s)
        self._k_fund = pull(p.fundamental_half_life_days * 86_400.0)
        self._x0 = math.log(float(self.spec.initial_price))
        self._phi_slow = 0.5 ** (step_s / p.slow_vol_half_life_s)
        self._slow_innov = p.slow_vol_sd * math.sqrt(1.0 - self._phi_slow**2)
        self._slow_corr = p.slow_vol_sd**2  # keeps E[exp(2*(slow - corr/2))] ~ 1
        self._phi_liq = 0.5 ** (step_s / p.liquidity_half_life_s)
        self._liq_innov = p.liquidity_sd * math.sqrt(1.0 - self._phi_liq**2)
        self._p_shock = p.shock_rate_per_day * step_s / 86_400.0
        self._impulse_keep = 0.5 ** (step_s / p.shock_impulse_half_life_s)
        self._t_scale = 1.0 / math.sqrt(p.student_df / (p.student_df - 2.0))
        self._omega = 1.0 - p.garch_alpha - p.garch_beta
        self._fb_window = int(p.false_breakout_window_s / step_s)
        self._tick: float = float(self.spec.tick_size)

        raw = []
        for m in range(1440):
            h = m / 60.0
            a = p.activity_floor
            for centre, width, extra in p.activity_peaks:
                d = min(abs(h - centre), 24.0 - abs(h - centre))
                a += extra * math.exp(-((d / width) ** 2))
            raw.append(a)
        mean = sum(raw) / len(raw)
        self._act = tuple(a / mean for a in raw)
        self._log_act = tuple(math.log(a) for a in self._act)

    def _refill(self) -> None:
        rng = self._rng
        self._block_rng_state = copy.deepcopy(dict(rng.bit_generator.state))
        u = rng.random((5, BLOCK))
        z = rng.standard_normal((5, BLOCK))
        zt = rng.standard_t(self.spec.params.student_df, BLOCK) * self._t_scale
        self._u_reg, self._u_next, self._u_shock, self._u_fb, self._u_turb = (r.tolist() for r in u)
        self._z_shock, self._z_vol, self._z_liq, self._z_volu, self._z_aux = (r.tolist() for r in z)
        self._zt = zt.tolist()

    # ------------------------------------------------------------- public API
    @property
    def next_t(self) -> int:
        """Simulated time of the next tick that has not been generated yet."""
        return self._next_t

    @property
    def last_t(self) -> int:
        return self._next_t - self._step_ms

    @property
    def seq(self) -> int:
        return self._seq

    @property
    def diagnostics(self) -> dict[str, Any]:
        """Server-only counters used by tests and monitoring. Never send to clients."""
        return {
            "regime": self._regime,
            "visits": list(self._visits),
            "shocks": self._shocks,
            "false_breakouts": self._false_breakouts,
        }

    def steps_until(self, t_ms: int) -> int:
        if t_ms < self._next_t:
            return 0
        return (t_ms - self._next_t) // self._step_ms + 1

    def advance_to(self, t_ms: int, max_steps: int | None = None) -> list[Tick]:
        """Generate every tick with timestamp <= ``t_ms`` (optionally capped)."""
        n = self.steps_until(t_ms)
        if max_steps is not None:
            n = min(n, max_steps)
        return self._run(n) if n > 0 else []

    def snapshot(self) -> ProcessState:
        return ProcessState(
            block_rng_state=copy.deepcopy(self._block_rng_state),
            block_pos=self._pos,
            seq=self._seq,
            next_t=self._next_t,
            x=self._x,
            anchor=self._anchor,
            last_range_anchor=self._last_range_anchor,
            regime=self._regime,
            regime_age=self._age,
            drift=self._drift,
            g=self._g,
            e_prev=self._e_prev,
            slow=self._slow,
            liq=self._liq,
            impulse=self._impulse,
            visits=list(self._visits),
            shocks=self._shocks,
            false_breakouts=self._false_breakouts,
        )

    # ------------------------------------------------------------- core loop
    def _run(self, n: int) -> list[Tick]:
        p = self.spec.params
        out: list[Tick] = []
        append = out.append
        exp, sqrt, log = math.exp, math.sqrt, math.log

        hazard, cum = self._hazard, self._cum
        vol_mult = p.vol_mult
        sig_base, hourly = self._sig_base, self._hourly_sigma
        k_range, k_trend, k_fund, x0 = self._k_range, self._k_trend, self._k_fund, self._x0
        phi_s, s_innov, s_corr = self._phi_slow, self._slow_innov, self._slow_corr
        phi_l, l_innov = self._phi_liq, self._liq_innov
        p_shock, imp_keep = self._p_shock, self._impulse_keep
        omega, alpha, beta = self._omega, p.garch_alpha, p.garch_beta
        act_t, log_act_t = self._act, self._log_act
        tick = self._tick
        step_ms = self._step_ms
        fb_window, fb_prob = self._fb_window, p.false_breakout_prob
        trend_mu, disp = p.trend_drift_sigma * sig_base, p.trend_drift_dispersion
        disp_corr = 0.5 * disp * disp
        shock_size, boost, liq_hit = (
            p.shock_size_hourly_sigma,
            p.shock_vol_boost,
            p.shock_liquidity_hit,
        )
        turb_prob = p.shock_turbulent_prob
        base_hs, max_hs, base_vol = p.base_half_spread_ticks, p.max_half_spread_ticks, p.base_volume
        flow_k = FLOW_TILT / sig_base

        x, anchor, last_ra = self._x, self._anchor, self._last_range_anchor
        regime, age, drift = self._regime, self._age, self._drift
        g, e_prev, slow, liq, impulse = self._g, self._e_prev, self._slow, self._liq, self._impulse
        seq, t, pos = self._seq, self._next_t, self._pos
        visits = self._visits
        shocks, fbs = self._shocks, self._false_breakouts

        u_reg, u_next, u_shock, u_fb, u_turb = (
            self._u_reg,
            self._u_next,
            self._u_shock,
            self._u_fb,
            self._u_turb,
        )
        z_shock, z_vol, z_liq, z_volu, z_aux, zt = (
            self._z_shock,
            self._z_vol,
            self._z_liq,
            self._z_volu,
            self._z_aux,
            self._zt,
        )

        for _ in range(n):
            if pos == BLOCK:
                self._refill()
                pos = 0
                u_reg, u_next, u_shock, u_fb, u_turb = (
                    self._u_reg,
                    self._u_next,
                    self._u_shock,
                    self._u_fb,
                    self._u_turb,
                )
                z_shock, z_vol, z_liq, z_volu, z_aux, zt = (
                    self._z_shock,
                    self._z_vol,
                    self._z_liq,
                    self._z_volu,
                    self._z_aux,
                    self._zt,
                )

            # --- regime switching
            age += 1
            if u_reg[pos] < hazard[regime]:
                row = cum[regime]
                un = u_next[pos]
                new = 0
                while un >= row[new]:
                    new += 1
                if regime == RANGE:
                    last_ra = anchor
                if new == RANGE:
                    if (
                        regime in (TREND_UP, TREND_DOWN)
                        and age < fb_window
                        and last_ra is not None
                        and u_fb[pos] < fb_prob
                    ):
                        anchor = last_ra
                        fbs += 1
                    else:
                        anchor = x
                    drift = 0.0
                elif new in (TREND_UP, TREND_DOWN):
                    strength = trend_mu * exp(disp * z_aux[pos] - disp_corr)
                    drift = strength if new == TREND_UP else -strength
                    anchor = x
                else:
                    drift = 0.0
                    anchor = x
                regime = new
                age = 0
                visits[new] += 1

            # --- shocks (simulated news)
            if u_shock[pos] < p_shock:
                zs = z_shock[pos]
                size = hourly * shock_size * (1.0 + abs(zs))
                impulse += size if zs > 0 else -size
                g *= boost
                liq -= liq_hit
                shocks += 1
                if regime != TURBULENT and u_turb[pos] < turb_prob:
                    if regime == RANGE:
                        last_ra = anchor
                    regime = TURBULENT
                    age = 0
                    drift = 0.0
                    anchor = x
                    visits[TURBULENT] += 1

            # --- volatility
            minute = (t // MINUTE_MS) % 1440
            act = act_t[minute]
            g = omega + alpha * e_prev * e_prev + beta * g
            slow = phi_s * slow + s_innov * z_vol[pos]
            sg = sqrt(g)
            sig = sig_base * vol_mult[regime] * act * exp(slow - s_corr) * sg
            z = zt[pos]
            e_prev = sg * z

            # --- price dynamics
            if regime == RANGE:
                pull = k_range * (anchor - x)
            elif regime == TURBULENT:
                anchor = x
                pull = 0.0
            else:
                anchor += drift
                pull = k_trend * (anchor - x) + 0.5 * drift
            imp = impulse * (1.0 - imp_keep)
            impulse -= imp
            dx = pull + k_fund * (x0 - x) + imp + sig * z
            x += dx

            # --- liquidity, spread, volume
            liq = phi_l * liq + l_innov * z_liq[pos]
            leff = liq + 0.5 * log_act_t[minute]
            mid = int(exp(x) / tick + 0.5)
            vr = sig / sig_base
            hs = int(base_hs * exp(-leff) * sqrt(vr if vr > 0.25 else 0.25) + 0.5)
            if hs < 1:
                hs = 1
            elif hs > max_hs:
                hs = max_hs
            if mid <= hs:
                mid = hs + 1
                x = log((mid) * tick)
            vol = (
                int(
                    base_vol
                    * act
                    * exp(leff)
                    * (0.5 + 0.5 * abs(z))
                    * exp(0.5 * z_volu[pos] - 0.125)
                )
                + 1
            )

            # --- simulated order flow: who started the trades (see module docstring)
            m = flow_k * dx
            if m > 30.0:
                m = 30.0
            elif m < -30.0:
                m = -30.0
            buy = int(vol / (1.0 + exp(-m)) + 0.5)

            seq += 1
            append(Tick(seq, t, mid - hs, mid + hs, mid, vol, buy))
            t += step_ms
            pos += 1

        self._x, self._anchor, self._last_range_anchor = x, anchor, last_ra
        self._regime, self._age, self._drift = regime, age, drift
        self._g, self._e_prev, self._slow, self._liq, self._impulse = g, e_prev, slow, liq, impulse
        self._seq, self._next_t, self._pos = seq, t, pos
        self._shocks, self._false_breakouts = shocks, fbs
        return out
