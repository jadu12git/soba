"""Head-to-head rating: Glicko-2 (Mark Glickman, public domain), one match at a time.

Every player has a rating, a rating deviation (RD: how unsure the rating is) and a volatility.
A match is its own rating period, and the time since the previous one widens the RD first, in
whole periods of :data:`PERIOD_DAYS` days, so a long absence makes a rating less certain without
changing it. Both players' updates use the values from before the match.

Results of tournaments and assessments never enter here; seasonal points are separate, too.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

START, START_RD, START_VOL = 1500.0, 350.0, 0.06
TAU = 0.5  # how fast volatility may change
MIN_RD, MAX_RD = 45.0, 350.0
SCALE = 173.7178
PERIOD_DAYS = 7
DAY_MS = 86_400_000
PROVISIONAL_MATCHES = 5
PROVISIONAL_RD = 200.0
INACTIVE_DAYS = 90
MODEL = "glicko2-1"


@dataclass(frozen=True, slots=True)
class Rating:
    rating: float = START
    rd: float = START_RD
    vol: float = START_VOL

    def to_json(self) -> dict[str, float]:
        return {
            "rating": round(self.rating, 4),
            "rd": round(self.rd, 4),
            "vol": round(self.vol, 8),
        }

    @classmethod
    def from_json(cls, d: dict[str, float]) -> Rating:
        return cls(d["rating"], d["rd"], d["vol"])


def aged(r: Rating, idle_ms: int) -> Rating:
    """The RD after ``idle_ms`` without a rated match."""
    periods = max(0, idle_ms) // (PERIOD_DAYS * DAY_MS)
    phi = r.rd / SCALE
    phi = math.sqrt(phi * phi + periods * r.vol * r.vol)
    return Rating(r.rating, min(MAX_RD, phi * SCALE), r.vol)


def expected(a: Rating, b: Rating) -> float:
    """The probability-like expected result of ``a`` against ``b``."""
    phi = b.rd / SCALE
    g = 1 / math.sqrt(1 + 3 * phi * phi / math.pi**2)
    return 1 / (1 + math.exp(-g * (a.rating - b.rating) / SCALE))


def update(a: Rating, b: Rating, outcome: float) -> Rating:
    """``a`` after one match against ``b`` (1 = win, 0.5 = draw, 0 = loss)."""
    mu, phi, sigma = (a.rating - START) / SCALE, a.rd / SCALE, a.vol
    phi_b = b.rd / SCALE
    g = 1 / math.sqrt(1 + 3 * phi_b * phi_b / math.pi**2)
    e = expected(a, b)
    v = 1 / (g * g * e * (1 - e))
    delta = v * g * (outcome - e)
    # volatility: the Illinois iteration of the published algorithm
    la = math.log(sigma * sigma)

    def f(x: float) -> float:
        ex = math.exp(x)
        d = phi * phi + v + ex
        return ex * (delta * delta - d) / (2 * d * d) - (x - la) / (TAU * TAU)

    lo = la
    if delta * delta > phi * phi + v:
        hi = math.log(delta * delta - phi * phi - v)
    else:
        k = 1
        while f(la - k * TAU) < 0:
            k += 1
        hi = la - k * TAU
    f_lo, f_hi = f(lo), f(hi)
    for _ in range(100):
        if abs(hi - lo) <= 1e-6:
            break
        c = lo + (lo - hi) * f_lo / (f_hi - f_lo)
        f_c = f(c)
        if f_c * f_hi <= 0:
            lo, f_lo = hi, f_hi
        else:
            f_lo /= 2
        hi, f_hi = c, f_c
    vol = math.exp(lo / 2)
    star = math.sqrt(phi * phi + vol * vol)
    new_phi = 1 / math.sqrt(1 / (star * star) + 1 / v)
    new_mu = mu + new_phi * new_phi * g * (outcome - e)
    rd = max(MIN_RD, min(MAX_RD, new_phi * SCALE))
    return Rating(new_mu * SCALE + START, rd, vol)


# ----------------------------------------------------------------------------------- divisions
DIVISIONS: list[tuple[str, float]] = [
    ("Bronze", 0),
    ("Silver", 1200),
    ("Gold", 1400),
    ("Platinum", 1600),
    ("Diamond", 1800),
    ("Master", 2000),
    ("Grandmaster", 2200),
]
WIDTH = 200.0
TOP_RD = 110.0  # Diamond and above need a rating this certain
STEPS = ("III", "II", "I")


def provisional(matches: int, rd: float) -> bool:
    return matches < PROVISIONAL_MATCHES or rd > PROVISIONAL_RD


def division(r: Rating, matches: int) -> dict[str, Any]:
    """The division of a rating, and exactly what the next one needs. There are no hidden
    promotion matches and no protection: the division always follows from the rating."""
    if provisional(matches, r.rd):
        return {
            "name": None,
            "step": None,
            "label": "Provisional",
            "matches_left": max(0, PROVISIONAL_MATCHES - matches),
            "note": f"A division is shown after {PROVISIONAL_MATCHES} rated matches, once the "
            f"rating deviation is {PROVISIONAL_RD:.0f} or less.",
        }
    i = max(k for k, (_, low) in enumerate(DIVISIONS) if r.rating >= low or k == 0)
    held = False
    if i >= 4 and r.rd > TOP_RD:
        i, held = 3, True
    name, low = DIVISIONS[i]
    top = i == len(DIVISIONS) - 1
    base = low if i else DIVISIONS[1][1] - WIDTH  # Bronze's three steps cover its last 200 points
    step = None
    if not top:
        step = STEPS[max(0, min(2, int((r.rating - base) // (WIDTH / 3))))]
    if held:
        step = "I"
    nxt = None
    if held:
        nxt = {
            "label": "Diamond III",
            "points": 0,
            "note": f"The rating is high enough; the deviation must fall from {r.rd:.0f} to "
            f"{TOP_RD:.0f} or less first. More rated matches do that.",
        }
    elif not top:
        assert step is not None
        k = STEPS.index(step)
        edge = base + (k + 1) * WIDTH / 3
        if k == 2:
            edge = DIVISIONS[i + 1][1]
            label = DIVISIONS[i + 1][0] + (" III" if i + 1 < len(DIVISIONS) - 1 else "")
        else:
            label = f"{name} {STEPS[k + 1]}"
        nxt = {"label": label, "points": max(1, math.ceil(edge - r.rating)), "note": ""}
    down = None
    if i or (step and step != "III"):
        k = STEPS.index(step) if step else 0
        down = round(base + k * WIDTH / 3) if step else round(low)
    return {
        "name": name,
        "step": step,
        "label": f"{name} {step}" if step else name,
        "next": nxt,
        "keeps_above": down,
        "note": "",
    }


def ladder() -> list[dict[str, Any]]:
    """The whole table, for the methodology page."""
    out = []
    for i, (name, low) in enumerate(DIVISIONS):
        high = DIVISIONS[i + 1][1] if i + 1 < len(DIVISIONS) else None
        out.append(
            {
                "name": name,
                "from": None if i == 0 else int(low),
                "below": None if high is None else int(high),
                "needs_rd": TOP_RD if i >= 4 else None,
            }
        )
    return out
