# Build freshness brief: never audit a stale build

## The bug

In the second real run on confs.tech, Scout logged `build.skipped build/ present`. That `build/` folder had been written by the previous run's Gatekeeper from a fix branch (`night-shift/confs.tech/index-f43ecd`), not from `main`. So the Auditor's baseline audited the fix branch's site and missed two real issues on `main` (`seo-canonical-missing`, `seo-og-image-relative`). Then the Gatekeeper built the new fix branch (based on `main`), the re-audit found those two issues, and `decideGate` reported them as "2 new issue(s) appeared", sending a correct one-attribute fix back to the Fixer and finally to `needs_human`.

## What to change

1. **Record what a build was made from.** After every successful build (Scout or Gatekeeper), write a marker next to the build output, outside the served folder if possible (for example `<target folder>/.night-shift-build.json`, ignored via `.git/info/exclude` in the target repo, never committed), holding the commit sha and whether the working tree was clean.
2. **Scout reuses a build only when it is fresh**: the target is on `main`, the tree is clean, and the marker's sha equals `main`'s HEAD. Otherwise it rebuilds, logging `build.stale` with the reason (marker missing, built from another sha, tree dirty). Before building or auditing, Scout makes sure the target is on `main` with a clean tree; if it is not, it checks out `main` only when the tree is clean, else it stops that target with a clear error. Never discard changes.
3. **The Gatekeeper leaves things as it found them**: after its checks for a group (pass or fail), it checks out `main` and marks the build as stale (or deletes the marker) so the next audit cannot reuse a fix branch's build. Do this in a `finally` so a crash mid-check cannot leave a stale build marked as fresh.
4. **Fresh build of `main` across resumes**: on resume, if the ledger says the baseline audit is done, no rebuild is needed for the audit itself, but the Gatekeeper's builds still follow the rules above.

## Tests and checks

Unit tests for the freshness decision (fresh, missing marker, other sha, dirty tree, not on main), the marker write after builds, and the Gatekeeper resetting to `main` and invalidating the marker on pass, fail and thrown error. Mock `git` and the build runner. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`.

You cannot run the real crew in your sandbox; I will run the end-to-end test.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
