# Stage 14: Platform Settings & Customization, engineering report

Built and tested on branch `claude/project-thread-4yhcmg` (2026-12-29). Rules are in [METHOD.md](METHOD.md), decisions
in [PLAN.md](PLAN.md). Only tests have used it so far.

![Quick settings](images/quick.webp)
![Light theme with the Technical Analysis workspace](images/light.webp)

## 1. What works

- **Gear** at the bottom of the right rail (the order of the other eight icons is unchanged), quick panel, full page
  with 23 categories in four groups, search with everyday words, 151 settings (5 of them internal).
- **Look**: dark, light or like the device; accent, density, text size, high contrast, less motion, three color-vision
  presets. All modules use one color system (`static/theme.css`). An accent never changes profit, loss, buy, sell or
  warning colors.
- **Workspaces**: your own plus 8 ready-made, default, undo, share as a file. **Templates** for chart looks,
  indicators and drawing styles. A live preview on the chart page.
- **Trading**: what the ticket starts with, questions before sending, one-click off until you confirm it. **Accounts**:
  create, rename, archive, reset with a preview, CSV. **12 risk rules** and Discipline Mode.
- **Practice markets**: 10 scenarios, 3 difficulties, 0.5x to 600x, pause, step.
- **Shortcuts** you can change, with conflicts shown. **Command palette** (Ctrl/Cmd+K). **Messages** with quiet hours,
  sounds and device notifications. **Time, date and number formats.**
- **Devices**: list, sign in with a code, sign out. **Privacy** page, export, import, history, account deletion.
- **Setup guide** with five questions that can be skipped, Help & About, feedback (stored on the server).

## 2. Architecture

| Part | Where |
|---|---|
| Registry, checks, migrations | `settings/registry.json`, `registry.py` |
| Values, documents, import, history | `settings/service.py`, `owners.py` |
| Export, deletion | `settings/personal.py` |
| Devices and codes | `broker/auth.py` |
| Risk rules | the broker, checked at submit and at fill |
| Practice markets | `practice/` |
| API | `api/settings.py`; accounts and risk in `api/broker.py` |
| Saving in the browser, offline, sync | `static/settings/store.js` |
| Settings on the screen | `static/settings/apply.js`, `theme.js`, `chart-look.js`, `format.js`, `notify.js`, `shortcuts.js` |
| Pages | the other files in `static/settings/` |

**Database**: schema version 10 adds `user_settings`, `user_settings_state`, `user_documents`, `settings_audit`,
`sessions`, `one_time_codes`, `ended_tokens`, `account_risk`, `practice_markets` and `feedback`. Older databases get them at the next start.
Preferences from the browser's old storage are taken over once. When the registry changes, values that still fit stay,
others return to the default and the person is told.

**API**: `/v1/settings` (read, change, reset, history, documents, export, import), `/v1/devices`, `/v1/auth/link`,
`/v1/practice`, `/v1/me` (data, export, deletion), `/v1/feedback`, `/v1/accounts/{id}/risk…`. Listed in `/docs`.

**Reused**: accounts, orders and calculations of the broker, the market engine, the coach's permissions, the
community's privacy, the journal's templates, the sidebar, dialogs and the WebSocket.

## 3. The 24 scenarios

Run in Chromium against the running server. All pass.

| # | Scenario | Checked |
|---|---|---|
| 1 | Theme switching | chart, panels and pages change without a new chart; follows the device |
| 2 | Workspace restoration | saved, changed, reloaded, restored |
| 3 | Trading state preserved | position, order and drawing unchanged after switching |
| 4 | Chart customization | options reach the chart and survive a reload |
| 5 | Indicator templates | same indicators and inputs come back |
| 6 | Drawing defaults | new drawings only |
| 7 | Simulation speed | 600x, pause, step; shared market refuses |
| 8 | Competition restrictions | on a challenge account: rules, reset, name, archive and speed all refused; page locked |
| 9 | Risk enforcement | order without a stop refused by the server |
| 10 | Risk reduction | reduce, set a stop and close with every rule broken |
| 11 | Account reset | word needed, other account and preferences untouched |
| 12 | Shortcut conflict | shown, can be moved, browser keys refused |
| 13 | AI privacy | all off at first; offline change refused and not shown |
| 14 | Community privacy | needs a yes; the public view changes |
| 15 | Settings import | preview, single categories |
| 16 | Malicious import | scripts, permissions, wrong versions, too large |
| 17 | Cross-device sync | change arrives; device settings stay; sign out works at once |
| 18 | Concurrent changes | both kept; same setting: person told |
| 19 | Connection failure | change waits, survives a reload, is saved |
| 20 | Preference reset | preview; workspaces and other categories stay |
| 21 | Accessibility | keyboard only, focus stays inside, axe-core in both themes |
| 22 | Migration | old browser preferences taken over, damaged ones dropped |
| 23 | Settings service failure | chart and trading work, the page says what is wrong |
| 24 | Account isolation | another person's documents and devices answer 404 |

Scenario 8 was done with a challenge in the browser. For a competition, an automated test sends the same requests to
the server and all are refused.

Also run: one-click confirmation, ticket defaults, palette, guide, account deletion, phone width, a server restart
during a practice market, and trading while themes and workspaces change.

## 4. Tests and checks

| Check | Result |
|---|---|
| Python tests (44 files) | 872 pass |
| JavaScript tests | 428 pass (23 new) |
| ruff, ruff format, mypy strict | clean |
| axe-core WCAG 2.1 A/AA: all settings categories and 55 pages of the seven other modules, dark and light | no violations |

There is no separate production build: the server delivers the files as they are, with a version in the path.

**Measured** on the 4-core test machine with 3 instruments, browser and server on the same machine:

| | |
|---|---|
| Read all settings / save one (server, 60 calls) | median 1.6 ms / 1.7 ms |
| Change the theme or grid until the next frame | about 17 ms (one frame), slowest 20 ms |
| Open the settings page | about 17 ms, slowest 26 ms |
| Switch a workspace with 5 indicators | median 62 ms, slowest 76 ms |
| Page ready to trade | about 0.6 s |
| Memory after opening settings 60 times | unchanged (72 MB) |

## 5. Regression over the whole platform

Every module's automated tests pass, and every page of the journal, analytics, Academy, challenges, competitions,
coach and community was opened in both themes. Problems found and fixed on the way:

- Four drawing tools shared their shortcut with a panel (Alt+C, L, P, S). The tools now use Alt+Shift with the same
  letter. The panels keep theirs.
- The page crashed when another profile was signed in to in the same browser (new code, found by scenario 17).
- After a restart the server rebuilt everybody's practice markets at once and was slow for about 10 seconds with only
  six of them. It now builds one when its owner is back.
- The one-click dialog lay under the settings page. Faint day numbers in the analytics calendar, and wrong markup in
  the glossary.

**Strategy Builder and Strategy Tester don't exist in SOBA.** They are on your list of modules, but no earlier stage
built them. The settings page says so instead of showing switches for them.

## 6. Not built, and why

| Missing | Reason |
|---|---|
| Password, e-mail sign-in, two-step sign-in, passkeys | SOBA has guest profiles only. **Whoever loses the browser and has no second signed-in device loses the profile.** Biggest gap. |
| E-mail and push messages | need a mail or push service |
| Several charts at once | the chart page is built around one chart |
| Other languages | texts are written into the pages and lessons |
| Currency conversion | the broker calculates in one currency |
| Limits in units, session schedules | exposure in dollars covers the first; the markets never close |

## 7. Known limits

- A practice market's prices can be read by someone who knows its id (random, 96 bits, never listed). Its account
  can't.
- Practice markets stay in memory until they are ended or the server restarts; 40 can run per server.
- Tested in Chromium only. Safari and Firefox, a real screen reader and a real phone were not tested.
- The coach was not tested with a real AI model, as in stage 12.
- Deletion does not reach backups you make yourself.

## 8. Next steps

1. Real sign-in with recovery, before anybody relies on a profile.
2. A check in Safari.
3. Strategy Tester, then several charts.
