"""Errors raised by the broker API layer (as opposed to order rejections, which are recorded)."""

from __future__ import annotations


class BrokerError(Exception):
    """A request that cannot be processed. ``status`` maps to an HTTP status code."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def not_found(what: str) -> BrokerError:
    return BrokerError(404, "not_found", f"{what} not found")


def conflict(code: str, message: str) -> BrokerError:
    return BrokerError(409, code, message)


def invalid(code: str, message: str) -> BrokerError:
    return BrokerError(422, code, message)
