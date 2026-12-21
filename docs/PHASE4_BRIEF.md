# Phase 4 brief: pass the quality gate, survive the plug, run all night

Phases 1 to 3 are done and verified on real sites. Phase 4 makes the crew qualify and makes it safe to leave running for 6+ hours. Read `docs/TIRION_KICKOFF.md` and the current code first; keep everything that works.

## 1. SonarQube quality gate (must pass on main)

The gate on `Marvelousmicheal_while-you-slept` fails on reliability (rating D on new code). Fix all 16 open issues SonarQube Cloud reports:

- BUG CRITICAL S2871, `src/agents/reporter/render.ts:110` and `src/agents/fixer/group.ts:65`: `sort()` without a compare function. Use `localeCompare` (or a numeric compare) explicitly.
- BUG MAJOR S7727, `src/agents/fixer/task.ts:47`: do not pass `describeIssue` directly to `flatMap`; wrap it in an arrow function.
- CODE_SMELL S8786 (regex with super-linear backtracking): `src/config/fixScope.ts:44`, `src/agents/fixer/group.ts:21` and `:23`, `src/watch/markdown.ts:21`, `:51` and `:52`, `src/agents/auditor/seo/checks.ts:27`, `src/agents/auditor/seo/site.ts:22`, `src/agents/auditor/sourceGuess.ts:28`, `src/agents/scout/urls.ts:16`, `src/util/hash.ts:9`. Rewrite each regex so it cannot backtrack badly (no nested or adjacent overlapping quantifiers), or replace it with plain string code. Behaviour must not change: the existing tests stay green, and add a test for each rewritten regex covering its edge cases.
- CODE_SMELL S6845, `src/watch/public/index.html:106` and `:120`: `tabindex` on non-interactive elements. Remove it, or use an element that is interactive, without hurting keyboard access (the dashboard scores 100 on Lighthouse accessibility; keep it that way).

## 2. Pull-the-plug test

Add `pnpm crew plug-test` (code in `src/plugtest/`, a thin entry in the CLI):

- It runs the real crew as a child process (`pnpm crew run --target <t> --no-pr --wait-for-reset` by default, target `confs.tech`), kills it with `SIGKILL` at chosen moments, restarts it, and repeats. Kill moments come from watching `log.jsonl`: at least one kill during the audit, one while Tirion is running, one during the Gatekeeper's build or re-audit, plus `--kills <n>` extra random ones. `--allow-prs` lets the restarted runs open PRs; without it every run uses `--no-pr`.
- After the last restart lets the run finish, it checks the invariants and fails loudly if any breaks:
  - every kill is followed by a `run.resumed` line naming where it resumed;
  - no issue moved backwards in a way the transitions do not allow, and no issue is lost;
  - no group has two branches, and no branch has a duplicated commit;
  - the target repo ends on `main` with a clean tree (generated paths restored) and no stray `git` lock file;
  - no server or Chromium process from the crew is still running;
  - with `--allow-prs`, at most one PR per branch on the fork.
- It writes `runs/<date>/plug-test.md` (tracked in git): a timestamped list of each kill (moment, step it hit), each resume line, and each invariant with pass or fail. This file is evidence for the hackathon.
- Make the kill-and-restart loop and the invariant checks unit-testable with fakes; the real run is mine to do.

## 3. Hardening for a long night

- **Timeouts everywhere**: every `git`, `gh`, `fetch` (Sonar, sitemap, robots), Playwright navigation and child process has a timeout from config. List any that did not have one in your report.
- **Keep the Mac awake**: on macOS, `crew run` starts `caffeinate -i -w <its own pid>` so the machine does not sleep during the run (skip quietly where `caffeinate` is missing). Log `run.keep_awake`.
- **Notice sleep anyway**: if the wall clock jumps more than 2 minutes between two heartbeats, log `run.clock_jump` with the gap, and treat any in-flight child process as suspect (let its timeout decide).
- **Disk space**: before every build, check free space on the target's volume. Below `minFreeDiskGb` (config, default 8), skip that target's turn with a clear `target.low_disk` error instead of building. This Mac has about 37 GB free, and theSVG's `out/` alone is 3.7 GB.
- **One crew at a time**: a lock file in the run folder (with the PID) stops a second `crew run` from starting on the same run; a stale lock from a killed process (PID gone) is taken over and logged.

## 4. `pnpm crew night`

One command for the real run: all enabled targets, `--wait-for-reset`, `--until <HH:MM>` (required), keep-awake on, and at the end it commits the run's tracked files (`runs/<date>/ledger.json`, `log.jsonl`, `morning-report.md`, `plug-test.md` if present) to this repo with the message `Night Shift run <date>`, no co-author or AI attribution lines. It never pushes. If the commit fails, it logs why and leaves the files for a person.

## Tests and checks

Unit tests for the regex rewrites, the plug-test loop and invariants (with fakes), the clock-jump detector, the disk check, the run lock (fresh, held, stale), and the night command's commit step (mocked `git`). `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`. Test runs use confs.tech only.

Commit in small steps with clear messages, with no co-author or AI attribution lines.
Do not push.
