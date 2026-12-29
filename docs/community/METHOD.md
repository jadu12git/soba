# Community: how it works

## Who can see a post

A post is shown to you only if all of this is true (`VISIBLE` in `community/access.py`, one SQL condition):

- it is published (you also see your own unpublished posts),
- neither of you blocked the other,
- its audience includes you: everybody, followers the author accepted, members of the group, or only the author,
- the author's profile is not private, or you are an accepted follower,
- its group is public or you are an active member,
- it isn't about an instrument of a competition you are in, or a lesson whose assessment you have open.

Nothing is cached, so a change counts from the next request. Open pages get the message "this changed" (only an
id) and ask again. Muting only thins out your lists. It never changes who may see something.

## Order of "Recommended"

The newest 500 visible posts of the last 60 days get points. The reasons are written under each post.

| Reason | Points |
|---|---|
| New | 40, halved every 72 hours |
| You follow the author | 12 |
| Topic you are interested in | 6 each, at most 12 |
| Instrument you follow | 4 |
| People who found it helpful | 10 · log2(1 + people), at most 30 |
| Different people discussing it | 4 · log2(1 + people), at most 12 |
| Explains its reasoning (filled-in fields) | 6 |
| Question without an accepted answer | 6 |
| Good for beginners, if you use beginner mode | 15 |
| Same author again on the page | −12 each time |

Likes, followers, profit and trading volume are not in the formula. "Newest" is always one click away.

## Sharing records

| Kind | Read from | Never contains |
|---|---|---|
| Chart | the market itself, up to the chosen moment | later candles, seed, regime, account |
| Trade | the broker, only closed trades | account number, journal text. Size and money only if you tick them |
| Lesson learned | text you choose from your journal | everything you didn't choose |
| Strategy | your playbook, only the parts you tick | results |
| Practice results | Performance Analytics | balance, single trades |
| Challenge, competition, achievement | their own reports, only finished ones | other participants |

The preview is the stored copy itself, so it equals what others get. A database trigger refuses changes to it.
Every record carries "Simulated". "Checked by SOBA" means: equals the simulated records at that moment. It says
nothing about real trading or skill. An update of an idea is added below; the original stays as it was.

## Roles in a study group

| May | Member | Moderator | Administrator | Owner |
|---|---|---|---|---|
| Write posts and comments | ✓ | ✓ | ✓ | ✓ |
| Invite, approve requests, remove members with a lower role | | ✓ | ✓ | ✓ |
| Remove posts from the group, pin | | ✓ | ✓ | ✓ |
| Plan events and practice rooms | | ✓ | ✓ | ✓ |
| Announcements, settings, history | | | ✓ | ✓ |
| Give and take the moderator role | | | ✓ | ✓ |
| Give and take the administrator role, hand over, archive | | | | ✓ |

Nobody can act on a person with the same or a higher role. Public groups can be read by everybody. Private groups
can be found, their contents only by members. Invitation-only groups can't be found at all.

## Reputation

| For | Points | At most |
|---|---|---|
| Each different person who found something of yours helpful | 2 | 200 |
| An accepted answer (at most two per asking person) | 5 | 150 |
| A structured review that somebody found helpful | 3 | 90 |
| A completed Academy lesson | 1 | 40 |
| 30 days with a contribution and no upheld report | 10 | 10 |

Levels from 0, 15, 60, 150 and 300 points. It is calculated from the records each time. It gives no rights and is
not a qualification.

## Practice rooms

A room is a name for one of the shared markets that everybody can open. It has no market engine, account or order
of its own. Shared drawings appear on a layer of their own with the author's name and never become your drawings.
Answers stay hidden until you have written yours or the host shows them.

## Fairness in competitions

While you are in a running competition the server refuses chart ideas, questions, trades, strategies, polls, charts
and practice rooms from you, and texts that name one of its instruments. Other discussions stay open. Charts of a
market in which somebody is still competing can't be shared by anybody. The coach's tools follow the same rules.

## Messages

Off until you confirm that you are 18 or older. A stranger can send one request without links. Declining looks
like waiting to the sender. Blocking ends a conversation. Messages are **not** end-to-end encrypted: the server
stores them, and a moderator sees a reported message with up to four before it. The page says so.

## Spam, scams, moderation

- **Refused**, with an explanation: dangerous or hidden links, requests for passwords, too many links or mentions,
  the same text twice.
- **Held** until a moderator has read it: offers, paid signals, promises of profit.
- **Slowed down**: every action has limits, stricter in the first three days (`RATES` in `community/catalog.py`).

Reports are grouped by content. Their number changes the place in the queue, not the outcome. The person who
reported stays unknown to the author. A decision has a rule and a reason, goes into a log that can't be changed,
and can be appealed for 90 days. If there is another moderator, the one who decided can't decide the appeal.
Copies of reported texts are deleted 180 days after the decision.

Moderators are the user ids in `SOBA_COMMUNITY_MODERATORS`.

## Pictures

PNG, JPEG or WebP, up to 6 MB and 24 megapixels, 200 per person. SOBA ignores the name and type, reads the pixels
and draws a new WebP file. Location and camera data are gone after that. Each request for a picture checks again
whether you may see it.

## Live updates

The channel `community` on the existing WebSocket sends ids only, never text. After a lost connection the page
subscribes again and reloads what is on screen.

## AI coach

Off by default. With your permission it can search posts that are public for everybody, and it treats them as
opinions of other people. It can prepare a draft. Only you can publish it, and the post keeps the "AI helped" label.
