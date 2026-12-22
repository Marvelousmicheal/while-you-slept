# Brief: mark a finished run as finished

## The problem

`ledger.endedAt` is in the schema, and `isUnfinished` (src/run/orchestrator.ts) uses it to decide whether a run folder may be resumed, but nothing ever sets it. Every run looks unfinished forever. Last night's run `runs/2026-12-21-2/` ended cleanly with `run.finished`, yet its ledger still has `endedAt: null`, so the next `run`, `night` or `plug-test` would resume inside it and mix new work into finished evidence.

## What to build

1. When a run finishes (where `run.finished` is logged), set `ledger.endedAt` to the finish time in the same ledger update, before the morning report is written, so the report says "Ended" instead of "Report written". A run stopped by SIGKILL must keep `endedAt: null` so it is still resumed.
2. Treat old runs as finished too, without editing them: a run whose `log.jsonl` contains a `run.finished` event is finished even if its ledger has `endedAt: null`. Never modify existing files under `runs/`; they are evidence.
3. `chooseRunId` and `choosePlugTestRunId` must then skip finished runs. With today's `runs/` folder, a new run on Dec 22 goes to `runs/2026-12-22/`, never into `2026-12-21-2`.
4. The dashboard already shows "finished" when `endedAt` is set; check it also does for a run that only has `run.finished` in its log, if that is cheap.

## Done when

- Tests cover: endedAt set on finish, still null after a kill, old run with only `run.finished` counted as finished, the folder choice skipping it.
- `pnpm test`, `pnpm typecheck` and `pnpm lint` pass, with no new SonarQube issues (bounded regexes, null guards).
- Nothing under `runs/` changed (`git status runs` is clean).
- Follow docs/TIRION_KICKOFF.md, including its comment rule. Commit in small steps with plain messages and no co-author or AI attribution lines. Do not push.
