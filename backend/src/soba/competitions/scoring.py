"""The SOBA Performance Score: pure arithmetic from one participant's own records.

    score = sum(weight x component) / sum(weights that have data)          0 to 100

* return      0 at ``return_low``, 100 at ``return_high``, linear between, on the net return
              (after commissions, open positions at the price they could be closed at);
* drawdown    100 - 100 x (largest fall from an equity peak, %) / ``drawdown_zero``;
* consistency 50 x (share of active windows that didn't lose)
              + 50 x (1 - (h - 1/n) / (1 - 1/n)), where h is the sum of the squared shares of the
              total movement of the n active windows: 1 when one window made all of it;
* compliance  100 - the points of every recorded rule break (:data:`PENALTY`).

Nothing is relative to the other participants, every bound comes from the published definition, and
all inputs are stored with the result, so anybody can repeat the calculation. Components and score
are kept with 6 decimals; screens round, comparisons never use the rounded value.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Any

from soba.challenges.scoring import PENALTY
from soba.competitions.schema import COMPONENTS, CompetitionDef, ScoreConfig

Q = Decimal("0.000001")
HUNDRED = Decimal(100)
ZERO = Decimal(0)


def q6(x: Decimal) -> Decimal:
    return x.quantize(Q, rounding=ROUND_HALF_EVEN)


def _clamp(x: Decimal) -> Decimal:
    return max(ZERO, min(HUNDRED, x))


@dataclass(frozen=True, slots=True)
class Inputs:
    """What one round (or the running part of it) looks like."""

    initial: Decimal
    equity: Decimal
    drawdown_pct: Decimal  # largest fall from a peak so far, % of the peak
    periods: list[Decimal]  # equity change of each active window
    windows: int  # windows that are over, active or not
    trades: int  # closed positions
    breaks: dict[str, int] = field(default_factory=dict)  # consequence -> how often
    refused: int = 0  # orders the rules refused

    @property
    def return_pct(self) -> Decimal:
        return (self.equity - self.initial) / self.initial * 100

    def to_json(self) -> dict[str, Any]:
        return {
            "initial": str(self.initial),
            "equity": str(self.equity),
            "return_pct": str(q6(self.return_pct)),
            "drawdown_pct": str(q6(self.drawdown_pct)),
            "periods": [str(x) for x in self.periods],
            "windows": self.windows,
            "trades": self.trades,
            "breaks": self.breaks,
            "refused": self.refused,
        }

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> Inputs:
        return cls(
            Decimal(d["initial"]),
            Decimal(d["equity"]),
            Decimal(d["drawdown_pct"]),
            [Decimal(x) for x in d["periods"]],
            d["windows"],
            d["trades"],
            d["breaks"],
            d["refused"],
        )


def return_score(c: ScoreConfig, i: Inputs) -> tuple[Decimal | None, str]:
    r = i.return_pct
    value = _clamp((r - c.return_low) / (c.return_high - c.return_low) * 100)
    return value, (
        f"Net return {r:.2f}%. {c.return_low:f}% or less scores 0, {c.return_high:f}% or more "
        "scores 100."
    )


def drawdown_score(c: ScoreConfig, i: Inputs) -> tuple[Decimal | None, str]:
    if i.trades == 0 and not i.periods:
        return None, "No positions, so there was no drawdown to control."
    value = _clamp(HUNDRED - i.drawdown_pct / c.drawdown_zero * 100)
    return value, (
        f"Largest fall from an equity peak {i.drawdown_pct:.2f}%. No fall scores 100, "
        f"{c.drawdown_zero:f}% or more scores 0."
    )


def consistency_score(c: ScoreConfig, i: Inputs) -> tuple[Decimal | None, str]:
    n = len(i.periods)
    hours = c.period_minutes // 60
    if n < c.min_periods:
        return None, (
            f"{n} active {hours}-hour window{'s' if n != 1 else ''}; at least {c.min_periods} are "
            "needed to judge consistency."
        )
    held = sum(1 for x in i.periods if x >= 0)
    moved = sum((abs(x) for x in i.periods), ZERO)
    if moved == 0:
        spread = Decimal(1)
    else:
        h = sum(((abs(x) / moved) ** 2 for x in i.periods), ZERO)
        low = Decimal(1) / n
        spread = 1 - (h - low) / (1 - low)
    value = _clamp(50 * Decimal(held) / n + 50 * spread)
    top = max((abs(x) for x in i.periods), default=ZERO)
    share = 0 if moved == 0 else int(top / moved * 100)
    return value, (
        f"{held} of {n} active {hours}-hour windows didn't lose; the largest one made {share}% of "
        "all movement."
    )


def compliance_score(c: ScoreConfig, i: Inputs) -> tuple[Decimal | None, str]:
    if i.trades == 0 and not i.periods and not i.breaks and not i.refused:
        return None, "Nothing happened that the rules apply to."
    lost = sum((Decimal(PENALTY[k]) * n for k, n in i.breaks.items()), ZERO)
    lost += c.refused_penalty * i.refused
    n = sum(i.breaks.values())
    text = "No rule was broken" if n == 0 else f"{n} recorded rule break{'s' if n > 1 else ''}"
    if i.refused:
        costs = f"{c.refused_penalty:f} points each" if c.refused_penalty else "at no cost"
        text += f"; {i.refused} order{'s' if i.refused > 1 else ''} refused, {costs}"
    return _clamp(HUNDRED - lost), f"{text}."


FORMULA = {
    "return": return_score,
    "drawdown": drawdown_score,
    "consistency": consistency_score,
    "compliance": compliance_score,
}


def score(c: ScoreConfig, i: Inputs) -> dict[str, Any]:
    """Score one round. The result has everything needed to repeat it."""
    rows: list[dict[str, Any]] = []
    total = weights = ZERO
    for comp in c.components:
        value, text = FORMULA[comp.id](c, i)
        used = Decimal(comp.weight)
        if value is None:
            if c.missing == "reweight":
                used = ZERO
            else:
                value = ZERO
        if value is not None:
            value = q6(value)
            total += used * value
        weights += used
        rows.append(
            {
                "id": comp.id,
                "title": COMPONENTS[comp.id],
                "weight": comp.weight,
                "used_weight": str(used),
                "score": None if value is None else str(value),
                "text": text,
            }
        )
    final = None if weights == 0 else q6(total / weights)
    for r in rows:
        counted = r["score"] is not None and weights > 0
        r["points"] = (
            str(q6(Decimal(r["used_weight"]) * Decimal(r["score"]) / weights)) if counted else None
        )
    return {
        "version": c.version,
        "score": None if final is None else str(final),
        "components": rows,
        "inputs": i.to_json(),
    }


def participation(d: CompetitionDef, i: Inputs) -> list[str]:
    """What is still missing before a round's result may be placed (empty = enough activity)."""
    p = d.participation
    out = []
    if i.trades < p.min_trades:
        out.append(f"{i.trades} of {p.min_trades} closed trades")
    if len(i.periods) < p.min_active_periods:
        out.append(f"{len(i.periods)} of {p.min_active_periods} active windows")
    return out


def combine(d: CompetitionDef, rounds: list[dict[str, Any] | None]) -> dict[str, Any]:
    """The competition's result: the average of all rounds. A round that was missed, or ended by a
    loss limit, counts as 0 when there are several rounds."""
    n = len(d.rounds)
    kept = [r for r in rounds if r is not None]

    def mean(values: list[Decimal]) -> Decimal:
        return q6(sum(values, ZERO) / n)

    scores = [
        Decimal(r["score"]) if r and r["score"] is not None and not r.get("eliminated") else ZERO
        for r in rounds
    ]
    known = any(r["score"] is not None for r in kept)
    comps = []
    for c in d.scoring.components:
        vals = [
            Decimal(x["score"])
            for r in kept
            for x in r["components"]
            if x["id"] == c.id and x["score"] is not None
        ]
        comps.append(
            {
                "id": c.id,
                "title": COMPONENTS[c.id],
                "weight": c.weight,
                "score": str(q6(sum(vals, ZERO) / len(vals))) if vals else None,
            }
        )
    initial = sum((Decimal(r["inputs"]["initial"]) for r in kept), ZERO)
    equity = sum((Decimal(r["inputs"]["equity"]) for r in kept), ZERO)
    return {
        "version": d.scoring.version,
        "score": str(mean(scores)) if known else None,
        "rounds": rounds,
        "components": kept[0]["components"] if n == 1 and kept else comps,
        "return_pct": str(q6((equity - initial) / initial * 100)) if initial else "0",
        "drawdown_pct": str(
            max((Decimal(r["inputs"]["drawdown_pct"]) for r in kept), default=ZERO)
        ),
        "compliance": next((c["score"] for c in comps if c["id"] == "compliance"), None),
        "trades": sum(r["inputs"]["trades"] for r in kept),
    }
