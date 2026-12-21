# Leftover branch brief: verify existing work before asking Tirion again

## The gap

When a fix branch already exists with commits ahead of `main` but has no PR (an earlier run was stopped between the fix and the PR, or it ran with `--no-pr`), the Fixer checks out that branch and runs Tirion. The fix is already there, so Tirion changes nothing, and the attempt fails with "Tirion finished but changed nothing". Example: `night-shift/confs.tech/twitterfollowbutton-81e03c` in `targets/confs.tech`, held by a `--no-pr` run.

## What to change

- Before running Tirion on a group, if its branch exists and is ahead of `main` (locally, or on the fork if only the fork has it), skip Tirion and hand the group straight to the Gatekeeper as ready, logging `fixer.existing_fix` with the branch and its commits. This uses a fix slot (the Gatekeeper still builds and checks it) but no Tirion attempt.
- If the Gatekeeper then fails it, the normal path applies: back to the Fixer once with the reason (Tirion now has a concrete failure to fix on that branch), then `needs_human`.
- An attempt where Tirion changes nothing on a branch that is already ahead of `main` counts as "Tirion judged the existing fix complete": go to the Gatekeeper rather than failing.

## Tests and checks

Unit tests for: an existing branch ahead of `main` goes to the Gatekeeper without calling `tirion`; a failed check then calls `tirion` with the reason; an unchanged attempt on a branch ahead of `main` goes to the Gatekeeper; a fresh branch behaves as before. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
