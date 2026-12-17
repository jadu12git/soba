"""Market Watch REST API: watchlists, sections, favorites, recents and preferences.

Every route needs ``Authorization: Bearer <token>`` (the same practice identity as trading) and
only touches the caller's own data; another user's watchlist answers 404 like a missing one.
Watchlists hold instrument ids only. Nothing here can place, change or cancel an order, or
change a price.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from soba.api.broker import Auth, _user
from soba.api.problems import Problem
from soba.watchlists.service import WatchlistError, Watchlists

router = APIRouter(prefix="/v1")

Symbol = Annotated[str, Field(min_length=1, max_length=12)]
Name = Annotated[str, Field(max_length=200)]
Id = Annotated[str, Field(max_length=40)]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateIn(_In):
    name: Name
    symbols: Annotated[list[Symbol], Field(max_length=200)] = []


class RenameIn(_In):
    name: Name


class DuplicateIn(_In):
    name: Name | None = None


class OrderIn(_In):
    ids: Annotated[list[Id], Field(max_length=60)]


class ItemIn(_In):
    symbol: Symbol
    section_id: Id | None = None


class LayoutSection(_In):
    id: Id
    symbols: Annotated[list[Symbol], Field(max_length=200)] = []


class LayoutIn(_In):
    ungrouped: Annotated[list[Symbol], Field(max_length=200)] = []
    sections: Annotated[list[LayoutSection], Field(max_length=30)] = []


class SectionIn(_In):
    name: Name


class SectionPatch(_In):
    name: Name | None = None
    collapsed: bool | None = None


class SortIn(_In):
    key: str
    dir: Literal["asc", "desc"]


class PrefsIn(_In):
    favorites: Annotated[list[Symbol], Field(max_length=200)] | None = None
    recents: Annotated[list[Symbol], Field(max_length=50)] | None = None
    last_watchlist: Id | None = None
    last_symbol: Symbol | None = None
    columns: Annotated[list[str], Field(max_length=20)] | None = None
    sort: SortIn | None = None
    period: Literal["24h", "day", "1h"] | None = None
    details_open: bool | None = None
    learning_seen: Annotated[list[Symbol], Field(max_length=200)] | None = None


class ViewedIn(_In):
    symbol: Symbol


def _svc(request: Request) -> Watchlists:
    svc: Watchlists = request.app.state.watchlists
    return svc


def _run(fn: Any, *args: Any, **kw: Any) -> Any:
    try:
        return fn(*args, **kw)
    except WatchlistError as e:
        raise Problem(e.status, e.code, e.message) from None


@router.get("/watchlists")
async def list_watchlists(request: Request, authorization: Auth = None) -> dict[str, object]:
    """Your watchlists (a starter list is created the very first time, and only then)."""
    user = _user(request, authorization)
    svc = _svc(request)
    return {"watchlists": _run(svc.lists, user), "prefs": _run(svc.prefs, user)}


@router.post("/watchlists", status_code=201)
async def create_watchlist(
    request: Request, body: CreateIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).create, user, body.name, body.symbols)
    return result


@router.put("/watchlists/order")
async def reorder_watchlists(
    request: Request, body: OrderIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    return {"watchlists": _run(_svc(request).reorder_lists, user, body.ids)}


@router.get("/watchlists/{wid}")
async def get_watchlist(
    request: Request, wid: str, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).get, user, wid)
    return result


@router.patch("/watchlists/{wid}")
async def rename_watchlist(
    request: Request, wid: str, body: RenameIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).rename, user, wid, body.name)
    return result


@router.post("/watchlists/{wid}/duplicate", status_code=201)
async def duplicate_watchlist(
    request: Request, wid: str, body: DuplicateIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).duplicate, user, wid, body.name)
    return result


@router.delete("/watchlists/{wid}", status_code=204)
async def delete_watchlist(request: Request, wid: str, authorization: Auth = None) -> Response:
    """Deletes the list only: no instrument, price history, order, position or trade changes."""
    user = _user(request, authorization, limited=True)
    _run(_svc(request).delete, user, wid)
    return Response(status_code=204)


@router.post("/watchlists/{wid}/items", status_code=201)
async def add_item(
    request: Request, wid: str, body: ItemIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(
        _svc(request).add_item, user, wid, body.symbol, body.section_id
    )
    return result


@router.delete("/watchlists/{wid}/items/{symbol}")
async def remove_item(
    request: Request, wid: str, symbol: str, authorization: Auth = None
) -> dict[str, object]:
    """Takes an instrument off the list. Its positions and orders are not touched."""
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).remove_item, user, wid, symbol)
    return result


@router.put("/watchlists/{wid}/layout")
async def set_layout(
    request: Request, wid: str, body: LayoutIn, authorization: Auth = None
) -> dict[str, object]:
    """Save the order of instruments, which section each is in, and the order of sections."""
    user = _user(request, authorization, limited=True)
    sections = [s.model_dump() for s in body.sections]
    result: dict[str, object] = _run(_svc(request).set_layout, user, wid, body.ungrouped, sections)
    return result


@router.post("/watchlists/{wid}/sections", status_code=201)
async def add_section(
    request: Request, wid: str, body: SectionIn, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).add_section, user, wid, body.name)
    return result


@router.patch("/watchlists/{wid}/sections/{sid}")
async def update_section(
    request: Request, wid: str, sid: str, body: SectionPatch, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(
        _svc(request).update_section, user, wid, sid, body.name, body.collapsed
    )
    return result


@router.delete("/watchlists/{wid}/sections/{sid}")
async def delete_section(
    request: Request, wid: str, sid: str, keep_items: bool = True, authorization: Auth = None
) -> dict[str, object]:
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).delete_section, user, wid, sid, keep_items)
    return result


@router.get("/market-prefs")
async def get_prefs(request: Request, authorization: Auth = None) -> dict[str, object]:
    user = _user(request, authorization)
    result: dict[str, object] = _run(_svc(request).prefs, user)
    return result


@router.patch("/market-prefs")
async def update_prefs(
    request: Request, body: PrefsIn, authorization: Auth = None
) -> dict[str, object]:
    """Change some preferences (favorites, recents, columns, sort, period...). Others stay."""
    user = _user(request, authorization, limited=True)
    changes = body.model_dump(exclude_unset=True)
    result: dict[str, object] = _run(_svc(request).update_prefs, user, changes)
    return result


@router.post("/market-prefs/viewed")
async def viewed(request: Request, body: ViewedIn, authorization: Auth = None) -> dict[str, object]:
    """An instrument was opened on the chart: add it to the recently viewed list."""
    user = _user(request, authorization, limited=True)
    result: dict[str, object] = _run(_svc(request).note_viewed, user, body.symbol)
    return result
