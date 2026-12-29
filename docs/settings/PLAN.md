# Stage 14: Platform Settings, plan and decisions

## What was there

Every module kept its own preferences: the trading ticket, the drawings, the indicators and the chart type in the
browser's storage; the journal, the coach, the community and Market Watch on the server. Colors were written into more
than 60 files. There was no light theme, no list of devices, no way to pause a market and no personal risk rules that
the server enforced one by one.

## Decisions

1. **One registry** (`backend/src/soba/settings/registry.json`). A setting exists only there: type, default, limits,
   words, scope, page, synonyms. The server checks with it, the page is drawn from it, search reads it.
2. **One owner per value.** If a module already stores a preference (coach permissions, community privacy, journal
   checklist), the registry points at it. Settings are never a second copy of it.
3. **One row per setting, each with a revision.** Two devices that change different settings can't undo each other.
4. **Ordinary settings show at once and are saved later; sensitive ones (23) the other way round.** A permission is
   never shown as switched off while the server still has it on.
5. **The broker decides.** Settings only fill in a ticket or add rules. Nothing on the settings pages can loosen a
   rule of the broker, a challenge or a competition.
6. **Speed needs a market of your own.** The shared market has one clock for everybody, so its speed can't be a
   preference. Practice markets are private, with an account of their own.
7. **Pieces fail alone.** If the settings service is down, the chart and trading go on with the last known look.
8. **Nothing is offered that doesn't work.** What is missing is said on the page where one would look for it.

## Order of work

Server (risk rules, settings, devices, practice markets, export and deletion), one color system for all modules,
settings pages, workspaces and templates, practice controls, browser scenarios, sweep over every page, report.
