# Phase 2 brief: Fixer + Gatekeeper on confs.tech

Read `docs/TIRION_KICKOFF.md` (the rules and the crew design) and the phase 1 code in `src/` first. Phase 1 is done and verified: config, ledger, resume, log, Scout, Auditor, Reporter, the Omega workflow in `src/run/crewWorkflow.ts`, and the watch dashboard. Build phase 2 on top of it without breaking any of that.

## What to build

1. **Fixer** (`src/agents/fixer/`), as described in the kickoff doc. Groups open issues by guessed source file, creates the branch `night-shift/<target>/<short-slug>` from the target's `main` in the target repo, then runs Tirion headless in the target folder with a precise task: the issues, selectors, HTML snippets, the file, and the rule to change as little as possible and keep behaviour the same. Run it as an Omega CLI subagent (cookbook recipe 52) with a timeout, so a hung or crashed run is cancelled and recorded.
   - The command is built from config, not hard-coded:
     `tirion -C <target folder> --mode build --access workspace --build-provider-profile <fixer.providerProfile> --build-base-model <fixer.model> --prompt "<task>"`
   - Add `fixer: { providerProfile, model, timeoutMs, maxAttempts }` to the config schema and `crew.config.ts`. Defaults: `providerProfile: "claude-plan"`, `model: "claude-sonnet-5-5"`, `maxAttempts: 2`. Let the env vars `CREW_FIXER_PROFILE` and `CREW_FIXER_MODEL` override them.
   - Why: tonight's tests run on the user's Claude plan through Tirion's `claude-plan` profile. For the real overnight run we switch to an Anthropic API key profile by changing one value. The crew's own code must not need `ANTHROPIC_API_KEY` for this. Note the switch in `.env.example` and the README.
   - If Tirion fails because the plan's usage limit is reached, mark the issue back to `assigned` with the reason, log it, and keep going with the next target or stop cleanly. Do not mark it `needs_human` for a usage limit.
   - Capture Tirion's output in `log.jsonl` (trimmed) and the full output in `runs/<date>/fixer/<issue-group>.log`.
   - After Tirion, if nothing changed in the target repo (`git status`), the attempt failed.
2. **Gatekeeper** (`src/agents/gatekeeper/`), as described in the kickoff doc: rebuild, re-serve, re-audit only the affected pages, run the target's tests if it has a test script. Pass only if every targeted issue is gone, no new issue appeared on those pages, and build and tests pass. Then commit (message names the rules fixed), push the branch to the fork (`origin`), and open a PR on the fork with `gh pr create --repo <fork> --base main`, with a before/after table in the body. Never push to `main`, never open a PR on the upstream repo.
   - When `SONAR_TOKEN` is set, poll the SonarQube Cloud web API (`https://sonarcloud.io/api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`) with a timeout and record the result in the ledger; a failed gate marks the issue `needs_human`. When the token is missing or the project is not found, record `sonar: skipped` with the reason and do not fail.
   - A failed check sends the group back to Fixer once (with the failure reason in the task), then marks it `needs_human` with the reason.
3. **Workflow and ledger**: add fixer and gatekeeper as Omega tools/steps in `crewWorkflow.ts` after the auditor, with handoffs checked like the existing ones. Every step stays safe to repeat: before creating a branch, committing, pushing or opening a PR, check the ledger and git/gh to see whether it already happened (for example an existing PR for the branch). Record branch, commit, PR URL, Sonar result and attempts in the ledger.
4. **Dry run flag**: `pnpm crew run --target confs.tech --max-fixes 1` limits how many issue groups get fixed in one run, so we can test one PR at a time. `--no-pr` stops after the Gatekeeper's checks without pushing or opening a PR.
5. **Reporter and dashboard**: the morning report's fixes table gets PR links and Sonar results; the dashboard already has Fix and Verify steps and PR counts, so make sure they now fill in.
6. **runs/ in git**: the hackathon needs the run log committed. Change `.gitignore` so `runs/` is tracked except `runs/**/screenshots/`, `runs/**/fixer/` and `runs/**/omega/`. Keep `targets/` ignored.
7. **Trim comments**: apply the comment rule in the kickoff doc to the whole repo. Delete comments that restate a name, a type or the next line; keep only ones that give a reason the code cannot show.

## Tests and checks

Unit tests with vitest for: grouping issues, branch naming, the Fixer command built from config and env overrides, usage-limit detection, Gatekeeper pass/fail decisions, Sonar polling (mocked fetch: pass, fail, skipped), and the idempotency checks (existing branch, existing PR). Mock `tirion`, `git` and `gh`; tests must never run them for real. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass.

You cannot launch Chromium or run the real crew in your sandbox. Do not try; I will run the end-to-end test and send you any failures.

Commit in small steps with clear messages, ending each message with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
