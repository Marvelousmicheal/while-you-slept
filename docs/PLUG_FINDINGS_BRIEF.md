# Plug test findings brief

The first real `crew plug-test` on confs.tech (`runs/2026-12-21/plug-test.md`) passed 8 of 9 invariants through 4 SIGKILLs. It found one bug, and SonarQube found two new issues in the plug-test code.

## 1. A kill during Tirion wastes the next attempt

Timeline from `runs/2026-12-21/log.jsonl`: Tirion attempt 1 on `night-shift/confs.tech/robots-dac799` started at 11:37:58 and was killed at 11:38:03 after it had already edited `public/robots.txt`. After the restart, attempt 2 ran on a tree that still held attempt 1's uncommitted edit. Tirion saw the fix was there and changed nothing, so the before/after comparison said "changed nothing", the attempt failed, the edit was stashed, and the group ran out of attempts without ever reaching the Gatekeeper.

Fix:
- When the Fixer resumes a group whose last attempt was cut off (the ledger shows it `fixing` with no recorded outcome) and the branch has uncommitted changes, stash those changes first (message `<branch>: partial edits from an interrupted attempt`, log `fixer.partial_stashed`), so the new attempt starts from the branch's last commit. Never discard them.
- An attempt that was cut off by a kill does not count against `maxAttempts`, the same way a launch refusal or usage limit does not. Record it in the ledger as interrupted.
- Unit tests: resume with partial edits stashes them and runs Tirion on a clean branch; the interrupted attempt is not counted; a normal failed attempt still counts.

## 2. SonarQube

- BUG MAJOR S7727, `src/plugtest/report.ts:40`: do not pass `killLines` directly to `flatMap`; wrap it in an arrow function. Check the whole repo for any other function passed bare to `map`, `flatMap`, `filter` or `forEach` where the callback receives extra arguments, and wrap those too.
- VULNERABILITY MINOR S4036, `src/plugtest/crewProcess.ts:28`: the child is started through `PATH`. Start it from absolute paths instead (for example `process.execPath` with the resolved path of the `tsx` CLI and `src/cli.ts`), and check the crew's other child processes (`tirion`, `git`, `gh`, `caffeinate`, build and serve commands) for the same issue. Where a command must come from the user's `PATH` (target build commands, `tirion`), resolve it once at start to an absolute path and log it, rather than letting every spawn search `PATH`.

## Tests and checks

`pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`.

Commit in small steps with clear messages, with no co-author or AI attribution lines.
Do not push.
