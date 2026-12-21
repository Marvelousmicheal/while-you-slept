# Final night brief: a fresh run folder, and a shift that lasts until the end time

The final run is `pnpm crew night --until <HH:MM>` on all three targets, unattended for 6+ hours. Pre-flight found two problems that would spoil it. Fix both; everything else stays as it is.

## 1. The night must start a fresh run, never the plug test's

`chooseRunId` reuses today's folder, and otherwise the newest unfinished run. `runs/2026-12-21/` holds the committed pull-the-plug evidence (`plug-test.md`, ledger, log), and its ledger has `endedAt: null`. So tonight's run would resume inside it, whether it starts on Dec 21 or Dec 22. That would mix the night into the plug-test evidence, and the night would begin with confs.tech already audited.

- A run folder that holds `plug-test.md` belongs to the plug test. `run` and `night` never pick it, neither as today's folder nor as an unfinished run. (The plug test itself keeps using its own folders as it does now.)
- When today's date is taken by such a folder, or by a finished run, the new run gets the next free id with a suffix: `2026-12-21-2`, then `-3`. Extend `RUN_ID` and `isRunId` to accept the optional `-N` suffix, sort ids by date and then by number, and make sure `status`, `report`, `watch --run`, the dashboard and the morning report page all accept it. The report title for a suffixed id still shows the date.
- Resuming a crashed night still works: an unfinished run that is not a plug-test folder is picked up as before.
- Tests: the plug-test folder is skipped on the same day and on the next day; a suffix is chosen when today is taken; a crashed night is resumed; ids sort correctly.

## 2. The night keeps its shift until the end time

Today the crew stops as soon as there is no work left, or a round changes nothing (`round.stalled`). With a 40-page cap per site, that can be well under 6 hours. The night should behave like a real night shift: do the work, then keep watch until the end time.

When `night` runs with an end time and the rounds end early (no work left, or stalled), it goes on watch instead of finishing:

- **Every 30 minutes**, check every pull request the crew has opened or found (`prUrl` in the ledger), using the existing open/merged/closed logic. If a PR was closed without merging, or merged while the problem is still there, the issue goes back into the normal flow, as it does today at the start of a run. Log `patrol.prs` with one plain message, such as "4 pull requests open, 0 merged, 0 closed".
- **Every 2 hours**, re-check each target's main branch on its fork (`git fetch`). If main moved, rebuild (the build freshness marker already handles this) and run a normal audit round on that target, so any new problems go through the usual Fixer → Gatekeeper flow. If main did not move, log `patrol.unchanged` and skip the rebuild.
- Between checks, sleep in short steps and log `patrol.waiting` ("next check at 03:30") at most every 10 minutes, so the log shows the crew is alive. Reuse the clock, sleep and heartbeat pattern from `src/run/usageWait.ts`.
- At the end time, stop starting new work, write the morning report and finish exactly as today (`run.finished`, then `night` commits the run files locally).
- **Pull-the-plug safety:** the watch phase must survive SIGKILL like everything else. Store the watch state in the ledger (for example `watch: { since, nextPrCheckAt, nextMainCheckAt }`), so a restarted crew resumes the watch instead of redoing work or finishing early. The existing usage-limit wait and `--wait-for-reset` behaviour stay as they are.
- Watching must not use Tirion unless a real new problem appears, so it costs no usage quota.
- `run` (not `night`) keeps today's behaviour, unless it is given `--until` or `--hours`.
- **Morning report:** add a short "Kept watch" line: from when to when, how many PR checks and main checks, and anything they found.
- **Dashboard story:** add plain sentences for the new events in `storyOf` in `src/watch/logEntries.ts`: "Keeping watch until 06:30", "Checked 4 pull requests: all still open", "Main has not changed on confs.tech", "Main moved on thesvg, auditing again". Fold repeated `patrol.waiting` lines into one row, like pause heartbeats, by giving them the `pause` story kind or a new foldable kind. Show the watch on the timeline as one marker where it starts.

## Tests and checks

- The watch starts when the work runs out early and ends at the end time.
- PR checks and main checks run on their intervals with a fake clock.
- A closed PR sends its issue back into the flow.
- A SIGKILL during the watch resumes the watch with the same next-check times.
- The new story sentences.

`pnpm test`, `pnpm typecheck` and `pnpm lint` must pass, and the code must raise no new SonarQube issues: keep regexes bounded and guard against null. Follow `docs/TIRION_KICKOFF.md`, including the comment rule.

Commit in small steps with clear messages, with no co-author or AI attribution lines.
Do not push.
