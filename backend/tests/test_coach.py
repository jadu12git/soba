"""The AI coach over REST with a scripted model: conversations, streaming, errors, limits,
permissions, memory, plans and reviews."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any

import pytest

from soba.coach.provider import Done, ProviderError, Usage
from soba.coach.settings import CoachSettings
from tests.coachkit import Script, World, build, chart_file, trade_file, world  # noqa: F401
from tests.conftest import FakeWall


# ============================================================================= conversations
def test_answer_is_streamed_stored_and_survives_a_reload(world: World) -> None:  # noqa: F811
    s = world.student()
    world.script.play(
        [("look_up_term", {"query": "equity"})],
        "Balance is booked money. Equity adds the open result.",
    )
    m = s.ask("What is the difference between balance and equity?")
    assert m["status"] == "done" and m["text"].startswith("Balance is booked money.")
    kinds = [e["type"] for e in s.log]
    assert kinds[0] == "start" and kinds[-1] == "done"
    assert kinds.index("step") < kinds.index("text")
    steps = [e for e in s.log if e["type"] == "step"]
    assert [x["state"] for x in steps] == ["running", "done"]  # what really happened
    assert "".join(e["text"] for e in s.log if e["type"] == "text").strip() == m["text"]
    # the stream can be joined again in the middle, and a reload shows the same conversation
    run = s.log[0]["run"]
    assert s.events(run, after=len(s.log) - 1) == [s.log[-1]]
    (c,) = s.req("GET", "/conversations")["conversations"]
    assert c["title"] == "What is the difference between balance and equity?"
    full = s.req("GET", f"/conversations/{c['id']}")
    assert [x["role"] for x in full["messages"]] == ["user", "coach"]
    assert full["messages"][1] == m and full["run"] is None
    assert "Equity" in world.script.results()[0]["glossary"][0]["term"]


def test_manage_conversations(world: World) -> None:  # noqa: F811
    s = world.student()
    a, b = s.open("risk"), s.open()
    world.script.play("A stop limits the loss.", "Spread is the gap.")
    m = s.ask("Tell me about stops", cid=a)
    s.ask("Tell me about 100% spread", cid=b)
    assert [c["id"] for c in s.req("GET", "/conversations?q=limits")["conversations"]] == [a]
    assert [c["id"] for c in s.req("GET", "/conversations?q=100%25")["conversations"]] == [b]
    s.req("PATCH", f"/conversations/{a}", {"title": "  Stops "})
    s.ask("More", cid=a)
    assert s.req("GET", f"/conversations/{a}")["title"] == "Stops"  # your name stays
    s.req("PATCH", f"/conversations/{a}", {"archived": True})
    assert [c["id"] for c in s.req("GET", "/conversations")["conversations"]] == [b]
    assert len(s.req("GET", "/conversations?archived=true")["conversations"]) == 1
    s.req("PUT", f"/messages/{m['id']}/saved", {"saved": True})
    (sv,) = s.req("GET", "/saved")["messages"]
    assert sv["id"] == m["id"] and sv["conversation"]["title"] == "Stops"
    f = s.req("PUT", f"/messages/{m['id']}/feedback", {"kind": "too_basic", "text": "I know"})
    assert f["feedback"] == "too_basic"
    s.req("PUT", f"/messages/{m['id']}/feedback", {"kind": "nonsense"}, 422)
    assert s.req("DELETE", f"/conversations/{a}")["deleted"] == 1
    s.req("GET", f"/conversations/{a}", status=404)
    assert s.req("GET", "/saved")["messages"] == []
    left = world.coach.store.rows("SELECT * FROM coach_messages WHERE conversation_id = ?", (a,))
    assert left == []
    assert s.req("DELETE", "/conversations")["deleted"] == 1


def test_another_user_sees_nothing(world: World) -> None:  # noqa: F811
    s, x = world.student(), world.student()
    acc = s.account()
    eid = s.trade(acc)
    cid = s.open()
    m = s.ask("Hello there", trade_file(eid), cid=cid)
    run = s.log[0]["run"]
    mem = s.req("POST", "/memory", {"category": "goal", "content": "Learn stops"})
    pid = s.req("POST", "/plans", {"plan": {"objective": "Use stops", "measure": "stop_at_entry"}})
    for method, path, body in [
        ("GET", f"/conversations/{cid}", None),
        ("PATCH", f"/conversations/{cid}", {"title": "x"}),
        ("DELETE", f"/conversations/{cid}", None),
        ("POST", f"/conversations/{cid}/messages", {"text": "hi"}),
        ("GET", f"/runs/{run}/events", None),
        ("POST", f"/runs/{run}/stop", None),
        ("PUT", f"/messages/{m['id']}/saved", {"saved": True}),
        ("PUT", f"/messages/{m['id']}/feedback", {"kind": "helpful"}),
        ("PATCH", f"/memory/{mem['id']}", {"changes": {"content": "x"}}),
        ("DELETE", f"/memory/{mem['id']}", None),
        ("PATCH", f"/plans/{pid['id']}", {"end": "abandoned"}),
        ("POST", "/attachments/describe", trade_file(eid)),
        ("GET", "/admin/usage", None),
    ]:
        assert x.raw(method, path, body).status_code == 404, path
    assert x.req("GET", "/memory")["memories"] == [] and x.req("GET", "/plans")["plans"] == []
    r = x.raw("POST", f"/conversations/{x.open()}/messages",
              {"text": "Review it", "attachments": [trade_file(eid)]})  # fmt: skip
    assert r.status_code == 404
    # the model can't reach it either, whatever id it was told
    x.allow("trades", "journal", "accounts")
    world.script.play(
        [("get_trade_details", {"trade_id": eid}), ("get_account_summary", {"account_id": acc})],
        "Not found.",
    )
    a = x.ask("Show trade", mode="performance")
    assert a["data"]["steps"][0]["code"] == "not_found"
    world.script.play([("get_account_summary", {"account_id": acc})], "No.")
    assert x.ask("Show it", mode="risk")["data"]["steps"][0]["code"] == "not_found"
    assert world.app.client.get("/v1/coach/overview").status_code == 401


# =================================================================== streaming, stop, errors
def test_stop_keeps_what_was_written(world: World) -> None:  # noqa: F811
    s = world.student()
    portal = world.app.client.portal

    async def close_gate() -> None:
        world.script.gate = asyncio.Event()

    portal.call(close_gate)  # type: ignore[union-attr]
    world.script.play("One two three four")
    cid = s.open()
    got = s.send(cid, "Count")
    assert s.raw("POST", f"/conversations/{cid}/messages", {"text": "Again"}).status_code == 409
    seen: list[Any] = []
    t = threading.Thread(target=lambda: seen.extend(s.events(got["run"])))
    t.start()
    end = time.monotonic() + 5
    while not any(e["type"] == "text" for e in world.coach.runs[got["run"]].events):
        assert time.monotonic() < end
        time.sleep(0.01)
    assert s.req("GET", f"/conversations/{cid}")["run"] == got["run"]  # a reload can rejoin
    s.req("POST", f"/runs/{got['run']}/stop")
    t.join(5)
    world.script.gate = None
    m = seen[-1]["message"]
    assert m["status"] == "stopped" and m["text"] == "One"
    # asking again replaces it
    world.script.play("One two three four")
    r = s.req("POST", f"/conversations/{cid}/messages/{m['id']}/retry", {"page": {}})
    assert s.events(r["run"])[-1]["message"]["text"] == "One two three four"
    assert len(s.req("GET", f"/conversations/{cid}")["messages"]) == 2


@pytest.mark.parametrize(
    ("err", "words"),
    [
        (ProviderError("rate_limited", "secret detail"), "busy"),
        (ProviderError("timeout"), "in time"),
        (ProviderError("unavailable", "http://internal"), "can't be reached"),
        (ProviderError("auth", "key sk-123"), "operator"),
        (RuntimeError("boom /etc/passwd"), "went wrong"),
        (Done("refused", "", (), Usage(10, 0)), "declined"),
    ],
)
def test_provider_errors_are_clear_and_leak_nothing(
    world: World,  # noqa: F811
    err: Any,
    words: str,
) -> None:
    s = world.student()
    world.script.play(err)
    m = s.ask("Hello")
    assert m["status"] == "failed" and words in m["data"]["error"]["message"]
    raw = json.dumps(s.log)
    assert not any(x in raw for x in ("secret", "internal/", "sk-123", "passwd", "http:"))
    # everything else keeps working
    assert s.req("GET", "/utilities")["checklists"]
    assert s.req("POST", "/reviews", {"kind": "day", "ref": "2026-12-13"})["trades"] == []


def test_malformed_answers_are_asked_for_once_more(world: World) -> None:  # noqa: F811
    s = world.student()
    world.script.play(ProviderError("malformed"), "Fine now.")
    assert s.ask("Hello")["text"] == "Fine now."
    world.script.play(ProviderError("malformed"), ProviderError("malformed"), "never")
    assert s.ask("Hello")["data"]["error"]["code"] == "malformed"
    world.script.play([("calculate", {"calculator": "position_size", "nonsense": 1})],
                      [("drop_tables", {})], "I can't.")  # fmt: skip
    m = s.ask("Hello")
    assert [x["code"] for x in m["data"]["steps"]] == ["invalid", "invalid"]
    assert m["text"] == "I can't."


def test_a_model_that_never_stops_calling_tools_is_stopped(fake_wall: FakeWall) -> None:
    again = [("look_up_term", {"query": "spread"})]
    script = Script(*[again] * 60)
    for w in build(fake_wall, script, coach=CoachSettings(max_tool_calls=5)):
        m = w.student().ask("Loop")
        assert m["status"] == "failed" and len(m["data"]["steps"]) == 5
        assert len(script.requests) <= 10


def test_silent_provider_times_out(fake_wall: FakeWall) -> None:
    class Silent(Script):
        async def stream(self, req: Any) -> Any:
            await asyncio.sleep(60)
            yield Done("end", "")

    for w in build(fake_wall, Silent(), coach=CoachSettings(timeout_s=0.05)):
        assert w.student().ask("Hello")["data"]["error"]["code"] == "timeout"


def test_not_configured_says_so_and_sends_nothing(fake_wall: FakeWall) -> None:
    from soba.coach.provider import NoProvider

    for w in build(fake_wall, NoProvider()):  # type: ignore[arg-type]
        s = w.student()
        o = s.req("GET", "/overview")
        assert o["available"] is False and o["provider"] is None and "isn't set up" in o["reason"]
        r = s.raw("POST", f"/conversations/{s.open()}/messages", {"text": "Hi"})
        assert r.status_code == 503 and r.json()["code"] == "not_configured"
        assert s.req("GET", "/plans")["measures"] and s.req("GET", "/utilities")["explanations"]


# ================================================================================ limits
def test_limits_and_operator_report(fake_wall: FakeWall) -> None:
    cs = CoachSettings(per_minute=2, daily_user_tokens=4000, max_input_chars=50,
                       prices={"script-1": {"input": 1.0, "output": 2.0}})  # fmt: skip
    for w in build(fake_wall, Script(), coach=cs):
        s = w.student()
        cid = s.open()
        too_long = s.raw("POST", f"/conversations/{cid}/messages", {"text": "x" * 51})
        assert too_long.status_code == 422
        s.ask("One", cid=cid)
        s.ask("Two", cid=cid)
        r = s.raw("POST", f"/conversations/{cid}/messages", {"text": "Three"})
        assert r.status_code == 429 and r.json()["code"] == "too_fast"
        w.app.wall.advance(61_000)
        s.ask("Three", cid=cid)
        w.app.wall.advance(61_000)
        s.ask("Four", cid=cid)
        w.app.wall.advance(61_000)
        r = s.raw("POST", f"/conversations/{cid}/messages", {"text": "Five"})
        assert r.status_code == 429 and r.json()["code"] == "daily_limit"
        assert s.req("GET", "/overview")["usage"]["left_pct"] == 0
        w.app.wall.advance(86_400_000)
        assert s.ask("Next day", cid=cid)["status"] == "done"
        w.coach.admins = frozenset({s.id})
        rep = s.req("GET", "/admin/usage")
        (row,) = rep["rows"]
        assert row["answers"] == 5 and row["model"] == "script-1" and row["input_tokens"] == 5000
        out = row["output_tokens"]
        assert row["cost"] == pytest.approx((5000 + 2 * out) / 1e6)
        assert s.id not in json.dumps(rep)


def test_monthly_budget_and_routing(fake_wall: FakeWall) -> None:
    cs = CoachSettings(
        monthly_tokens=2000, daily_user_deep=1, model_light="small", model_deep="big"
    )
    for w in build(fake_wall, Script(), coach=cs):
        s = w.student()
        s.ask("What is a stop?")
        assert (w.script.requests[-1].model, w.script.requests[-1].effort) == ("small", "low")
        s.ask("Look at my trades", mode="performance")
        assert w.script.requests[-1].model == "big"
        x = w.student()
        r = x.raw("POST", f"/conversations/{x.open()}/messages", {"text": "Hi"})
        assert r.status_code == 429 and r.json()["code"] == "platform_limit"
    for w in build(fake_wall, Script(), coach=CoachSettings(daily_user_deep=1)):
        s = w.student()
        tiers = [s.ask("Trades?", mode="performance")["data"]["tier"] for _ in range(2)]
        assert tiers == ["deep", "light"]


# ================================================================== permission and privacy
def test_notice_first_then_only_what_you_allow(world: World) -> None:  # noqa: F811
    s = world.student(notice=False)
    r = s.raw("POST", f"/conversations/{s.open()}/messages", {"text": "Hi"})
    assert r.status_code == 403 and r.json()["code"] == "notice_required"
    assert world.script.requests == []
    s.req("POST", "/notice")
    assert not any(s.req("GET", "/overview")["consents"].values())
    acc = s.account()
    s.trade(acc)
    calls = [("list_trades", {}), ("get_performance_metrics", {"last": 5})]
    world.script.play([*calls], "I may not read that.")
    m = s.ask("How do I trade?", mode="performance")
    assert [x["code"] for x in m["data"]["steps"]] == ["permission", "permission"]
    assert m["data"]["ask_for"] == ["trades"]
    s.allow("trades")
    world.script.play([*calls], "One trade.")
    m = s.ask("And now?", mode="performance")
    assert [x["state"] for x in m["data"]["steps"]] == ["done", "done"]
    s.req("PATCH", "/consents", {"changes": {"trades": False}})
    world.script.play([*calls], "No.")
    assert s.ask("And now?", mode="performance")["data"]["steps"][0]["code"] == "permission"
    s.req("PATCH", "/consents", {"changes": {"passwords": True}}, 422)


def test_permission_is_read_again_during_an_answer(world: World) -> None:  # noqa: F811
    s = world.student()
    s.trade(s.account())
    s.allow("trades")

    def withdraw(_: Any) -> Any:
        world.coach.privacy.set_consents(s.id, {"trades": False})
        return [("list_trades", {})]

    world.script.play([("list_trades", {})], withdraw, "Stopped.")
    m = s.ask("Trades", mode="performance")
    assert [x["state"] for x in m["data"]["steps"]] == ["done", "refused"]


def test_an_attachment_allows_that_record_only(world: World) -> None:  # noqa: F811
    s = world.student()
    acc = s.account()
    a, b = s.trade(acc), s.trade(acc)
    d = s.req("POST", "/attachments/describe", trade_file(a))
    assert d["label"].startswith("Trade SBX long") and any("Your plan" in x for x in d["shares"])
    assert world.script.requests == []  # describing sends nothing
    world.script.play([("get_trade_details", {"trade_id": a}),
                       ("get_trade_details", {"trade_id": b})], "Ok.")  # fmt: skip
    m = s.ask("Look", trade_file(a), mode="trade")
    assert [x["state"] for x in m["data"]["steps"]] == ["done", "refused"]
    assert m["data"]["refs"] == [] and m["data"]["known"][0]["id"] == a


def test_feelings_need_their_own_permission(world: World) -> None:  # noqa: F811
    s = world.student()
    acc = s.account()
    eid = s.trade(acc, plan={"reason": "Pullback", "emotion": "anxious"})
    s.req("PUT", f"/v1/journal/entries/{eid}/review",
          {"review": {"lesson": "Waited", "emotion_after": "fatigued"}})  # fmt: skip
    s.allow("trades", "journal")
    ask = [("get_trade_details", {"trade_id": eid}), ("get_journal_entries", {"trade_id": eid})]
    world.script.play([*ask], "Ok.")
    s.ask("Look", mode="performance")
    sent = world.script.everything()
    assert "Waited" in sent and "anxious" not in sent and "fatigued" not in sent
    s.allow("private_notes")
    world.script.play([*ask], "Ok.")
    s.ask("Look", mode="performance")
    assert "anxious" in world.script.everything()


def test_nothing_personal_about_the_account_leaves(world: World) -> None:  # noqa: F811
    s = world.student()
    s.account()
    s.allow("accounts", "chart", "learning")
    world.script.play([("get_account_summary", {}), ("get_academy_progress", {})], "Ok.")
    s.ask("Me?", mode="risk")
    world.script.play([("get_current_market_context", {}), ("get_visible_chart_data", {})], "Ok.")
    s.ask("Chart?", mode="chart")
    sent = world.script.everything()
    token = s.h["Authorization"][7:]
    assert s.id not in sent and token not in sent and "seed" not in sent.lower()


# ================================================================================ memory
def test_memory_is_proposed_confirmed_corrected_and_deleted(world: World) -> None:  # noqa: F811
    s = world.student()
    note = {"category": "goal", "content": "Wants to learn position sizing", "basis": "stated"}
    world.script.play([("propose_memory", note)], "Not allowed.")
    assert s.ask("Remember this")["data"]["steps"][0]["code"] == "permission"
    s.allow("memory")
    world.script.play([("propose_memory", note)], "Shall I remember that?")
    (card,) = s.ask("Remember this")["cards"]
    assert card["status"] == "open" and s.req("GET", "/memory")["memories"] == []
    s.req("POST", f"/cards/{card['id']}/decision", {"accept": True})
    s.req("POST", f"/cards/{card['id']}/decision", {"accept": True}, 409)  # only once
    (m,) = s.req("GET", "/memory")["memories"]
    assert m["source"] == "coach" and m["confirmed"]
    s.ask("Hello")
    assert "Wants to learn position sizing" in world.script.requests[-1].items[-1].text
    assert "position sizing" not in world.script.requests[-1].situation  # data, not instruction
    s.req("PATCH", f"/memory/{m['id']}", {"changes": {"content": "Knows position sizing"}})
    s.ask("Hello")
    assert "Knows position sizing" in world.script.requests[-1].items[-1].text
    s.req("PATCH", "/prefs", {"changes": {"memory_on": False}})
    s.ask("Hello", mode="risk")
    assert "Knows position" not in world.script.requests[-1].items[-1].text
    world.script.play([("propose_memory", note)], "Off.")
    assert s.ask("Remember")["data"]["steps"][0]["code"] == "permission"
    s.req("PATCH", "/prefs", {"changes": {"memory_on": True}})
    private = note | {"content": "Has an anxiety disorder diagnosis"}
    world.script.play([("propose_memory", private)], "No.")
    assert s.ask("Remember")["data"]["steps"][0]["code"] == "invalid"
    s.req("POST", "/memory", {"category": "goal", "content": "Second"})
    assert s.req("DELETE", f"/memory/{m['id']}")["deleted"] == 1
    assert s.req("DELETE", "/memory")["deleted"] == 1
    assert world.coach.store.rows("SELECT * FROM coach_memory") == []


def test_retention_deletes_old_conversations(world: World) -> None:  # noqa: F811
    s, keep = world.student(), world.student()
    s.ask("Old question")
    keep.ask("Old question")
    s.req("PATCH", "/prefs", {"changes": {"retention_days": 30}})
    s.req("PATCH", "/prefs", {"changes": {"retention_days": 7}}, 422)
    world.app.wall.advance(29 * 86_400_000)
    assert world.coach.clean_up() == 0
    world.app.wall.advance(2 * 86_400_000)
    assert world.coach.clean_up() == 1
    assert s.req("GET", "/conversations")["conversations"] == []
    assert len(keep.req("GET", "/conversations")["conversations"]) == 1


def test_onboarding_can_be_skipped_and_shapes_the_answer(world: World) -> None:  # noqa: F811
    s = world.student()
    assert s.req("GET", "/overview")["prefs"]["onboarding"] is None
    assert s.req("PUT", "/onboarding", {"changes": {}})["prefs"]["onboarding"] == {}
    s.req("PUT", "/onboarding", {"changes": {"income": 5}}, 422)
    s.req("PUT", "/onboarding", {"changes": {"experience": "new", "objectives": ["Learn risk"]}})
    s.req("PATCH", "/prefs", {"changes": {"style": "socratic", "depth": "advanced"}})
    s.ask("Hello")
    r = world.script.requests[-1]
    assert "one short question at a time" in r.situation and "Depth: advanced" in r.situation
    assert "Learn risk" in r.items[-1].text and "Learn risk" not in r.situation


# ================================================================================= plans
def test_plan_needs_your_yes_and_counts_only_later_trades(world: World) -> None:  # noqa: F811
    s = world.student()
    acc = s.account()
    for _ in range(3):
        s.trade(acc, stop=None)
    s.allow("trades")
    body = {"objective": "Use a stop in every trade", "measure": "stop_at_entry",
            "why": "Three trades had no stop", "trades": 5}  # fmt: skip
    world.script.play([("propose_improvement_plan", body)], "I proposed a plan.")
    (card,) = s.ask("What should I work on?", mode="development")["cards"]
    d = card["data"]
    assert (d["baseline"]["met"], d["baseline"]["of"], d["baseline"]["enough"]) == (0, 3, False)
    assert d["lesson"] == "stop-loss-take-profit" and d["challenge_title"]
    assert s.req("GET", "/plans")["plans"] == []  # a proposal does nothing
    got = s.req("POST", f"/cards/{card['id']}/decision",
                {"accept": True,
                 "changes": {"trades": 6, "objective": "A stop, always"}})  # fmt: skip
    pid = got["result"]["plan_id"]
    (p,) = s.req("GET", "/plans")["plans"]
    assert p["objective"] == "A stop, always" and p["trades"] == 6 and p["primary"]
    assert p["progress"]["state"] == "too_early" and p["progress"]["now"]["of"] == 0
    for i in range(6):
        s.trade(acc, stop=None if i == 0 else 30)
        p = s.req("GET", "/plans")["plans"][0]
        if i == 3:
            assert p["progress"]["state"] == "too_early"
        if i == 4:
            assert p["progress"]["state"] == "running"
    assert p["progress"]["state"] == "reached" and p["progress"]["now"]["pct"] == 83
    assert p["baseline"] == d["baseline"]  # never rewritten
    s.trade(acc, stop=None)
    again = s.req("GET", "/plans")["plans"][0]["progress"]["now"]
    assert again["of"] == 6  # the promised number of trades, not a moving one
    dup = {"plan": {"objective": "Same", "measure": "stop_at_entry"}}
    s.req("POST", "/plans", dup, 409)
    two = s.req("POST", "/plans", {"plan": {"objective": "Write plans",
                                            "measure": "plan_recorded"}})  # fmt: skip
    assert not two["primary"]
    s.req("PATCH", f"/plans/{two['id']}", {"end": "completed"}, 409)
    ch = s.req("PATCH", f"/plans/{two['id']}", {"changes": {"target_pct": 90}, "primary": True})
    assert ch["changes"] == 1 and ch["primary"]
    s.req("PATCH", f"/plans/{two['id']}", {"changes": {"measure": "exit_by_plan"}}, 422)
    done = s.req("PATCH", f"/plans/{pid}", {"end": "completed"})
    assert done["status"] == "completed" and done["progress"]["state"] == "reached"
    s.req("POST", "/plans", {"plan": {"objective": "x y", "measure": "profit"}}, 422)
    s.req("POST", "/plans", {"plan": {"objective": "x y", "measure": "plan_recorded",
                                      "lesson": "made-up"}}, 422)  # fmt: skip


def test_reviews_without_ai(world: World) -> None:  # noqa: F811
    s = world.student()
    r = s.req("POST", "/reviews", {"kind": "day", "ref": "2026-12-13"})
    assert r["trades"] == [] and "valid result" in r["summary"] and r["focus"] is None
    acc = s.account()
    s.trade(acc, stop=None)
    s.trade(acc, plan={"reason": "Pullback", "max_risk": "40"})
    r = s.req("POST", "/reviews", {"kind": "day", "ref": "2026-12-13"})
    stats = s.req("GET", "/v1/analytics/overview?period=all")
    assert len(r["trades"]) == 2 and "without AI" in r["engine"]
    assert json.dumps(r["stats"]["net"]) in json.dumps(stats)  # the same number as Analytics
    assert r["focus"]["measure"] == "stop_at_entry"
    w = s.req("POST", "/reviews", {"kind": "week", "ref": "2026-W50"})
    assert w["stats"]["trades"] == 2 and "Too few" in w["changes_note"]
    s.req("POST", "/reviews", {"kind": "week", "ref": "next"}, 422)
    h = s.req("GET", "/history")["reviews"]
    assert {x["kind"] for x in h} == {"day", "week"} and len(h) == 2  # refreshed, not doubled
    s.req("DELETE", "/reviews/week/2026-W50")
    assert len(s.req("GET", "/history")["reviews"]) == 1
    assert world.script.requests == []


def test_restart_marks_unfinished_answers(world: World) -> None:  # noqa: F811
    s = world.student()
    m = s.ask("Hello")
    st = world.coach.store
    st.execute("UPDATE coach_messages SET status = 'running', text = '' WHERE id = ?", (m["id"],))
    world.coach._after_restart()
    (_, a) = s.req("GET", f"/conversations/{s.req('GET', '/conversations')['conversations'][0]['id']}")["messages"]  # fmt: skip  # noqa: E501
    assert a["status"] == "failed" and a["data"]["error"]["code"] == "interrupted"


def test_long_conversations_are_shortened_by_a_rule(fake_wall: FakeWall) -> None:
    cs = CoachSettings(max_context_chars=300, per_minute=100)
    for w in build(fake_wall, Script(), coach=cs):
        s = w.student()
        cid = s.open()
        for i in range(6):
            w.script.play([("search_academy_content", {"query": "stop loss"})],
                          f"Answer {i} " + "word " * 20
                          + "[[lesson:stop-loss-take-profit]]")  # fmt: skip
            s.ask(f"Question {i}", cid=cid)
        first = w.script.requests[0]
        texts = [x.text for x in first.items]
        assert len(texts) <= 5 and "Question 0" in texts[-1] and "Question 0" not in texts[0]
        assert "Lesson: " in texts[-1]  # which records were used is kept
        _ = chart_file
