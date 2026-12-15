import pytest

from soba.market.clock import MAX_SPEED, SimClock
from tests.conftest import FakeWall


def test_runs_at_speed() -> None:
    wall = FakeWall(1_000_000)
    clock = SimClock(5_000, speed=60, wall=wall)
    wall.advance(1_000)
    assert clock.now_ms() == 5_000 + 60_000


def test_speed_change_does_not_jump() -> None:
    wall = FakeWall(0)
    clock = SimClock(0, speed=10, wall=wall)
    wall.advance(1_000)
    assert clock.now_ms() == 10_000
    clock.set_speed(2)
    assert clock.now_ms() == 10_000
    wall.advance(500)
    assert clock.now_ms() == 11_000


def test_pause_and_resume() -> None:
    wall = FakeWall(0)
    clock = SimClock(0, speed=1, wall=wall)
    wall.advance(1_000)
    clock.pause()
    wall.advance(60_000)
    assert clock.now_ms() == 1_000
    clock.resume()
    wall.advance(500)
    assert clock.now_ms() == 1_500


def test_wall_clock_going_backwards_never_rewinds() -> None:
    wall = FakeWall(10_000)
    clock = SimClock(0, speed=1, wall=wall)
    wall.advance(5_000)
    assert clock.now_ms() == 5_000
    wall.advance(-3_000)
    assert clock.now_ms() == 5_000


@pytest.mark.parametrize("speed", [0, -1, MAX_SPEED + 1])
def test_invalid_speed(speed: float) -> None:
    with pytest.raises(ValueError):
        SimClock(0, speed=speed, wall=FakeWall(0))
