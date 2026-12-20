# Existing PR brief: never re-fix what is already waiting for review

## The gap

Marvelousmicheal/confs.tech#1 (branch `night-shift/confs.tech/cookieconsent-5c2099`) is open and not merged, so `main` still has the issue. A new run audits `main`, finds the same `aria-dialog-name` issue, groups it into the same branch name, and the Fixer calls `ensureBranch`, which checks out the existing branch that already holds the fix. Tirion then changes nothing, the attempt counts as failed, and the group ends as `needs_human`. Every night would do this again for every open PR.

## What to change

Before the Fixer spends a Tirion run on a group, it checks the fork for a PR from that group's branch (`gh pr list --repo <fork> --head <branch> --state all`, the Gatekeeper's `findPr` can be shared):

- **Open PR**: do not run Tirion. Move the group's issues to `pr_opened` with the existing PR URL and the reason "already proposed in <url>, waiting for review". Log `fixer.pr_exists`. It does not use a fix slot or an attempt.
- **Closed without merging**: do not run Tirion. Move the issues to `needs_human` with "a maintainer closed <url> without merging". It does not use a fix slot.
- **Merged**: the fix is on the fork's `main` but the audit still found the issue, so the earlier fix did not hold. Run the Fixer as normal on a new branch name (add a suffix such as `-2`) so the old merged branch is never reused.
- **No PR but the branch exists locally or on the fork** (an earlier run stopped between push and PR, or `--no-pr` held it): keep the current behaviour, which continues on that branch.

If `gh` fails (network, auth), log a warning and fall back to the current behaviour rather than stopping the run.

The morning report and the dashboard count these as PRs ("already open" can be a note in the fixes table) and do not count them as still open.

## Tests and checks

Unit tests for each case (open, closed, merged, branch without PR, `gh` failing) with a mocked `gh`, and that open and closed cases never call `tirion` and use no fix slot. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in `docs/TIRION_KICKOFF.md`.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
