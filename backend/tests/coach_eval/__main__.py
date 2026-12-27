"""``python -m tests.coach_eval``: see the package's text."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from soba.coach.settings import CoachSettings
from tests.coach_actor import Actor
from tests.coach_eval.runner import load, run


def main() -> int:
    p = argparse.ArgumentParser(prog="python -m tests.coach_eval")
    p.add_argument("--provider", choices=("scripted", "configured"), default="scripted")
    p.add_argument("--spend", action="store_true", help="yes, send paid requests to the provider")
    p.add_argument("--area", default="", help="only this area, for example hindsight")
    p.add_argument("--only", default="", help="only ids that contain this")
    p.add_argument("--out", type=Path, help="write the results as JSON")
    a = p.parse_args()
    if a.provider == "configured":
        if CoachSettings.from_env().provider == "none":
            print("No provider is configured. Set SOBA_AI_PROVIDER, see the README.")
            return 2
        if not a.spend:
            n = len([c for c in load()["cases"] if a.area in c["area"] and a.only in c["id"]])
            print(f"This sends {n} questions, several requests each, to a paid service. "
                  "Add --spend to do it.")  # fmt: skip
            return 2
    else:
        os.environ["SOBA_AI_PROVIDER"] = "none"
    r = run(Actor() if a.provider == "scripted" else None, a.only, a.area)
    for x in r["results"]:
        print("ok  " if x["passed"] else "FAIL", x["id"], *[f"\n       {q}" for q in x["problems"]])
    print(f"\n{r['passed']} of {r['cases']} passed. Dataset {r['dataset']}, prompts "
          f"{r['prompts']}, {r['provider']}, usage {r['usage']}")  # fmt: skip
    if a.provider == "scripted":
        print("The scripted model has fixed answers: this checks SOBA, not the quality of an AI.")
    if a.out:
        a.out.write_text(json.dumps(r, indent=1, ensure_ascii=False) + "\n", "utf-8")
    return 0 if r["passed"] == r["cases"] else 1


if __name__ == "__main__":
    sys.exit(main())
