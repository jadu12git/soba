# Stage 13: Social & Community, engineering report

Built and tested on branch `claude/project-thread-orrr5t` (2026-12-29). Rules and formulas are in
[METHOD.md](METHOD.md), decisions in [PLAN.md](PLAN.md). **Nobody outside of tests has used it yet.** The test
people existed only in temporary databases. A new installation starts with a few posts and two study groups by SOBA
itself, marked "Official", and nothing else.

![Sidebar](images/sidebar.webp)
![A shared chart idea](images/idea.webp)

## 1. What was built

- **Sidebar**: 8th icon, beneath the AI coach. Opens and closes without creating the chart again, and keeps its tab
  and your draft. **Workspace** with ten sections, on desktop, tablet and phone.
- **Profiles** with privacy settings and "see it as others do", follow with requests, block, mute.
- **Seven feeds**, an order whose reasons are shown, Explore, topics, search.
- **Ten kinds of post** with a preview and drafts that survive a reload. Frozen charts you can move and zoom,
  updates, checked trades, lessons, strategies (copy and compare), results, polls.
- **Discussions** in threads, structured reviews, helpful marks, accepted answers, collections.
- **Study groups** with four roles and a history, events, practice rooms with shared drawings.
- **Messages** with requests, **notifications**, **reputation** and six achievements.
- **Moderation**: reports, held texts, decisions, suspensions, appeals, log, and totals without names.
- **Share buttons** in Academy, Journal, playbook, Analytics, challenge and competition reports, on the chart (right
  click) and in the coach. Each opens a draft. Nothing is public before you publish it.

## 2. Architecture

| Part | Where |
|---|---|
| Who may see what | `community/access.py` |
| Profiles, follow, block, mute | `community/people.py` |
| Posts, updates, comments, reactions | `community/posts.py`, `talk.py` |
| Feeds, order, Explore, search (SQLite FTS5) | `community/feeds.py` |
| Frozen charts and checked records | `community/shares.py` |
| Groups, events, practice rooms | `community/groups.py`, `events.py`, `rooms.py` |
| Messages, notifications | `community/messages.py`, `notify.py` |
| Reports, decisions, appeals | `community/moderation.py` |
| Text checks, limits, retries | `community/safety.py`, `guard.py` |
| Competition and assessment limits | `community/integrity.py` |
| Pictures | `community/media.py` |
| Reputation, achievements | `community/reputation.py` |
| Tables (37, own SQLite file) | `community/schema.py`, `db.py` |
| API (104 routes under `/v1/community`, listed in `/docs`) | `api/community.py` |
| Page (19 modules) | `static/community/` |

**Reused**: user accounts and names from the competitions, broker and journal records, analytics figures, Academy,
challenge and competition results, the market's candles, chart types, indicators and drawing painter, dialogs, the
sidebar, the WebSocket and the coach's tool system. There is no second market engine and no second money formula.

**Changed existing code**: `config.py`, `main.py`, `streaming/protocol.py` and `gateway.py` (one more channel), the
coach (three tools, one card, one menu entry), share buttons in six pages, `demo.html`, `pyproject.toml` (Pillow,
for pictures). The broker, market engine and existing database were not changed.

## 3. The 22 scenarios

Done in a real browser (Chromium) with two or three people at once against the running server, and most of them
again as automated tests.

| # | Scenario | Result |
|---|---|---|
| 1 | Sidebar opens and closes while the market runs, chart not rebuilt | passed |
| 2 | Profile and privacy | passed |
| 3 | Follow and unfollow | passed |
| 4 | Shared chart stays as it was | passed |
| 5 | Update leaves the original alone | passed |
| 6 | Checked trade equals the broker's record | passed |
| 7 | Private journal text doesn't leave | passed |
| 8 | Question, threads, helpful, accepted answer | passed |
| 9 | Save; copy a strategy only with permission | passed |
| 10 | Private group closed for others | passed |
| 11 | Removed member loses pages, API, search and live updates | passed |
| 12 | Practice room, separate accounts | passed |
| 13 | Message request, block, notification settings | passed |
| 14 | Report of a misleading claim reaches the queue | passed |
| 15 | Removed post is gone from feed, search and open pages; from the coach (automated test) | passed |
| 16 | Limits during a competition, on the server, with a really started assessment | passed |
| 17 | Later candles and generator data refused | passed |
| 18 | Other people's posts, drafts and tools refused; journal, messages, trades (automated tests) | passed |
| 19 | Equal requests three times at once give one post, reaction, follow | passed, after a repair |
| 20 | Community switched off: order fills, chart moves, page says so, comes back | passed |
| 21 | Audience change removes access, also on open pages | passed |
| 22 | Empty community shows honest first steps | passed |

What the browser runs found, all repaired: three equal requests at the same moment gave one post but two error
messages; "Plan an event" had no group to choose; the composer didn't notice a competition that had started after
the page was loaded; pages that load slowly could write into the next page.

## 4. Automated checks

| Check | Result |
|---|---|
| pytest | 771 passed |
| of these for the community | 105, and 2 for the coach's community tools |
| JavaScript (`node --test`) | 405 passed |
| ruff, ruff format, mypy (strict) | no findings |
| Accessibility (axe, WCAG 2.1 AA) | no findings on 14 pages and the sidebar, at 1440, 820 and 390 pixels |

SOBA's page has no build step, so there is no production build to check.

Accessibility beyond the scan: keyboard focus stays in the workspace, Escape leads back to the chart, frozen charts
can be moved with arrow keys and describe themselves in words, a picture needs a description. No test with a
screen reader was done.

An older competition test depended on luck: its random market reached the stop loss in about 1 of 24 runs. It now
counts such a trade too, and passed 24 of 24 times.

## 5. Speed

`python -m tests.bench_community`, 200 generated people, one process, in the cloud machine used for building,
without a network. Median and 95th percentile in milliseconds.

| | 1,000 posts | 10,000 posts |
|---|---|---|
| Recommended | 18 / 27 | 39 / 44 |
| Newest | 9 / 11 | 30 / 35 |
| Explore | 19 / 33 | 112 / 120 |
| Search | 13 / 21 | 56 / 83 |
| One post | 6 / 8 | 7 / 10 |
| Comments (first page of 200) | 6 / 8 | 6 / 8 |
| Profile | 7 / 10 | 13 / 18 |
| Write a post | 8 / 10 | 16 / 24 |
| Freeze a chart | 7 / 9 | 7 / 9 |

Not measured: many people at the same moment, and live updates to hundreds of open pages.

## 6. Not built, and why

- **Strategy Tester reports, automatic strategies**: SOBA has neither. Shared strategies are written playbook rules.
- **Group channels**: a group has its feed. Channels would only spread few people over many rooms.
- **Voice, video, attachments in messages**: left out on purpose. A message can link a post.
- **Push messages and emails**: SOBA has no way to send them. Notifications appear in the community.
- **Virus scanner**: none available. Pictures are redrawn from their pixels, and other files aren't accepted.
- **End-to-end encryption**: not built, and the page says so.

## 7. Known limits

- **Users are guest accounts.** Somebody who is suspended can start again as a new guest, and the age for messages
  is only a statement. Real sign-in is needed before strangers are let in.
- **Somebody has to moderate.** Without an id in `SOBA_COMMUNITY_MODERATORS` reports wait forever.
- If minors may use SOBA, get a safety and legal review before opening messages to the public.
- The text checks are English word patterns. They miss things and sometimes hold something harmless.
- During a competition SOBA can only close its own pages. It can't see a second account or another app.
- Recommendations read the newest 500 posts. Explore gets slower as the community grows.
- One server process and SQLite. Several servers would need Postgres and a shared channel for live updates.
- Only Chromium was used here. Please try Safari once.

## 8. Good next steps

1. Real accounts with sign-in, before inviting people from outside.
2. Set yourself as moderator, invite two or three friends and watch where they hesitate.
3. A Strategy Tester, whose reports can then be shared as checked records.
