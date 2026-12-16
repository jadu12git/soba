"""Practice identities: anonymous guest users with a bearer token.

SOBA has no sign-up yet (accounts with e-mail and passwords come with the user system). Until
then each browser gets a guest identity: a random 256-bit token it keeps in localStorage and
sends as ``Authorization: Bearer <token>``. Only a SHA-256 hash of the token is stored, so a
copy of the database can't be used to sign in. Every account belongs to exactly one user, and
every brokerage request is checked against that owner.
"""

from __future__ import annotations

import hashlib
import secrets
from collections.abc import Callable

from soba.broker.store import Store
from soba.market.clock import wall_ms

TOKEN_PREFIX = "soba_"


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Identity:
    def __init__(self, store: Store, wall: Callable[[], int] = wall_ms) -> None:
        self.store = store
        self.wall = wall

    def create_guest(self) -> tuple[str, str]:
        user_id = f"usr_{secrets.token_hex(8)}"
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        self.store.add_user(user_id, hash_token(token), self.wall())
        return user_id, token

    def user_for(self, token: str | None) -> str | None:
        if not token or not token.startswith(TOKEN_PREFIX) or len(token) > 100:
            return None
        return self.store.user_for_token(hash_token(token))


class RateLimiter:
    """Token bucket per user: ``rate`` requests per second, bursts up to ``burst``."""

    def __init__(self, rate: float = 10.0, burst: int = 30, wall: Callable[[], int] = wall_ms):
        self.rate = rate
        self.burst = burst
        self.wall = wall
        self._buckets: dict[str, tuple[float, int]] = {}

    def allow(self, key: str) -> bool:
        now = self.wall()
        tokens, last = self._buckets.get(key, (float(self.burst), now))
        tokens = min(self.burst, tokens + (now - last) / 1000 * self.rate)
        if tokens < 1:
            self._buckets[key] = (tokens, now)
            return False
        self._buckets[key] = (tokens - 1, now)
        return True
