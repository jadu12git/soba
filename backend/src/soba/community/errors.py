"""Community errors reuse the broker's error type, so the API reports them the same way."""

from __future__ import annotations

from soba.broker.errors import BrokerError, conflict, invalid, not_found

CommunityError = BrokerError


def forbidden(code: str, message: str) -> BrokerError:
    return BrokerError(403, code, message)


def too_many(message: str) -> BrokerError:
    return BrokerError(429, "slow_down", message)


__all__ = ["CommunityError", "conflict", "forbidden", "invalid", "not_found", "too_many"]
