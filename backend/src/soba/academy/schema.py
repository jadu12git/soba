"""Typed, validated content schemas for the Academy curriculum.

Content lives in version-controlled JSON (``soba/academy/content``). Every file is parsed into
these models (unknown fields are errors), then :func:`validate` checks the curriculum as a whole:
unique identifiers, references between lessons, questions, exercises, labs, glossary entries and
skills, prerequisite cycles, and the standard lesson structure.

Content is DATA. Text fields are rendered by the browser through a small safe formatter
(escaped HTML, a handful of inline marks); nothing in a lesson is ever executed. Interactive
blocks name a calculator, diagram or scenario generator from fixed registries.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SCHEMA_VERSION = 1

# Ten skill categories. Mastery is estimated per skill from assessment evidence only.
SKILLS: dict[str, str] = {
    "fundamentals": "Trading fundamentals",
    "charts": "Chart interpretation",
    "structure": "Market structure",
    "technical": "Technical analysis",
    "execution": "Order execution",
    "risk": "Risk management",
    "strategy": "Strategy evaluation",
    "decisions": "Trading decision-making",
    "performance": "Performance analysis",
    "statistics": "Statistical reasoning",
}

# Fixed registries: content can only name these (the browser has one renderer for each).
CALCULATORS = (
    "position_size",
    "planned_risk",
    "reward_risk",
    "r_multiple",
    "margin",
    "drawdown_recovery",
    "expectancy",
    "breakeven_winrate",
    "transaction_cost",
    "losing_streak",
    "compounding",
)
DIAGRAMS = (
    "candle",
    "bid_ask",
    "long_short",
    "order_types",
    "stop_gap",
    "timeframes",
    "swings",
    "support_resistance",
    "reward_risk",
    "drawdown",
)
# Exercise kinds the evaluation engine and scenario generators support.
EXERCISE_KINDS = (
    "candle_ohlc",
    "trend_classify",
    "swing_mark",
    "zone",
    "trendline",
    "position_size",
    "reward_risk",
    "trade_stats",
    "breakout_check",
)
CONTENT_STATUS = ("draft", "review", "published", "archived")
STAGES = ("introduction", "concept", "visual", "guided", "independent", "summary")
REQUIRED_STAGES = ("introduction", "concept", "independent", "summary")

Md = Annotated[str, Field(min_length=1, max_length=6000)]
Short = Annotated[str, Field(min_length=1, max_length=200)]
Ident = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{1,63}$")]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


# ------------------------------------------------------------------------------- questions
class Choice(Strict):
    id: Annotated[str, Field(pattern=r"^[a-z0-9]{1,12}$")]
    text: Short
    feedback: str = ""  # shown after submission when this option was chosen


class QuestionBase(Strict):
    id: Ident
    version: Annotated[int, Field(ge=1)] = 1
    skills: list[str] = Field(min_length=1)
    difficulty: Annotated[int, Field(ge=1, le=3)] = 1
    prompt: Md
    explanation: Md  # why the expected answer is right (always shown after submission)
    hints: list[Short] = Field(default_factory=list, max_length=3)
    concept: str = ""  # glossary id to review when this is missed
    weight: Annotated[float, Field(gt=0, le=5)] = 1.0
    # Formal items: no hints and the expected answer is only shown after the final attempt.
    formal: bool = False


class SingleQuestion(QuestionBase):
    type: Literal["single"]
    choices: list[Choice] = Field(min_length=2, max_length=6)
    answer: str

    @model_validator(mode="after")
    def _answer(self) -> SingleQuestion:
        ids = [c.id for c in self.choices]
        if len(set(ids)) != len(ids) or self.answer not in ids:
            raise ValueError(f"{self.id}: choices must be unique and include the answer")
        return self


class MultiQuestion(QuestionBase):
    type: Literal["multi"]
    choices: list[Choice] = Field(min_length=3, max_length=8)
    answer: list[str] = Field(min_length=1)

    @model_validator(mode="after")
    def _answer(self) -> MultiQuestion:
        ids = [c.id for c in self.choices]
        if len(set(ids)) != len(ids) or not set(self.answer) <= set(ids):
            raise ValueError(f"{self.id}: choices must be unique and include every answer")
        return self


class TrueFalseQuestion(QuestionBase):
    type: Literal["truefalse"]
    answer: bool
    feedback_true: str = ""
    feedback_false: str = ""


class NumericMistake(Strict):
    value: str
    feedback: Short


class NumericQuestion(QuestionBase):
    type: Literal["numeric"]
    answer: str  # decimal text, e.g. "37.5"
    tolerance: str = "0"  # absolute
    tolerance_pct: str = "0"  # relative, percent of the answer
    unit: str = ""
    # Common wrong results and what each one suggests ("used the full stop as profit"...)
    mistakes: list[NumericMistake] = Field(default_factory=list, max_length=6)


class OrderingQuestion(QuestionBase):
    type: Literal["ordering"]
    items: list[Choice] = Field(min_length=3, max_length=8)
    answer: list[str]

    @model_validator(mode="after")
    def _answer(self) -> OrderingQuestion:
        if sorted(self.answer) != sorted(c.id for c in self.items):
            raise ValueError(f"{self.id}: the answer must order every item exactly once")
        return self


class MatchingQuestion(QuestionBase):
    type: Literal["matching"]
    left: list[Choice] = Field(min_length=2, max_length=8)
    right: list[Choice] = Field(min_length=2, max_length=8)
    answer: dict[str, str]

    @model_validator(mode="after")
    def _answer(self) -> MatchingQuestion:
        lids, rids = {c.id for c in self.left}, {c.id for c in self.right}
        if set(self.answer) != lids or not set(self.answer.values()) <= rids:
            raise ValueError(f"{self.id}: every left item needs a match on the right")
        return self


Question = Annotated[
    SingleQuestion
    | MultiQuestion
    | TrueFalseQuestion
    | NumericQuestion
    | OrderingQuestion
    | MatchingQuestion,
    Field(discriminator="type"),
]


# ------------------------------------------------------------------------------- exercises
class Exercise(Strict):
    """A practical task whose data (a chart, an instrument, a trade list) is generated per
    attempt by a scenario generator; the expected answer stays on the server."""

    id: Ident
    version: Annotated[int, Field(ge=1)] = 1
    kind: str
    skills: list[str] = Field(min_length=1)
    difficulty: Annotated[int, Field(ge=1, le=3)] = 1
    title: Short
    prompt: Md
    explanation: Md
    hints: list[Short] = Field(default_factory=list, max_length=3)
    concept: str = ""
    weight: Annotated[float, Field(gt=0, le=5)] = 1.0
    formal: bool = False
    params: dict[str, str | int | float | bool | list[str]] = Field(default_factory=dict)
    # A plain-text alternative for learners who can't use the chart (screen readers...).
    accessible_alternative: bool = True


# ---------------------------------------------------------------------------------- blocks
class HeadingBlock(Strict):
    type: Literal["heading"]
    text: Short


class TextBlock(Strict):
    type: Literal["text"]
    md: Md


class DefinitionBlock(Strict):
    type: Literal["definition"]
    term: Short
    md: Md
    glossary: str = ""


class FormulaVar(Strict):
    symbol: Annotated[str, Field(min_length=1, max_length=40)]
    meaning: Short


class FormulaBlock(Strict):
    type: Literal["formula"]
    title: Short
    expr: Annotated[str, Field(min_length=1, max_length=300)]
    where: list[FormulaVar] = Field(default_factory=list)
    example: str = ""


class CalloutBlock(Strict):
    type: Literal["callout"]
    tone: Literal["info", "caution", "key", "simulated"]
    md: Md


class MisconceptionBlock(Strict):
    type: Literal["misconception"]
    myth: Short
    reality: Md


class DiagramBlock(Strict):
    type: Literal["diagram"]
    name: str
    caption: Short
    describe: Md  # text description of the picture (screen readers)


class ChartBlock(Strict):
    """A read-only educational chart: candles from a scenario generator + annotations."""

    type: Literal["chart"]
    scenario: str
    params: dict[str, str | int | float | bool] = Field(default_factory=dict)
    caption: Short
    describe: Md
    annotate: list[Literal["ohlc", "swings", "trend", "zones", "breakout"]] = Field(
        default_factory=list
    )
    allow_types: bool = False  # offer the chart type switch (candles, bars, line, Heikin Ashi)
    allow_timeframes: bool = False


class CalculatorBlock(Strict):
    type: Literal["calculator"]
    calc: str
    preset: dict[str, str] = Field(default_factory=dict)
    note: str = ""


class QuestionRef(Strict):
    type: Literal["question"]
    id: str


class ExerciseRef(Strict):
    type: Literal["exercise"]
    id: str


class ReflectionBlock(Strict):
    """A free-text reflection. Never graded right/wrong: the rubric lists what a complete
    reflection covers, and the learner checks it against their own words."""

    type: Literal["reflection"]
    id: Ident
    prompt: Md
    rubric: list[Short] = Field(min_length=1, max_length=6)


class SummaryBlock(Strict):
    type: Literal["summary"]
    points: list[Short] = Field(min_length=1, max_length=8)


Block = Annotated[
    HeadingBlock
    | TextBlock
    | DefinitionBlock
    | FormulaBlock
    | CalloutBlock
    | MisconceptionBlock
    | DiagramBlock
    | ChartBlock
    | CalculatorBlock
    | QuestionRef
    | ExerciseRef
    | ReflectionBlock
    | SummaryBlock,
    Field(discriminator="type"),
]


class Section(Strict):
    stage: Literal["introduction", "concept", "visual", "guided", "independent", "summary"]
    title: Short
    blocks: list[Block] = Field(min_length=1)


class Prerequisite(Strict):
    id: str
    required: bool = False  # recommended by default: learners can always browse ahead


class Completion(Strict):
    # Best score over the items in the "independent" section, in percent.
    pass_pct: Annotated[int, Field(ge=0, le=100)] = 70


class Lesson(Strict):
    id: Ident
    version: int = Field(ge=1)
    module: Ident
    title: Short
    description: Short
    difficulty: Literal["beginner", "intermediate", "advanced"]
    minutes: int = Field(ge=1, le=60)
    status: Literal["draft", "review", "published", "archived"]
    objectives: list[Short] = Field(min_length=1, max_length=6)
    prerequisites: list[Prerequisite] = Field(default_factory=list)
    skills: list[str] = Field(min_length=1)
    sections: list[Section] = Field(min_length=3)
    questions: list[Question] = Field(default_factory=list)
    exercises: list[Exercise] = Field(default_factory=list)
    completion: Completion = Completion()
    sources: list[Short] = Field(default_factory=list)
    reviewed: str = ""  # who/when the content was reviewed (content QA record)


class PlannedLesson(Strict):
    title: Short
    summary: Short


class ModuleAssessment(Strict):
    title: Short
    questions: list[str] = Field(min_length=3)  # "<lesson>/<question>"
    pass_pct: Annotated[int, Field(ge=0, le=100)] = 70


class Module(Strict):
    id: Ident
    number: int = Field(ge=1, le=99)
    title: Short
    description: Md
    objectives: list[Short] = Field(min_length=1)
    prerequisites: list[Prerequisite] = Field(default_factory=list)
    skills: list[str] = Field(min_length=1)
    status: Literal["draft", "review", "published", "archived"]
    lessons: list[str] = Field(default_factory=list)
    planned: list[PlannedLesson] = Field(default_factory=list)
    assessment: ModuleAssessment | None = None
    completion: Short = "Complete every published lesson in this module."


class LabTask(Strict):
    id: Ident
    title: Short
    exercise: str = ""  # "<lesson>/<exercise>" for exercise-set labs
    goal: str = ""  # broker task goal, e.g. "limit_entry" (see labs.py)


class Lab(Strict):
    id: Ident
    title: Short
    summary: Short
    module: Ident
    skills: list[str] = Field(min_length=1)
    kind: Literal["exercises", "broker", "discipline"]
    status: Literal["draft", "review", "published", "archived", "planned"]
    objectives: list[Short] = Field(min_length=1)
    instructions: Md
    tasks: list[LabTask] = Field(default_factory=list)
    blocker: str = ""  # for planned labs: what is missing, in plain words
    symbol: str = ""  # broker labs: catalog instrument traded in the lab market
    rules: list[Short] = Field(default_factory=list)  # discipline lab: the hypothetical plan


class GlossaryEntry(Strict):
    id: Ident
    term: Short
    short: Annotated[str, Field(min_length=1, max_length=400)]
    detail: str = ""
    formula: str = ""
    example: str = ""
    limitations: str = ""
    related: list[str] = Field(default_factory=list)
    lessons: list[str] = Field(default_factory=list)


class AchievementDef(Strict):
    id: Ident
    title: Short
    description: Short
    rule: Literal[
        "lessons_completed",
        "lesson_completed",
        "module_completed",
        "exercises_passed",
        "labs_completed",
        "lab_completed",
        "assessment_passed",
        "learning_days",
        "curriculum_completed",
        # Official Trading Challenges only; never a private one.
        "challenges_passed",
        "challenge_passed",
        "challenge_category_passed",
        "challenge_plan_followed",
        "challenges_reviewed",
        # Finalized official competitions; ``ref`` names a fact in soba/competitions/awards.py.
        "competition",
    ]
    ref: str = ""
    count: Annotated[int, Field(ge=1)] = 1


class LevelDef(Strict):
    id: Ident
    title: Short
    min_xp: int = Field(ge=0)
    min_lessons: Annotated[int, Field(ge=0)] = 0
    min_assessments: int = Field(0, ge=0)  # module assessments passed
    description: Short


class Curriculum(Strict):
    version: str
    schema_version: int
    modules: list[Module]
    achievements: list[AchievementDef]
    levels: list[LevelDef]
    diagnostic: list[str] = Field(default_factory=list)  # "<lesson>/<question>"
    paths: dict[str, list[str]]  # onboarding path -> ordered lesson ids


# --------------------------------------------------------------------------- validation
def _cycle(graph: dict[str, list[str]]) -> list[str] | None:
    """A dependency cycle in ``graph`` (as a list of ids), or None."""
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(n: str) -> list[str] | None:
        state[n] = 1
        stack.append(n)
        for m in graph.get(n, []):
            if state.get(m) == 1:
                return [*stack[stack.index(m) :], m]
            if m not in state:
                found = visit(m)
                if found:
                    return found
        stack.pop()
        state[n] = 2
        return None

    for n in graph:
        if n not in state:
            found = visit(n)
            if found:
                return found
    return None


def _refs(lesson: Lesson) -> tuple[list[str], list[str]]:
    qs, xs = [], []
    for s in lesson.sections:
        for b in s.blocks:
            if isinstance(b, QuestionRef):
                qs.append(b.id)
            elif isinstance(b, ExerciseRef):
                xs.append(b.id)
    return qs, xs


def validate(
    cur: Curriculum,
    lessons: dict[str, Lesson],
    glossary: list[GlossaryEntry],
    labs: list[Lab],
    scenarios: set[str],
    instruments: set[str],
) -> list[str]:
    """Every problem in the curriculum as a readable message (empty = valid)."""
    errs: list[str] = []
    gids = {g.id for g in glossary}
    module_ids = [m.id for m in cur.modules]
    lab_ids = [lb.id for lb in labs]
    for what, ids in (
        ("module", module_ids),
        ("lab", lab_ids),
        ("glossary entry", [g.id for g in glossary]),
        ("achievement", [a.id for a in cur.achievements]),
        ("level", [lv.id for lv in cur.levels]),
    ):
        dupes = {i for i in ids if ids.count(i) > 1}
        if dupes:
            errs.append(f"duplicate {what} ids: {', '.join(sorted(dupes))}")
    item_ids: list[str] = []
    for lesson in lessons.values():
        item_ids += [q.id for q in lesson.questions] + [x.id for x in lesson.exercises]
        item_ids += [
            b.id for s in lesson.sections for b in s.blocks if isinstance(b, ReflectionBlock)
        ]
    dupes = {i for i in item_ids if item_ids.count(i) > 1}
    if dupes:
        errs.append(f"duplicate question/exercise/reflection ids: {', '.join(sorted(dupes))}")
    overlap = set(lessons) & set(module_ids)
    if overlap:
        errs.append(f"ids used by both a lesson and a module: {', '.join(sorted(overlap))}")

    listed: dict[str, str] = {}
    for m in cur.modules:
        for s in m.skills:
            if s not in SKILLS:
                errs.append(f"module {m.id}: unknown skill {s}")
        for lid in m.lessons:
            if lid not in lessons:
                errs.append(f"module {m.id}: missing lesson {lid}")
            elif lessons[lid].module != m.id:
                errs.append(
                    f"lesson {lid} is listed in {m.id} but says module {lessons[lid].module}"
                )
            if lid in listed:
                errs.append(f"lesson {lid} is listed in two modules")
            listed[lid] = m.id
        for p in m.prerequisites:
            if p.id not in module_ids:
                errs.append(f"module {m.id}: prerequisite {p.id} is not a module")
        if m.status == "published" and not m.lessons:
            errs.append(f"module {m.id} is published but has no lessons")
        if m.assessment:
            for ref in m.assessment.questions:
                errs += _item_ref(ref, lessons, f"module {m.id} assessment", questions_only=True)
    for lid, lesson in lessons.items():
        where = f"lesson {lid}"
        if lid not in listed:
            errs.append(f"{where} is not listed in any module")
        if lesson.module not in module_ids:
            errs.append(f"{where}: unknown module {lesson.module}")
        for s in lesson.skills:
            if s not in SKILLS:
                errs.append(f"{where}: unknown skill {s}")
        for p in lesson.prerequisites:
            if p.id not in lessons:
                errs.append(f"{where}: prerequisite {p.id} is not a lesson")
        stages = [s.stage for s in lesson.sections]
        missing = [s for s in REQUIRED_STAGES if s not in stages]
        if missing:
            errs.append(f"{where}: missing sections {', '.join(missing)}")
        if stages != sorted(stages, key=STAGES.index):
            errs.append(f"{where}: sections are out of order ({' > '.join(stages)})")
        qids = {q.id for q in lesson.questions}
        xids = {x.id for x in lesson.exercises}
        used_q, used_x = _refs(lesson)
        for qid in used_q:
            if qid not in qids:
                errs.append(f"{where}: block refers to missing question {qid}")
        for xid in used_x:
            if xid not in xids:
                errs.append(f"{where}: block refers to missing exercise {xid}")
        for qid in qids - set(used_q):
            errs.append(f"{where}: question {qid} is never shown")
        for xid in xids - set(used_x):
            errs.append(f"{where}: exercise {xid} is never shown")
        indep = [
            b
            for s in lesson.sections
            if s.stage == "independent"
            for b in s.blocks
            if isinstance(b, QuestionRef | ExerciseRef)
        ]
        if lesson.status == "published" and not indep:
            errs.append(f"{where}: the independent section has no assessed question or exercise")
        for q in lesson.questions:
            for sk in q.skills:
                if sk not in SKILLS:
                    errs.append(f"{where} question {q.id}: unknown skill {sk}")
            if q.concept and q.concept not in gids:
                errs.append(f"{where} question {q.id}: unknown glossary concept {q.concept}")
        for x in lesson.exercises:
            if x.kind not in EXERCISE_KINDS:
                errs.append(f"{where} exercise {x.id}: unsupported kind {x.kind}")
            for sk in x.skills:
                if sk not in SKILLS:
                    errs.append(f"{where} exercise {x.id}: unknown skill {sk}")
            if x.concept and x.concept not in gids:
                errs.append(f"{where} exercise {x.id}: unknown glossary concept {x.concept}")
            sym = x.params.get("symbol")
            if isinstance(sym, str) and sym not in instruments:
                errs.append(f"{where} exercise {x.id}: unknown instrument {sym}")
        for sec in lesson.sections:
            for b in sec.blocks:
                if isinstance(b, CalculatorBlock) and b.calc not in CALCULATORS:
                    errs.append(f"{where}: unknown calculator {b.calc}")
                if isinstance(b, DiagramBlock) and b.name not in DIAGRAMS:
                    errs.append(f"{where}: unknown diagram {b.name}")
                if isinstance(b, ChartBlock) and b.scenario not in scenarios:
                    errs.append(f"{where}: unsupported chart scenario {b.scenario}")
                if isinstance(b, DefinitionBlock) and b.glossary and b.glossary not in gids:
                    errs.append(f"{where}: definition links unknown glossary entry {b.glossary}")
    cyc = _cycle({lid: [p.id for p in les.prerequisites] for lid, les in lessons.items()})
    if cyc:
        errs.append(f"lesson prerequisites form a cycle: {' -> '.join(cyc)}")
    cyc = _cycle({m.id: [p.id for p in m.prerequisites] for m in cur.modules})
    if cyc:
        errs.append(f"module prerequisites form a cycle: {' -> '.join(cyc)}")
    for g in glossary:
        for r in g.related:
            if r not in gids:
                errs.append(f"glossary {g.id}: related entry {r} does not exist")
        for lid in g.lessons:
            if lid not in lessons:
                errs.append(f"glossary {g.id}: lesson {lid} does not exist")
    for lab in labs:
        where = f"lab {lab.id}"
        if lab.module not in module_ids:
            errs.append(f"{where}: unknown module {lab.module}")
        for s in lab.skills:
            if s not in SKILLS:
                errs.append(f"{where}: unknown skill {s}")
        if lab.status == "planned":
            if not lab.blocker:
                errs.append(f"{where}: a planned lab must say what it is waiting for")
            continue
        if not lab.tasks:
            errs.append(f"{where}: has no tasks")
        if lab.kind == "exercises":
            for t in lab.tasks:
                errs += _item_ref(t.exercise, lessons, f"{where} task {t.id}", exercises_only=True)
        elif lab.symbol not in instruments:
            errs.append(f"{where}: unknown instrument {lab.symbol!r}")
    for ref in cur.diagnostic:
        errs += _item_ref(ref, lessons, "diagnostic", questions_only=True)
    for path, ids in cur.paths.items():
        for lid in ids:
            if lid not in lessons:
                errs.append(f"path {path}: unknown lesson {lid}")
    for a in cur.achievements:
        targets: dict[str, set[str]] = {
            "lesson_completed": set(lessons),
            "module_completed": set(module_ids),
            "lab_completed": set(lab_ids),
            "assessment_passed": set(module_ids),
        }
        if a.rule in targets and a.ref not in targets[a.rule]:
            errs.append(f"achievement {a.id}: unknown {a.rule.split('_')[0]} {a.ref!r}")
    xps = [lv.min_xp for lv in cur.levels]
    if xps != sorted(xps) or not xps or xps[0] != 0:
        errs.append("levels must start at 0 XP and increase")
    return errs


def _item_ref(
    ref: str,
    lessons: dict[str, Lesson],
    where: str,
    questions_only: bool = False,
    exercises_only: bool = False,
) -> list[str]:
    lid, _, iid = ref.partition("/")
    lesson = lessons.get(lid)
    if lesson is None:
        return [f"{where}: unknown lesson in {ref!r}"]
    qids = {q.id for q in lesson.questions}
    xids = {x.id for x in lesson.exercises}
    ok = (iid in qids and not exercises_only) or (iid in xids and not questions_only)
    return [] if ok else [f"{where}: unknown item {ref!r}"]
