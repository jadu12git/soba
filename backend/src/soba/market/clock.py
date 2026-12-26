"""Simulated market clock.

Simulated time advances at ``speed`` times wall-clock time and can be paused.
Speed changes re-anchor the clock so simulated time never jumps or rewinds,
and a backwards step in the wall clock (e.g. NTP correction) is absorbed.
"""

from __future__ import annotations

import time
from collections.abc import Callable

MAX_SPEED = 600.0


def wall_ms() -> int:
    return time.time_ns() // 1_000_000


class SimClock:
    def __init__(
        self,
        start_sim_ms: int,
        speed: float = 1.0,
        wall: Callable[[], int] = wall_ms,
        paused: bool = False,
    ) -> None:
        self._check_speed(speed)
        self._wall = wall
        self._anchor_wall = wall()
        self._anchor_sim = start_sim_ms
        self._speed = float(speed)
        self._paused = paused
        self._last = start_sim_ms

    @staticmethod
    def _check_speed(speed: float) -> None:
        if not 0 < speed <= MAX_SPEED:
            raise ValueError(f"speed must be in (0, {MAX_SPEED:g}]")

    @property
    def speed(self) -> float:
        return self._speed

    @property
    def paused(self) -> bool:
        return self._paused

    def now_ms(self) -> int:
        if self._paused:
            return self._anchor_sim
        elapsed = self._wall() - self._anchor_wall
        v = self._anchor_sim + int(elapsed * self._speed)
        if v < self._last:
            v = self._last
        self._last = v
        return v

    def set_speed(self, speed: float) -> None:
        self._check_speed(speed)
        self._anchor_sim = self.now_ms()
        self._anchor_wall = self._wall()
        self._speed = float(speed)

    def pause(self) -> None:
        if not self._paused:
            self._anchor_sim = self.now_ms()
            self._paused = True

    def freeze(self, sim_ms: int) -> None:
        """Pause at ``sim_ms``, a moment already reached, and forget the time since. For a server
        that stood still itself: nobody saw that time, so it must not count."""
        self._anchor_sim = self._last = sim_ms
        self._paused = True

    def resume(self) -> None:
        if self._paused:
            self._anchor_wall = self._wall()
            self._paused = False
