"""What a competition is: one typed, versioned document for every format.

Live tournaments, practice sessions, solo assessments, head-to-head matches and private
competitions differ only in this data. When a competition is published, its definition is copied
into the database with a fingerprint and never changes again, whatever happens to the file.

Trading rules are the challenges' rules (``soba.challenges.schema``). :meth:`CompetitionDef.engine`
turns a competition into the definition the existing rule engine runs, one phase per round, so
there is exactly one implementation of every rule.
"""

from __future__ import annotations

import hashlib
import json
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import Field, model_validator

from soba.academy.schema import SKILLS
from soba.challenges import schema as cs
from soba.challenges.schema import AccountConfig, Ident, MarketSetup, Rule, Short, Strict, Text

SESSION_MS = 86_400_000
FORMATS = {
    "tournament": "Tournament",
    "championship": "Championship",
    "practice": "Practice",
    "assessment": "Ranked assessment",
    "duel": "Head-to-head",
    "private": "Private competition",
}
DEFAULT_WEIGHTS = {"return": 40, "drawdown": 30, "consistency": 20, "compliance": 10}
COMPONENTS: dict[str, str] = {
    "return": "Net return",
    "drawdown": "Drawdown control",
    "consistency": "Consistency",
    "compliance": "Rule compliance",
}
ComponentId = Literal["return", "drawdown", "consistency", "compliance"]
Pct = Annotated[Decimal, Field(ge=0, le=100)]


class Round(Strict):
    id: Ident
    name: Short
    market: MarketSetup
    sessions: Annotated[int, Field(ge=1, le=10)]  # whole simulated days


class Component(Strict):
    id: ComponentId
    weight: Annotated[int, Field(ge=1, le=100)]


class ScoreConfig(Strict):
    """The SOBA Performance Score. Every bound is fixed before the start and never depends on how
    the others did, so a score can always be worked out again from one person's own records."""

    version: Literal["sps-1"] = "sps-1"
    components: list[Component] = Field(
        default_factory=lambda: [Component(id=k, weight=v) for k, v in DEFAULT_WEIGHTS.items()],  # type: ignore[arg-type]
        min_length=1,
        max_length=4,
    )
    # Net return in percent: ``return_low`` scores 0, ``return_high`` scores 100, linear between.
    return_low: Annotated[Decimal, Field(ge=-100, le=0)] = Decimal(-10)
    return_high: Annotated[Decimal, Field(gt=0, le=1000)] = Decimal(10)
    # Largest fall from an equity peak, in percent of that peak: 0 scores 100, this scores 0.
    drawdown_zero: Annotated[Decimal, Field(gt=0, le=100)] = Decimal(10)
    # Consistency looks at fixed windows of simulated time, the same for everybody.
    period_minutes: Literal[60, 120, 240, 480] = 240
    min_periods: Annotated[int, Field(ge=2, le=50)] = 3
    # Points taken from compliance for every order the rules refused (0 = refusals cost nothing).
    refused_penalty: Annotated[Decimal, Field(ge=0, le=20)] = Decimal(0)
    # A component without enough data: "reweight" spreads its weight over the others, "zero"
    # counts it as 0.
    missing: Literal["reweight", "zero"] = "reweight"

    @model_validator(mode="after")
    def _weights(self) -> ScoreConfig:
        if len({c.id for c in self.components}) != len(self.components):
            raise ValueError("a score component is listed twice")
        if sum(c.weight for c in self.components) != 100:
            raise ValueError("the component weights must add up to 100")
        return self


class Participation(Strict):
    """The least activity a result needs to be placed."""

    min_trades: Annotated[int, Field(ge=0, le=100)] = 1  # closed positions, per round
    min_active_periods: Annotated[int, Field(ge=0, le=50)] = 1  # windows with a position, per round


class Eligibility(Strict):
    min_rating: Annotated[int, Field(ge=0, le=4000)] | None = None
    min_finished: Annotated[int, Field(ge=0, le=100)] = 0  # finalized competitions of any kind
    min_season_results: Annotated[int, Field(ge=0, le=20)] = 0  # counted results this season


class Capacity(Strict):
    min: Annotated[int, Field(ge=1, le=100)] = 2
    max: Annotated[int, Field(ge=1, le=100)] = 50

    @model_validator(mode="after")
    def _order(self) -> Capacity:
        if self.max < self.min:
            raise ValueError("the maximum can't be below the minimum")
        return self


class Schedule(Strict):
    """Repeats: starts at every multiple of ``every`` minutes (UTC) plus ``offset``."""

    every: Annotated[int, Field(ge=5, le=60 * 24 * 14)]
    offset: Annotated[int, Field(ge=0, le=60 * 24 * 14)] = 0
    opens: Annotated[int, Field(ge=2, le=60 * 24 * 14)]  # registration opens, minutes before
    checkin: Annotated[int, Field(ge=1, le=120)] = 10  # check-in opens, minutes before
    ahead: Annotated[int, Field(ge=1, le=4)] = 1  # how many future ones are published

    @model_validator(mode="after")
    def _order(self) -> Schedule:
        if self.offset >= self.every:
            raise ValueError("offset must be below every")
        if self.checkin > self.opens:
            raise ValueError("check-in can't open before registration")
        return self


class CompetitionDef(Strict):
    id: Ident
    version: Annotated[int, Field(ge=1)]
    name: Annotated[str, Field(min_length=3, max_length=60)]
    summary: Short
    description: Text
    format: Literal["tournament", "championship", "practice", "assessment", "duel", "private"]
    status: Literal["published", "archived"] = "published"
    difficulty: Literal["beginner", "intermediate", "advanced"]
    skills: list[str] = Field(min_length=1, max_length=5)
    learning_objectives: list[Short] = Field(min_length=1, max_length=6)
    lessons: list[str] = Field(default_factory=list, max_length=6)  # recommended beforehand
    account: AccountConfig
    speed: Annotated[int, Field(ge=1, le=600)]  # simulated time per real time; fixed
    rounds: list[Round] = Field(min_length=1, max_length=4)
    rules: list[Rule] = Field(max_length=25)
    scoring: ScoreConfig = Field(default_factory=ScoreConfig)
    participation: Participation = Field(default_factory=Participation)
    eligibility: Eligibility = Field(default_factory=Eligibility)
    capacity: Capacity = Field(default_factory=Capacity)
    schedule: Schedule | None = None
    ranked: bool = True  # counts for leaderboards, rating (duels) and seasons
    attempts: Annotated[int, Field(ge=1, le=50)] = 1  # assessments: per season
    season_weight: Annotated[Decimal, Field(ge=0, le=5)] = Decimal(1)
    xp: Annotated[int, Field(ge=0, le=100)] = 0

    # -------------------------------------------------------------------------------- helpers
    @property
    def solo(self) -> bool:
        return self.mode == "solo"

    @property
    def mode(self) -> str:
        if self.format == "duel":
            return "duel"
        return "solo" if self.schedule is None and self.format != "private" else "live"

    def round_ms(self, i: int) -> int:
        """Real duration of a round."""
        return self.rounds[i].sessions * SESSION_MS // self.speed

    @property
    def duration_ms(self) -> int:
        return sum(self.round_ms(i) for i in range(len(self.rounds))) + INTERMISSION_MS * (
            len(self.rounds) - 1
        )

    @property
    def instruments(self) -> list[str]:
        return list(dict.fromkeys(x for r in self.rounds for x in r.market.instruments))

    def fingerprint(self) -> str:
        raw = json.dumps(self.model_dump(mode="json"), sort_keys=True)
        return hashlib.sha256(raw.encode()).hexdigest()

    def engine(self) -> cs.Definition:
        """The same rules as a definition for the challenges' rule engine: a phase per round. Its
        only objective is reaching the end, and the score is ours, not the challenges'."""
        return cs.from_json(
            {
                "id": self.id,
                "version": self.version,
                "name": self.name,
                "summary": self.summary,
                "description": self.description,
                "category": "risk",
                "difficulty": self.difficulty,
                "official": self.format != "private",
                "learning_objectives": self.learning_objectives,
                "skills": self.skills,
                "est_minutes": max(1, self.duration_ms // 60_000),
                "account": self.account.model_dump(mode="json"),
                "market": self.rounds[0].market.model_dump(mode="json"),
                "clock": {
                    "speeds": [self.speed],
                    "default_speed": self.speed,
                    "suspend": "never",
                    "offline": "continue",
                },
                "phases": [
                    {
                        "id": r.id,
                        "name": r.name,
                        "market": r.market.model_dump(mode="json"),
                        "rules": [x.model_dump(mode="json") for x in self.rules],
                        "objectives": [
                            {"id": "end", "type": "sessions_completed", "min": r.sessions}
                        ],
                        "max_days": r.sessions,
                    }
                    for r in self.rounds
                ],
                "scoring": {"criteria": [{"id": "rule_adherence", "weight": 100}]},
            }
        )

    @model_validator(mode="after")
    def _consistent(self) -> CompetitionDef:
        bad = [x for x in self.skills if x not in SKILLS]
        if bad:
            raise ValueError(f"unknown Academy skills: {', '.join(bad)}")
        if len({r.id for r in self.rounds}) != len(self.rounds):
            raise ValueError("round ids must be unique")
        if self.format in ("assessment", "duel", "private") and self.schedule is not None:
            raise ValueError(f"a {self.format} has no recurring schedule")
        if self.format in ("tournament", "championship") and self.schedule is None:
            raise ValueError(f"a {self.format} needs a schedule")
        if self.format in ("private", "practice") and self.ranked:
            raise ValueError(f"a {self.format} competition is never ranked")
        if self.mode == "solo" and len(self.rounds) > 1:
            raise ValueError("a solo assessment has one round")
        if self.format == "duel" and (self.capacity.min, self.capacity.max) != (2, 2):
            raise ValueError("a head-to-head match has exactly two participants")
        if self.schedule and self.schedule.every * 60_000 < self.duration_ms + 120_000:
            raise ValueError("the schedule starts the next one before the previous one ended")
        for r in self.rounds:
            windows = r.sessions * 1440 // self.scoring.period_minutes
            if self.participation.min_active_periods > windows:
                raise ValueError("more active periods required than a round has")
            weighs = any(c.id == "consistency" for c in self.scoring.components)
            if weighs and self.scoring.min_periods > windows:
                raise ValueError("consistency needs more periods than a round has")
        limits = [
            x.limit.money(self.account.balance) / self.account.balance * 100
            for x in self.rules
            if isinstance(x, cs.FLOOR_RULES)
        ]
        if self.ranked and not limits:
            raise ValueError("a ranked competition needs a loss limit")
        self.engine()  # the rule engine's own cross-field checks
        return self


INTERMISSION_MS = 45_000  # between two rounds: the next market opens


def from_json(raw: dict[str, Any]) -> CompetitionDef:
    return CompetitionDef.model_validate(raw)
