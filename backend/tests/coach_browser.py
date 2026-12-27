"""The real server with the scripted model, for trying the coach in a browser. Development only:

    SOBA_MASTER_SECRET=... uvicorn --factory tests.coach_browser:app --app-dir src --port 8765

``COACH_DELAY`` (seconds, default 0.3) makes the answers arrive slowly enough to watch.
"""

from __future__ import annotations

import os

from fastapi import FastAPI

from soba.main import create_app
from tests.coach_actor import Actor


def app() -> FastAPI:
    return create_app(coach_provider=Actor(float(os.environ.get("COACH_DELAY", "0.3"))))
