"""Brokerage REST API (simulated money only).

Every route except ``POST /v1/auth/guest`` and the instrument specs needs
``Authorization: Bearer <token>``, and every account route checks that the account belongs to
the caller (someone else's account answers 404, like a missing one). Errors use the same
problem+json shape as the rest of the API, with a machine-readable ``code``.

Submitting an order accepts an ``Idempotency-Key`` header: repeating the request with the same
key returns the first result instead of creating a second order.
"""

from __future__ import annotations

import csv
import io
import logging
from decimal import Decimal, InvalidOperation
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from soba.api.problems import Problem
from soba.broker.auth import Identity, RateLimiter
from soba.broker.errors import BrokerError
from soba.broker.models import RiskSettings
from soba.broker.requests import (
    ModifyRequest,
    OrderRequest,
    ProtectionRequest,
    SizingRequest,
    TrailingRequest,
)
from soba.broker.service import Broker

log = logging.getLogger(__name__)
router = APIRouter(prefix="/v1")

DecimalStr = Annotated[str, Field(max_length=32, pattern=r"^\d+(\.\d+)?$")]
PriceStr = Annotated[str, Field(max_length=32, pattern=r"^\d+(\.\d+)?$")]


def _dec(v: str | None) -> Decimal | None:
    if v is None:
        return None
    try:
        return Decimal(v)
    except InvalidOperation:
        raise Problem(422, "invalid_number", f"{v} is not a number") from None


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TrailingIn(_In):
    mode: Literal["price", "ticks", "percent"]
    value: DecimalStr

    def to_req(self) -> TrailingRequest:
        return TrailingRequest(self.mode, Decimal(self.value))


class SizingIn(_In):
    mode: Literal["risk_amount", "risk_percent"]
    value: DecimalStr


class OrderIn(_In):
    symbol: Annotated[str, Field(max_length=12)]
    side: Literal["buy", "sell"]
    type: Literal["market", "limit", "stop", "stop_limit"] = "market"
    quantity: DecimalStr | None = None
    limit_price: PriceStr | None = None
    stop_price: PriceStr | None = None
    tif: Literal["gtc", "gtd", "ioc", "fok"] = "gtc"
    expire_at: Annotated[int, Field(ge=0)] | None = None
    stop_loss: PriceStr | None = None
    take_profit: PriceStr | None = None
    trailing: TrailingIn | None = None
    sizing: SizingIn | None = None
    source: Literal["ticket", "chart", "one_click", "position_tool", "panel", "api"] = "api"
    client_order_id: Annotated[str, Field(max_length=64)] | None = None
    plan: dict[str, Any] = Field(default_factory=dict)

    @field_validator("plan")
    @classmethod
    def _small_plan(cls, v: dict[str, Any]) -> dict[str, Any]:
        if len(str(v)) > 2000:
            raise ValueError("plan is too large")
        return v

    def to_req(self) -> OrderRequest:
        return OrderRequest(
            symbol=self.symbol,
            side=self.side,
            type=self.type,
            quantity=_dec(self.quantity),
            limit_price=self.limit_price,
            stop_price=self.stop_price,
            tif=self.tif,
            expire_at=self.expire_at,
            stop_loss=self.stop_loss,
            take_profit=self.take_profit,
            trailing=self.trailing.to_req() if self.trailing else None,
            sizing=SizingRequest(self.sizing.mode, Decimal(self.sizing.value))
            if self.sizing
            else None,
            source=self.source,
            client_order_id=self.client_order_id,
            plan=self.plan,
        )


class ModifyIn(_In):
    quantity: DecimalStr | None = None
    limit_price: PriceStr | None = None
    stop_price: PriceStr | None = None
    expire_at: Annotated[int, Field(ge=0)] | None = None
    stop_loss: PriceStr | None = None
    take_profit: PriceStr | None = None


class ProtectionIn(_In):
    stop_loss: Annotated[str, Field(max_length=32, pattern=r"^(\d+(\.\d+)?|breakeven)$")] | None = (
        None
    )
    take_profit: PriceStr | None = None
    trailing: TrailingIn | None = None


class CloseIn(_In):
    quantity: DecimalStr | None = None


class CloseAllIn(_In):
    confirm: bool = False
    symbol: Annotated[str, Field(max_length=12)] | None = None


class AccountIn(_In):
    market: Annotated[str, Field(max_length=64)] = "practice-demo"
    name: Annotated[str, Field(max_length=60)] = "Practice account"
    initial_balance: DecimalStr = "10000"
    leverage: int = 20


class ResetIn(_In):
    confirm: bool = False
    initial_balance: DecimalStr | None = None
    leverage: int | None = None


class RiskIn(_In):
    max_risk_pct: DecimalStr | None = None
    max_daily_loss: DecimalStr | None = None
    max_positions: Annotated[int, Field(ge=1, le=100)] | None = None
    max_leverage: Annotated[int, Field(ge=1, le=100)] | None = None
    max_exposure_per_instrument: DecimalStr | None = None
    cooldown_minutes: Annotated[int, Field(ge=1, le=10_080)] | None = None
    require_stop_loss: bool = False
    enforce: bool = False
    max_open_risk_pct: DecimalStr | None = None
    daily_loss_basis: Literal["realized", "equity"] = "realized"
    max_drawdown: DecimalStr | None = None
    drawdown_type: Literal["static", "trailing"] = "static"
    max_trades_per_day: Annotated[int, Field(ge=1, le=1000)] | None = None
    cooldown_loss: DecimalStr | None = None
    require_plan: bool = False
    require_review: bool = False
    # Per rule: off (kept but inactive), warn, or enforce. See /v1/accounts/{id}/risk.
    modes: Annotated[
        dict[Annotated[str, Field(max_length=30)], Literal["off", "warn", "enforce"]],
        Field(max_length=20),
    ] = Field(default_factory=dict)
    # The risk_version the change is based on. A rule changed elsewhere since: 409, not replaced.
    if_version: Annotated[str, Field(max_length=40)] | None = None

    def to_settings(self) -> RiskSettings:
        return RiskSettings.from_json(self.model_dump(exclude={"if_version"}))


class RenameIn(_In):
    name: Annotated[str, Field(max_length=60)]


class ArchiveIn(_In):
    archived: bool


# ------------------------------------------------------------------ plumbing
def _broker(request: Request) -> Broker:
    b: Broker = request.app.state.broker
    return b


def _audit(request: Request, user: str, kind: str, data: dict[str, Any]) -> None:
    """The person's security history (settings). Trouble there never undoes what was done here."""
    svc = request.app.state.settings_service
    if svc is None:
        return
    try:
        svc.audit(user, kind, data)
    except Exception:
        log.exception("the security history could not be written")


def _user(request: Request, authorization: str | None, limited: bool = False) -> str:
    ident: Identity = request.app.state.identity
    token = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    user = ident.user_for(token, request.headers.get("user-agent", ""))
    if user is None:
        reason = ident.ended_reason(token)
        if reason is not None:
            raise Problem(401, "session_ended", ENDED.get(reason, "This device was signed out"))
        raise Problem(401, "unauthorized", "Sign in first (POST /v1/auth/guest gives a token)")
    if limited:
        limiter: RateLimiter = request.app.state.rate_limiter
        if not limiter.allow(user):
            raise Problem(429, "rate_limited", "Too many trading requests; slow down a little")
    return user


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except BrokerError as e:
        raise Problem(e.status, e.code, e.message) from None


ENDED = {
    "signed_out": "This device was signed out from another device",
    "deleted": "This SOBA profile was deleted",
}
Auth = Annotated[str | None, Header()]


# -------------------------------------------------------------------- routes
@router.post("/auth/guest", status_code=201)
async def create_guest(request: Request) -> dict[str, object]:
    """Create an anonymous practice identity. Keep the token: it is shown only once."""
    user_id, token = request.app.state.identity.create_guest(request.headers.get("user-agent", ""))
    return {"user_id": user_id, "token": token, "simulated": True}


@router.get("/markets/{market_id}/trading-specs")
async def trading_specs(request: Request, market_id: str) -> dict[str, object]:
    """The formal trading specification of every instrument in a market."""
    reg = _broker(request).instruments.get(market_id)
    if reg is None:
        raise Problem(404, "unknown_market", f"No market {market_id}")
    return {"market": market_id, "instruments": [i.public_dict() for i in reg.all()]}


@router.get("/accounts")
async def list_accounts(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    return {"accounts": _broker(request).list_accounts(user), "simulated": True}


@router.post("/accounts", status_code=201)
async def create_account(
    request: Request, body: AccountIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    b = _broker(request)
    snap: dict[str, object] = _run(
        b.create_account,
        user,
        body.market,
        body.name,
        Decimal(body.initial_balance),
        body.leverage,
    )
    return snap


@router.get("/accounts/{account_id}")
async def get_account(
    request: Request, account_id: str, authorization: Auth = None
) -> dict[str, object]:
    """Authoritative snapshot: summary, open positions and working orders."""
    user = _user(request, authorization)
    snap: dict[str, object] = _run(_broker(request).snapshot, user, account_id)
    return snap


@router.post("/accounts/{account_id}/reset")
async def reset_account(
    request: Request, account_id: str, body: ResetIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    snap: dict[str, object] = _run(
        _broker(request).reset_account,
        user,
        account_id,
        body.confirm,
        _dec(body.initial_balance),
        body.leverage,
    )
    _audit(request, user, "account.reset", {"account": account_id})
    return snap


@router.put("/accounts/{account_id}/risk-settings")
async def put_risk(
    request: Request, account_id: str, body: RiskIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(
        _broker(request).update_risk_settings, user, account_id, body.to_settings(),
        body.if_version,
    )  # fmt: skip
    _audit(request, user, "risk.changed", {"account": account_id, "modes": out["risk_modes"]})
    return out


@router.get("/accounts/{account_id}/risk")
async def risk_status(
    request: Request, account_id: str, authorization: Auth = None
) -> dict[str, object]:
    """Every personal rule: what it means, its number now, and what it restricts now."""
    out: dict[str, object] = _run(
        _broker(request).risk_status, _user(request, authorization), account_id
    )
    return out


@router.post("/accounts/{account_id}/risk/preview")
async def risk_preview(
    request: Request, account_id: str, body: RiskIn, authorization: Auth = None
) -> dict[str, object]:
    """The same for rules that are not saved yet."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(
        _broker(request).risk_status, user, account_id, body.to_settings()
    )
    return out


@router.put("/accounts/{account_id}/name")
async def rename_account(
    request: Request, account_id: str, body: RenameIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_broker(request).rename_account, user, account_id, body.name)
    return out


@router.put("/accounts/{account_id}/archived")
async def archive_account(
    request: Request, account_id: str, body: ArchiveIn, authorization: Auth = None
) -> dict[str, object]:
    """Put a practice account away or bring it back. Its records stay readable."""
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_broker(request).archive_account, user, account_id, body.archived)
    _audit(request, user, "account.archived", {"account": account_id, "on": body.archived})
    return out


@router.get("/accounts/{account_id}/periods")
async def periods(
    request: Request, account_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"periods": _run(_broker(request).periods, user, account_id)}


@router.get("/accounts/{account_id}/stats")
async def stats(
    request: Request, account_id: str, authorization: Auth = None, period: str | None = None
) -> dict[str, object]:
    """Performance of one period from its closed trades (default: the current period)."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_broker(request).performance, user, account_id, period)
    return out


@router.get("/accounts/{account_id}/reconcile")
async def reconcile(
    request: Request, account_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_broker(request).reconcile, user, account_id)
    return out


@router.post("/accounts/{account_id}/orders/preview")
async def preview_order(
    request: Request, account_id: str, body: OrderIn, authorization: Auth = None
) -> dict[str, object]:
    """Estimate an order (price, margin, costs, risk) without creating it."""
    user = _user(request, authorization)
    out: dict[str, object] = _run(_broker(request).preview, user, account_id, body.to_req())
    return out


@router.post("/accounts/{account_id}/orders", status_code=201)
async def submit_order(
    request: Request,
    account_id: str,
    body: OrderIn,
    authorization: Auth = None,
    idempotency_key: Annotated[str | None, Header(max_length=64)] = None,
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(
        _broker(request).submit, user, account_id, body.to_req(), idempotency_key
    )
    return out


Page = Annotated[int, Query(ge=1, le=1000)]
Offset = Annotated[int, Query(ge=0)]


@router.get("/accounts/{account_id}/orders")
async def list_orders(
    request: Request,
    account_id: str,
    authorization: Auth = None,
    period: str | None = None,
    limit: Page = 200,
    offset: Offset = 0,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"orders": _run(_broker(request).orders, user, account_id, period, limit, offset)}


@router.get("/accounts/{account_id}/orders/{order_id}")
async def get_order(
    request: Request, account_id: str, order_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    out: dict[str, object] = _run(_broker(request).order_detail, user, account_id, order_id)
    return out


@router.patch("/accounts/{account_id}/orders/{order_id}")
async def modify_order(
    request: Request, account_id: str, order_id: str, body: ModifyIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    req = ModifyRequest(
        quantity=_dec(body.quantity),
        limit_price=body.limit_price,
        stop_price=body.stop_price,
        expire_at=body.expire_at,
        fields=frozenset(body.model_fields_set),
        stop_loss=body.stop_loss,
        take_profit=body.take_profit,
    )
    out: dict[str, object] = _run(_broker(request).modify_order, user, account_id, order_id, req)
    return out


@router.delete("/accounts/{account_id}/orders/{order_id}")
async def cancel_order(
    request: Request, account_id: str, order_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    out: dict[str, object] = _run(_broker(request).cancel_order, user, account_id, order_id)
    return out


@router.get("/accounts/{account_id}/positions")
async def positions(
    request: Request, account_id: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    snap = _run(_broker(request).snapshot, user, account_id)
    return {"positions": snap["positions"]}


@router.patch("/accounts/{account_id}/positions/{position_id}/protection")
async def set_protection(
    request: Request,
    account_id: str,
    position_id: str,
    body: ProtectionIn,
    authorization: Auth = None,
) -> dict[str, object]:
    """Set, move or remove stop loss / take profit / trailing stop. Omitted keys stay as they
    are; ``null`` removes."""
    user = _user(request, authorization, limited=True)
    req = ProtectionRequest(
        fields=frozenset(body.model_fields_set),
        stop_loss=body.stop_loss,
        take_profit=body.take_profit,
        trailing=body.trailing.to_req() if body.trailing else None,
    )
    out: dict[str, object] = _run(
        _broker(request).set_protection, user, account_id, position_id, req
    )
    return out


@router.post("/accounts/{account_id}/positions/close-all")
async def close_all(
    request: Request, account_id: str, body: CloseAllIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    orders = _run(_broker(request).close_all, user, account_id, body.confirm, body.symbol)
    return {"orders": orders}


@router.post("/accounts/{account_id}/positions/{position_id}/close")
async def close_position(
    request: Request,
    account_id: str,
    position_id: str,
    body: CloseIn | None = None,
    authorization: Auth = None,
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    qty = _dec(body.quantity) if body else None
    out: dict[str, object] = _run(
        _broker(request).close_position, user, account_id, position_id, qty
    )
    return out


@router.get("/accounts/{account_id}/executions")
async def executions(
    request: Request,
    account_id: str,
    authorization: Auth = None,
    period: str | None = None,
    limit: Page = 200,
    offset: Offset = 0,
) -> dict[str, object]:
    user = _user(request, authorization)
    rows = _run(_broker(request).executions, user, account_id, period, limit, offset)
    return {"executions": rows}


@router.get("/accounts/{account_id}/trades")
async def trades(
    request: Request,
    account_id: str,
    authorization: Auth = None,
    period: str | None = None,
    limit: Page = 200,
    offset: Offset = 0,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"trades": _run(_broker(request).trades, user, account_id, period, limit, offset)}


@router.get("/accounts/{account_id}/trades.csv", response_class=PlainTextResponse)
async def trades_csv(
    request: Request, account_id: str, authorization: Auth = None, period: str | None = None
) -> PlainTextResponse:
    user = _user(request, authorization)
    rows = _run(_broker(request).trades, user, account_id, period, 1000, 0)
    buf = io.StringIO()
    cols = [
        "id",
        "symbol",
        "direction",
        "quantity",
        "entry_price",
        "exit_price",
        "gross_pnl",
        "commission",
        "financing",
        "net_pnl",
        "opened_sim",
        "closed_sim",
        "holding_ms",
        "exit_reason",
        "initial_stop_loss",
        "initial_take_profit",
        "planned_risk",
        "r_multiple",
    ]
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
    w.writeheader()
    for r in rows:
        w.writerow(r)
    return PlainTextResponse(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="soba-trades-{account_id}.csv"'},
    )


@router.get("/accounts/{account_id}/ledger")
async def ledger(
    request: Request,
    account_id: str,
    authorization: Auth = None,
    period: str | None = None,
    limit: Page = 500,
    offset: Offset = 0,
) -> dict[str, object]:
    user = _user(request, authorization)
    return {"entries": _run(_broker(request).ledger, user, account_id, period, limit, offset)}


@router.get("/accounts/{account_id}/events")
async def events(
    request: Request,
    account_id: str,
    authorization: Auth = None,
    after: Offset = 0,
    limit: Page = 500,
) -> dict[str, object]:
    """Trading events after sequence number ``after`` (to catch up after a disconnect)."""
    user = _user(request, authorization)
    return {"events": _run(_broker(request).events, user, account_id, after, limit)}
