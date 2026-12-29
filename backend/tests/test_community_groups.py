"""Study groups, roles, events, practice rooms, live updates."""

from __future__ import annotations

from typing import Any

import pytest

from soba.community.access import role_can
from tests.communitykit import DEMO, HOUR, Kit, Person, kit, png, running  # noqa: F401


def group(owner: Person, visibility: str = "private", **kw: Any) -> str:
    body = {"name": f"Club {owner.name}", "description": "We learn together.",
            "visibility": visibility, "topics": ["risk-management"]}  # fmt: skip
    gid: str = owner.post("/groups", body | kw)["id"]
    return gid


def member(owner: Person, gid: str, who: Person, role: str = "member") -> None:
    owner.post(f"/groups/{gid}/invitations", {"handle": who.handle}, 204)
    who.put(f"/groups/{gid}/membership", {"on": True})
    if role != "member":
        owner.put(f"/groups/{gid}/members/{who.handle}/role", {"role": role})


def test_private_group_is_closed_everywhere(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    gid = group(ana)
    member(ana, gid, ben)
    m = ana.picture()["id"]
    img = ana.post("/attachments/image", {"ref": m, "alt": "A drawing"})["id"]
    pid = ana.write("Inside secret", "Hidden words", audience="group", group_id=gid,
                    attachments=[img], lesson_id="drawdown")["id"]  # fmt: skip
    ben.get(f"/posts/{pid}")
    ben.get(f"/media/{m}")
    view = cem.get(f"/groups/{gid}")  # it can be found, not read
    assert view["content"] is False and not {"staff", "pinned", "lessons"} & set(view)
    cem.get(f"/posts/{pid}", 404)
    cem.get(f"/posts/{pid}/comments", 404)
    cem.get(f"/media/{m}", 404)
    cem.get(f"/attachments/{img}", 404)
    cem.get(f"/feed/groups?group={gid}", 403)
    cem.get(f"/groups/{gid}/members", 403)
    cem.write(status=403, audience="group", group_id=gid)
    assert pid not in cem.ids() + cem.ids("discover") + cem.ids("groups")
    assert pid not in cem.ids(author=ana.handle) + cem.ids(lesson="drawdown")
    assert cem.get("/search?q=hidden")["posts"] == []
    assert cem.get("/search?q=hidden&kind=post&type=discussion")["posts"] == []
    assert cem.get(f"/people/{ana.handle}")["counts"] == {}
    cem.post("/reports", {"kind": "post", "id": pid, "category": "spam"}, 404)
    assert pid in ben.ids("groups")


def test_invitation_only_group_cannot_be_found(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    gid = group(ana, "invite")
    ben.get(f"/groups/{gid}", 404)
    ben.put(f"/groups/{gid}/membership", {"on": True}, 404)
    assert ben.get(f"/search?q=Club {ana.name}")["groups"] == []
    assert gid not in [g["id"] for g in ben.get("/groups")["items"]]
    ana.post(f"/groups/{gid}/invitations", {"handle": ben.handle}, 204)
    assert [g["id"] for g in ben.get("/groups")["mine"]["invited"]] == [gid]
    assert ben.put(f"/groups/{gid}/membership", {"on": True})["role"] == "member"


def test_removed_member_loses_everything(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    gid = group(ana)
    member(ana, gid, ben)
    own = ben.write("Written by Ben", audience="group", group_id=gid)["id"]
    pid = ana.write("Note", f"For you, @{ben.name}", audience="group", group_id=gid)["id"]
    ben.put(f"/posts/{pid}/saved", {"on": True})
    kit.later(HOUR)
    with kit.client.websocket_connect("/v1/stream") as ws:
        ws.send_json({"op": "subscribe", "channel": "community", "id": "c", "token": ben.token,
                      "watch": f"post:{pid}"})  # fmt: skip
        assert ws.receive_json()["type"] == "subscribed"
        assert ws.receive_json()["type"] == "watching"
        ana.say(pid, "Everybody in the group sees this.")
        assert ws.receive_json()["event"]["type"] == "post"
        ana.delete(f"/groups/{gid}/members/{ben.handle}")
        assert ws.receive_json()["event"]["type"] == "access"
        ana.say(pid, "Ben doesn't get to know about this one.")
        ws.send_json({"op": "ping"})
        assert ws.receive_json()["type"] == "pong"  # nothing came in between
        ws.send_json({"op": "subscribe", "channel": "community", "id": "d", "token": ben.token,
                      "watch": f"post:{pid}"})  # fmt: skip
        assert ws.receive_json()["type"] == "subscribed"
        assert ws.receive_json()["code"] == "not_found"
    for post in (pid, own):
        ben.get(f"/posts/{post}", 404)
        assert post not in ben.ids() + ben.ids("groups")
    assert ben.get("/search?q=note")["posts"] == []
    assert ben.get("/saved")["items"] == [] and ben.get("/notifications")["items"] == []
    ben.get(f"/feed/groups?group={gid}", 403)


def test_role_matrix(kit: Kit) -> None:  # noqa: F811
    for permission, lowest in (("post", 0), ("moderate", 1), ("remove", 1), ("edit", 2),
                               ("announce", 2), ("transfer", 3), ("archive", 3)):  # fmt: skip
        got = [role_can(r, permission) for r in ("member", "moderator", "admin", "owner")]
        assert got == [i >= lowest for i in range(4)]
    assert not role_can(None, "post")
    own, adm, mod, mem = (kit.person(n) for n in ("Own", "Adm", "Mio", "Mem"))
    gid = group(own)
    for p, role in ((adm, "admin"), (mod, "moderator"), (mem, "member")):
        member(own, gid, p, role)
    g = f"/groups/{gid}"
    # Nobody can raise themselves or reach somebody at their level or above.
    for who, target, role in ((mem, mem, "admin"), (mem, mod, "member"), (mod, mem, "moderator"),
                              (adm, adm, "admin"), (adm, mem, "admin"), (adm, own, "member"),
                              (mod, adm, "member")):  # fmt: skip
        who.put(f"{g}/members/{target.handle}/role", {"role": role}, 403)
    mod.delete(f"{g}/members/{adm.handle}", 403)
    mem.delete(f"{g}/members/{mod.handle}", 403)
    mod.patch(g, {"name": "Taken over"}, 403)
    mem.write(status=403, audience="group", group_id=gid, announcement=True)
    adm.post(f"{g}/owner", {"handle": mem.handle}, 403)
    adm.put(f"{g}/archive", {"on": True}, 403)
    mod.get(f"{g}/history", 403)
    adm.put(f"{g}/members/{mem.handle}/role", {"role": "moderator"})
    own.put(f"{g}/membership", {"on": False}, 409)
    assert own.post(f"{g}/owner", {"handle": adm.handle}, 200)["role"] == "admin"
    adm.delete(f"{g}/members/{own.handle}")
    log = [x["action"] for x in adm.get(f"{g}/history")["items"]]
    assert log[:3] == ["removed", "transferred", "role"] and log[-1] == "created"
    adm.put(f"{g}/archive", {"on": True})
    mem.write(status=403, audience="group", group_id=gid)


def test_requests_bans_and_invite_privacy(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    gid = group(ana)
    assert ben.put(f"/groups/{gid}/membership", {"on": True})["membership"] == "requested"
    ben.get(f"/feed/groups?group={gid}", 403)
    assert ana.get("/notifications")["items"][0]["data"]["what"] == "request"
    ana.put(f"/groups/{gid}/members/{ben.handle}/request", {"on": True})
    assert ben.get(f"/groups/{gid}")["role"] == "member"
    ana.delete(f"/groups/{gid}/members/{ben.handle}?ban=true")
    ben.get(f"/groups/{gid}", 404)
    ana.post(f"/groups/{gid}/invitations", {"handle": ben.handle}, 409)
    cem.patch("/me", {"privacy": {"invites": "following"}})
    ana.post(f"/groups/{gid}/invitations", {"handle": cem.handle}, 403)
    cem.follow(ana)
    ana.post(f"/groups/{gid}/invitations", {"handle": cem.handle}, 204)
    cem.block(ana)
    cem.get("/groups")
    assert cem.get("/groups")["mine"]["invited"] == []


def test_group_moderation_pins_and_announcements(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    gid = group(ana, "public")
    for p in (ben, cem):
        p.put(f"/groups/{gid}/membership", {"on": True})
    ana.write("We meet on Friday", audience="group", group_id=gid, announcement=True)
    assert ben.get("/notifications")["items"][0]["data"]["what"] == "announcement"
    pid = ben.write("Off topic", audience="group", group_id=gid)["id"]
    cem.post(f"/posts/{pid}/group-removal", {"reason": "I don't like it"}, 403)
    cem.put(f"/posts/{pid}/pin", {"on": True}, 403)
    assert ana.put(f"/posts/{pid}/pin", {"on": True})["pinned"]
    assert [p["id"] for p in cem.get(f"/groups/{gid}")["pinned"]] == [pid]
    ana.post(f"/posts/{pid}/group-removal", {"reason": ""}, 422)
    ana.post(f"/posts/{pid}/group-removal", {"reason": "Not about learning"}, 204)
    cem.get(f"/posts/{pid}", 404)
    n = ben.get("/notifications")["items"][0]
    assert n["kind"] == "moderation" and n["data"]["reason"] == "Not about learning"
    assert ben.get("/decisions")["decisions"][0]["can_appeal"]
    outside = ben.write()["id"]
    ana.post(f"/posts/{outside}/group-removal", {"reason": "x"}, 422)


def test_group_validation(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    ok = {"name": "Swing readers", "description": "d"}
    for bad in ({"name": "SOBA Official"}, {"description": "Paid signals group, join now"},
                {"lessons": ["nope"]}, {"topics": ["nope"]}, {"description": ""}):  # fmt: skip
        ana.post("/groups", ok | bad, 422)
    ana.post("/groups", ok)
    assert ben.post("/groups", ok | {"name": "swing_readers"}, 409)["code"] == "name_taken"


def test_events(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    gid = group(ana)
    member(ana, gid, ben)
    start = kit.wall() + 2 * HOUR
    body = {"group_id": gid, "kind": "risk", "title": "Position size", "starts_at": start,
            "tz": "Europe/Berlin", "capacity": 2, "lesson_id": "position-sizing"}  # fmt: skip
    ben.post("/events", body, 403)
    ana.post("/events", body | {"tz": "Mars/Base"}, 422)
    ana.post("/events", body | {"starts_at": kit.wall() - 1}, 422)
    eid = ana.post("/events", body)["id"]
    cem.get(f"/events/{eid}", 404)
    assert cem.get("/events")["items"] == []
    ben.put(f"/events/{eid}/registration", {"on": True})
    ana.put(f"/events/{eid}/registration", {"on": True, "remind": False})
    assert ben.put(f"/events/{eid}/registration", {"on": True})["registered"] == 2
    kit.later(100 * 60_000)
    kit.svc.tick()
    kit.svc.tick()
    notes = [n for n in ben.get("/notifications")["items"] if n["kind"] == "event"]
    assert len(notes) == 1 and notes[0]["data"]["what"] == "reminder"
    assert not [n for n in ana.get("/notifications")["items"] if n["kind"] == "event"]
    ben.post(f"/events/{eid}/cancel", None, 403)
    assert ana.post(f"/events/{eid}/cancel", None, 200)["status"] == "canceled"
    assert ben.get("/notifications")["items"][0]["data"]["what"] == "canceled"
    ben.put(f"/events/{eid}/registration", {"on": True}, 409)


# =========================================================================== practice rooms
def room(host: Person, **kw: Any) -> str:
    rid: str = host.post("/rooms", {"market": DEMO, "symbol": "SBX", "tf": "5m",
                                    "title": "Which structure?", "question": "Read it."} | kw)[
        "id"]  # fmt: skip
    return rid


def test_room_shares_the_market_not_the_accounts(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    rid = room(ana)
    a, b = ana.get(f"/rooms/{rid}?enter=true"), ben.get(f"/rooms/{rid}?enter=true")
    assert a["market"] == b["market"] == DEMO and len(b["here"]) == 2
    ana.trade()
    ben.trade()
    assert ana.account != ben.account
    assert ana.get(f"/v1/accounts/{ana.account}")["account"]["id"] == ana.account
    ben.get(f"/v1/accounts/{ana.account}", 404)
    raw = str(ben.get(f"/rooms/{rid}"))
    assert ana.account not in raw and "pnl" not in raw and "balance': " not in raw
    before = kit.svc.store.row("SELECT COUNT(*) AS n FROM orders")["n"]  # type: ignore[index]
    now = kit.svc.registry.get(DEMO).sim_now_ms  # type: ignore[union-attr]
    d = {"type": "horizontal-line", "anchors": [{"t": now, "p": 4800.5}],
         "settings": {"balance": 5}}  # fmt: skip
    v = ana.post(f"/rooms/{rid}/notes", {"label": "Upper edge", "drawing": d})
    nid = v["notes"][0]["id"]
    seen = ben.get(f"/rooms/{rid}")["notes"][0]
    assert seen["author"]["handle"] == ana.handle and "balance" not in str(seen["drawing"])
    ben.delete(f"/rooms/{rid}/notes/{nid}", 403)
    ben.say(rid, "I would draw that a bit lower.", note_id=nid)
    ben.post(f"/rooms/{rid}/notes", {"label": "Lower edge", "drawing": d})
    ana.delete(f"/rooms/{rid}/notes/{nid}", 200)
    assert kit.svc.store.row("SELECT COUNT(*) AS n FROM orders")["n"] == before  # type: ignore[index]


def test_room_answers_stay_hidden_until_you_answer(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    rid = room(ana)
    ben.post(f"/rooms/{rid}/answer", {"view": "up", "reasoning": "Higher lows since noon."})
    v = cem.get(f"/rooms/{rid}")
    assert v["answered"] == 1 and v["answers"] == [] and "Higher lows" not in str(v)
    ben.post(f"/rooms/{rid}/answer", {"view": "down", "reasoning": "Changed my mind."}, 409)
    v = cem.post(f"/rooms/{rid}/answer", {"view": "sideways", "reasoning": "No new high."})
    assert len(v["answers"]) == 2
    ben.post(f"/rooms/{rid}/reveal", None, 403)
    assert len(ana.post(f"/rooms/{rid}/reveal", None, 200)["answers"]) == 2
    assert ana.post(f"/rooms/{rid}/close", None, 200)["open"] is False
    ben.post(f"/rooms/{rid}/notes", {"label": "x", "drawing": {}}, 409)


def test_rooms_only_on_shared_markets(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    ana.post("/rooms", {"market": "cmp-secret", "symbol": "SBX", "tf": "5m", "title": "x"}, 403)
    gid = group(ana)
    rid = room(ana, group_id=gid)
    ben.get(f"/rooms/{rid}", 404)
    assert rid not in [r["id"] for r in ben.get("/events")["rooms"]]


# ============================================================================= live updates
@pytest.mark.parametrize("token", ["", "soba_wrong"])
def test_socket_needs_a_valid_token(kit: Kit, token: str) -> None:  # noqa: F811
    with kit.client.websocket_connect("/v1/stream") as ws:
        ws.send_json({"op": "subscribe", "channel": "community", "id": "c", "token": token})
        assert ws.receive_json()["code"] == "unauthorized"


def test_socket_sends_ids_only(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    pid = ana.write()["id"]
    with kit.client.websocket_connect("/v1/stream") as ws:
        ws.send_json({"op": "subscribe", "channel": "community", "id": "c", "token": ana.token,
                      "watch": f"post:{pid}"})  # fmt: skip
        assert [ws.receive_json()["type"] for _ in range(2)] == ["subscribed", "watching"]
        ben.say(pid, "Only the server knows these words.")
        got = [ws.receive_json()["event"] for _ in range(2)]
        assert {e["type"] for e in got} == {"notification", "post"}
        assert "words" not in str(got)
