"""Settings, templates, devices, practice markets and personal data (/v1/settings, /v1/practice,
/v1/devices, /v1/me).

Changing a setting never touches an account, an order or a market. Personal risk rules are changed
through the broker (/v1/accounts/{id}/risk-settings), which checks and enforces them.
"""

from __future__ import annotations

import asyncio
import re
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query, Request, Response
from pydantic import Field

from soba.api.broker import Auth, DecimalStr, _In, _run, _user
from soba.api.problems import Problem
from soba.broker.auth import Identity
from soba.broker.errors import BrokerError
from soba.practice.service import PracticeMarkets
from soba.settings.personal import Personal
from soba.settings.service import SettingsRejected, SettingsService

router = APIRouter(prefix="/v1", tags=["settings"])
MAX_BODY = 512_000
DocId = Annotated[str, Path(pattern=r"^doc_[0-9a-f]{16}$")]
MarketId = Annotated[str, Path(pattern=r"^prc-[0-9a-f]{24}$")]
SessionId = Annotated[str, Path(pattern=r"^ses_[0-9a-f]{16}$")]
Key = Annotated[str, Field(max_length=80)]


class PatchIn(_In):
    changes: Annotated[dict[Key, Any], Field(min_length=1, max_length=200)]
    base_rev: Annotated[int, Field(ge=0)] | None = None
    was: Annotated[dict[Key, Any], Field(max_length=200)] = Field(default_factory=dict)


class ResetSettingsIn(_In):
    categories: Annotated[list[Annotated[str, Field(max_length=40)]], Field(max_length=40)]
    confirm: bool = False


class DocumentIn(_In):
    kind: Literal["workspace", "chart_template"]
    name: Annotated[str, Field(max_length=100)]
    data: dict[str, Any]
    unique: bool = False  # true: "Name 2" when the name is taken


class DocumentPatch(_In):
    base_rev: int | None = None
    name: Annotated[str, Field(max_length=100)] | None = None
    data: dict[str, Any] | None = None
    is_default: bool | None = None


class ImportPreviewIn(_In):
    file: dict[str, Any]


class ImportIn(_In):
    file: dict[str, Any]
    preview: Annotated[str, Field(max_length=64)]
    categories: Annotated[list[Annotated[str, Field(max_length=40)]], Field(max_length=40)]
    documents: bool = True


class OneClickIn(_In):
    on: bool


class FeedbackIn(_In):
    kind: Literal["bug", "idea", "question"]
    text: Annotated[str, Field(min_length=5, max_length=4000)]
    context: Annotated[
        dict[Annotated[str, Field(max_length=30)], Annotated[str, Field(max_length=200)]],
        Field(max_length=12),
    ] = Field(default_factory=dict)


class DeviceIn(_In):
    name: Annotated[str, Field(max_length=40)]


class LinkIn(_In):
    code: Annotated[str, Field(max_length=20)]


class DeleteIn(_In):
    token: Annotated[str, Field(max_length=20)]
    confirm: Annotated[str, Field(max_length=20)]


class PracticeIn(_In):
    name: Annotated[str, Field(max_length=60)] = "Practice market"
    scenario: Annotated[str, Field(max_length=30)] = "balanced"
    difficulty: Annotated[str, Field(max_length=20)] = "intermediate"
    instruments: Annotated[list[Annotated[str, Field(max_length=12)]], Field(max_length=10)]
    history_days: int = 2
    speed: float = 60
    initial_balance: DecimalStr = "10000"
    leverage: int = 20


class PracticePatch(_In):
    speed: float | None = None
    paused: bool | None = None
    name: Annotated[str, Field(max_length=60)] | None = None


class StepIn(_In):
    unit: Annotated[str, Field(max_length=5)] = "tick"


def _svc(request: Request) -> SettingsService:
    s: SettingsService | None = request.app.state.settings_service
    if s is None:
        raise Problem(503, "settings_unavailable", "Settings can't be saved right now")
    return s


def _do(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except SettingsRejected as e:
        errors = [{"field": k, "message": v} for k, v in e.errors.items()]
        raise Problem(e.status, e.code, e.message, errors) from None
    except BrokerError as e:
        raise Problem(e.status, e.code, e.message) from None


def _ident(request: Request) -> Identity:
    i: Identity = request.app.state.identity
    return i


def _practice(request: Request) -> PracticeMarkets:
    p: PracticeMarkets = request.app.state.practice
    return p


def _personal(request: Request) -> Personal:
    p: Personal | None = request.app.state.personal
    if p is None:
        raise Problem(503, "settings_unavailable", "This isn't available right now")
    return p


def _token(authorization: str | None) -> str:
    return (authorization or "")[7:].strip()


def _size(request: Request) -> None:
    n = request.headers.get("content-length", "0")
    if not n.isdigit() or int(n) > MAX_BODY:
        raise Problem(413, "too_large", "This is too large")


# --------------------------------------------------------------------------------------- settings
@router.get("/settings")
async def read_settings(request: Request, authorization: Auth = None) -> dict[str, Any]:
    """Account settings that differ from their default, with the revision they were read at."""
    out: dict[str, Any] = _do(_svc(request).read, _user(request, authorization))
    return out


@router.get("/settings/registry")
async def registry(request: Request) -> dict[str, Any]:
    return _svc(request).reg.raw


@router.patch("/settings")
async def patch_settings(
    request: Request, body: PatchIn, authorization: Auth = None
) -> dict[str, Any]:
    """Change the named settings and nothing else. One wrong value refuses the whole request."""
    _size(request)
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(_svc(request).update, user, body.changes, body.base_rev, body.was)
    return out


@router.post("/settings/reset")
async def reset_settings(
    request: Request, body: ResetSettingsIn, authorization: Auth = None
) -> dict[str, Any]:
    """Without ``confirm``: what would change. Never touches accounts, trades or records."""
    user = _user(request, authorization, limited=True)
    svc = _svc(request)
    out: dict[str, Any] = _do(svc.reset if body.confirm else svc.preview_reset, user,
                              body.categories)  # fmt: skip
    return out


@router.get("/settings/history")
async def history(
    request: Request, authorization: Auth = None, before: Annotated[int | None, Query(ge=1)] = None
) -> dict[str, Any]:
    out: dict[str, Any] = _do(_svc(request).history, _user(request, authorization), before)
    return out


@router.post("/settings/one-click", status_code=204)
async def one_click(request: Request, body: OneClickIn, authorization: Auth = None) -> None:
    """Writes the switch of one-click trading on this device into the history."""
    user = _user(request, authorization, limited=True)
    device = _ident(request).device_name(_token(authorization))
    _do(_svc(request).note_one_click, user, body.on, device)


@router.get("/settings/documents")
async def documents(request: Request, authorization: Auth = None) -> dict[str, Any]:
    return {"documents": _do(_svc(request).documents, _user(request, authorization))}


@router.post("/settings/documents", status_code=201)
async def create_document(
    request: Request, body: DocumentIn, authorization: Auth = None
) -> dict[str, Any]:
    _size(request)
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(
        _svc(request).create_document, user, body.kind, body.name, body.data, body.unique
    )
    return out


@router.patch("/settings/documents/{did}")
async def update_document(
    request: Request, did: DocId, body: DocumentPatch, authorization: Auth = None
) -> dict[str, Any]:
    _size(request)
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(
        _svc(request).update_document, user, did, body.base_rev, body.name, body.data,
        body.is_default,
    )  # fmt: skip
    return out


@router.delete("/settings/documents/{did}", status_code=204)
async def delete_document(request: Request, did: DocId, authorization: Auth = None) -> None:
    _do(_svc(request).delete_document, _user(request, authorization, limited=True), did)


@router.get("/settings/export")
async def export_settings(request: Request, authorization: Auth = None) -> dict[str, Any]:
    out: dict[str, Any] = _do(_svc(request).export_file, _user(request, authorization))
    return out


@router.post("/settings/import/preview")
async def preview_import(
    request: Request, body: ImportPreviewIn, authorization: Auth = None
) -> dict[str, Any]:
    _size(request)
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(_svc(request).preview_import, user, body.file)
    return out


@router.post("/settings/import")
async def import_settings(
    request: Request, body: ImportIn, authorization: Auth = None
) -> dict[str, Any]:
    _size(request)
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(
        _svc(request).import_file, user, body.file, body.preview, body.categories, body.documents
    )
    return out


@router.post("/feedback", status_code=201)
async def feedback(request: Request, body: FeedbackIn, authorization: Auth = None) -> Any:
    """A report for the people who run this server. It is stored here and sent nowhere else."""
    user = _user(request, authorization, limited=True)
    return _do(_svc(request).feedback, user, body.kind, body.text, body.context)


# ---------------------------------------------------------------------------------------- devices
@router.get("/devices")
async def devices(request: Request, authorization: Auth = None) -> dict[str, Any]:
    user = _user(request, authorization)
    return {"devices": _ident(request).sessions(user, _token(authorization))}


@router.patch("/devices/{sid}", status_code=204)
async def rename_device(
    request: Request, sid: SessionId, body: DeviceIn, authorization: Auth = None
) -> None:
    user = _user(request, authorization, limited=True)
    _do(_ident(request).rename_session, user, sid, re.sub(r"[\x00-\x1f]", " ", body.name))


@router.delete("/devices/{sid}", status_code=204)
async def end_device(request: Request, sid: SessionId, authorization: Auth = None) -> None:
    """Signs one device out: its token stops working and its live connections end."""
    user = _user(request, authorization, limited=True)
    out = _do(_ident(request).end_session, user, sid)
    if request.app.state.settings_service is not None:
        _svc(request).audit(user, "device.ended", out)


@router.post("/devices/end-others")
async def end_others(request: Request, authorization: Auth = None) -> dict[str, int]:
    user = _user(request, authorization, limited=True)
    n = _ident(request).end_others(user, _token(authorization))
    if n and request.app.state.settings_service is not None:
        _svc(request).audit(user, "device.ended_others", {"count": n})
    return {"ended": n}


@router.post("/devices/code", status_code=201)
async def device_code(request: Request, authorization: Auth = None) -> dict[str, Any]:
    """A code that signs in one more device. It works once, for ten minutes."""
    user = _user(request, authorization, limited=True)
    code, until = _ident(request).issue_code(user, "link")
    return {"code": code, "expires_at": until}


@router.post("/auth/link", status_code=201)
async def link_device(request: Request, body: LinkIn) -> dict[str, Any]:
    """Sign in this device with a code from another one."""
    host = request.client.host if request.client else "?"
    if not request.app.state.link_limiter.allow(host):
        raise Problem(429, "rate_limited", "Too many attempts. Wait a minute")
    user, token = _do(
        _ident(request).link, body.code, request.headers.get("user-agent", "")
    )  # fmt: skip
    if request.app.state.settings_service is not None:
        _svc(request).audit(user, "device.linked", {})
    return {"user_id": user, "token": token, "simulated": True}


# --------------------------------------------------------------------------------- practice markets
@router.get("/practice/options")
async def practice_options(request: Request) -> dict[str, Any]:
    return _practice(request).options()


@router.get("/practice/markets")
async def practice_markets(request: Request, authorization: Auth = None) -> dict[str, Any]:
    return _practice(request).list(_user(request, authorization))


@router.post("/practice/markets", status_code=201)
async def create_practice(
    request: Request, body: PracticeIn, authorization: Auth = None
) -> dict[str, Any]:
    """A new market of your own with an account of its own. Takes a few seconds."""
    user = _user(request, authorization, limited=True)
    svc = _practice(request)
    cfg = {
        "scenario": body.scenario, "difficulty": body.difficulty,
        "instruments": body.instruments, "history_days": body.history_days, "speed": body.speed,
    }  # fmt: skip
    name = " ".join(body.name.split()) or "Practice market"
    locks: dict[str, asyncio.Lock] = request.app.state.practice_locks
    async with locks.setdefault(user, asyncio.Lock()):
        _run(svc.check, user, cfg)
        _run(svc.broker._check_balance_leverage, Decimal(body.initial_balance), body.leverage)
        real = svc.draw(cfg)
        async with request.app.state.challenge_builds:
            rt = await asyncio.to_thread(svc.build, svc.new_id(), name, real)
        out: dict[str, Any] = _run(
            svc.open, user, rt, real, body.scenario == "surprise", Decimal(body.initial_balance),
            body.leverage,
        )  # fmt: skip
    return out


@router.patch("/practice/markets/{mid}")
async def control_practice(
    request: Request, mid: MarketId, body: PracticePatch, authorization: Auth = None
) -> dict[str, Any]:
    """Speed, pause and name of your own practice market. Other markets have no such route."""
    user = _user(request, authorization, limited=True)
    svc = _practice(request)
    out: dict[str, Any] = {}
    if body.name is not None:
        out = _run(svc.rename, user, mid, body.name)
    if body.name is None or body.speed is not None or body.paused is not None:
        out = _run(svc.control, user, mid, body.speed, body.paused)
    return out


@router.post("/practice/markets/{mid}/step")
async def step_practice(
    request: Request, mid: MarketId, body: StepIn, authorization: Auth = None
) -> dict[str, Any]:
    out: dict[str, Any] = _run(
        _practice(request).advance, _user(request, authorization), mid, body.unit
    )
    return out


@router.post("/practice/markets/{mid}/end")
async def end_practice(
    request: Request, mid: MarketId, authorization: Auth = None
) -> dict[str, Any]:
    """Closes what is open at the current prices, then ends the market. Records stay."""
    out: dict[str, Any] = _run(_practice(request).end, _user(request, authorization), mid)
    return out


# ------------------------------------------------------------------------------------ personal data
@router.get("/me/data")
async def my_data(request: Request, authorization: Auth = None) -> dict[str, Any]:
    return _personal(request).overview(_user(request, authorization))


@router.post("/me/export")
async def export_data(request: Request, authorization: Auth = None) -> Response:
    """A zip file with everything as JSON and CSV."""
    user = _user(request, authorization, limited=True)
    if not request.app.state.export_limiter.allow(user):
        raise Problem(429, "rate_limited", "You just made one. Try again in a few minutes")
    raw = await asyncio.to_thread(_personal(request).export, user)
    return Response(
        raw,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="soba-data.zip"',
                 "Cache-Control": "no-store"},
    )  # fmt: skip


@router.post("/me/deletion", status_code=201)
async def request_deletion(request: Request, authorization: Auth = None) -> dict[str, Any]:
    """What deleting would do, and the token that confirms it. Nothing is deleted yet."""
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(_personal(request).request_deletion, user)
    return out


@router.post("/me/deletion/confirm")
async def confirm_deletion(
    request: Request, body: DeleteIn, authorization: Auth = None
) -> dict[str, Any]:
    user = _user(request, authorization, limited=True)
    out: dict[str, Any] = _do(_personal(request).delete, user, body.token, body.confirm)
    return out
