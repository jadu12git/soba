"""Profiles, the follow graph, blocking, muting, feeds, search, posts, comments, reactions."""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor

import pytest

from soba.community import catalog as cat
from soba.community import safety
from soba.community.feeds import score
from tests.communitykit import DAY, HOUR, Kit, Person, kit, png, running  # noqa: F401


# ================================================================================ profiles
def test_nothing_exists_before_joining(kit: Kit) -> None:  # noqa: F811
    guest = Person(kit, "Guest", joined=False)
    me = guest.get("/me")
    assert me["joined"] is False
    # Reading is open, writing isn't.
    assert guest.get("/feed/latest")["items"]
    assert guest.write(status=403)["code"] == "not_joined"
    assert guest.post("/me", {"username": "x_ok", "guidelines": 99}, 422)["code"] == "guidelines"
    assert guest.post("/me", {"guidelines": 1}, 422)["code"] == "username"
    for bad in ("soba_staff", "admin1", "a b", "<b>x</b>"):
        guest.post("/me", {"username": bad, "guidelines": 1}, 422)


def test_empty_community_is_honest(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    items = ana.get("/feed/discover")["items"]
    assert items and all(p["author"]["official"] for p in items)
    assert all(not p["reactions"] and not p["comments"] for p in items)
    x = ana.get("/explore")
    assert x["ideas"] == x["strategies"] == x["people"] == x["events"] == []
    assert all(g["official"] and g["members"] == 1 for g in x["groups"])
    assert len(x["prompts"]) >= 3
    p = ana.get("/people/soba")
    assert p["official"] and p["followers"] == 0


def test_profile_shows_only_what_is_authorized(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    ana.trade()
    ana.patch("/me", {"bio": "Learning **slowly**.", "interests": ["risk-management"],
                      "level": "learning"})  # fmt: skip
    p = ben.get(f"/people/{ana.handle}")
    assert p["bio"] == "Learning **slowly**." and p["sections"] == ["overview"]
    raw = kit.client.get(f"/v1/community/people/{ana.handle}", headers=ben.h).text
    assert ana.id not in raw and "balance" not in raw and "email" not in raw
    assert not re.search(r"net_pnl|account_id", raw)
    # The preview comes from the same code as the real page.
    mine = ana.get("/me/preview")
    assert {k: v for k, v in mine.items() if k not in ("me", "relation")} == {
        k: v for k, v in p.items() if k not in ("me", "relation")
    }
    ana.patch("/me", {"restricted": True})
    p = ben.get(f"/people/{ana.handle}")
    assert p["open"] is False and "bio" not in p
    for bad in ({"display_name": "SOBA Support"}, {"bio": "Join my VIP signals group"},
                {"interests": ["nope"]}, {"privacy": {"messages": "aliens"}},
                {"level": "millionaire"}):  # fmt: skip
        ana.patch("/me", bad, 422)


def test_restricted_profile_needs_approval(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    post = ana.write("Only for people I approve")["id"]
    assert post in ben.ids()
    ana.patch("/me", {"restricted": True})
    # Gone from every surface at once.
    assert post not in ben.ids()
    ben.get(f"/posts/{post}", 404)
    assert not ben.get("/search?q=approve")["posts"]
    assert ben.follow(ana)["follow"] == "requested"
    assert ben.follow(ana)["follow"] == "requested"  # asking twice changes nothing
    ben.get(f"/posts/{post}", 404)
    assert [x["handle"] for x in ana.get(f"/people/{ana.handle}/requests")["items"]] == [ben.handle]
    ben.get(f"/people/{ana.handle}/requests", 403)
    ana.put(f"/people/{ben.handle}/follower", {"on": True})
    assert post in ben.ids() and post in ben.ids("following")
    ana.put(f"/people/{ben.handle}/follower", {"on": False})
    ben.get(f"/posts/{post}", 404)


def test_follow_counts_and_feed(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    post = ana.write()["id"]
    assert ben.ids("following") == []
    for _ in range(3):
        assert ben.follow(ana)["follow"] == "active"
    p = ben.get(f"/people/{ana.handle}")
    assert p["followers"] == 1 and p["relation"]["follow"] == "active"
    assert ben.ids("following") == [post]
    assert ben.get(f"/people/{ana.handle}/followers")["items"][0]["handle"] == ben.handle
    assert ana.get("/notifications")["items"][0]["kind"] == "follow"
    ben.follow(ana, False)
    assert ben.ids("following") == [] and ben.get(f"/people/{ana.handle}")["followers"] == 0
    assert ana.put(f"/people/{ana.handle}/follow", {"on": True}, 422)["code"] == "yourself"


def test_blocking_works_both_ways_everywhere(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    ben.follow(ana)
    a, b = ana.write("From Ana")["id"], ben.write("From Ben")["id"]
    c = cem.write("From Cem")["id"]
    ben.say(c, "I think the range matters most here.")
    ana.block(ben)
    for me, other, post in ((ana, ben, b), (ben, ana, a)):
        assert post not in me.ids()
        me.get(f"/posts/{post}", 404)
        me.get(f"/people/{other.handle}", 404)
        assert not me.get(f"/search?q={other.name}")["people"]
        me.put(f"/people/{other.handle}/follow", {"on": True}, 404)
        me.say(post, "Hello there, can you see this?", 404)
    assert ana.get(f"/people/{ana.handle}/followers")["items"] == []
    (gone,) = ana.get(f"/posts/{c}/comments")["items"] or [{"gone": "unavailable"}]
    assert gone["gone"] == "unavailable" and "body" not in gone
    # A mention of somebody who blocked you reaches nobody.
    ben.write("Mention", f"What do you think, @{ana.name}?")
    assert all(n["kind"] != "mention" for n in ana.get("/notifications")["items"])
    ana.block(ben, False)
    assert b in ana.ids()


def test_muting_only_thins_out_lists(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    post = ben.write(tags=["psychology"])["id"]
    for kind, ref in (("user", ben.handle), ("post", post), ("tag", "psychology")):
        got = ana.put("/me/mutes", {"kind": kind, "ref": ref, "on": True})["items"]
        assert got[0]["kind"] == kind and ben.id not in str(got)
        assert post not in ana.ids() and post not in ana.ids("discover")
        assert ana.get(f"/posts/{post}")["id"] == post
        ana.put("/me/mutes", {"kind": kind, "ref": ref, "on": False})
        assert post in ana.ids()


# =================================================================================== posts
def test_post_lifecycle(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    p = ana.write("Stops", "A stop is a decision.", tags=["risk-management"], symbol="SBX")
    pid = p["id"]
    ben.put(f"/posts/{pid}/saved", {"on": True})
    e = ana.patch(f"/posts/{pid}", {"title": "Stops", "body": "A stop is a decision made early.",
                                    "tags": ["risk-management"]})  # fmt: skip
    assert e["edited_at"] and e["revisions"][0]["body"] == "A stop is a decision."
    assert ben.get(f"/posts/{pid}")["revisions"]  # readers can see that it was changed
    ben.patch(f"/posts/{pid}", {"title": "Mine now"}, 404)
    ben.delete(f"/posts/{pid}", 404)
    ben.say(pid, "That helped me a lot, thank you.")
    ana.put(f"/posts/{pid}/archive", {"on": True})
    ben.get(f"/posts/{pid}", 404)
    assert ana.get(f"/posts/{pid}")["status"] == "archived"
    ana.put(f"/posts/{pid}/archive", {"on": False})
    assert ben.get(f"/posts/{pid}")["comments"] == 1
    ana.delete(f"/posts/{pid}")
    for who in (ana, ben):
        who.get(f"/posts/{pid}", 404)
        assert pid not in who.ids() and not who.get("/search?q=decision")["posts"]
    s = ben.get("/saved")
    assert s["items"] == [] and s["unavailable"] == 0
    assert ana.get("/notifications")["items"] == []
    row = kit.svc.db.row("SELECT * FROM posts WHERE id = ?", pid)
    assert row is not None and row["body"] == "" and row["title"] == ""


def test_post_validation(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    for bad, code in (
        ({"title": " "}, "invalid"), ({"type": "signal"}, "unknown_type"),
        ({"tags": ["to-the-moon"]}, "unknown_tag"), ({"symbol": "AAPL"}, "unknown_instrument"),
        ({"lesson_id": "invented"}, "unknown_lesson"), ({"type": "idea"}, "needs_attachment"),
        ({"type": "trade"}, "needs_attachment"), ({"type": "achievement"}, "needs_attachment"),
        ({"type": "poll", "options": ["one"]}, "poll_options"),
        ({"type": "poll", "options": ["a", "A"]}, "poll_options"),
        ({"attachments": ["att_0000"]}, "unknown_attachment"), ({"audience": "group"}, "audience"),
        ({"fields": {"profit": "1"}}, "unknown_field"), ({"title": "x" * 200}, "invalid"),
        ({"announcement": True}, "announcement"),
    ):  # fmt: skip
        assert ana.write(status=422, **bad)["code"] == code, bad
    assert ana.write(status=422, author="somebody")["code"] == "invalid_request"


def test_retries_and_duplicates(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    body = {"type": "discussion", "title": "Once", "body": "This must exist only one time."}
    key = {"Idempotency-Key": "k1"}
    a = ana.post("/posts", body, 201, **key)
    assert ana.post("/posts", body, 201, **key)["id"] == a["id"]
    assert ana.post("/posts", body, 409)["code"] == "duplicate"
    assert ben.ids().count(a["id"]) == 1
    for _ in range(3):
        assert ben.react(a["id"])["reactions"] == {"helpful": 1}
    assert ben.react(a["id"], "thanks")["reactions"] == {"thanks": 1}
    assert ben.react(a["id"], None)["reactions"] == {}
    assert ana.react(a["id"], status=422)["code"] == "own"
    c = {"body": "The same comment sent twice by a bad connection."}
    x = ben.post(f"/posts/{a['id']}/comments", c, 201, **key)
    assert ben.post(f"/posts/{a['id']}/comments", c, 201, **key)["id"] == x["id"]
    assert ben.post(f"/posts/{a['id']}/comments", c, 409)["code"] == "duplicate"
    assert ben.get(f"/posts/{a['id']}")["comments"] == 1


def test_the_same_request_at_the_same_moment(kit: Kit) -> None:  # noqa: F811
    """A double click must not end in "community unavailable" for the slower request."""
    ana = kit.person("Ana")
    for n in range(5):
        body = {"type": "discussion", "title": "Once", "body": f"Sent four times at once, {n}."}
        with ThreadPoolExecutor(4) as pool:
            sent = [pool.submit(ana.post, "/posts", body, 201, **{"Idempotency-Key": f"same-{n}"})
                    for _ in range(4)]  # fmt: skip
        assert len({x.result()["id"] for x in sent}) == 1
        assert ana.ids().count(sent[0].result()["id"]) == 1


def test_audience(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    ben.follow(ana)
    pid = ana.write(audience="followers")["id"]
    assert pid in ben.ids() and pid not in cem.ids()
    cem.get(f"/posts/{pid}", 404)
    ana.put(f"/posts/{pid}/audience", {"audience": "private"})
    ben.get(f"/posts/{pid}", 404)
    assert ana.get(f"/posts/{pid}")["audience"] == "private"
    ana.put(f"/posts/{pid}/audience", {"audience": "public"})
    assert pid in cem.ids()


def test_drafts_are_private_and_survive(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    att = ana.chart()["id"]
    d = ana.put("/drafts", {"data": {"type": "idea", "title": "Half", "attachments": [att]}})
    (got,) = ana.get("/drafts")["items"]
    assert got["data"]["title"] == "Half" and got["data"]["attachment_data"][0]["id"] == att
    assert ben.get("/drafts")["items"] == []
    ben.put("/drafts", {"id": d["id"], "data": {}}, 404)
    kit.later(5 * DAY)
    kit.svc.clean()  # a chart in a draft isn't thrown away
    p = ana.write("Done", type="idea", attachments=[att], draft_id=d["id"])
    assert p["attachments"] and ana.get("/drafts")["items"] == []


def test_poll(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    pid = ana.write("What is a spread?", type="poll", options=["Bid minus ask", "Ask minus bid"])[
        "id"
    ]
    assert ben.get(f"/posts/{pid}")["poll"]["options"][0]["votes"] is None  # vote first
    ben.put(f"/posts/{pid}/vote", {"option": 0})
    p = ben.put(f"/posts/{pid}/vote", {"option": 1})["poll"]
    assert p["total"] == 1 and [o["votes"] for o in p["options"]] == [0, 1]
    ben.put(f"/posts/{pid}/vote", {"option": 5}, 422)


# ================================================================================ discussion
def test_question_threads_and_accepted_answer(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    kit.later(2 * DAY)
    q = ana.write("Why did my stop fill lower?", type="question", tags=["beginner"])["id"]
    a = ben.say(q, "Because a stop becomes a market order when its price is reached.")
    b = cem.say(q, "It is random.")
    r = ana.say(q, "So it takes the next price?", parent_id=a["id"])
    deep = ben.say(q, "Yes, the next one that is available.", parent_id=r["id"])
    deep = ana.say(q, "Thank you, that is clear now.", parent_id=deep["id"])
    assert deep["depth"] == 3
    deeper = cem.say(q, "I learned that too.", parent_id=deep["id"])
    assert deeper["depth"] == 3 and deeper["root_id"] == a["id"]
    cem.put(f"/comments/{a['id']}/reaction", {"reaction": "helpful"})
    got = ana.get(f"/posts/{q}/comments?sort=helpful")["items"]
    assert [c["id"] for c in got if c["depth"] == 0] == [a["id"], b["id"]]
    assert got[0]["reactions"] == {"helpful": 1}
    order = [c["id"] for c in ana.get(f"/posts/{q}/comments?sort=latest")["items"]
             if c["depth"] == 0]  # fmt: skip
    assert order == [b["id"], a["id"]]
    ben.put(f"/posts/{q}/accepted", {"comment_id": a["id"]}, 404)
    p = ana.put(f"/posts/{q}/accepted", {"comment_id": a["id"]})
    assert p["accepted"] == a["id"] and p["resolved"]
    assert q not in [x["id"] for x in ana.get("/explore")["unanswered"]]
    rep = cem.get(f"/people/{ben.handle}")
    assert rep["reputation"]["total"] == 2 + 5 and "contributions" in rep["sections"]
    assert "first-answer" in [x["id"] for x in rep["achievements"]]
    # Deleting keeps the thread and shows none of the words.
    ben.delete(f"/comments/{a['id']}")
    top = ana.get(f"/posts/{q}/comments")["items"][0]
    assert top["gone"] == "deleted" and "body" not in top
    p = ana.get(f"/posts/{q}")
    assert p["accepted"] is None and p["comments"] == 5
    assert "market order" not in str(kit.svc.db.rows("SELECT body FROM comments"))
    assert cem.get(f"/people/{ben.handle}")["reputation"]["total"] == 0


def test_comment_rules(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    p = ana.write()["id"]
    c = ben.say(p, "First version of my words.")
    e = ben.patch(f"/comments/{c['id']}", {"body": "Second version of my words."})
    assert e["edited_at"] and e["body"].startswith("Second")
    ana.patch(f"/comments/{c['id']}", {"body": "Changed by somebody else"}, 404)
    ana.delete(f"/comments/{c['id']}", 404)
    ben.say(p, " ", 422)
    ben.say(p, "Structured review on something that is not an idea.", 422, review="risk")
    ben.say(p, "Answer to nothing", 409, parent_id="com_0000")
    idea = ana.idea()["id"]
    ben.say(idea, "Too short", 422, review="risk")
    r = ben.say(idea, "The range is wide, so a stop below it risks a lot of points.", review="risk")
    assert r["review"] == "risk"
    ana.say(idea, "I review my own idea and I find it really excellent.", 422, review="clarity")


def test_comment_pages(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    p = ana.write()["id"]
    all_ids = [ben.say(p, f"Point number {i} about risk.")["id"] for i in range(23)]
    a = ana.get(f"/posts/{p}/comments?sort=oldest")
    b = ana.get(f"/posts/{p}/comments?sort=oldest&cursor={a['next']}")
    assert [c["id"] for c in a["items"] + b["items"]] == all_ids and b["next"] is None


def test_mentions_and_notifications(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    p = ana.write("Hello", f"What do you think, @{ben.name}?")["id"]
    (n,) = ben.get("/notifications")["items"]
    assert n["kind"] == "mention" and n["target"]["id"] == p
    ben.say(p, "I would wait for a close above it.")
    cem.say(p, "I agree with waiting for the close.")
    got = ana.get("/notifications")
    assert got["unread"] == 1 and got["items"][0]["count"] == 2  # one line for both
    ana.post("/notifications/read", {}, 200)
    assert ana.get("/me")["unread"]["notifications"] == 0
    ana.put("/me/notifications", {"comment": False, "moderation": False})
    cem.say(p, "One more thing about this chart.")
    assert ana.get("/notifications")["unread"] == 0
    assert ana.get("/me")["notify"]["moderation"] is True  # can't be turned off
    ben.patch("/me", {"privacy": {"mentions": "nobody"}})
    ana.write("Again", f"And you, @{ben.name}?")
    assert len(ben.get("/notifications")["items"]) == 1
    names = " ".join(f"@somebody{i}" for i in range(6))
    assert ana.write("Mass", names, 422)["code"] == "too_many_mentions"


# ==================================================================================== feeds
def test_cursor_pagination_has_no_gaps(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    mine = []
    for i in range(12):
        mine.append(ana.write(f"Post {i}")["id"])
        if i % 3 == 0:
            kit.later(1000)
    seen, cursor = [], ""
    while cursor is not None:
        r = ben.get(f"/feed/latest?limit=5{cursor and '&cursor=' + cursor}")
        seen += [p["id"] for p in r["items"]]
        cursor = r["next"]
        if len(seen) == 5:
            ana.write("Comes in between")
    assert len(seen) == len(set(seen)) and set(mine) <= set(seen)
    seen, cursor = [], ""
    while cursor is not None:
        r = ben.get(f"/feed/discover?limit=4{cursor and '&cursor=' + cursor}")
        seen += [p["id"] for p in r["items"]]
        cursor = r["next"]
    assert len(seen) == len(set(seen)) and set(mine) <= set(seen)
    ben.get("/feed/latest?cursor=nonsense", 422)
    ben.get("/feed/secret", 404)


def test_ranking_formula() -> None:
    base = {"age": 0, "followed": False, "tags": [], "instrument": False, "good": 0, "talkers": 0,
            "quality": False, "unanswered": False, "beginner": False}  # fmt: skip
    assert score(base)[0] == 40
    assert score(base | {"age": 72 * HOUR})[0] == 20
    assert score(base | {"good": 1})[0] == 50 and score(base | {"good": 10_000})[0] == 70
    assert score(base | {"tags": ["a", "b", "c"]})[0] == 52
    s, why = score(base | {"followed": True, "beginner": True})
    assert s == 67 and why[0] == "New" and "beginners" in why[1]


def test_ranking_ignores_likes_and_profit(kit: Kit) -> None:  # noqa: F811
    ana, ben, cem = kit.person("Ana"), kit.person("Ben"), kit.person("Cem")
    liked = ana.write("Huge win of $90,000 today", "Look at this enormous result!")["id"]
    lesson = ben.write("What a losing trade taught me", type="lesson",
                       fields={"learned": "I moved my stop."})["id"]  # fmt: skip
    for _ in range(4):
        kit.person("Fan").react(liked, "like")
    cem.react(lesson)
    items = cem.get("/feed/discover")["items"]
    order = [p["id"] for p in items]
    assert order.index(lesson) < order.index(liked)
    p = next(p for p in items if p["id"] == lesson)
    assert any("helpful" in w for w in p["why"])
    assert next(p for p in items if p["id"] == liked)["money_note"]  # typed amounts aren't verified


def test_search_filters_and_access(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    a = ana.write("Reading candles", "Wicks show rejected prices.", tags=["price-action"],
                  symbol="SBX", tf="5m")["id"]  # fmt: skip
    secret = ana.write("Private wicks", "Only mine.", audience="private")["id"]
    kit.later(HOUR)

    def found(q: str) -> list[str]:
        return [p["id"] for p in ben.get(f"/search?{q}")["posts"]]

    assert found("q=wick") == [a] and found("q=candle rejected") == [a]
    assert found("q=wick&tag=price-action&symbol=SBX&tf=5m") == [a]
    assert found("q=wick&tag=psychology") == [] and found("q=wick&symbol=ARCZEN") == []
    assert found(f"q=wick&author={ana.handle}") == [a]
    assert found(f"q=wick&since={kit.wall()}") == [] and found("q=wick&verified=true") == []
    assert secret not in found("q=private")
    for odd in ('q="', "q=*", "q=a AND", "q=%27;DROP TABLE posts", "q=NEAR(", "q=%25"):
        ben.get(f"/search?{odd}")
    r = ben.get(f"/search?q={ana.name[:5]}")
    assert ana.handle in [p["handle"] for p in r["people"]]
    assert ben.get("/search?q=risk")["tags"] and ben.get("/search?q=candle")["lessons"]


def test_saved_collections(kit: Kit) -> None:  # noqa: F811
    ana, ben = kit.person("Ana"), kit.person("Ben")
    p = ana.write()["id"]
    c = ben.post("/collections", {"name": "Risk Management"})
    ben.post("/collections", {"name": "Risk Management"}, 409)
    ben.put(f"/posts/{p}/saved", {"on": True, "collection": c["id"]})
    ana.put(f"/posts/{p}/saved", {"on": True, "collection": c["id"]}, 404)
    assert [x["id"] for x in ben.get(f"/saved?collection={c['id']}")["items"]] == [p]
    ana.get(f"/saved?collection={c['id']}", 404)
    ben.patch(f"/collections/{c['id']}", {"name": "Risk"})
    ben.delete(f"/collections/{c['id']}")
    assert ben.get("/saved")["items"][0]["id"] == p  # still saved, without a collection
    ana.put(f"/posts/{p}/audience", {"audience": "private"})
    s = ben.get("/saved")
    assert s["items"] == [] and s["unavailable"] == 1
    ben.put(f"/posts/{p}/saved", {"on": False})
    assert ben.get("/saved")["unavailable"] == 0


# =================================================================================== safety
@pytest.mark.parametrize("text", [
    "Join my VIP signals group", "Guaranteed profits every week", "100% win rate strategy",
    "I will manage your account for a small fee", "Double your money in a week",
    "DM me to earn daily profits", "Risk-free returns with this system",
    "GUARANTEED\u200b returns", "Let's all pump SBX together", "I am a licensed financial advisor",
])  # fmt: skip
def test_offers_are_held(text: str) -> None:
    assert safety.check(text).hold is not None


@pytest.mark.parametrize("text", [
    "Nobody can guarantee profits.", "There are no guaranteed returns in trading.",
    "Avoid anybody who offers paid signals.", "The signal line of the MACD crossed.",
    "I made a profit of $200 and then lost it.", "Is a 60% win rate good?",
    "I manage my account with a fixed risk.", "Never trust a risk-free profit.",
    "How do I manage risk without a stop?", "You can't lose more than your balance here.",
])  # fmt: skip
def test_ordinary_talk_is_not_held(text: str) -> None:
    assert safety.check(text).hold is None


@pytest.mark.parametrize("text", [
    "http://example.com", "javascript:alert(1)", "https://user@evil.com", "https://127.0.0.1/x",
    "https://xn--80ak6aa92e.com", "https://bit.ly/abc", "https://example.com:8080",
    "https://localhost/admin", "www.example.com", "Send me your password please",
    "Confirm your login token here", "https://\u0430pple.com",
])  # fmt: skip
def test_dangerous_text_is_refused(text: str) -> None:
    with pytest.raises(Exception, match=r"."):
        safety.check(text)


def test_links_are_limited_for_new_people(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    two = "Read https://example.com/a and https://example.org/b"
    assert ana.write("Links", two, 422)["code"] == "too_many_links"
    kit.later(cat.NEW_MS)
    ana.write("Links", two)


def test_html_is_stored_as_text(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    evil = "<script>alert(1)</script><img src=x onerror=alert(2)>"
    p = ana.write("Title <b>x</b>", evil)
    assert p["body"] == evil  # the page escapes it; tests/js/community.test.mjs checks that
    r = kit.client.get(f"/v1/community/posts/{p['id']}", headers=ana.h)
    assert r.headers["content-type"].startswith("application/json")


def test_speed_limits(kit: Kit) -> None:  # noqa: F811
    kit.fresh(rate_factor=1)
    ana = kit.person()
    for _ in range(3):
        ana.write()
    assert ana.write(status=429)["code"] == "slow_down"
    kit.later(11 * 60_000)
    ana.write()
    people = [kit.person("P") for _ in range(11)]
    for p in people[:10]:
        ana.follow(p)
    assert ana.put(f"/people/{people[10].handle}/follow", {"on": True}, 429)["code"] == "slow_down"


# ==================================================================================== media
def test_pictures_are_redrawn_and_private(kit: Kit) -> None:  # noqa: F811
    from PIL import Image

    ana, ben = kit.person("Ana"), kit.person("Ben")
    ex = Image.Exif()
    ex[0x010E] = "secret location"
    m = ana.picture(raw=png((2000, 1000), "JPEG", exif=ex))
    assert (m["width"], m["height"]) == (1600, 800)
    r = kit.client.get(f"/v1/community/media/{m['id']}", headers=ana.h)
    assert r.content[:4] == b"RIFF" and b"secret location" not in r.content
    assert r.headers["cache-control"] == "no-store" and r.headers["content-type"] == "image/webp"
    assert r.headers["x-content-type-options"] == "nosniff"
    ben.get(f"/media/{m['id']}", 404)  # not published yet
    assert kit.client.get(f"/v1/community/media/{m['id']}").status_code == 401
    ana.post("/attachments/image", {"ref": m["id"], "alt": ""}, 422)
    ben.post("/attachments/image", {"ref": m["id"], "alt": "Not mine"}, 404)
    a = ana.post("/attachments/image", {"ref": m["id"], "alt": "A chart with a range"})
    assert a["verified"] is False and "has not checked" in a["data"]["source"]
    p = ana.write(attachments=[a["id"]])["id"]
    ben.get(f"/media/{m['id']}")
    ben.get(f"/media/{m['id']}?thumb=true")
    ana.put(f"/posts/{p}/audience", {"audience": "private"})
    ben.get(f"/media/{m['id']}", 404)
    ana.delete(f"/posts/{p}")
    ana.get(f"/media/{m['id']}", 404)


@pytest.mark.parametrize("raw", [
    b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
    b"MZ\x90\x00 not a picture", b"\x89PNG\r\n\x1a\n broken", b"GIF89a" + b"\0" * 50,
    b"<html><script>1</script></html>", png((4, 4)),
])  # fmt: skip
def test_bad_uploads(kit: Kit, raw: bytes) -> None:  # noqa: F811
    kit.person().picture(raw=raw, status=422)


def test_oversized_uploads(kit: Kit) -> None:  # noqa: F811
    ana = kit.person()
    ana.picture(raw=b"\x89PNG" + b"\0" * (7 * 1024 * 1024), status=413)
    ana.picture(raw=png((8001, 10)), status=422)
    ana.picture(raw=png((6000, 6000)), status=422)
