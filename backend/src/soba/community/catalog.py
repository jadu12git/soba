"""Everything fixed about the community: post types, topics, limits, permissions, guidelines.

The interface gets this through ``GET /v1/community/catalog``, so texts and rules exist once.
"""

from __future__ import annotations

from typing import Any

GUIDELINES_VERSION = 1
DAY = 86_400_000
HOUR = 3_600_000
MINUTE = 60_000

# The fields of each post type: key -> (label, hint). None of them is mandatory.
IDEA = {
    "structure": ("Market structure", "What do the swings show? Rising, falling, sideways?"),
    "observations": ("What I see", "Facts on the chart that support your view."),
    "thesis": ("My interpretation", "What do you think this could mean, and why?"),
    "alternative": ("Another way to read it", "What would somebody who disagrees say?"),
    "invalidation": ("What would prove me wrong", "Which price or event would end this idea?"),
    "explanation": ("What others can learn", "Which concept does this chart show?"),
}
LESSON = {
    "happened": ("What happened?", ""),
    "reasoning": ("What was my original reasoning?", ""),
    "well": ("What did I do well?", ""),
    "improve": ("What could I improve?", ""),
    "learned": ("What did I learn?", ""),
    "next": ("What will I practice next?", ""),
}
TRADE = {
    "plan": ("The plan", "What did you want to do before you entered?"),
    "process": ("Did I follow it?", "What did you do as planned, and what not?"),
    "learned": ("What I learned", ""),
}
STRATEGY = {
    "limitations": ("Known limitations", "When does this not work?"),
    "notes": ("Educational notes", ""),
}
TYPES: dict[str, dict[str, Any]] = {
    "discussion": {"name": "Discussion", "icon": "talk", "title": True, "fields": {},
                   "hint": "Talk about a concept or an experience.", "attach": ["image", "chart"]},
    "idea": {"name": "Chart idea", "icon": "chart", "title": True, "fields": IDEA,
             "hint": "Explain how you read a chart. It is an analysis to discuss, not a signal.",
             "attach": ["chart", "image"], "needs": "chart"},
    "education": {"name": "Explanation", "icon": "book", "title": True, "fields": {},
                  "hint": "Teach one concept in your own words.",
                  "attach": ["image", "chart", "strategy"]},
    "question": {"name": "Question", "icon": "help", "title": True, "fields": {},
                 "hint": "Ask one clear question. Every level is welcome.",
                 "attach": ["chart", "image"]},
    "trade": {"name": "Trade review", "icon": "check", "title": True, "fields": TRADE,
              "hint": "Go through one finished simulated trade.",
              "attach": ["trade", "chart", "image"], "needs": "trade"},
    "strategy": {"name": "Strategy", "icon": "list", "title": True, "fields": STRATEGY,
                 "hint": "Share a setup from your playbook. You choose which parts.",
                 "attach": ["strategy", "chart", "image"]},
    "lesson": {"name": "Lesson learned", "icon": "bulb", "title": True, "fields": LESSON,
               "hint": "What a trade or a decision taught you. A loss is as welcome as a win.",
               "attach": ["trade", "chart", "image"]},
    "achievement": {"name": "Achievement", "icon": "medal", "title": True, "fields": {},
                    "hint": "Something you completed in the Academy, a challenge or a competition.",
                    "attach": ["achievement", "challenge", "competition", "performance"],
                    "needs": "record"},
    "poll": {"name": "Poll", "icon": "poll", "title": True, "fields": {},
             "hint": "A learning question with 2 to 6 answers.", "attach": ["image", "chart"]},
    "challenge": {"name": "Challenge talk", "icon": "target", "title": True, "fields": {},
                  "hint": "Discuss a finished challenge or competition.",
                  "attach": ["challenge", "competition", "image"]},
}  # fmt: skip
EDUCATIONAL = ("education", "question", "lesson", "idea", "trade")
RESTRICTED_TYPES = ("idea", "question", "trade", "strategy", "poll")  # closed during a competition

# id -> (name, about, academy search word). Topics are fixed ids, not free text.
TAGS: dict[str, tuple[str, str]] = {
    "market-structure": ("Market structure", "Swings, trends, ranges and levels."),
    "risk-management": ("Risk management", "Position size, stops and limits."),
    "technical-analysis": ("Technical analysis", "Reading charts as a whole."),
    "psychology": ("Trading psychology", "Emotions, habits and decisions."),
    "price-action": ("Price action", "What candles show without indicators."),
    "forex": ("Forex", "Simulated currency pairs."),
    "commodities": ("Commodities", "Simulated gold, oil and other goods."),
    "crypto": ("Crypto", "Simulated digital coins."),
    "indices": ("Indices and stocks", "Simulated indices and shares."),
    "indicators": ("Indicators", "What an indicator calculates and how to read it."),
    "order-types": ("Orders and execution", "Market, limit and stop orders, spread, slippage."),
    "strategy-testing": ("Strategy development", "Rules, samples and honest testing."),
    "journaling": ("Journaling", "Writing down and reviewing decisions."),
    "beginner": ("Beginner questions", "Foundations. No question is too simple."),
    "academy": ("Academy", "Lessons and how they connect."),
    "challenges": ("Challenges and competitions", "Preparation and reviews after the end."),
}
REACTIONS = {
    "like": "Like",
    "helpful": "Helpful",
    "insightful": "Insightful",
    "thanks": "Thanks",
}
REVIEW_TOPICS = {
    "structure": "Market structure",
    "evidence": "Supporting evidence",
    "alternative": "Alternative interpretation",
    "risk": "Risk considerations",
    "invalidation": "What would prove it wrong",
    "indicators": "Indicator interpretation",
    "clarity": "Clarity of the explanation",
}
UPDATE_KINDS = {
    "observation": "Market observation",
    "revised": "Revised interpretation",
    "invalidated": "Original idea invalidated",
    "lessons": "Lessons learned",
    "final": "Final review",
}
LEVELS = {
    "": "Not shown",
    "learning": "Learning the basics",
    "practising": "Practising regularly",
    "experienced": "Experienced with simulated trading",
}
STYLES = {
    "scalping": "Very short term",
    "intraday": "Within a day",
    "swing": "Several days",
    "position": "Long term",
    "undecided": "Still finding out",
}
PEER = {
    "learn": "I want to learn from others",
    "groups": "I would like to join study groups",
    "review": "I like to review chart ideas",
    "explain": "I like to explain concepts",
    "share": "I like to share learning resources",
}

# -------------------------------------------------------------------------------------- limits
LIMITS = {
    "title": 140, "body": 10_000, "field": 3_000, "comment": 4_000, "message": 2_000,
    "bio": 600, "display_name": 40, "tags": 5, "attachments": 6, "images": 4, "mentions": 5,
    "poll_options": 6, "links": 5, "links_new": 1, "drafts": 30, "collections": 50,
    "group_name": 60, "group_text": 3_000, "groups_owned": 10, "chart_bars": 500, "drawings": 40,
    "indicators": 12, "annotations": 20, "depth": 3, "report": 1_000, "appeal": 2_000,
    "group_members": 500, "room_notes": 40,
}  # fmt: skip
NEW_MS = 3 * DAY  # links and speed are limited this long after joining
# action -> ((count, window), ...). ``new`` applies to people who joined less than NEW_MS ago.
RATES: dict[str, dict[str, tuple[tuple[int, int], ...]]] = {
    "post": {"normal": ((5, 10 * MINUTE), (30, DAY)), "new": ((3, 10 * MINUTE), (10, DAY))},
    "comment": {"normal": ((12, MINUTE), (300, DAY)), "new": ((6, MINUTE), (80, DAY))},
    "reaction": {"normal": ((60, MINUTE), (1000, DAY)), "new": ((30, MINUTE), (300, DAY))},
    "follow": {"normal": ((20, 10 * MINUTE), (150, DAY)), "new": ((10, 10 * MINUTE), (40, DAY))},
    "message": {"normal": ((30, MINUTE), (500, DAY)), "new": ((10, MINUTE), (100, DAY))},
    "request": {"normal": ((10, DAY),), "new": ((3, DAY),)},
    "invite": {"normal": ((30, DAY),), "new": ((10, DAY),)},
    "report": {"normal": ((10, HOUR), (30, DAY)), "new": ((5, HOUR), (15, DAY))},
    "group": {"normal": ((3, DAY),), "new": ((1, DAY),)},
    "event": {"normal": ((10, DAY),), "new": ((3, DAY),)},
    "media": {"normal": ((20, HOUR), (60, DAY)), "new": ((8, HOUR), (20, DAY))},
    "chart": {"normal": ((30, HOUR), (150, DAY)), "new": ((15, HOUR), (50, DAY))},
    "note": {"normal": ((10, MINUTE), (200, DAY)), "new": ((6, MINUTE), (100, DAY))},
}

# --------------------------------------------------------------------------------- permissions
ROLES = ("member", "moderator", "admin", "owner")  # from few to many permissions
PERMISSIONS: dict[str, tuple[str, str]] = {
    # permission: (lowest role, what it is)
    "post": ("member", "Write posts and comments"),
    "invite": ("moderator", "Invite people"),
    "moderate": ("moderator", "Remove posts and comments from the group"),
    "pin": ("moderator", "Pin posts"),
    "approve": ("moderator", "Approve join requests"),
    "remove": ("moderator", "Remove members with a lower role"),
    "event": ("moderator", "Plan events and practice rooms"),
    "announce": ("admin", "Publish announcements"),
    "edit": ("admin", "Edit the group's settings, rules and resources"),
    "roles": ("admin", "Give and take the moderator role"),
    "audit": ("admin", "Read the group's history"),
    "admins": ("owner", "Give and take the administrator role"),
    "transfer": ("owner", "Hand the group over"),
    "archive": ("owner", "Archive the group"),
}
EVENT_KINDS = {
    "chart": "Chart analysis workshop",
    "academy": "Academy study session",
    "strategy": "Strategy review",
    "risk": "Risk management workshop",
    "challenge": "Completed challenge review",
    "questions": "Questions and answers",
    "practice": "Shared practice session",
    "objective": "Group learning objective",
}
NOTIFY = {
    "follow": "New followers and follow requests",
    "comment": "Comments on your posts and replies to you",
    "mention": "When somebody mentions you",
    "reaction": "Helpful reactions and accepted answers",
    "group": "Group invitations, approvals and announcements",
    "message": "Messages and message requests",
    "event": "Events you registered for",
    "moderation": "Decisions of moderators (always on)",
}

# ---------------------------------------------------------------------------------- moderation
REPORTS = {
    "spam": "Spam",
    "harassment": "Harassment, hate or threats",
    "impersonation": "Pretending to be somebody else",
    "scam": "Financial scam or paid signals",
    "misleading": "Misleading financial claim",
    "privacy": "Private information of somebody",
    "cheating": "Competition or assessment cheating",
    "inappropriate": "Inappropriate content",
    "copyright": "Somebody else's work without permission",
    "other": "Something else",
}
MESSAGE_NOTE = (
    "Messages are not end-to-end encrypted. The server stores them, and a moderator can read a "
    "message that one of you reports, with up to 4 messages before it."
)
ACTIONS = {
    "dismiss": "No action",
    "approve": "Published after review",
    "restrict": "Hidden until it is changed",
    "remove": "Removed",
    "restore": "Restored",
    "warn": "Warning",
    "suspend": "Temporary suspension",
    "ban": "Permanent suspension",
    "lift": "Suspension lifted",
    "clear_profile": "Profile text and pictures reset",
    "clear_name": "Name reset",
}
RULES: list[tuple[str, str]] = [
    ("Be respectful", "No harassment, hate speech or threats. Criticise ideas, not people."),
    ("Be honest about results", "Everything on SOBA is simulated. Don't present virtual profits as "
     "real ones, and don't claim guaranteed returns or professional qualifications."),
    ("No signals, no selling", "No paid signals, account management, paid mentorship, deposits, "
     "funds or other offers. Don't tell people what to buy or sell."),
    ("Protect people", "Never ask for passwords, tokens or broker logins. Don't share private "
     "information about somebody. Don't pretend to be somebody else."),
    ("Play fair", "No help with running competitions or assessments and no coordinated trading. "
     "Discuss them after they end."),
    ("Respect other people's work", "Credit your sources. Only copy what the author permits."),
    ("No spam", "No repeated posts, mass messages, artificial reactions or harmful links."),
]  # fmt: skip
ENCOURAGED = [
    "Explain what you see and why. Evidence helps more than a strong opinion.",
    "Say what would prove you wrong. Nobody knows what the market does next.",
    "When you disagree, explain what is missing instead of only saying that it is wrong.",
    "Share losing trades and mistakes too. They often teach the most.",
]
REPUTATION = {
    # source: (points, cap, text)
    "helpful": (2, 200, "Each different person who marked one of your posts or comments as "
                        "helpful or insightful (counted once per person, whatever the number)"),
    "accepted": (5, 150, "An answer of yours that the person who asked accepted (at most two per "
                         "asking person)"),
    "review": (3, 90, "A structured review of a chart idea that its author or another person "
                      "found helpful"),
    "lesson": (1, 40, "An Academy lesson you completed"),
    "standing": (10, 10, "30 days in the community, with at least one contribution and no upheld "
                         "report"),
}  # fmt: skip
REPUTATION_LEVELS = ((0, "New voice"), (15, "Contributor"), (60, "Helpful contributor"),
                     (150, "Knowledge contributor"), (300, "Community teacher"))  # fmt: skip
ACHIEVEMENTS = {
    "first-explanation": ("First explanation", "Publish an explanation or a lesson learned that "
                          "another person marked as helpful"),
    "first-answer": ("First helpful answer", "Write an answer that was accepted or marked helpful"),
    "reviewer": ("Constructive reviewer", "3 structured reviews of chart ideas by different "
                 "authors that somebody found helpful"),
    "knowledge": ("Knowledge contributor", "10 different people marked your contributions as "
                  "helpful"),
    "study-group": ("Study group participant", "Write in a study group on 3 different days"),
    "strategy-research": ("Strategy research contributor", "Publish a strategy with its known "
                          "limitations that another person marked as helpful"),
}  # fmt: skip


def spec() -> dict[str, Any]:
    return {
        "guidelines_version": GUIDELINES_VERSION,
        "types": [
            {k: v for k, v in t.items() if k != "fields"}
            | {
                "id": i,
                "fields": [{"id": f, "label": a, "hint": b} for f, (a, b) in t["fields"].items()],
            }
            for i, t in TYPES.items()
        ],
        "tags": [{"id": k, "name": v[0], "about": v[1]} for k, v in TAGS.items()],
        "reactions": REACTIONS,
        "review_topics": REVIEW_TOPICS,
        "update_kinds": UPDATE_KINDS,
        "levels": LEVELS,
        "styles": STYLES,
        "peer": PEER,
        "limits": LIMITS,
        "permissions": [{"id": k, "role": r, "text": t} for k, (r, t) in PERMISSIONS.items()],
        "event_kinds": EVENT_KINDS,
        "notify": NOTIFY,
        "reports": REPORTS,
        "actions": ACTIONS,
        "message_note": MESSAGE_NOTE,
        "rules": [{"title": a, "text": b} for a, b in RULES],
        "encouraged": ENCOURAGED,
        "reputation": {
            "sources": [
                {"id": k, "points": p, "cap": c, "text": t} for k, (p, c, t) in REPUTATION.items()
            ],
            "levels": [{"from": n, "name": t} for n, t in REPUTATION_LEVELS],
            "note": "It shows helpful participation on SOBA. Profit, trading volume, followers "
            "and likes don't count, and it is not a professional qualification.",
        },
        "achievements": [{"id": k, "title": t, "text": x} for k, (t, x) in ACHIEVEMENTS.items()],
    }
