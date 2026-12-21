# Night-ready brief: wait out usage limits, honest counts, quiet logs

The first run across all three sites (`runs/2026-12-20/`) worked: confs.tech and theSVG each got a fix that passed every check, and the open-PR check settled confs.tech#1. It also showed three problems to fix before the 6-hour run.

## 1. Usage limits: detect them, then wait for the reset

On KanaDojo, Tirion printed `error: quota exhausted; resets in 3h 58m (2026-12-20 14:00)`. `isUsageLimit` did not match "quota exhausted", so both attempts counted as failed fixes.

- Match Tirion's real message: "quota exhausted" (keep the existing patterns).
- Parse the reset time from the same output: prefer the absolute time in parentheses (`(2026-12-20 14:00)`, local time), else `resets in <h>h <m>m`. Record it in the ledger and the log (`fixer.usage_limit` with `resetsAt`).
- Add `--wait-for-reset` (and `waitForReset` in config, default `false`). Without it, behave as now: no more fixes this run, finish the round so every site is audited, write the report. With it, when a usage limit is hit and the reset is before the run's end (new `--until <HH:MM>` or `--hours <n>`, optional), the crew writes the report, logs `run.waiting` with the reset time, sleeps until the reset plus 2 minutes, then carries on with the next turn. Sleep in short steps and keep writing a heartbeat to the log (`run.waiting` every 10 minutes) so the dashboard shows it is alive and the plug test can kill it while it waits. If the reset is after `--until`, stop cleanly with the report.
- The dashboard shows "Waiting for the usage limit to reset at 14:00" while waiting.

## 2. Count problems, not elements

theSVG reported "2,426 issues" (2,296 of them `color-contrast`, one per element) and KanaDojo 1,911, but they are 57 and 53 fix groups. The headline numbers in the morning report, `crew status` and the dashboard count **problems**: one per rule and source file (the Fixer's groups), with the element count as detail, for example "57 problems on 2,426 elements". The issue board groups the same way. Ledger issues stay per element.

## 3. Keep server output out of the activity log

KanaDojo's `next start` wrote 176 `server.output` lines to `log.jsonl`. Send build and server output to `runs/<date>/servers/<target>.log` (ignored by git like `fixer/`). In `log.jsonl` keep only one line per build or server start and stop, plus the last 20 lines of output when a build fails or a server never becomes ready.

## Tests and checks

Unit tests for: the "quota exhausted" message and reset parsing (absolute time, relative time, none), the wait decision against `--until`, waiting with a heartbeat (fake clock), the problem counts, and server output going to its own file. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`. Test runs use confs.tech only.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
