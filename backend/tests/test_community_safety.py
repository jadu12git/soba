"""Messages, reports, moderation, appeals, competition fairness, isolation and outages."""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

import pytest

from soba.community import catalog as cat
from soba.community.integrity import Limits
from soba.community.service import Community
from tests.communitykit import DAY, DEMO, HOUR, Kit, Person, V, kit, running  # noqa: F401


def adult(*people: Person) -> None:
    for p in people:
        p.put("/me/messages", {"on": True})


def write_to(who: Person, other: Person, body: str, status: int = 201) -> Any:
    return who.post(f"/people/{other.handle}/messages", {"body": body}, status)


# ================================================================================ messages
def test_message_request_reply_and_block(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    hello = "Hi! May I ask about your range post?"
    assert write_to(ana, ben, hello, 403)["code"] == "messages_off"
    adult(ana)
    assert write_to(ana, ben, hello, 403)["code"] == "not_accepting"  # Ben hasn't turned them on
    adult(ben)
    con = f"/conversations/{write_to(ana, ben, hello)['id']}"
    assert write_to(ana, ben, "And another one", 403)["code"] == "waiting"
    (c,) = ben.get("/conversations")["items"]
    assert c["state"] == "request"
    ben.post(f"{con}/messages", {"body": "Too early"}, 409)
    ana.put(f"{con}/request", {"on": True}, 409)  # nobody accepts their own request
    ben.put(f"{con}/request", {"on": True})
    ben.post(f"{con}/messages", {"body": "Of course."})
    got = ana.get(con)
    assert [m["body"] for m in got["items"]] == [hello, "Of course."]
    assert ana.get("/me")["unread"]["messages"] == 1
    ana.post(f"{con}/read", None, 204)
    assert ana.get("/me")["unread"]["messages"] == 0
    cem.get(con, 404)
    adult(cem)
    cem.post(f"{con}/messages", {"body": "Let me in"}, 404)
    ana.block(ben)
    ben.post(f"{con}/messages", {"body": "Hello?"}, 403)
    assert ben.get(con)["state"] == "closed"
    ana.block(ben, False)
    mid = got["items"][0]["id"]
    ben.delete(f"/messages/{mid}", 404)
    ana.delete(f"/messages/{mid}")
    assert hello not in json.dumps(ben.get(con))
    assert "not end-to-end encrypted" in json.dumps(ana.get("/catalog")).lower()


def test_message_preferences(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    adult(ana, ben, cem)
    ben.patch("/me", {"privacy": {"messages": "following"}})
    write_to(ana, ben, "Hello Ben", 403)
    ben.follow(cem)
    con = f"/conversations/{write_to(cem, ben, 'Hello Ben, a question.')['id']}"
    assert ben.get(con)["state"] == "open"  # Ben follows Cem, so no request is needed
    ben.put(f"{con}/mute", {"on": True}, 204)
    cem.post(f"{con}/messages", {"body": "Are you there?"})
    assert ben.get("/me")["unread"]["messages"] == 0
    ben.patch("/me", {"privacy": {"messages": "nobody"}})
    cem.post(f"{con}/messages", {"body": "Still there?"}, 403)
    # A declined request looks like one that waits, so nobody is told about a refusal.
    r = f"/conversations/{write_to(ben, ana, 'May I ask something?')['id']}"
    ana.put(f"{r}/request", {"on": False})
    assert ana.get("/conversations")["items"] == [] and ben.get(r)["state"] == "waiting"
    dora = kit.person("Dora")
    adult(dora)
    write_to(dora, ana, "Look at https://example.com now", 422)
    write_to(dora, ana, "Join my VIP signals group", 422)


def test_reported_message_shows_only_what_is_needed(kit: Kit) -> None:  # noqa: F811
    ana, ben, mod = kit.person("Ana"), kit.person("Ben"), kit.moderator()
    adult(ana, ben)
    ben.follow(ana)
    for i in range(8):
        got = write_to(ana, ben, f"Unkind line {i}")
    mid = got["items"][6]["id"]
    kit.person("Cem").post("/reports", {"kind": "message", "id": mid, "category": "spam"}, 404)
    ben.post("/reports", {"kind": "message", "id": mid, "category": "harassment"})
    raw = json.dumps(mod.get(f"/moderation/cases/message/{mid}"))
    assert "line 6" in raw and "line 2" in raw
    assert "line 1" not in raw and "line 7" not in raw


# ============================================================================== moderation
def test_misleading_claim_reaches_the_queue(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem, mod = (kit.person("Ana"), kit.person("Ben"), kit.person("Cem"),
                          kit.moderator())  # fmt: skip
    held = ana.write("Easy money", "Join my VIP signals group")
    assert held["status"] == "pending"
    ben.get(f"/posts/{held['id']}", 404)
    post = ana.write("My week", "I earned $90,000 with real money, trust me.")["id"]
    ben.post("/reports", {"kind": "post", "id": post, "category": "misleading",
                          "text": "There is no proof."})  # fmt: skip
    ben.post("/reports", {"kind": "post", "id": post, "category": "misleading"})  # counted once
    ana.post("/reports", {"kind": "post", "id": post, "category": "spam"}, 422)
    q = mod.get("/moderation/queue")["items"]
    assert {x["id"] for x in q} >= {held["id"], post}
    cem.get("/moderation/queue", 404)
    assert next(x for x in q if x["id"] == post)["people"] == 1
    case = f"/moderation/cases/post/{post}"
    c = mod.get(case)
    raw = json.dumps(c)
    assert "no proof" in raw and "$90,000" in raw
    assert ben.name not in json.dumps(ana.get("/notifications"))  # who reported stays secret
    mod.post(case, {"action": "restrict",
             "reason": "No verified record supports this."}, 200)  # fmt: skip
    ben.get(f"/posts/{post}", 404)
    assert ana.get(f"/posts/{post}")["status"] == "restricted"  # the author can still change it
    # A second look at the evidence works after the author deleted the post.
    ana.delete(f"/posts/{post}")
    assert "$90,000" in json.dumps(mod.get(case))


def report(who: Person, mod: Person, kind: str, ref: str) -> str:
    who.post("/reports", {"kind": kind, "id": ref, "category": "harassment"})
    assert ref in [x["id"] for x in mod.get("/moderation/queue")["items"]]
    return f"/moderation/cases/{kind}/{ref}"


def test_removal_appeal_and_audit(kit: Kit) -> None:  # noqa: F811
    ana, ben, mod, second = (kit.person("Ana"), kit.person("Ben"), kit.moderator(),
                             kit.moderator())  # fmt: skip
    post = ana.write("Rude words", "Something unkind about a wombat")["id"]
    case = report(ben, mod, "post", post)
    ben.put(f"/posts/{post}/saved", {"on": True})
    mod.post(case, {"action": "remove", "reason": "Harassment"}, 200)
    for path in (f"/posts/{post}", f"/posts/{post}/comments"):
        ben.get(path, 404)
    assert post not in ben.ids() and ben.get("/search?q=wombat")["posts"] == []
    assert ben.get("/saved")["items"] == []
    n = ana.get("/notifications")["items"][0]
    assert n["kind"] == "moderation" and "Harassment" in json.dumps(n)
    d = ana.get("/decisions")["decisions"][0]
    ap = ana.post(f"/decisions/{d['id']}/appeal", {"text": "It was a joke about myself."})
    ana.post(f"/decisions/{d['id']}/appeal", {"text": "Again please, look at it."}, 409)
    assert mod.get("/moderation/appeals")["items"][0]["can_decide"] is False
    aid = second.get("/moderation/appeals")["items"][0]["id"]
    assert ap is not None
    mod.post(f"/moderation/appeals/{aid}", {"accept": True, "note": "x"}, 403)
    second.post(f"/moderation/appeals/{aid}", {"accept": True, "note": "Context was clear."}, 200)
    assert ben.get(f"/posts/{post}")["id"] == post
    with pytest.raises(sqlite3.IntegrityError):
        kit.svc.db.run("DELETE FROM mod_actions")
    with pytest.raises(sqlite3.IntegrityError):
        kit.svc.db.run("UPDATE mod_actions SET reason = 'x'")
    log = json.dumps(second.get("/moderation/log"))
    assert "Harassment" in log


def test_suspension(kit: Kit) -> None:  # noqa: F811
    ana, ben, mod = kit.person("Ana"), kit.person("Ben"), kit.moderator()
    post = ana.write()["id"]
    case = report(ben, mod, "post", post)
    mod.post(case,
             {"action": "suspend", "reason": "Repeated harassment", "days": 3}, 200)  # fmt: skip
    assert ana.write(status=403)["code"] == "suspended"
    ana.get("/feed/latest")
    ana.get("/v1/journal/entries")  # everything outside the community still works
    ana.trade()
    kit.later(3 * DAY + 1)
    ana.write("Back again")


def test_health_metrics_name_nobody(kit: Kit) -> None:  # noqa: F811
    ana, mod = kit.person("Ana"), kit.moderator()
    ana.write()
    raw = json.dumps(mod.get("/moderation/health"))
    assert ana.name not in raw and ana.id not in raw
    ana.get("/moderation/health", 404)


# ============================================================================ competitions
def limits(kit: Kit, who: Person, monkeypatch: pytest.MonkeyPatch, **kw: Any) -> None:  # noqa: F811
    base: dict[str, Any] = {"events": ["Weekly Cup"], "symbols": frozenset({"SBX"}),
                            "markets": frozenset({"cmp-1"})}  # fmt: skip
    real = kit.svc.integrity.limits
    fields = Limits.__dataclass_fields__
    made = Limits(**{k: v for k, v in (base | kw).items() if k in fields})
    monkeypatch.setattr(kit.svc.integrity, "limits",
                        lambda user: made if user == who.id else real(user))  # fmt: skip


def test_competitor_cannot_share_or_ask(kit: Kit, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    att = ana.chart()["id"]
    pid = ben.write("General talk")["id"]
    limits(kit, ana, monkeypatch)
    codes = set()
    for kw in ({"type": "idea", "attachments": [att]}, {"type": "question"},
               {"type": "poll", "options": ["Up", "Down"]}):  # fmt: skip
        codes.add(ana.write("Where does it go?", status=403, **kw)["code"])
    codes.add(ana.chart(403)["code"])
    codes.add(ana.write("SBX looks weak to me", status=403)["code"])
    codes.add(ana.say(pid, "I would sell $SBX right now.", 403)["code"])
    codes.add(ana.post("/rooms", {"market": DEMO, "symbol": "SBX", "tf": "5m", "title": "x"},
                       403)["code"])  # fmt: skip
    assert len(codes) == 1, codes
    me = ana.get("/me")
    assert "Weekly Cup" in json.dumps(me)
    ana.write("How I keep calm", "Slow breathing helps me.")  # general learning stays open
    ben.write("SBX looks weak to me")  # others aren't affected


def test_running_private_market_cannot_be_shared(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    ana.chart(404, market="cmp-1")
    ana.post("/attachments/competition", {"ref": "cmp-1", "fields": []}, 404)


# =================================================================== isolation and outages
def test_every_route_needs_an_account(kit: Kit) -> None:  # noqa: F811
    paths = kit.client.get("/openapi.json").json()["paths"]
    mine = [(m, p) for p, ms in paths.items() if p.startswith(V) for m in ms]
    assert len(mine) > 80
    for method, path in mine:
        if path.endswith("/catalog"):
            continue  # the fixed lists and the guidelines, the same for everybody
        url = re.sub(r"\{[^}]+\}", "x", path)
        r = kit.client.request(method, url, json={} if method != "get" else None)
        assert r.status_code in (401, 422), (method, path, r.status_code)
        if r.status_code == 422:
            r = kit.client.request(method, url, headers={"Authorization": "Bearer wrong"})
            assert r.status_code in (401, 422)


def test_outage_leaves_the_rest_running(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    kit.state.community = None
    try:
        assert ana.get("/feed/latest", 503)["code"] == "community_unavailable"
        entry = ana.trade()
        assert ana.get(f"/v1/journal/entries/{entry}")["id"] == entry
        assert ana.get("/v1/challenges/catalog")
        with kit.client.websocket_connect("/v1/stream") as ws:
            ws.send_json({"op": "subscribe", "channel": "community", "id": "c",
                          "token": ana.token})  # fmt: skip
            assert ws.receive_json()["type"] == "error"
            ws.send_json({"op": "ping"})
            assert ws.receive_json()["type"] == "pong"
    finally:
        kit.state.community = kit.svc
    kit.svc.db.close()
    assert ana.get("/feed/latest", 503)["code"] == "community_unavailable"
    ana.trade()


def test_restart_keeps_everything(kit: Kit, tmp_path: Any) -> None:  # noqa: F811
    s = kit.state

    def start() -> Community:
        return Community(str(tmp_path / "c.db"), s.broker, s.registry, s.journal, s.analytics,
                         s.academy, s.challenges, s.competitions, s.hub, frozenset(),
            kit.wall, 50)  # fmt: skip

    kit.svc = s.community = start()
    ana = kit.person()
    post = ana.write()["id"]
    n = len(ana.ids())
    kit.svc.db.close()
    kit.svc = s.community = start()
    assert ana.get(f"/posts/{post}")["id"] == post
    assert len(ana.ids()) == n  # the official posts aren't written twice


def test_reputation_cannot_be_farmed(kit: Kit) -> None:  # noqa: F811
    ana = kit.person("Ana")
    post = ana.write("Useful")["id"]
    for _ in range(5):
        kit.person("New").react(post)
    ana.trade()
    p = ana.get(f"/people/{ana.handle}")
    assert p["reputation"]["total"] == 0  # new accounts and trading results add nothing
    kit.later(cat.NEW_MS)
    kit.later(HOUR)
    assert "profit" not in json.dumps(cat.REPUTATION).lower()
