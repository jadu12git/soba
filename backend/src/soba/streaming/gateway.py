"""WebSocket gateway: one connection multiplexes many subscriptions.

A single sender task owns all writes to the socket, so per-subscription
ordering (``subscribed`` -> ``snapshot`` seq 0 -> updates seq 1, 2, ...) is
guaranteed. Updates are coalesced: the sender wakes when any mailbox changes,
flushes, then sleeps for the coalescing interval.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections import deque
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from soba.broker.auth import Identity, hash_token
from soba.broker.errors import BrokerError
from soba.broker.service import AccountEvent, AccountSnapshot, Broker, account_topic
from soba.community.service import EVERYBODY, Community, CommunityUpdate, watch_topic
from soba.community.service import user_topic as community_user_topic
from soba.competitions.service import (
    Competitions,
    CompetitionUpdate,
    competition_topic,
    user_topic,
)
from soba.config import Settings
from soba.core.prices import PriceFormat
from soba.market.candles import Timeframe
from soba.market.clock import wall_ms
from soba.market.registry import MarketRegistry
from soba.market.runtime import (
    CandleUpdate,
    MarketRuntime,
    QuoteUpdate,
    candle_topic,
    quote_topic,
)
from soba.market.summary import summarize
from soba.settings.service import SettingsUpdate, settings_topic
from soba.streaming.hub import Hub, KeyedMailbox, Mailbox, Topic
from soba.streaming.protocol import (
    Ping,
    SubscribeAccount,
    SubscribeCandles,
    SubscribeCommunity,
    SubscribeCompetitions,
    SubscribeOrderFlow,
    SubscribeQuotes,
    SubscribeSettings,
    SubscribeWatch,
    Unsubscribe,
    candle_json,
    footprint_json,
    parse_client_message,
    quote_json,
)

log = logging.getLogger(__name__)

CLOSE_SLOW_CONSUMER = 4008
# Channels with somebody's own data. They end when the token they were opened with ends.
PRIVATE = (SubscribeAccount, SubscribeCompetitions, SubscribeCommunity, SubscribeSettings)


@dataclass(slots=True)
class _Subscription:
    id: str
    market: str
    topic: Topic
    mailbox: Mailbox
    fmt: PriceFormat
    seq: int = 0
    # Order-flow subscriptions only: where to read footprints, and the row size in ticks.
    runtime: MarketRuntime | None = None
    symbol: str = ""
    row: int = 0
    # Market Watch subscriptions only: every quote topic, the summary period, and the simulated
    # minute of the last summary sent per symbol.
    topics: tuple[Topic, ...] = ()
    period: str = ""
    minute: dict[str, int] | None = None
    token: str = ""  # hash of the token a private subscription was opened with


def _dumps(obj: dict[str, Any]) -> str:
    return json.dumps(obj, separators=(",", ":"))


class StreamConnection:
    def __init__(
        self,
        ws: WebSocket,
        registry: MarketRegistry,
        hub: Hub,
        settings: Settings,
        broker: Broker | None = None,
        identity: Identity | None = None,
        competitions: Competitions | None = None,
        community: Community | None = None,
    ) -> None:
        self.ws = ws
        self.broker = broker
        self.identity = identity
        self.competitions = competitions
        self.community = community
        self.checks: set[asyncio.Task[None]] = set()  # community access checks in worker threads
        self.registry = registry
        self.hub = hub
        self.settings = settings
        self.subs: dict[str, _Subscription] = {}
        self.control: deque[dict[str, Any]] = deque()
        self.wake = asyncio.Event()

    async def serve(self) -> None:
        await self.ws.accept()
        loop = asyncio.get_running_loop()

        def ended(token_hash: str) -> None:
            loop.call_soon_threadsafe(self._end_token, token_hash)

        stop_listening = self.identity.on_end(ended) if self.identity is not None else lambda: None
        sender = asyncio.create_task(self._sender())
        receiver = asyncio.create_task(self._receiver())
        try:
            done, _ = await asyncio.wait({sender, receiver}, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(exc, WebSocketDisconnect):
                    log.warning("stream connection ended with error: %r", exc)
        finally:
            stop_listening()
            for task in (sender, receiver):
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
            for task in self.checks:
                task.cancel()
            self._unsubscribe_all()
            if self.ws.application_state == WebSocketState.CONNECTED:
                with contextlib.suppress(Exception):
                    await self.ws.close()

    # -------------------------------------------------------------- inbound
    async def _receiver(self) -> None:
        while True:
            message = await self.ws.receive()
            if message["type"] == "websocket.disconnect":
                return
            text = message.get("text")
            if text is None:
                self._error(None, "bad_request", "binary frames are not supported")
                continue
            if len(text.encode()) > self.settings.max_message_bytes:
                self._error(None, "too_large", "message exceeds size limit")
                continue
            try:
                data = json.loads(text)
            except json.JSONDecodeError:
                self._error(None, "bad_request", "message is not valid JSON")
                continue
            try:
                msg = parse_client_message(data)
            except ValueError as exc:
                req_id = data.get("id") if isinstance(data, dict) else None
                self._error(req_id if isinstance(req_id, str) else None, "bad_request", str(exc))
                continue
            self._handle(msg)

    def _handle(
        self,
        msg: SubscribeCandles
        | SubscribeQuotes
        | SubscribeOrderFlow
        | SubscribeAccount
        | SubscribeWatch
        | SubscribeCompetitions
        | SubscribeCommunity
        | SubscribeSettings
        | Unsubscribe
        | Ping,
    ) -> None:
        if isinstance(msg, Ping):
            self._send_control({"type": "pong", "server_time": wall_ms()})
        elif isinstance(msg, Unsubscribe):
            sub = self.subs.pop(msg.id, None)
            if sub is None:
                self._error(msg.id, "unknown_subscription", "no subscription with this id")
                return
            self._hub_unsubscribe(sub)
            self._send_control({"type": "unsubscribed", "id": msg.id})
        elif isinstance(msg, SubscribeAccount):
            self._subscribe_account(msg)
        elif isinstance(msg, SubscribeWatch):
            self._subscribe_watch(msg)
        elif isinstance(msg, SubscribeCompetitions):
            self._subscribe_competitions(msg)
        elif isinstance(msg, SubscribeCommunity):
            self._subscribe_community(msg)
        elif isinstance(msg, SubscribeSettings):
            self._subscribe_settings(msg)
        else:
            self._subscribe(msg)
        if (
            isinstance(msg, PRIVATE)
            and (sub := self.subs.get(msg.id)) is not None
            and not sub.token
        ):
            sub.token = hash_token(msg.token)

    def _end_token(self, token_hash: str) -> None:
        """A device was signed out: nothing private reaches it from this moment on."""
        for sub in [s for s in self.subs.values() if s.token == token_hash]:
            self.subs.pop(sub.id)
            self._hub_unsubscribe(sub)
            self._error(sub.id, "session_ended", "this device was signed out")

    def _subscribe_settings(self, msg: SubscribeSettings) -> None:
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        user = self.identity.user_for(msg.token) if self.identity is not None else None
        if user is None:
            self._error(msg.id, "unauthorized", "invalid token")
            return
        mailbox = Mailbox(self.wake.set, self.settings.max_pending_finals)
        topic = settings_topic(user)
        self.hub.subscribe(topic, mailbox)
        fmt = PriceFormat(Decimal("1"), 1, 0)
        self.subs[msg.id] = _Subscription(msg.id, "", topic, mailbox, fmt)
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})

    def _subscribe_account(self, msg: SubscribeAccount) -> None:
        """Account channel: a full authoritative snapshot, then live events and summaries.

        Every trading event carries the account's own gap-free ``event_seq``. After a
        reconnect, subscribe again: the new snapshot is the truth, and REST
        /v1/accounts/{id}/events?after=<last seq> fills in what happened while away.
        """
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        if self.broker is None or self.identity is None:
            self._error(msg.id, "unavailable", "trading is not available on this server")
            return
        user = self.identity.user_for(msg.token)
        if user is None:
            self._error(msg.id, "unauthorized", "invalid token")
            return
        st = self.broker.accounts.get(msg.account)
        if st is None or st.account.user_id != user:
            self._error(msg.id, "not_found", "account not found")
            return
        mailbox = Mailbox(self.wake.set, self.settings.max_pending_finals)
        topic = account_topic(msg.account)
        with self.broker.lock:  # no event can slip between the snapshot and the subscription
            self.hub.subscribe(topic, mailbox)
            snap = self.broker.snapshot_state(st)
        sub = _Subscription(
            msg.id, st.account.market_id, topic, mailbox, PriceFormat(Decimal("1"), 1, 0)
        )
        self.subs[msg.id] = sub
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})
        self._send_control(
            {"type": "snapshot", "id": msg.id, "seq": 0, "channel": "account", **snap}
        )

    def _subscribe_competitions(self, msg: SubscribeCompetitions) -> None:
        """Competitions: your own messages and, optionally, one competition's public ones.

        ``events_seq`` in the snapshot is the last life-cycle event; after a gap, REST
        /v1/competitions/{id}/events?after=<seq> has the ones in between.
        """
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        svc = self.competitions
        if svc is None or self.identity is None:
            self._error(msg.id, "unavailable", "competitions are not available on this server")
            return
        user = self.identity.user_for(msg.token)
        if user is None:
            self._error(msg.id, "unauthorized", "invalid token")
            return
        mailbox = Mailbox(self.wake.set, self.settings.max_pending_finals)
        topics: tuple[Topic, ...] = (user_topic(user),)
        snap: dict[str, Any] = {
            "server_time": wall_ms(),
            "unread": svc.people.notifications(user, 1)["unread"],
        }
        with svc.broker.lock:
            if msg.competition is not None:
                try:
                    c = svc.visible(user, msg.competition)
                    snap["competition"] = svc.views.detail(user, c)
                    if c.mode != "solo":
                        snap["standings"] = svc.views.standings(user, c)
                except BrokerError as e:
                    self._error(msg.id, e.code, e.message)
                    return
                topics += (competition_topic(c.id),)
            for topic in topics:
                self.hub.subscribe(topic, mailbox)
        fmt = PriceFormat(Decimal("1"), 1, 0)
        self.subs[msg.id] = _Subscription(msg.id, "", topics[0], mailbox, fmt, topics=topics)
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})
        self._send_control(
            {"type": "snapshot", "id": msg.id, "seq": 0, "channel": "competitions", **snap}
        )

    def _subscribe_watch(self, msg: SubscribeWatch) -> None:
        """Market Watch: one subscription, many instruments, one message per flush."""
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        runtime = self.registry.get(msg.market)
        if runtime is None:
            self._error(msg.id, "unknown_market", f"no market {msg.market}")
            return
        symbols = list(dict.fromkeys(msg.symbols))
        unknown = [s for s in symbols if s not in runtime.specs]
        if unknown:
            self._error(msg.id, "unknown_symbol", f"no instrument {unknown[0]} in {msg.market}")
            return
        mailbox = KeyedMailbox(self.wake.set, self.settings.max_pending_finals)
        topics = tuple(quote_topic(runtime.market_id, s) for s in symbols)
        for topic in topics:
            self.hub.subscribe(topic, mailbox)
        minute: dict[str, int] = {}
        summaries = []
        for sym in symbols:
            summary = summarize(runtime, sym, msg.period)
            if summary is not None:
                summaries.append(summary.to_json(runtime.specs[sym].price_format))
                minute[sym] = summary.t // 60_000
        sub = _Subscription(
            msg.id,
            runtime.market_id,
            topics[0],
            mailbox,
            PriceFormat(Decimal("1"), 1, 0),
            runtime=runtime,
            topics=topics,
            period=msg.period,
            minute=minute,
        )
        self.subs[msg.id] = sub
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})
        self._send_control(
            {
                "type": "snapshot",
                "id": msg.id,
                "seq": 0,
                "channel": "watch",
                "market": runtime.market_id,
                "status": "paused" if runtime.clock.paused else "running",
                "speed": runtime.clock.speed,
                "sim_now": runtime.sim_now_ms,
                "period": msg.period,
                "reference": "mid",
                "summaries": summaries,
            }
        )

    def _subscribe_community(self, msg: SubscribeCommunity) -> None:
        """Community: your own messages at once, the watched post or group after a check.

        The check reads the community database in a worker thread, so a slow or broken community
        can't hold up the prices on this connection. When somebody's rights change, the server
        ends the watch by itself and the page has to ask again.
        """
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        svc = self.community
        if svc is None or self.identity is None:
            self._error(msg.id, "unavailable", "the community is not available right now")
            return
        user = self.identity.user_for(msg.token)
        if user is None:
            self._error(msg.id, "unauthorized", "invalid token")
            return
        mailbox = Mailbox(self.wake.set, self.settings.max_pending_finals)
        topics: tuple[Topic, ...] = (community_user_topic(user), EVERYBODY)
        for t in topics:
            self.hub.subscribe(t, mailbox)
        sub = _Subscription(
            msg.id, "", topics[0], mailbox, PriceFormat(Decimal("1"), 1, 0), topics=topics
        )
        self.subs[msg.id] = sub
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})
        if msg.watch is not None:
            task = asyncio.create_task(self._watch_community(svc, sub, user, msg.watch))
            self.checks.add(task)
            task.add_done_callback(self.checks.discard)

    async def _watch_community(
        self, svc: Community, sub: _Subscription, user: str, ref: str
    ) -> None:
        for _ in range(5):
            epoch = svc.epoch
            try:
                allowed = await asyncio.to_thread(svc.watchable, user, ref)
            except Exception:
                allowed = False
            if self.subs.get(sub.id) is not sub:
                return
            if not allowed:
                self._error(sub.id, "not_found", "nothing to watch there")
                return
            if epoch == svc.epoch:  # nobody lost access while we were looking
                topic = watch_topic(ref)
                sub.topics = (*sub.topics, topic)
                self.hub.subscribe(topic, sub.mailbox)
                self._send_control({"type": "watching", "id": sub.id, "watch": ref})
                return

    def _end_watch(self, sub: _Subscription) -> None:
        for t in sub.topics:
            if isinstance(t, tuple) and t[:2] == ("community", "watch"):
                self.hub.unsubscribe(t, sub.mailbox)
                sub.topics = tuple(x for x in sub.topics if x != t)

    def _subscribe(self, msg: SubscribeCandles | SubscribeQuotes | SubscribeOrderFlow) -> None:
        if msg.id in self.subs:
            self._error(msg.id, "duplicate_id", "subscription id already in use")
            return
        if len(self.subs) >= self.settings.max_subscriptions:
            self._error(msg.id, "too_many_subscriptions", "subscription limit reached")
            return
        runtime = self.registry.get(msg.market)
        if runtime is None:
            self._error(msg.id, "unknown_market", f"no market {msg.market}")
            return
        spec = runtime.specs.get(msg.symbol)
        if spec is None:
            self._error(msg.id, "unknown_symbol", f"no instrument {msg.symbol} in {msg.market}")
            return
        fmt = spec.price_format
        mailbox = Mailbox(self.wake.set, self.settings.max_pending_finals)

        # Registration and snapshot happen with no await in between, so no update
        # can fall between the snapshot and the first live message.
        snapshot: dict[str, Any]
        row = 0
        if isinstance(msg, SubscribeOrderFlow):
            try:
                tf = Timeframe.parse(msg.tf)
            except ValueError:
                self._error(msg.id, "unknown_timeframe", f"no timeframe {msg.tf}")
                return
            # Same topic as the candles: every candle update becomes an order-flow update.
            topic = candle_topic(runtime.market_id, msg.symbol, tf)
            self.hub.subscribe(topic, mailbox)
            row = msg.row or runtime.auto_row(msg.symbol, tf, msg.rows)
            closed = runtime.closed_candles(msg.symbol, tf, msg.history)
            forming_fp = None
            forming_c = runtime.forming_candle(msg.symbol, tf)
            if forming_c is not None:
                forming_fp = runtime.footprint(msg.symbol, tf, forming_c.t, row)
            snapshot = {
                "type": "snapshot",
                "id": msg.id,
                "seq": 0,
                "channel": "orderflow",
                "market": runtime.market_id,
                "symbol": msg.symbol,
                "tf": tf.code,
                "row": row,
                "row_size": fmt.format(row),
                "footprints": [
                    footprint_json(fp, fmt)
                    for fp in runtime.footprints(msg.symbol, tf, closed, row)
                ],
                "forming": footprint_json(forming_fp, fmt) if forming_fp is not None else None,
            }
        elif isinstance(msg, SubscribeCandles):
            try:
                tf = Timeframe.parse(msg.tf)
            except ValueError:
                self._error(msg.id, "unknown_timeframe", f"no timeframe {msg.tf}")
                return
            topic = candle_topic(runtime.market_id, msg.symbol, tf)
            self.hub.subscribe(topic, mailbox)
            forming = runtime.forming_candle(msg.symbol, tf)
            snapshot = {
                "type": "snapshot",
                "id": msg.id,
                "seq": 0,
                "channel": "candles",
                "market": runtime.market_id,
                "symbol": msg.symbol,
                "tf": tf.code,
                "candles": [
                    candle_json(c, fmt) for c in runtime.closed_candles(msg.symbol, tf, msg.history)
                ],
                "forming": candle_json(forming, fmt) if forming is not None else None,
            }
        else:
            topic = quote_topic(runtime.market_id, msg.symbol)
            self.hub.subscribe(topic, mailbox)
            tick = runtime.last_tick(msg.symbol)
            snapshot = {
                "type": "snapshot",
                "id": msg.id,
                "seq": 0,
                "channel": "quotes",
                "market": runtime.market_id,
                "symbol": msg.symbol,
                "quote": quote_json(tick, fmt) if tick is not None else None,
            }
        sub = _Subscription(
            msg.id, runtime.market_id, topic, mailbox, fmt, runtime=runtime, symbol=msg.symbol
        )
        if isinstance(msg, SubscribeOrderFlow):
            sub.row = row
        self.subs[msg.id] = sub
        self._send_control({"type": "subscribed", "id": msg.id, "simulated": True})
        self._send_control(snapshot)

    # ------------------------------------------------------------- outbound
    def _send_control(self, payload: dict[str, Any]) -> None:
        self.control.append(payload)
        self.wake.set()

    def _error(self, req_id: str | None, code: str, message: str) -> None:
        self._send_control({"type": "error", "id": req_id, "code": code, "message": message})

    async def _sender(self) -> None:
        loop = asyncio.get_running_loop()
        hb = self.settings.heartbeat_s
        coalesce = self.settings.coalesce_ms / 1000.0
        last_hb = loop.time()
        send = self.ws.send_text
        while True:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.wake.wait(), timeout=hb)
            self.wake.clear()
            now = loop.time()
            if now - last_hb >= hb:
                await send(_dumps({"type": "heartbeat", "server_time": wall_ms()}))
                last_hb = now
            while self.control:
                await send(_dumps(self.control.popleft()))
            for sub in list(self.subs.values()):
                if sub.mailbox.overflowed:
                    await self.ws.close(code=CLOSE_SLOW_CONSUMER, reason="slow consumer")
                    return
                if sub.minute is not None:
                    items = sub.mailbox.drain()
                    if items and self.subs.get(sub.id) is sub:
                        sub.seq += 1
                        await send(_dumps(self._format_watch(sub, items)))
                    continue
                ended = False
                for item in sub.mailbox.drain():
                    if self.subs.get(sub.id) is not sub:
                        break
                    if isinstance(item, CommunityUpdate):
                        if item.data["type"] == "access":
                            self._end_watch(sub)
                            ended = True
                        elif ended and item.data["type"] in ("post", "group"):
                            continue
                    payload = self._format(sub, item)
                    if payload is None:
                        continue
                    sub.seq += 1
                    await send(_dumps(payload))
            await asyncio.sleep(coalesce)

    @staticmethod
    def _format_watch(sub: _Subscription, items: list[Any]) -> dict[str, Any]:
        """One Market Watch message: the latest quote of each changed symbol, plus a fresh
        summary for symbols that entered a new simulated minute (reference prices, range and
        volatility only change that often)."""
        rt = sub.runtime
        assert rt is not None and sub.minute is not None
        quotes = []
        summaries = []
        for item in items:
            if not isinstance(item, QuoteUpdate):
                continue
            spec = rt.specs[item.symbol]
            quotes.append({"symbol": item.symbol, **quote_json(item.tick, spec.price_format)})
            m = item.tick.t // 60_000
            if sub.minute.get(item.symbol) != m:
                summary = summarize(rt, item.symbol, sub.period)
                if summary is not None:
                    summaries.append(summary.to_json(spec.price_format))
                    sub.minute[item.symbol] = m
        return {
            "type": "watch",
            "id": sub.id,
            "seq": sub.seq,
            "status": "paused" if rt.clock.paused else "running",
            "sim_now": rt.sim_now_ms,
            "quotes": quotes,
            "summaries": summaries,
        }

    @staticmethod
    def _format(sub: _Subscription, item: Any) -> dict[str, Any] | None:
        if isinstance(item, CandleUpdate) and sub.row:
            assert sub.runtime is not None
            fp = sub.runtime.footprint(sub.symbol, item.tf, item.candle.t, sub.row)
            if fp is None:  # older than the stored order flow; nothing honest to send
                return None
            return {
                "type": "orderflow",
                "id": sub.id,
                "seq": sub.seq + 1,
                "final": item.final,
                "footprint": footprint_json(fp, sub.fmt),
            }
        if isinstance(item, CandleUpdate):
            return {
                "type": "candle",
                "id": sub.id,
                "seq": sub.seq + 1,
                "final": item.final,
                "candle": candle_json(item.candle, sub.fmt),
            }
        if isinstance(item, AccountEvent):
            return {"type": "account_event", "id": sub.id, "seq": sub.seq + 1, "event": item.event}
        if isinstance(item, AccountSnapshot):
            return {"type": "account", "id": sub.id, "seq": sub.seq + 1, **item.data}
        if isinstance(item, SettingsUpdate):
            return {"type": "settings", "id": sub.id, "seq": sub.seq + 1, "rev": item.rev}
        if isinstance(item, CommunityUpdate):
            return {"type": "community", "id": sub.id, "seq": sub.seq + 1, "event": item.data}
        if isinstance(item, CompetitionUpdate):
            return {
                "type": "competition",
                "id": sub.id,
                "seq": sub.seq + 1,
                "kind": item.kind,
                "data": item.data,
            }
        if isinstance(item, QuoteUpdate):
            return {
                "type": "quote",
                "id": sub.id,
                "seq": sub.seq + 1,
                "quote": quote_json(item.tick, sub.fmt),
            }
        raise TypeError(f"unexpected hub item {type(item).__name__}")

    # ------------------------------------------------------------- cleanup
    def _hub_unsubscribe(self, sub: _Subscription) -> None:
        for topic in sub.topics or (sub.topic,):
            self.hub.unsubscribe(topic, sub.mailbox)

    def _unsubscribe_all(self) -> None:
        for sub in self.subs.values():
            self._hub_unsubscribe(sub)
        self.subs.clear()
