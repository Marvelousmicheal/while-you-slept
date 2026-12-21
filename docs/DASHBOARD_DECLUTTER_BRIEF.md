# Dashboard declutter brief: fewer words, fewer boxes

The user's verdict on the polished dashboard: it looks machine-made, with too many words and patterns that do nothing. Every feature stays. This pass is mostly about removing things. Keep the dark theme, the font, the colours and the page order. Do not add new visual ideas (no gradients, glows, glass, new fonts or new accent colours).

The audit below was done on run `2026-12-21` at 1280px and 375px. Fix the root causes; do not patch each instance separately.

## 1. The activity table is a raw log, not a story (most important)

The table shows about 150 rows: `run.programs` with absolute program paths, `run.keep_awake`, `run.lock_taken_over` with PIDs, `round.start`, `turn.start`, `server.started` three times, ten `page.audited` rows, and a dotted event id column (`gate.tests.start`).

- The default view is a short story with one plain sentence per row:
  - run started
  - audited N pages, found N problems: consecutive `page.audited` rows collapse into one row
  - Tirion fixing <issue>
  - checks passed or failed
  - PR opened, with a link
  - already has a PR
  - needs a human
  - paused for the usage limit
  - crew killed and resumed at <step>
  - run finished

  Write the sentences in `view.ts` (or wherever the mapping lives) from the event data. Do not show internal ids, PIDs, absolute paths or `omega.*` names in the story.
- Columns in the story view: time and sentence. The agent name is plain muted text before the sentence, not a pill. Use no HANDOFF or RESUME badges; a resume row gets the same small amber marker the timeline uses.
- Times have no seconds in the story view (`3:46 AM`). When several rows share the same minute, show the time only on the first of them.
- Replace "Show all events" with a "Raw log" toggle. It shows today's full table unchanged, including seconds and event names, for anyone debugging. The agent filter applies only to the raw log.

## 2. Boxes around everything

There are 25 one-pixel borders, 27 surface backgrounds and 9 different corner radii. The stat tiles, timeline, target card, step tracker, board columns, cards inside those columns, activity table and screenshots each sit in their own rounded bordered box, and several are nested.

- Sections sit directly on the page background, separated by space and, where needed, one hairline rule.
- Keep a surface only for things you can act on or that stand alone: issue cards and screenshot thumbnails.
- The stats row is plain large numbers with labels, divided by thin vertical rules, with no tiles.
- Board columns lose their box. Each is a heading line (name and count) above its cards.
- Use two radius values in total: one for cards and thumbnails, and `999px` only for the status dot. Remove the other values.

## 3. Ornamental type

- Section headings drop the tracked uppercase eyebrow style (`TONIGHT AT A GLANCE`). Use sentence-case headings at one real heading size: "Tonight", "Timeline", "Sites", "Problems", "Activity", "Screenshots".
- Table headers are sentence case, not uppercase.
- Remove the "NIGHT SHIFT" pill next to the title; the title and the browser tab already say it.
- Remove the section nav (Overview, Timeline, Targets…). It repeats the headings of one short page. Keep the "Morning report" link.

## 4. Chips and duplicated words on issue cards

Each card has three chips (Impact, Kind, State), the target name, a monospaced rule id, a count line and a file path.

- Show one muted meta line, for example `Serious · Accessibility · 1 element on 10 pages`, with the impact as a small coloured dot before it. Spell out "Accessibility" instead of "a11y".
- Remove the State chip; the column already says it. Show "Verifying" only if a card's state really differs from its column name.
- Show the target name only when the run has more than one target.
- The rule id moves into the card's `title` attribute (or an accessible description). It no longer gets a visible line.
- Keep the file path, in monospace, truncated in the middle rather than at the end, so the file name stays visible.
- Keep the "View pull request" link.
- Empty columns show only their heading with count 0. Remove the "None" box.

## 5. Repeated numbers and captions

- Stats: drop the sub-captions "of 10", "on 5 elements" and "All clear". Rename "Needs a human" to "Need you". Rename "Fixed" to "Fixes ready" if that matches the data meaning (it counts fixes that passed the checks).
- Target card: remove the "Pages audited / pages 10 of 10" bar (it repeats the stats row) and the localhost URL. Keep the step tracker, but show each step as an icon state only, with the text in an accessible label, and remove the visible ": Done" and "Pending" words under each step. Keep the two scores and the site files.
- Site files: `robots.txt` shows its problem in one short sentence, and `sitemap.xml` shows a check mark with no "OK" text.

## 6. The timeline explains too much

- The legend lists four marker types, including "Several events". Keep a legend of three (Stage, Resume, Pause) and make grouped markers self-explanatory with their number.
- Drop Omega handoff markers from the timeline; they are the crew's internal plumbing. Show stage changes, resumes, pauses for the usage limit, PRs opened and the end.
- Tooltip text is a short phrase, such as `Resumed during the audit, 2 of 10 pages` or `PR opened: Low colour contrast`, not the raw `resumed at issue 1 of 5, step: auditing (...), round 1, confs.tech turn 1`.

## 7. Motion

The status dot pulses with an infinite animation. Pulse only while the run is live, never when it is idle, paused or finished. Keep the reduced-motion rules.

## Morning report page (`/report`)

Apply the same heading style, no tracked uppercase labels (`SITE FILES`), and the same table style as the dashboard. Do not change the Markdown file.

## Must not change

- Live updates over Server-Sent Events, the read-only design, the screenshot dialog, the PR links, the 6-card cap with "Show N more", the timeline grouping and the idle and finished header text.
- Accessibility: axe must stay clean, including the best-practice rules, and Lighthouse accessibility 100. Keep keyboard access and visible focus, and keep the colour contrast of muted text at 4.5:1 or more.
- No horizontal scroll from 375px to 1440px.

## Tests and checks

Add tests for the story sentences: each event kind maps to the right sentence, consecutive `page.audited` rows collapse, and no PID, absolute path or `omega.` text appears in the story. Also test the card meta line, the stat labels and the timeline marker filter. Update tests that break because of removed elements. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`. I will check the result in a browser.

Commit in small steps with clear messages, with no co-author or AI attribution lines.
Do not push.
