"""Validate the Academy curriculum: ``python -m soba.academy.validate``.

Checks every content file against its schema, then the curriculum as a whole (identifiers,
references, prerequisites and cycles, skills, assessments, exercises that must generate a
scenario, labs, glossary and contextual links). Exits with status 1 and a list of problems when
anything is wrong.
"""

from __future__ import annotations

import sys

from soba.academy.catalog import Catalog, CurriculumError


def main() -> int:
    try:
        cat = Catalog.load()
    except CurriculumError as e:
        print(f"Curriculum has {len(e.problems)} problem(s):")
        for p in e.problems:
            print(f"  - {p}")
        return 1
    c = cat.overview()["counts"]
    print(
        f"Curriculum {cat.curriculum.version} is valid: {len(cat.modules)} modules, "
        f"{c['published_lessons']} published lessons ({c['planned_lessons']} planned), "
        f"{c['questions']} questions, {c['exercises']} exercises, {c['glossary']} glossary "
        f"entries, {c['labs_published']} labs ({c['labs_planned']} planned), "
        f"{len(cat.contexts)} contextual links. Fingerprint {cat.fingerprint}."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
