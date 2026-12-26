"""Private competitions: one user sets the rules, others join with a code.

The settings are compiled to the same :class:`CompetitionDef` as an official tournament and run by
the same code, but they are never ranked: no rating, season points, leaderboards, XP or
achievements, because the rules can be made as easy as you like and the field is chosen.
"""

from __future__ import annotations

import secrets
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from soba.broker.errors import conflict, invalid, not_found
from soba.competitions import repo
from soba.competitions import schema as s
from soba.competitions.lifecycle import CS, UPCOMING, WAITING

if TYPE_CHECKING:
    from soba.competitions.service import Competitions

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
MAX_OPEN = 3
START_MIN = (5, 10, 15, 30, 60, 180, 1440)
SPEEDS = (60, 120, 240)
WEIGHTS = {
    "balanced": s.DEFAULT_WEIGHTS,
    "defense": {"return": 20, "drawdown": 50, "consistency": 15, "compliance": 15},
    "return": {"return": 60, "drawdown": 25, "compliance": 15},
}
OPTIONS: dict[str, Any] = {
    "balance": ["10000", "25000", "50000", "100000"],
    "leverage": [5, 10, 20, 50],
    "sessions": [1, 2, 3, 5],
    "speed": list(SPEEDS),
    "environment": ["mixed", "trending", "ranging", "low_volatility", "high_volatility"],
    "start_in": list(START_MIN),
    "scoring": {
        "balanced": "Balanced (40 return, 30 drawdown, 20 consistency, 10 compliance)",
        "defense": "Defense (20 return, 50 drawdown, 15 consistency, 15 compliance)",
        "return": "Return first (60 return, 25 drawdown, 15 compliance)",
    },
    "max_instruments": 4,
    "participants": [2, 20],
    "max_loss": [2, 30],
    "risk_per_trade": [0, 10],
}


def _num(cfg: dict[str, Any], k: str, lo: float, hi: float, default: str) -> Decimal:
    try:
        v = Decimal(str(cfg.get(k, default)))
    except InvalidOperation:
        raise invalid("invalid_config", f"{k} must be a number") from None
    if not v.is_finite() or not Decimal(str(lo)) <= v <= Decimal(str(hi)):
        raise invalid("invalid_config", f"{k} must be between {lo:g} and {hi:g}")
    return v


def _pick(cfg: dict[str, Any], k: str, default: Any) -> Any:
    v = cfg.get(k, default)
    allowed = OPTIONS[k]
    if v not in (list(allowed) if isinstance(allowed, dict) else allowed):
        raise invalid("invalid_config", f"Pick one of the offered values for {k}")
    return v


def compile_config(cfg: dict[str, Any], ident: str) -> s.CompetitionDef:
    """The owner's few settings as a complete definition. Unknown settings are refused."""
    known = {
        "name", "instruments", "environment", "balance", "leverage", "sessions", "speed",
        "start_in", "scoring", "participants", "max_loss", "risk_per_trade", "require_stop",
    }  # fmt: skip
    extra = set(cfg) - known
    if extra:
        raise invalid("invalid_config", f"Unknown settings: {', '.join(sorted(extra))}")
    loss = _num(cfg, "max_loss", 2, 30, "8")
    risk = _num(cfg, "risk_per_trade", 0, 10, "2")
    people = int(_num(cfg, "participants", 2, 20, "10"))
    weights = WEIGHTS[_pick(cfg, "scoring", "balanced")]
    rules: list[dict[str, Any]] = [
        {"id": "max-loss", "type": "static_drawdown", "limit": {"unit": "pct", "value": str(loss)}}
    ]
    if cfg.get("require_stop", True):
        rules.append({"id": "stop", "type": "require_stop", "allow_widen": False})
    if risk > 0:
        rules.append(
            {"id": "risk", "type": "risk_per_trade", "limit": {"unit": "pct", "value": str(risk)}}
        )
    raw = {
        "id": ident,
        "version": 1,
        "name": str(cfg.get("name", "")).strip(),
        "summary": "A private competition.",
        "description": "Made by one of the participants. It is unranked: it never changes a "
        "rating, season points or a leaderboard.",
        "format": "private",
        "difficulty": "intermediate",
        "skills": ["risk"],
        "learning_objectives": ["Practice together under the same rules"],
        "account": {
            "balance": _pick(cfg, "balance", "50000"),
            "leverage": _pick(cfg, "leverage", 20),
        },
        "speed": _pick(cfg, "speed", 120),
        "rounds": [
            {
                "id": "r1",
                "name": "Private round",
                "market": {
                    "instruments": cfg.get("instruments") or [],
                    "environment": _pick(cfg, "environment", "mixed"),
                },
                "sessions": _pick(cfg, "sessions", 1),
            }
        ],
        "rules": rules,
        "scoring": {
            "components": [{"id": k, "weight": v} for k, v in weights.items()],
            "drawdown_zero": str(loss),
        },
        "capacity": {"min": 2, "max": people},
        "ranked": False,
    }
    try:
        return s.from_json(raw)
    except ValidationError as e:
        first = e.errors()[0]
        where = ".".join(str(x) for x in first["loc"]) or "settings"
        raise invalid("invalid_config", f"{where}: {first['msg']}") from None


class Private:
    def __init__(self, svc: Competitions) -> None:
        self.svc = svc
        self.store = svc.store

    def preview(self, cfg: dict[str, Any]) -> dict[str, Any]:
        from soba.competitions import catalog

        return catalog.detail(compile_config(cfg, "private-preview"))

    def create(self, user: str, cfg: dict[str, Any]) -> dict[str, Any]:
        from soba.competitions.service import CLOSE_MS, code_hash

        d = compile_config(cfg, f"private-{secrets.token_hex(4)}")
        mine = [c for c in repo.comps(self.store, UPCOMING, "owner_id = ?", (user,))]
        if len(mine) >= MAX_OPEN:
            raise conflict(
                "too_many", f"You can have {MAX_OPEN} open private competitions at a time"
            )
        now = self.svc.wall()
        start = now + _pick(cfg, "start_in", 15) * 60_000
        code = "".join(secrets.choice(ALPHABET) for _ in range(8))
        c = self.svc._insert(
            d, f"private:{secrets.token_hex(8)}", now, max(now, start - 10 * 60_000),
            start - CLOSE_MS, start, start + d.duration_ms,
            status=CS.REGISTRATION_OPEN, owner=user, code_hash=code_hash(code),
            data={"code": code},
        )  # fmt: skip
        # The owner takes the first place; with a start in a few minutes also checked in.
        self.svc.register(user, c.id, c.fingerprint, True)
        return self.svc.views.detail(user, self.svc._get(c.id))

    def lookup(self, user: str, code: str) -> dict[str, Any]:
        """The full rules behind a code, before joining."""
        c = self._by_code(code)
        return self.svc.views.detail(user, c, invited=True)

    def _by_code(self, code: str) -> repo.Comp:
        from soba.competitions.service import code_hash

        c = repo.comp_by_code(self.store, code_hash(code.strip().upper()))
        if c is None or c.status not in UPCOMING:
            raise not_found("open competition with this code")
        return c

    def join(self, user: str, code: str, fingerprint: str, accept: bool) -> dict[str, Any]:
        c = self._by_code(code)
        return self.svc.register(user, c.id, fingerprint, accept, invited=True)

    def cancel(self, user: str, cid: str) -> dict[str, Any]:
        c = self.svc.visible(user, cid)
        if c.owner_id != user:
            raise not_found("competition")
        if c.status not in UPCOMING:
            raise conflict("already_started", "It has already started")
        self.svc.cancel(c, "owner", "Its owner canceled it.")
        return self.svc.views.detail(user, self.svc._get(cid))

    def remove(self, user: str, cid: str, handle: str) -> dict[str, Any]:
        """The owner may take somebody off the list before the start."""
        c = self.svc.visible(user, cid)
        if c.owner_id != user or c.status not in UPCOMING:
            raise conflict("not_allowed", "Only the owner can do this, before the start")
        target = self.svc.people.by_handle(handle)
        p = next((p for p in repo.parts(self.store, cid) if p.user_id == target), None)
        if p is None or p.status not in WAITING or target == user:
            raise not_found("participant")
        with self.store.tx():
            self.svc._leave(p, {"code": "removed", "message": "The owner removed you."})
            self.svc.event(c, "unregistered")
        return self.svc.views.detail(user, c)
