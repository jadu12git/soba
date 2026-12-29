"""WebSocket and REST wire formats.

Prices are decimal strings formatted to the instrument's precision; times are
simulated milliseconds since the Unix epoch. Nothing here serialises seeds,
engine parameters or generator state.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from soba.core.prices import PriceFormat
from soba.market.candles import Candle
from soba.market.engine import Tick
from soba.market.orderflow import Footprint

ID_PATTERN = r"^[A-Za-z0-9_\-]{1,32}$"


class _Msg(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SubscribeCandles(_Msg):
    op: Literal["subscribe"]
    channel: Literal["candles"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    market: Annotated[str, Field(max_length=64)]
    symbol: Annotated[str, Field(max_length=12)]
    tf: Annotated[str, Field(max_length=4)]
    history: Annotated[int, Field(ge=0, le=1000)] = 300


class SubscribeQuotes(_Msg):
    op: Literal["subscribe"]
    channel: Literal["quotes"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    market: Annotated[str, Field(max_length=64)]
    symbol: Annotated[str, Field(max_length=12)]


class SubscribeOrderFlow(_Msg):
    """Simulated order flow (buy/sell volume per price level) for each candle of ``tf``.

    ``row`` is the price-row height in ticks (0 = pick one automatically so a typical
    candle has about ``rows`` rows).
    """

    op: Literal["subscribe"]
    channel: Literal["orderflow"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    market: Annotated[str, Field(max_length=64)]
    symbol: Annotated[str, Field(max_length=12)]
    tf: Annotated[str, Field(max_length=4)]
    history: Annotated[int, Field(ge=0, le=1000)] = 300
    row: Annotated[int, Field(ge=0, le=1_000_000)] = 0
    rows: Annotated[int, Field(ge=2, le=200)] = 12


class SubscribeAccount(_Msg):
    """Live brokerage updates for one of your accounts. The token is sent in the message, not
    the URL, so it never ends up in access logs."""

    op: Literal["subscribe"]
    channel: Literal["account"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    account: Annotated[str, Field(max_length=64)]
    token: Annotated[str, Field(max_length=100)]


class SubscribeWatch(_Msg):
    """Market Watch: live quotes for many instruments of one market in ONE subscription.

    The snapshot has a full summary per symbol (see soba.market.summary); updates carry the
    latest quote of every symbol that changed since the last message, and a fresh summary for a
    symbol whenever a new simulated minute has started for it. Change the list by subscribing
    again with a new id and unsubscribing the old one.
    """

    op: Literal["subscribe"]
    channel: Literal["watch"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    market: Annotated[str, Field(max_length=64)]
    symbols: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=12)]],
        Field(min_length=1, max_length=200),
    ]
    period: Literal["24h", "day", "1h"] = "24h"


class SubscribeCompetitions(_Msg):
    """Your competition notifications and match-making messages and, when ``competition`` is
    given, the live standings and life-cycle events of that competition."""

    op: Literal["subscribe"]
    channel: Literal["competitions"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    token: Annotated[str, Field(max_length=100)]
    competition: Annotated[str, Field(max_length=64)] | None = None


class SubscribeCommunity(_Msg):
    """Your community notifications and messages and, when ``watch`` is given, changes of the one
    post, room or group you have open (``post:<id>`` or ``group:<id>``). Only ids are sent."""

    op: Literal["subscribe"]
    channel: Literal["community"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    token: Annotated[str, Field(max_length=100)]
    watch: Annotated[str, Field(max_length=70, pattern=r"^(post|group):[a-z0-9_]+$")] | None = None


class SubscribeSettings(_Msg):
    """Says when your settings changed on another tab or device (only the revision is sent), and
    when this device was signed out."""

    op: Literal["subscribe"]
    channel: Literal["settings"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]
    token: Annotated[str, Field(max_length=100)]


class Unsubscribe(_Msg):
    op: Literal["unsubscribe"]
    id: Annotated[str, Field(pattern=ID_PATTERN)]


class Ping(_Msg):
    op: Literal["ping"]


ClientMessage = (
    SubscribeCandles
    | SubscribeQuotes
    | SubscribeOrderFlow
    | SubscribeAccount
    | SubscribeWatch
    | SubscribeCompetitions
    | SubscribeCommunity
    | SubscribeSettings
    | Unsubscribe
    | Ping
)


def parse_client_message(data: object) -> ClientMessage:
    """Validate a decoded JSON client message. Raises ``ValueError`` with a short reason."""
    if not isinstance(data, dict):
        raise ValueError("message must be a JSON object")
    op = data.get("op")
    model: type[_Msg]
    if op == "subscribe":
        channel = data.get("channel")
        if channel == "candles":
            model = SubscribeCandles
        elif channel == "quotes":
            model = SubscribeQuotes
        elif channel == "orderflow":
            model = SubscribeOrderFlow
        elif channel == "account":
            model = SubscribeAccount
        elif channel == "watch":
            model = SubscribeWatch
        elif channel == "competitions":
            model = SubscribeCompetitions
        elif channel == "community":
            model = SubscribeCommunity
        elif channel == "settings":
            model = SubscribeSettings
        else:
            raise ValueError(
                "channel must be 'candles', 'quotes', 'orderflow', 'account', 'watch', "
                "'competitions', 'community' or 'settings'"
            )
    elif op == "unsubscribe":
        model = Unsubscribe
    elif op == "ping":
        model = Ping
    else:
        raise ValueError("op must be 'subscribe', 'unsubscribe' or 'ping'")
    try:
        msg = model.model_validate(data)
    except ValidationError as exc:
        first = exc.errors()[0]
        loc = ".".join(str(p) for p in first["loc"]) or "message"
        raise ValueError(f"{loc}: {first['msg']}") from None
    assert isinstance(msg, ClientMessage)
    return msg


def candle_json(c: Candle, fmt: PriceFormat) -> dict[str, object]:
    f = fmt.format
    # "bv" (simulated buy volume) was added after the first release; clients that don't know it
    # simply ignore it.
    return {
        "t": c.t,
        "o": f(c.o),
        "h": f(c.h),
        "l": f(c.l),
        "c": f(c.c),
        "v": c.v,
        "n": c.n,
        "bv": c.bv,
    }


def quote_json(tick: Tick, fmt: PriceFormat) -> dict[str, object]:
    f = fmt.format
    return {
        "t": tick.t,
        "seq": tick.seq,
        "bid": f(tick.bid),
        "ask": f(tick.ask),
        "mid": f(tick.mid),
        "spread": f(tick.ask - tick.bid),
    }


def footprint_json(fp: Footprint, fmt: PriceFormat) -> dict[str, object]:
    """``rows`` are [row bottom price, buy volume, sell volume, seconds at price], lowest first."""
    f = fmt.format
    return {
        "t": fp.t,
        "complete": fp.complete,
        "rows": [[f(p), b, s, n] for p, b, s, n in fp.rows],
    }
