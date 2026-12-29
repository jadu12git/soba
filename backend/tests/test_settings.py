"""Settings over HTTP: saving, synchronizing, templates, import, devices, export, deletion."""

from __future__ import annotations

import csv
import io
import json
import zipfile
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from soba.main import create_app
from soba.settings import personal
from soba.settings.registry import Registry, SettingError
from soba.settings.service import SettingsService
from tests.communitykit import Kit, Person
from tests.conftest import FakeWall
from tests.test_api import make_settings

S = "/v1/settings"


@pytest.fixture(scope="module")
def kit() -> Iterator[Kit]:
    wall = FakeWall(1_797_156_000_000)
    app = create_app(
        make_settings(instruments=("SBX", "ARCZEN"), community_rate_factor=50), wall=wall
    )
    with TestClient(app) as client:
        k = Kit(client, wall)
        k.advance()
        yield k


@pytest.fixture
def ana(kit: Kit) -> Person:
    kit.later(60_000)
    return kit.person("Ana", joined=False)


def save(p: Person, status: int = 200, base_rev: int | None = None, was: Any = None,
         **changes: Any) -> Any:  # fmt: skip
    body = {"changes": {k.replace("__", "."): v for k, v in changes.items()}}
    if base_rev is not None:
        body["base_rev"] = base_rev  # type: ignore[assignment]
    if was is not None:
        body["was"] = was
    return p.patch(S, body, status)


def link(kit: Kit, p: Person) -> Person:
    code = p.post("/v1/devices/code")["code"]
    r = kit.client.post("/v1/auth/link", json={"code": code})
    assert r.status_code == 201, r.text
    q = Person.__new__(Person)
    q.__dict__.update(p.__dict__)
    q.token = r.json()["token"]
    q.h = {"Authorization": f"Bearer {q.token}"}
    return q


# ------------------------------------------------------------------------------------- registry
def test_registry_is_complete_and_its_defaults_are_valid(kit: Kit) -> None:
    reg = Registry.load()
    raw = kit.client.get(f"{S}/registry").json()
    assert raw["version"] == reg.version and len(reg.settings) > 120
    panels = set(raw["categories"])
    for s in raw["settings"]:
        assert s["label"] and s["category"] in panels, s["id"]
        assert s["scope"] in ("account", "device"), s["id"]
        if s.get("sensitive"):
            assert not reg[s["id"]].exportable


def test_every_owned_setting_exists_at_its_owner_with_the_same_default(kit: Kit) -> None:
    """The registry names fields of other parts; a renamed field must not go unnoticed."""
    p = kit.person("Own")
    svc: SettingsService = kit.state.settings_service
    for name, owner in svc.owners.items():
        have = owner.read(p.id)
        for s in svc.reg.settings.values():
            if s.owner == name:
                assert s.field in have, s.id
                assert s.check(have[s.field]) == s.default, s.id


@pytest.mark.parametrize("value", [True, 5, "x", None, [], {"a": 1}])
def test_wrong_types_are_refused(value: Any) -> None:
    reg = Registry.load()
    for s in reg.settings.values():
        if s.type == "toggle" and value is not True:
            with pytest.raises(SettingError):
                s.check(value)
        if s.type == "select" and value not in [o for o, _ in s.options]:
            with pytest.raises(SettingError):
                s.check(value)


# --------------------------------------------------------------------------------------- saving
def test_defaults_changes_and_validation(ana: Person) -> None:
    first = ana.get(S)
    assert first["rev"] == 0 and "appearance.theme" not in first["values"]
    out = save(ana, appearance__theme="light", appearance__accent="#2f6fed")
    assert out["rev"] == 1 and out["applied"]["appearance.theme"] == "light"
    assert ana.get(S)["values"]["appearance.theme"] == "light"
    # one wrong value refuses the whole request, with a reason for each
    bad = save(ana, 422, appearance__theme="dark", appearance__accent="red", nope__x=1)
    assert {e["field"] for e in bad["errors"]} == {"appearance.accent", "nope.x"}
    assert ana.get(S)["values"]["appearance.theme"] == "light"
    # back to the default stores nothing
    save(ana, appearance__theme="dark")
    assert "appearance.theme" not in ana.get(S)["values"]


def test_device_settings_are_refused(kit: Kit, ana: Person) -> None:
    reg = Registry.load()
    s = next(x for x in reg.settings.values() if x.scope == "device")
    r = ana.patch(S, {"changes": {s.id: s.default}}, 422)
    assert "device only" in r["errors"][0]["message"]


def test_unknown_fields_and_strangers(kit: Kit, ana: Person) -> None:
    ana.patch(S, {"changes": {"appearance.theme": "light"}, "user_id": "usr_x"}, 422)
    assert kit.client.get(S).status_code == 401
    bob = kit.person("Bob", joined=False)
    save(ana, appearance__theme="light")
    assert "appearance.theme" not in bob.get(S)["values"]


def test_settings_of_other_parts_are_written_there(kit: Kit) -> None:
    p = kit.person("Cleo")
    reg = Registry.load()
    for owner in ("journal", "analytics", "academy", "challenges", "watch", "coach"):
        s = next(x for x in reg.settings.values() if x.owner == owner and x.type == "toggle")
        save(p, **{s.id.replace(".", "__"): not s.default})
        assert p.get(S)["values"][s.id] is (not s.default)
    svc = kit.state.settings_service
    assert not kit.state.broker.store.rows("SELECT 1 FROM user_settings WHERE user_id=?", (p.id,))
    s = next(x for x in reg.settings.values() if x.owner == "community" and "privacy" in x.field)
    options = [o for o, _ in s.options] if s.options else [True, False]
    other = next(o for o in options if o != s.default)
    save(p, **{s.id.replace(".", "__"): other})
    assert svc.owners["community"].read(p.id)[s.field] == other


def test_community_settings_need_the_community(ana: Person) -> None:
    got = ana.get(S)
    s = next(x for x in Registry.load().settings.values() if x.owner == "community")
    assert "Join the Community" in got["unavailable"][s.id]
    save(ana, 409, **{s.id.replace(".", "__"): s.default})


def test_a_broken_part_does_not_break_the_rest(kit: Kit, ana: Person, monkeypatch: Any) -> None:
    svc = kit.state.settings_service

    def broken(_: str) -> dict[str, Any]:
        raise RuntimeError("down")

    monkeypatch.setattr(svc.owners["coach"], "read", broken)
    got = ana.get(S)
    assert any(k.startswith("coach.") for k in got["unavailable"])
    assert save(ana, appearance__theme="light")["applied"]


def test_trading_works_without_the_settings_service(kit: Kit, ana: Person) -> None:
    svc, kit.state.settings_service = kit.state.settings_service, None
    try:
        assert ana.get(S, 503)["code"] == "settings_unavailable"
        acc = ana.post("/v1/accounts", {"market": "practice-demo"})["account"]["id"]
        kit.advance()
        ana.post(f"/v1/accounts/{acc}/orders",
                 {"symbol": "SBX", "side": "buy", "quantity": "1"})  # fmt: skip
        assert ana.get(f"/v1/accounts/{acc}/risk")["rules"]
    finally:
        kit.state.settings_service = svc


# ------------------------------------------------------------------------- devices, conflicts
def test_two_devices(kit: Kit, ana: Person) -> None:
    phone = link(kit, ana)
    base = ana.get(S)["rev"]
    save(phone, appearance__theme="light")
    # different settings never touch each other
    out = save(ana, base_rev=base, appearance__accent="#2f6fed")
    assert not out["overwrote"] and phone.get(S)["values"]["appearance.theme"] == "light"
    # the same ordinary setting: the last change wins and says so
    out = save(ana, base_rev=base, appearance__theme="system")
    assert out["overwrote"] == {"appearance.theme": "light"}
    # a sensitive one is not overwritten behind the back of the other device
    s = next(x for x in Registry.load().settings.values()
             if x.sensitive and x.type == "toggle" and x.owner == "consent")  # fmt: skip
    key = s.id.replace(".", "__")
    save(phone, **{key: not s.default}, was={s.id: s.default})
    out = save(ana, **{key: s.default}, was={s.id: s.default})
    assert out["applied"] == {} or out["conflicts"] == {s.id: not s.default}
    assert ana.get(S)["values"][s.id] is (not s.default)
    kinds = [x["kind"] for x in ana.get(f"{S}/history")["items"]]
    assert "setting.changed" in kinds and "device.linked" in kinds


def test_other_devices_hear_of_changes_and_sign_out(kit: Kit, ana: Person) -> None:
    phone = link(kit, ana)
    acc = ana.post("/v1/accounts", {"market": "practice-demo"})["account"]["id"]
    with kit.client.websocket_connect("/v1/stream") as ws:
        ws.send_json({"op": "subscribe", "channel": "settings", "id": "s", "token": phone.token})
        ws.send_json({"op": "subscribe", "channel": "account", "id": "a", "account": acc,
                      "token": phone.token})  # fmt: skip
        got = [ws.receive_json() for _ in range(3)]
        assert {m["type"] for m in got} == {"subscribed", "snapshot"}
        save(ana, appearance__theme="light")
        m = ws.receive_json()
        assert m["type"] == "settings" and m["rev"] >= 1 and "values" not in m
        devices = ana.get("/v1/devices")["devices"]
        assert len(devices) == 2 and sum(d["current"] for d in devices) == 1
        other = next(d for d in devices if not d["current"])
        ana.delete(f"/v1/devices/{other['id']}")
        ended = [ws.receive_json() for _ in range(2)]
        assert {m["code"] for m in ended} == {"session_ended"}
        assert {m["id"] for m in ended} == {"s", "a"}
        # and nothing private can be opened again
        ws.send_json({"op": "subscribe", "channel": "settings", "id": "s2", "token": phone.token})
        assert ws.receive_json()["code"] == "unauthorized"
    assert phone.get(S, 401)["code"] == "session_ended"
    assert ana.get(S)
    # someone else's device answers like a missing one
    bob = kit.person("Bob", joined=False)
    mine = ana.get("/v1/devices")["devices"][0]["id"]
    bob.delete(f"/v1/devices/{mine}", 404)


def test_link_codes_work_once_and_expire(kit: Kit, ana: Person) -> None:
    code = ana.post("/v1/devices/code")["code"]
    assert kit.client.post("/v1/auth/link", json={"code": code.lower()}).status_code == 201
    assert kit.client.post("/v1/auth/link", json={"code": code}).status_code == 422
    code = ana.post("/v1/devices/code")["code"]
    kit.later(11 * 60_000)
    assert kit.client.post("/v1/auth/link", json={"code": code}).status_code == 422
    rows = kit.state.broker.store.rows("SELECT code_hash FROM one_time_codes")
    assert all(code.replace("-", "") not in r[0] for r in rows)
    for _ in range(12):
        r = kit.client.post("/v1/auth/link", json={"code": "WRONG"})
    assert r.status_code == 429
    kit.later(120_000)
    assert ana.post("/v1/devices/end-others", status=200)["ended"] == 1


# ------------------------------------------------------------------------ workspaces, templates
WORKSPACE = {"timeframe": "5m", "panel": "market-watch", "chart_type": "candles",
             "values": {}}  # fmt: skip


def test_workspaces(kit: Kit, ana: Person) -> None:
    d = ana.post(f"{S}/documents", {"kind": "workspace", "name": " Day  trading ",
                                    "data": WORKSPACE})  # fmt: skip
    assert d["name"] == "Day trading" and d["data"]["timeframe"] == "5m"
    ana.post(f"{S}/documents", {"kind": "workspace", "name": "day trading", "data": WORKSPACE}, 409)
    twin = ana.post(f"{S}/documents", {"kind": "workspace", "name": "Day trading",
                                       "data": WORKSPACE, "unique": True})  # fmt: skip
    assert twin["name"] == "Day trading 2"
    one = ana.patch(f"{S}/documents/{d['id']}", {"base_rev": d["rev"], "is_default": True})
    two = ana.patch(f"{S}/documents/{twin['id']}", {"is_default": True})
    docs = {x["id"]: x for x in ana.get(f"{S}/documents")["documents"]}
    assert two["is_default"] and not docs[d["id"]]["is_default"]
    # an older copy never overwrites a newer one
    r = ana.patch(f"{S}/documents/{d['id']}", {"base_rev": d["rev"], "name": "Old"}, 409)
    assert r["code"] == "document_changed" and one["rev"] > d["rev"]
    bob = kit.person("Bob", joined=False)
    bob.patch(f"{S}/documents/{d['id']}", {"name": "Mine"}, 404)
    bob.delete(f"{S}/documents/{d['id']}", 404)
    # nothing open on the side is an arrangement too
    shut = ana.patch(f"{S}/documents/{twin['id']}", {"data": {**WORKSPACE, "panel": ""}})
    assert shut["data"]["panel"] == ""
    ana.delete(f"{S}/documents/{d['id']}")
    assert len(ana.get(f"{S}/documents")["documents"]) == 1


@pytest.mark.parametrize("data", [
    {"values": {"coach.enabled": True}}, {"timeframe": "7m"}, {"script": "alert(1)"},
    {"indicators": {"__proto__": {"x": 1}}}, {"symbol": "<img src=x>"}, {"values": []},
    {"symbol": ""}, {"indicators": {"a": "x" * 80_000}},
])  # fmt: skip
def test_damaged_workspaces_are_refused(ana: Person, data: dict[str, Any]) -> None:
    r = ana.post(f"{S}/documents", {"kind": "workspace", "name": "X", "data": data}, 422)
    assert r["code"] == "invalid_document"


def test_account_changes_are_in_the_history(ana: Person) -> None:
    market = ana.get("/v1/markets")["markets"][0]["id"]
    aid = ana.post("/v1/accounts", {"market": market, "name": "Main"}, 201)["account"]["id"]
    ana.put(f"/v1/accounts/{aid}/risk-settings",
             {"max_positions": 2, "modes": {"positions": "enforce"}})  # fmt: skip
    ana.post(f"/v1/accounts/{aid}/reset", {"confirm": True}, 200)
    ana.put(f"/v1/accounts/{aid}/archived", {"archived": True})
    kinds = [i["kind"] for i in ana.get(f"{S}/history")["items"]]
    assert kinds[:3] == ["account.archived", "account.reset", "risk.changed"]


# --------------------------------------------------------------------------------- import, export
def file_of(p: Person) -> Any:
    return p.get(f"{S}/export")


def test_export_and_import(kit: Kit, ana: Person) -> None:
    save(ana, appearance__theme="light", appearance__accent="#2f6fed")
    ana.post(f"{S}/documents", {"kind": "workspace", "name": "Mine", "data": WORKSPACE})
    f = file_of(ana)
    text = json.dumps(f)
    assert ana.token not in text and ana.id not in text and "consent" not in text
    bob = kit.person("Bob", joined=False)
    p = bob.post(f"{S}/import/preview", {"file": f}, 200)
    assert {c["key"] for c in p["changes"]} >= {"appearance.theme", "appearance.accent"}
    assert "appearance.theme" not in bob.get(S)["values"]  # a preview saves nothing
    cat = next(c["category"] for c in p["changes"] if c["key"] == "appearance.theme")
    out = bob.post(f"{S}/import", {"file": f, "preview": p["preview"], "categories": [cat]}, 200)
    assert out["applied"]["appearance.theme"] == "light" and out["documents"][0]["name"] == "Mine"
    # what was previewed is what is applied
    r = bob.post(f"{S}/import", {"file": f, "preview": p["preview"], "categories": [cat]}, 409)
    assert r["code"] == "preview_outdated"


def test_malicious_files(ana: Person) -> None:
    def preview(f: Any, status: int = 422) -> Any:
        return ana.post(f"{S}/import/preview", {"file": f}, status)

    ok = {"format": "soba-settings", "version": 1, "schema": 1, "settings": {}}
    assert preview({"format": "other"})["code"] == "invalid_file"
    assert preview(ok | {"version": 99})["code"] == "newer_file"
    assert preview(ok | {"settings": {"constructor": {"x": 1}}})["code"] == "invalid_file"
    deep: Any = {}
    for _ in range(30):
        deep = {"a": deep}
    assert preview(ok | {"settings": deep})["code"] == "invalid_file"
    reg = Registry.load()
    secret = [s for s in reg.settings.values() if s.sensitive]
    got = preview(
        ok | {
            "settings": {s.id: not s.default if s.type == "toggle" else s.default for s in secret}
            | {"appearance.accent": "<script>alert(1)</script>", "appearance.theme": "light"},
            "balance": 1_000_000,
            "documents": [{"kind": "workspace", "name": "<b>x</b>",
                           "data": {"values": {}, "onload": "x"}}],
        },
        200,
    )  # fmt: skip
    assert [c["key"] for c in got["changes"]] == ["appearance.theme"] and not got["documents"]
    skipped = {x["key"] for x in got["skipped"]}
    assert {s.id for s in secret} <= skipped and {"balance", "appearance.accent"} <= skipped


def test_reset_shows_first_what_changes(ana: Person) -> None:
    save(ana, appearance__theme="light")
    cat = Registry.load()["appearance.theme"].category
    p = ana.post(f"{S}/reset", {"categories": [cat]}, 200)
    assert [c["key"] for c in p["changes"]] == ["appearance.theme"]
    assert ana.get(S)["values"]["appearance.theme"] == "light"
    ana.post(f"{S}/reset", {"categories": [cat], "confirm": True}, 200)
    assert "appearance.theme" not in ana.get(S)["values"]


def test_an_update_of_the_registry_keeps_what_fits(kit: Kit, ana: Person) -> None:
    save(ana, appearance__theme="light", appearance__accent="#2f6fed")
    svc = kit.state.settings_service
    raw = json.loads(json.dumps(svc.reg.raw))
    raw["version"] += 1
    raw["settings"] = [s for s in raw["settings"] if s["id"] != "appearance.accent"]
    for s in raw["settings"]:
        if s["id"] == "appearance.theme":
            s["id"] = "look.theme"
    reg = Registry.from_dict(raw)

    def step(v: dict[str, Any]) -> dict[str, Any]:
        if "appearance.theme" in v:
            v["look.theme"] = v.pop("appearance.theme")
        return v

    reg.migrations[svc.reg.version] = step
    newer = SettingsService(kit.state.broker.store, svc.owners, None, kit.wall, reg)
    got = newer.read(ana.id)
    assert got["values"]["look.theme"] == "light" and "appearance.accent" in got["issues"][0]
    assert newer.read(ana.id)["rev"] == got["rev"]  # runs once


# --------------------------------------------------------------------------------- personal data
def test_no_table_is_forgotten(kit: Kit) -> None:
    named = set(personal.PERSON) | set(personal.ACCOUNT) | set(personal.KEPT)
    q = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    assert {r[0] for r in kit.state.broker.store.rows(q)} == named
    from soba.community import erase

    have = {r[0] for r in kit.svc.db.rows(q) if not r[0].startswith("search")}
    assert have == set(erase.OWN_ROWS) | set(erase.OTHER)


def test_personal_export(kit: Kit) -> None:
    p = kit.person("Dora")
    p.trade()
    p.write("My title", "=HYPERLINK(1)")
    r = kit.client.post("/v1/me/export", headers=p.h)
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    z = zipfile.ZipFile(io.BytesIO(r.content))
    doc = json.loads(z.read("data.json"))
    assert doc["missing"] == [] and len(doc["data"]["trades"]) == 1
    assert doc["data"]["community_posts"][0]["title"] == "My title"
    text = z.read("data.json").decode()
    for secret in (p.token, "token_hash", "genesis", "variant", "seed"):
        assert secret not in text, secret
    rows = list(csv.DictReader(io.StringIO(z.read("csv/community_posts.csv").decode())))
    assert rows[0]["body"].startswith("'=")
    assert {d["id"]: d["count"] for d in p.get("/v1/me/data")["data"]}["trades"] == 1


def test_deleting_everything(kit: Kit) -> None:
    p, friend = kit.person("Eve"), kit.person("Finn")
    p.trade()
    pid = p.write("Hello")["id"]
    friend.say(pid, "Nice words")
    fid = friend.write("Other post")["id"]
    cid = p.say(fid, "My secret comment")["id"]
    save(p, appearance__theme="light")
    p.post(f"{S}/documents", {"kind": "workspace", "name": "Mine", "data": WORKSPACE})
    phone = link(kit, p)
    ask = p.post("/v1/me/deletion")
    assert ask["accounts"] == 1 and ask["devices"] == 2
    p.post("/v1/me/deletion/confirm", {"token": ask["token"], "confirm": "yes"}, 422)
    p.post("/v1/me/deletion/confirm", {"token": "WRONG", "confirm": "DELETE"}, 422)
    assert p.get(S)
    p.post("/v1/me/deletion/confirm", {"token": ask["token"], "confirm": "DELETE"}, 200)
    assert p.get(S, 401)["detail"] == "This SOBA profile was deleted"
    phone.get(S, 401)
    store = kit.state.broker.store
    for table in personal.PERSON:
        cols = [r[1] for r in store.rows(f"PRAGMA table_info({table})")]
        if "user_id" in cols:
            assert not store.rows(f"SELECT 1 FROM {table} WHERE user_id=?", (p.id,)), table
    assert not store.rows("SELECT 1 FROM accounts WHERE user_id=?", (p.id,))
    assert store.rows("PRAGMA foreign_key_check") == []
    assert not [a for a in kit.state.broker.accounts.values() if a.account.user_id == p.id]
    # other people keep theirs, without the name
    page = friend.get(f"/posts/{fid}")
    assert "secret" not in json.dumps(page) and p.name not in json.dumps(page)
    assert "secret" not in str([tuple(r) for r in kit.svc.db.rows(
        "SELECT body FROM comments WHERE id=?", cid)])  # fmt: skip
    friend.get(f"/posts/{pid}", 404)
    assert friend.get(S)
