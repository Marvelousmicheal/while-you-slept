# While You Slept

**Accessibility + SEO Night Shift**: a team of AI agents that audits a website overnight for accessibility and SEO problems, fixes them in the source code, proves each fix, and only opens a pull request once SonarQube passes. You wake up to better scores, ready-to-review PRs and a morning report.

Built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs × Sonar × Future AGI), December 17–23, 2026.

## The crew

| Agent | Job |
|---|---|
| **Scout** | Starts the site and finds every page |
| **Auditor** | Checks each page for accessibility (axe-core) and SEO problems, and traces each one to its source file |
| **Fixer** | Hands each fix to Tirion to write the code change |
| **Gatekeeper** | Re-audits the page and runs the tests; a PR opens only if the problem is gone, nothing new broke, and SonarQube's quality gate passes |
| **Reporter** | Writes the morning report: before and after scores, fixes, PR links, screenshots, and what still needs a human |

Every step is saved, so if the run is stopped it resumes from the last saved step without redoing work.

## Three sites, taking turns

The crew works on three open-source sites, each a fork cloned into `targets/`: [confs.tech](https://github.com/Marvelousmicheal/confs.tech), [theSVG](https://github.com/Marvelousmicheal/thesvg) and [KanaDojo](https://github.com/Marvelousmicheal/kana-dojo). A night is a series of rounds. In each round every site with work left gets one turn: its first turn scouts and audits it, and every turn lets the Fixer and Gatekeeper handle at most `fixesPerTurn` issue groups (default 1) before the next site's turn. Rounds repeat until no site has fixable work left, `--max-fixes` is spent or Tirion hits a usage limit. Each site's server and browser are stopped between turns. A site that fails (a broken build, a server that never answers) is logged and skipped for the rest of the run while the others go on. The ledger records the round and whose turn it is, so a restart resumes the right site, turn and step.

Before the Fixer spends a Tirion run on a group, it asks the fork (`gh pr list --state all`) about a PR from that group's branch. If an earlier run's PR is still open, the group is recorded as `pr_opened` ("already open" in the report). If a maintainer closed it without merging, the group needs a human. If it was merged but the issue is back, the Fixer starts a new branch with a `-2` suffix. Neither the open nor the closed case uses a fix slot. If `gh` fails, the Fixer warns and carries on as usual.

Some builds rewrite tracked files (theSVG's `public/llms-full.txt` and `src/data/*.json` counters, KanaDojo's `public/sitemap.xml` and `robots.txt`). Each target lists these as `generatedPaths` in `crew.config.ts`: they are restored from `HEAD` after every build and never changed by a fix.

```sh
pnpm crew run                                      # all enabled sites, taking turns
pnpm crew run --max-fixes 6                        # at most six issue groups tonight, over all sites
pnpm crew run --target thesvg                      # one site only
pnpm crew status                                   # progress, round and whose turn it is
pnpm crew report                                   # write the morning report again
```

See [docs/PLAN.md](docs/PLAN.md) for the full design.

## Fixer model and provider

The Fixer runs [Tirion](https://www.tirioncode.com) headless in the target's folder:

```sh
tirion -C <target folder> --mode build --access workspace \
  --build-provider-profile <fixer.providerProfile> --build-base-model <fixer.model> --prompt "<task>"
```

The profile and model come from `fixer` in `crew.config.ts` (defaults: `claude-plan` and `claude-sonnet-5-5`), or from `CREW_FIXER_PROFILE` and `CREW_FIXER_MODEL`. Test runs use the Claude plan through Tirion's `claude-plan` profile; for the overnight run, switch to an Anthropic API key profile by changing that one value. The crew's own code never reads `ANTHROPIC_API_KEY`. When the plan's usage limit is reached, the issues go back to `assigned` and the next `pnpm crew run` picks them up.

```sh
pnpm crew run --target confs.tech --max-fixes 1   # fix one issue group, one PR
pnpm crew run --target confs.tech --no-pr         # stop after the Gatekeeper's checks
```

## Watch it live

```sh
pnpm crew watch                    # newest run in runs/, on http://127.0.0.1:4200/
pnpm crew watch --port 4300 --run 2026-12-17
```

This starts a small read-only dashboard on 127.0.0.1. It shows headline numbers, a night timeline of stage changes, resumes and handoffs, the run's progress per target, an issue board whose cards move between states as the ledger changes, the live activity log (resumes and Omega handoffs highlighted), screenshots and the morning report rendered as a styled page at `/report`. Updates arrive over Server-Sent Events as `runs/<date>/ledger.json`, `log.jsonl` and `screenshots/` change. The dashboard never writes to the run folder, so you can leave it open while the crew works.

## Built with

- [Tirion](https://www.tirioncode.com) by Sonar: main build tool
- [Omega](https://github.com/future-agi/omega) by Future AGI: runs the agent team overnight
- [SonarQube Cloud](https://sonarcloud.io): quality gate on every change
- [axe-core](https://github.com/dequelabs/axe-core), [Lighthouse](https://github.com/GoogleChrome/lighthouse) and [Playwright](https://playwright.dev): the audits
- Claude Code: planning help

## Status

Phases 1 to 3 are built: scouting and auditing, fixes with Tirion verified by the Gatekeeper, and three sites taking turns. Phase 4 (hardening and a long dry run) is next.
