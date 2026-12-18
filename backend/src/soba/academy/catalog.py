"""Loads the curriculum from ``soba/academy/content`` and builds learner-safe views.

Learner views never contain answer keys, expected values, hints or explanations of assessed
items: those are only returned by the evaluation endpoints after a submission (or a hint
request). ``Catalog.load`` raises :class:`CurriculumError` listing every problem when the content
is invalid, so a broken lesson can never be served. ``python -m soba.academy.validate`` runs the
same checks from the command line.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter, ValidationError

from soba.academy import drills, scenarios
from soba.academy.schema import (
    SKILLS,
    Curriculum,
    Exercise,
    ExerciseRef,
    GlossaryEntry,
    Lab,
    Lesson,
    Module,
    Question,
    QuestionRef,
    ReflectionBlock,
    validate,
)
from soba.market.instruments import DEFAULT_INSTRUMENTS

CONTENT = Path(__file__).parent / "content"
CHART_SCENARIOS = {"candles"}


class CurriculumError(ValueError):
    def __init__(self, problems: list[str]) -> None:
        super().__init__("invalid curriculum:\n  " + "\n  ".join(problems))
        self.problems = problems


@dataclass
class Catalog:
    curriculum: Curriculum
    lessons: dict[str, Lesson]
    glossary: dict[str, GlossaryEntry]
    labs: dict[str, Lab]
    contexts: dict[str, dict[str, str]]
    fingerprint: str
    # indexes
    questions: dict[str, tuple[Lesson, Question]] = field(default_factory=dict)  # "lesson/qid"
    exercises: dict[str, tuple[Lesson, Exercise]] = field(default_factory=dict)  # "lesson/xid"
    reflections: dict[str, tuple[Lesson, ReflectionBlock]] = field(default_factory=dict)
    modules: dict[str, Module] = field(default_factory=dict)

    # ---------------------------------------------------------------- loading
    @classmethod
    def load(cls, root: Path = CONTENT) -> Catalog:
        problems: list[str] = []
        h = hashlib.sha256()

        def read(path: Path) -> Any:
            raw = path.read_bytes()
            h.update(path.relative_to(root).as_posix().encode() + raw)
            try:
                return json.loads(raw)
            except json.JSONDecodeError as e:
                problems.append(f"{path.name}: invalid JSON ({e})")
                return None

        def parse(model: Any, data: Any, where: str) -> Any:
            try:
                return TypeAdapter(model).validate_python(data)
            except ValidationError as e:
                for err in e.errors():
                    loc = ".".join(str(x) for x in err["loc"])
                    problems.append(f"{where}: {loc}: {err['msg']}")
                return None

        cur = parse(Curriculum, read(root / "curriculum.json"), "curriculum.json")
        lessons: dict[str, Lesson] = {}
        for p in sorted((root / "lessons").glob("*.json")):
            les = parse(Lesson, read(p), f"lessons/{p.name}")
            if les is None:
                continue
            if les.id != p.stem:
                problems.append(f"lessons/{p.name}: file name must match the lesson id {les.id}")
            if les.id in lessons:
                problems.append(f"duplicate lesson id {les.id}")
            lessons[les.id] = les
        glossary = parse(list[GlossaryEntry], read(root / "glossary.json"), "glossary.json") or []
        labs = parse(list[Lab], read(root / "labs.json"), "labs.json") or []
        raw_ctx = read(root / "contexts.json") or {}
        if cur is None or problems:
            raise CurriculumError(problems or ["curriculum.json could not be read"])
        instruments = {s.symbol for s in DEFAULT_INSTRUMENTS}
        problems += validate(cur, lessons, glossary, labs, CHART_SCENARIOS, instruments)
        gids = {g.id for g in glossary}
        lab_ids = {lb.id for lb in labs}
        contexts: dict[str, dict[str, str]] = {}
        for key, link in raw_ctx.items():
            if not isinstance(link, dict) or not set(link) <= {
                "lesson",
                "glossary",
                "lab",
                "label",
            }:
                problems.append(f"contexts.json: {key}: use lesson, glossary, lab and label")
                continue
            if "lesson" in link and link["lesson"] not in lessons:
                problems.append(f"contexts.json: {key}: unknown lesson {link['lesson']}")
            if "glossary" in link and link["glossary"] not in gids:
                problems.append(f"contexts.json: {key}: unknown glossary entry {link['glossary']}")
            if "lab" in link and link["lab"] not in lab_ids:
                problems.append(f"contexts.json: {key}: unknown lab {link['lab']}")
            contexts[key] = {k: str(v) for k, v in link.items()}
        cat = cls(
            cur,
            lessons,
            {g.id: g for g in glossary},
            {lb.id: lb for lb in labs},
            contexts,
            h.hexdigest()[:16],
        )
        cat._index()
        problems += cat._check_exercises()
        if problems:
            raise CurriculumError(problems)
        return cat

    def _index(self) -> None:
        self.modules = {m.id: m for m in self.curriculum.modules}
        for les in self.lessons.values():
            for q in les.questions:
                self.questions[f"{les.id}/{q.id}"] = (les, q)
            for x in les.exercises:
                self.exercises[f"{les.id}/{x.id}"] = (les, x)
            for s in les.sections:
                for b in s.blocks:
                    if isinstance(b, ReflectionBlock):
                        self.reflections[f"{les.id}/{b.id}"] = (les, b)

    def _check_exercises(self) -> list[str]:
        """Every exercise must generate a scenario with its parameters (variant 0)."""
        out = []
        secret = b"validation-only-secret-32-bytes!!"
        for ref, (_les, x) in self.exercises.items():
            try:
                build(secret, x, 0)
            except Exception as e:  # report every broken exercise, not the first
                out.append(f"exercise {ref}: can't generate a scenario ({e})")
        for les in self.lessons.values():
            for s in les.sections:
                for b in s.blocks:
                    if b.type == "chart":
                        try:
                            scenarios.generate(
                                secret, b.scenario, f"chart:{les.id}", 0, dict(b.params)
                            )
                        except Exception as e:
                            out.append(f"lesson {les.id}: chart can't be generated ({e})")
        return out

    # --------------------------------------------------------------- queries
    def published(self, lesson_id: str) -> bool:
        les = self.lessons.get(lesson_id)
        return les is not None and les.status == "published"

    def module_lessons(self, module_id: str) -> list[Lesson]:
        m = self.modules[module_id]
        return [self.lessons[i] for i in m.lessons if self.published(i)]

    def item_skills(self, ref: str) -> list[str]:
        if ref in self.questions:
            return list(self.questions[ref][1].skills)
        if ref in self.exercises:
            return list(self.exercises[ref][1].skills)
        return []

    # ---------------------------------------------------------- public views
    def overview(self) -> dict[str, Any]:
        """The curriculum without lesson bodies (lazy loading: lessons are fetched one by one)."""
        mods = []
        for m in sorted(self.curriculum.modules, key=lambda m: m.number):
            mods.append(
                {
                    "id": m.id,
                    "number": m.number,
                    "title": m.title,
                    "description": m.description,
                    "objectives": m.objectives,
                    "skills": m.skills,
                    "status": m.status,
                    "prerequisites": [p.model_dump() for p in m.prerequisites],
                    "completion": m.completion,
                    "lessons": [
                        self.lesson_card(self.lessons[i]) for i in m.lessons if self.published(i)
                    ],
                    "planned": [p.model_dump() for p in m.planned],
                    "assessment": None
                    if not m.assessment
                    else {
                        "title": m.assessment.title,
                        "questions": len(m.assessment.questions),
                        "pass_pct": m.assessment.pass_pct,
                    },
                    "labs": [lb.id for lb in self.labs.values() if lb.module == m.id],
                }
            )
        return {
            "version": self.curriculum.version,
            "content_fingerprint": self.fingerprint,
            "skills": [{"id": k, "title": v} for k, v in SKILLS.items()],
            "modules": mods,
            "labs": [self.lab_card(lb) for lb in self.labs.values()],
            "levels": [lv.model_dump() for lv in self.curriculum.levels],
            "achievements": [a.model_dump() for a in self.curriculum.achievements],
            "paths": self.curriculum.paths,
            "counts": {
                "published_lessons": sum(
                    1 for les in self.lessons.values() if les.status == "published"
                ),
                "planned_lessons": sum(len(m.planned) for m in self.curriculum.modules),
                "questions": len(self.questions),
                "exercises": len(self.exercises),
                "glossary": len(self.glossary),
                "labs_published": sum(1 for lb in self.labs.values() if lb.status == "published"),
                "labs_planned": sum(1 for lb in self.labs.values() if lb.status == "planned"),
            },
        }

    def lesson_card(self, les: Lesson) -> dict[str, Any]:
        return {
            "id": les.id,
            "version": les.version,
            "module": les.module,
            "title": les.title,
            "description": les.description,
            "difficulty": les.difficulty,
            "minutes": les.minutes,
            "skills": les.skills,
            "status": les.status,
            "prerequisites": [p.model_dump() for p in les.prerequisites],
        }

    def lab_card(self, lab: Lab) -> dict[str, Any]:
        return {
            "id": lab.id,
            "title": lab.title,
            "summary": lab.summary,
            "module": lab.module,
            "skills": lab.skills,
            "kind": lab.kind,
            "status": lab.status,
            "objectives": lab.objectives,
            "instructions": lab.instructions,
            "tasks": [{"id": t.id, "title": t.title} for t in lab.tasks],
            "blocker": lab.blocker or None,
            "symbol": lab.symbol or None,
            "rules": lab.rules,
        }

    def lesson_view(self, lesson_id: str) -> dict[str, Any]:
        les = self.lessons[lesson_id]
        qs = {q.id: q for q in les.questions}
        xs = {x.id: x for x in les.exercises}
        sections = []
        for s in les.sections:
            blocks = []
            for b in s.blocks:
                if isinstance(b, QuestionRef):
                    blocks.append(
                        {"type": "question", "ref": f"{les.id}/{b.id}", **public_question(qs[b.id])}
                    )
                elif isinstance(b, ExerciseRef):
                    blocks.append(
                        {"type": "exercise", "ref": f"{les.id}/{b.id}", **public_exercise(xs[b.id])}
                    )
                elif isinstance(b, ReflectionBlock):
                    blocks.append({**b.model_dump(), "ref": f"{les.id}/{b.id}"})
                else:
                    blocks.append(b.model_dump())
            sections.append({"stage": s.stage, "title": s.title, "blocks": blocks})
        nxt = self.next_lesson(les.id)
        return {
            **self.lesson_card(les),
            "objectives": les.objectives,
            "sections": sections,
            "completion": les.completion.model_dump(),
            "sources": les.sources,
            "reviewed": les.reviewed or None,
            "next": None if nxt is None else self.lesson_card(nxt),
            "labs": [
                lb.id
                for lb in self.labs.values()
                if lb.module == les.module and lb.status == "published"
            ],
            "simulated": True,
        }

    def next_lesson(self, lesson_id: str) -> Lesson | None:
        order = [
            i
            for m in sorted(self.curriculum.modules, key=lambda m: m.number)
            for i in m.lessons
            if self.published(i)
        ]
        if lesson_id in order and order.index(lesson_id) + 1 < len(order):
            return self.lessons[order[order.index(lesson_id) + 1]]
        return None

    def graded_refs(self, les: Lesson, stage: str | None = "independent") -> list[str]:
        out = []
        for s in les.sections:
            if stage is not None and s.stage != stage:
                continue
            for b in s.blocks:
                if isinstance(b, QuestionRef | ExerciseRef):
                    out.append(f"{les.id}/{b.id}")
        return out

    def glossary_view(self, g: GlossaryEntry) -> dict[str, Any]:
        d = g.model_dump()
        d["lessons"] = [
            {"id": i, "title": self.lessons[i].title, "published": self.published(i)}
            for i in g.lessons
        ]
        d["related"] = [{"id": r, "term": self.glossary[r].term} for r in g.related]
        return d

    def item_weight(self, ref: str) -> float:
        if ref in self.questions:
            return self.questions[ref][1].weight
        if ref in self.exercises:
            return self.exercises[ref][1].weight
        return 1.0


def public_question(q: Question) -> dict[str, Any]:
    """A question as the learner sees it before answering: no answer, explanation or hints
    (only how many hints exist)."""
    d = q.model_dump(
        exclude={"answer", "explanation", "hints", "mistakes", "feedback_true", "feedback_false"}
    )
    for key in ("choices", "items", "left", "right"):
        if key in d:
            d[key] = [{"id": c["id"], "text": c["text"]} for c in d[key]]
    d["hint_count"] = len(q.hints)
    d["item_kind"] = "question"
    return d


def public_exercise(x: Exercise) -> dict[str, Any]:
    d = x.model_dump(exclude={"explanation", "hints"})
    d["hint_count"] = len(x.hints)
    d["item_kind"] = "exercise"
    return d


def build(secret: bytes, x: Exercise, variant: int) -> scenarios.Scenario:
    """The scenario of exercise ``x`` for one variant (deterministic, server-only)."""
    params = dict(x.params)
    ident = f"{x.id}:v{x.version}"
    if x.kind in drills.DRILLS:
        return drills.DRILLS[x.kind](secret, ident, variant, params)
    gen = scenarios.KIND_GENERATOR[x.kind]
    return scenarios.generate(secret, gen, ident, variant, params)
