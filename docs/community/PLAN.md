# Stage 13: Social & Community, plan

A place to learn together. Not a place to follow signals: posts are never ordered by profit, followers
or trading volume, and nothing here can place an order.

## Four decisions everything else follows from

1. **A separate database file and separate threads.** The community may be slow, full or broken without
   touching a market, an order or an account. Trading never asks the community anything.
2. **One place decides who may see what** (`community/access.py`). Feeds, search, profiles, saved posts,
   pictures, live messages and the AI coach use the same condition. A surface can't forget a rule.
3. **The page names a record, the server reads it.** Nobody can type in a "verified" number, a candle or a
   result. What is published is stored once and can't change afterwards.
4. **A person decides, never a counter.** Programs may slow down or hold back a text. Removing and
   suspending is always done by a moderator, with a reason, and can be appealed.

## Stages

| Stage | Contents | Built |
|---|---|---|
| 13.1 | Icon, sidebar, workspace, profiles, privacy, follow, posts, feeds, reports, moderation | yes |
| 13.2 | Composer, ten kinds of post, threads, reactions, collections, topics, search, questions | yes |
| 13.3 | Frozen charts, updates, checked trades, lessons learned, strategies | yes, without Strategy Tester reports (SOBA has no tester) |
| 13.4 | Study groups, roles, events, Academy | yes |
| 13.5 | Practice rooms, shared drawings, reviews, reputation, achievements | yes |
| 13.6 | Messages, requests, notifications, recommendations, AI coach | yes, without group channels |
| 13.7 | Dashboard, appeals, anti-spam, checks of privacy and fairness, speed, accessibility | yes |

Details: [METHOD.md](METHOD.md). What was tested and what is missing: [REPORT.md](REPORT.md).
