"""Settings loaded from environment variables (prefix ``SOBA_``)."""

from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass, field

from soba.coach.settings import CoachSettings

log = logging.getLogger(__name__)


def _float(name: str, default: float) -> float:
    v = os.environ.get(name)
    return float(v) if v else default


def _int(name: str, default: int) -> int:
    v = os.environ.get(name)
    return int(v) if v else default


def _bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    return default if not v else v.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    master_secret: bytes
    # How much simulated history to generate when a market starts (Phase 1 has no storage).
    preroll_hours: float = 48.0
    # Fixed genesis for the shared market (ms since epoch). None = start of the UTC day
    # ``ceil(preroll_hours / 24)`` days ago, so restarts on the same day reproduce prices.
    genesis_ms: int | None = None
    demo_markets: bool = True
    demo_speed: float = 60.0
    coalesce_ms: int = 100
    heartbeat_s: float = 15.0
    max_subscriptions: int = 50
    max_pending_finals: int = 1000
    max_message_bytes: int = 4096
    engine_interval_ms: int = 50
    autostart: bool = True
    cors_origins: tuple[str, ...] = field(default_factory=tuple)
    # Brokerage database (SQLite file). ":memory:" keeps nothing between runs (tests).
    broker_db: str = ":memory:"
    # Which instruments the markets run (symbols). Empty = every instrument in the catalog.
    # Fewer instruments start faster (each one generates its own pre-roll history).
    instruments: tuple[str, ...] = ()
    # Academy lab brokerage (SQLite file), kept apart from the personal broker database so lab
    # accounts can never mix with practice accounts. ":memory:" for tests.
    academy_lab_db: str = ":memory:"
    # User ids that may review competitions (integrity queue, appeals) and see the AI coach's
    # total usage. Nobody by default.
    admin_users: tuple[str, ...] = ()
    # Social & Community (SQLite file), apart from the broker database so that neither can hold up
    # the other. ":memory:" for tests.
    community_db: str = ":memory:"
    # User ids that may moderate the community. ``admin_users`` may do it too.
    community_moderators: tuple[str, ...] = ()
    # Multiplies the community's speed limits. Only for tests and local demos.
    community_rate_factor: int = 1
    # The AI coach (``SOBA_AI_*``, see soba/coach/settings.py). Off by default.
    coach: CoachSettings = field(default_factory=CoachSettings)

    @classmethod
    def from_env(cls) -> Settings:
        raw = os.environ.get("SOBA_MASTER_SECRET")
        if raw:
            secret = bytes.fromhex(raw) if _is_hex(raw) else raw.encode()
        else:
            log.warning(
                "SOBA_MASTER_SECRET not set: using a random secret, prices will differ per process"
            )
            secret = secrets.token_bytes(32)
        if len(secret) < 32:
            raise ValueError("SOBA_MASTER_SECRET must be at least 32 bytes (64 hex characters)")
        genesis = os.environ.get("SOBA_GENESIS_MS")
        origins = os.environ.get("SOBA_CORS_ORIGINS", "")
        return cls(
            master_secret=secret,
            preroll_hours=_float("SOBA_PREROLL_HOURS", 48.0),
            genesis_ms=int(genesis) if genesis else None,
            demo_markets=_bool("SOBA_DEMO_MARKETS", True),
            demo_speed=_float("SOBA_DEMO_SPEED", 60.0),
            coalesce_ms=_int("SOBA_COALESCE_MS", 100),
            heartbeat_s=_float("SOBA_HEARTBEAT_S", 15.0),
            max_subscriptions=_int("SOBA_MAX_SUBSCRIPTIONS", 50),
            engine_interval_ms=_int("SOBA_ENGINE_INTERVAL_MS", 50),
            cors_origins=tuple(o.strip() for o in origins.split(",") if o.strip()),
            broker_db=os.environ.get("SOBA_BROKER_DB", "data/soba-broker.db"),
            academy_lab_db=os.environ.get("SOBA_ACADEMY_LAB_DB", "data/soba-academy-labs.db"),
            admin_users=tuple(
                s.strip() for s in os.environ.get("SOBA_ADMIN_USERS", "").split(",") if s.strip()
            ),
            community_db=os.environ.get("SOBA_COMMUNITY_DB", "data/soba-community.db"),
            community_moderators=tuple(
                s.strip()
                for s in os.environ.get("SOBA_COMMUNITY_MODERATORS", "").split(",")
                if s.strip()
            ),
            community_rate_factor=_int("SOBA_COMMUNITY_RATE_FACTOR", 1),
            instruments=tuple(
                s.strip().upper()
                for s in os.environ.get("SOBA_INSTRUMENTS", "").split(",")
                if s.strip()
            ),
            coach=CoachSettings.from_env(),
        )


def _is_hex(s: str) -> bool:
    try:
        bytes.fromhex(s)
    except ValueError:
        return False
    return len(s) % 2 == 0
