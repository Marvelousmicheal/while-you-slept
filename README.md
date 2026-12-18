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

Work in progress. Setup and run instructions will be added as the project takes shape.
