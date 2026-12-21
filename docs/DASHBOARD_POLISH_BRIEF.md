# Dashboard polish brief: neat enough for the demo video

The dashboard (`src/watch/`) works and scores 100 on Lighthouse accessibility. It will be on screen in the demo video, so it needs to look calm and finished. I reviewed it at 1280×800 and at phone width on run `2026-12-21`. Keep the dark night look, the structure and the live updates; fix these.

## Bugs

1. **Idle run still says "Running".** The header shows `Started 3:44 AM · Running 35m 29s` next to an `idle` pill for a run that stopped at 3:46 AM. When the run is idle or finished, show when it last did something and how long it ran (`Stopped at 3:46 AM · ran 2m 17s`, or `Finished at … · took …`), and stop the ticking timer. Only a live run counts up.
2. **The timeline squashes everything to the left.** For an idle or finished run the axis runs from the start to "Now", so a 2-minute run is a clump of markers at the left edge of a 35-minute axis. End the axis at the run's last event (or its end time) unless the run is live. Markers that would overlap merge into one marker with a count, with a tooltip listing them.
3. **Sideways scroll at 1280px.** The problem board is 1299px wide in a 1280px window. It must fit any width from 1024px up with no horizontal scroll of the page.
4. **`landmark-unique`** (axe): two scroll areas share a label with their section. Give each a unique accessible name.

## Neatness

5. **Problem board.** Five equal columns, most of them empty and stretched to the height of the tallest, look unfinished. Make empty columns short (just the header and a one-line "None"), let columns size to their content, and cap card lists with "Show N more" after 6 cards. Order columns by the flow: Found, Fixing, Checking, PR opened, Needs a human (fold `assigned` into Found and `verifying` into Checking, with the real state on the card). Count badges on every column.
6. **Activity table.** Hide Omega's bookkeeping lines (`omega.checkpoint`, `omega.step.started`, `omega.handoff` without a message) by default behind a "Show all events" toggle, so the table reads as a story: started, audited, Tirion fixing, checked, PR opened, waiting, resumed. Keep the resume and handoff highlights. Agent pills must never truncate (`reporter · confs…`): let them wrap or shorten the target name with a tooltip.
7. **Target cards.** With one target the card sits at a third of the width next to empty space. Make the grid fill sensibly for 1, 2 and 3 targets.
8. **Spacing and type.** One spacing scale for all sections (same gap between every section heading and its content), numbers in tabular figures so tiles do not jump as they count, and section headings in one consistent style.
9. **Morning report page (`/report`).** Times are raw ISO strings (`2026-12-21T11:44:43.757Z`). Show local times (`3:44 AM`) with the date once at the top. Show the resume list as a short table (time, where it resumed) instead of long bullets. The report Markdown file itself stays as it is; only the HTML rendering changes.

## Must not change

- Lighthouse accessibility 100 on `/` and `/report`, keyboard access, reduced-motion support.
- The read-only design: the dashboard never writes to the run folder.
- Live updates over Server-Sent Events.

## Tests and checks

Update or add tests for the idle/finished header text, the timeline axis end and marker merging, the event filter, the board column mapping and the report's time formatting. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`. You cannot open a browser in your sandbox; I will check it visually.

Commit in small steps with clear messages, with no co-author or AI attribution lines.
Do not push.
