# While You Slept

**Accessibility + SEO Night Shift**: a team of AI agents that audits a website overnight for accessibility and SEO problems, fixes them in the source code, proves each fix with a build, the site's tests and a second audit before it opens a pull request, then checks SonarQube's quality gate on that pull request. You wake up to better scores, ready-to-review PRs and a morning report.

Built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs × Sonar × Future AGI), December 17–23, 2026.

## The crew

| Agent | Job |
|---|---|
| **Scout** | Starts the site and finds every page |
| **Auditor** | Checks each page for accessibility (axe-core) and SEO problems (our own rules), and traces each one to its source file |
| **Fixer** | Hands each fix to Tirion to write the code change |
| **Gatekeeper** | Re-audits the page and runs the tests; a PR opens only if the problem is gone and nothing new broke. Then, when `SONAR_TOKEN` is set, it reads SonarQube's quality gate on the PR and hands a failing one to a human |
| **Reporter** | Writes the morning report: before and after scores, fixes, PR links, screenshots, and what still needs a human |

Every step is saved, so if the run is stopped it resumes from the last saved step without redoing work.

## Three sites, taking turns

The crew works on three open-source sites, each a fork cloned into `targets/`: [confs.tech](https://github.com/Marvelousmicheal/confs.tech), [theSVG](https://github.com/Marvelousmicheal/thesvg) and [KanaDojo](https://github.com/Marvelousmicheal/kana-dojo). A night is a series of rounds. In each round every site with work left gets one turn: its first turn scouts and audits it, and every turn lets the Fixer and Gatekeeper handle at most `fixesPerTurn` issue groups (default 1) before the next site's turn. Rounds repeat until no site has fixable work left, `--max-fixes` is spent, the run's end passes or Tirion hits a usage limit (see [Usage limits](#usage-limits)). Each site's server and browser are stopped between turns. A site that fails (a broken build, a server that never answers) is logged and skipped for the rest of the run while the others go on. The ledger records the round and whose turn it is, so a restart resumes the right site, turn and step.

Before the Fixer spends a Tirion run on a group, it asks the fork (`gh pr list --state all`) about a PR from that group's branch. If an earlier run's PR is still open, the group is recorded as `pr_opened` ("already open" in the report). If a maintainer closed it without merging, the group needs a human. If it was merged but the issue is back, the Fixer starts a new branch with a `-2` suffix. Neither the open nor the closed case uses a fix slot. If `gh` fails, the Fixer warns and carries on as usual.

If there is no PR but the branch already has commits ahead of `main` (an earlier run was stopped before the PR, or ran with `--no-pr`), locally or only on the fork, the Fixer logs `fixer.existing_fix` and hands the branch straight to the Gatekeeper. This uses a fix slot but no Tirion attempt. If the checks fail, Tirion gets the reason and one try to fix it on that branch; after that the group needs a human. If Tirion runs on a branch that is ahead of `main` and changes nothing, the Gatekeeper checks the branch as it is.

Some builds rewrite tracked files (theSVG's `public/llms-full.txt` and `src/data/*.json` counters, KanaDojo's `public/sitemap.xml` and `robots.txt`). Each target lists these as `generatedPaths` in `crew.config.ts`: they are restored from `HEAD` after every build and never changed by a fix.

```sh
pnpm crew run                                      # all enabled sites, taking turns
pnpm crew run --max-fixes 6                        # at most six issue groups tonight, over all sites
pnpm crew run --target thesvg                      # one site only
pnpm crew run --wait-for-reset --until 07:00       # wait out usage limits, start no turn after 07:00
pnpm crew run --wait-for-reset --hours 6           # the same, ending 6 hours from now
pnpm crew status                                   # progress, round and whose turn it is
pnpm crew report                                   # write the morning report again
```

See [docs/PLAN.md](docs/PLAN.md) for the full design.

## A whole night

```sh
pnpm crew night --until 07:00
```

This runs all enabled sites, waits out usage limits, starts no turn after the given time, and ends with a local commit of the run's ledger, log and reports (`Night Shift run <date>`). It never pushes. If the commit fails, the log says why and the files stay for you.

When the work runs out early, the crew keeps watch until the end time (so does `crew run` with `--until` or `--hours`):

- every 30 minutes it checks the pull requests in the ledger. If one was closed without merging, or merged while the problem is still there, its issue goes back into the normal flow;
- every 2 hours it fetches each fork's `main`. If it moved, the crew fast-forwards the local `main`, rebuilds and audits that site again;
- it uses no Tirion unless a check finds real work, and logs `patrol.waiting` at most every 10 minutes.

The next checks are saved in the ledger, so a crew that is killed and restarted goes on with the same watch. The morning report has a "Kept watch" line with what the checks found.

A run lives in `runs/<date>/`. A new run on a date that already has a finished run or a plug test gets `runs/<date>-2/`, then `-3`. An unfinished run is resumed, except in a folder with a `plug-test.md`.

Every run, also with `crew run`:

- looks up `git`, `gh`, `ps`, `tirion` and the sites' own commands on `PATH` once, at the start, logs their absolute paths (`run.programs`) and starts them from there;
- keeps a Mac awake with `caffeinate`, and logs `run.clock_jump` if the machine slept anyway;
- skips a site's turn with `target.low_disk` when less than `minFreeDiskGb` (default 8) is free;
- holds a lock, so a second crew cannot start on the same run. The lock of a killed crew is taken over, and what that crew left running is stopped first.

## Pull the plug

```sh
pnpm crew plug-test                    # three kills on confs.tech, no pull requests
pnpm crew plug-test --kills 2          # plus two at random moments
pnpm crew plug-test --allow-prs        # the restarted runs may push and open PRs
```

This runs the real crew and kills it with `SIGKILL` during the audit, while Tirion is running and during the Gatekeeper's build or re-audit. A Tirion attempt that a kill cuts off does not count: the next start stashes its partial edits (`fixer.partial_stashed`), marks it `interrupted` in the ledger and tries again from the branch's last commit. The test restarts the crew after each kill, lets the last run finish, then checks that nothing was lost or done twice. The kills, the resumes and the result of each check go to `runs/<date>/plug-test.md`, and the command exits with 1 if any check fails.

It needs a run that has not audited the site yet, and at least one issue group without an earlier fix branch or pull request: the Fixer takes those over without starting Tirion, so there would be no Tirion run to kill.

## Fixer model and provider

The Fixer runs [Tirion](https://www.tirioncode.com) headless in the target's folder:

```sh
tirion -C <target folder> --mode build --access workspace \
  --build-provider-profile <fixer.providerProfile> --build-base-model <fixer.model> --prompt "<task>"
```

The profile and model come from `fixer` in `crew.config.ts` (defaults: `claude-plan` and `claude-sonnet-5-5`), or from `CREW_FIXER_PROFILE` and `CREW_FIXER_MODEL`. Test runs use the Claude plan through Tirion's `claude-plan` profile; for the overnight run, switch to an Anthropic API key profile by changing that one value. The crew's own code never reads `ANTHROPIC_API_KEY`.

```sh
pnpm crew run --target confs.tech --max-fixes 1   # fix one issue group, one PR
pnpm crew run --target confs.tech --no-pr         # stop after the Gatekeeper's checks
```

### Usage limits

When Tirion reports a usage limit, the group goes back to `assigned` without using an attempt, and the reset time Tirion printed is saved in the ledger and the log (`fixer.usage_limit`, `resetsAt`).

- **By default** the crew fixes nothing more in this run, finishes the round so every site is audited, and writes the report. The next `pnpm crew run` picks the group up again.
- **With `--wait-for-reset`** (or `waitForReset: true` in `crew.config.ts`) it writes the report, sleeps until two minutes after the reset, then carries on with the next turn. It logs `run.waiting` every 10 minutes, and the dashboard shows "Waiting for the usage limit to reset at 14:00". If it is killed while waiting, running the same command again goes back to waiting.
- **`--until <HH:MM>` or `--hours <n>`** sets the run's end: the running turn finishes, but no new one starts. If the work runs out before that, the crew [keeps watch](#a-whole-night). `--hours` counts from each start, so prefer `--until` if you may restart. If the limit would reset too late for the run's end, or Tirion printed no reset time, the crew does as it does by default.

## What the numbers mean

The morning report, `pnpm crew status` and the dashboard count **problems**: the groups the Fixer works on, one per source file, or one per rule when no source file was guessed. The number of elements is the detail, for example "57 problems on 2,426 elements". The ledger keeps one issue per element.

## Logs

`runs/<date>/log.jsonl` has one line per event. Build, test and server output goes to `runs/<date>/servers/<target>.log`, which git ignores; the activity log gets only the start and end of each, plus the last 20 lines when a build fails or a server never becomes ready.

## Watch it live

```sh
pnpm crew watch                    # newest run in runs/, on http://127.0.0.1:4200/
pnpm crew watch --port 4300 --run 2026-12-17
```

This starts a small read-only dashboard on 127.0.0.1: tonight's numbers, a timeline of progress, resumes and pauses, each site's stages and scores, a problem board whose cards move from Found to PR opened, the night told as one plain sentence per event (with the raw log behind a switch), screenshots, and the morning report at `/report`. Updates arrive over Server-Sent Events as `runs/<date>/ledger.json`, `log.jsonl` and `screenshots/` change. The dashboard never writes to the run folder, so you can leave it open while the crew works.

## Built with

- [Tirion](https://www.tirioncode.com) by Sonar: main build tool
- [Omega](https://github.com/future-agi/omega) by Future AGI: runs the agent team overnight
- [SonarQube Cloud](https://sonarcloud.io): quality gate on this repo, and on the crew's pull requests when `SONAR_TOKEN` is set
- [axe-core](https://github.com/dequelabs/axe-core) and [Playwright](https://playwright.dev): the audits

Other AI tools: [Claude Code](https://claude.com/claude-code) helped with planning, writing the briefs Tirion built from, checking each phase end to end, and the dashboard's final redesign. Tirion wrote the agents.

## Status

Phases 1 to 4 are built: scouting and auditing, fixes with Tirion verified by the Gatekeeper, three sites taking turns, and the hardening for a long night. The first full night has run.

## Last night's run

The crew worked unattended for 7 hours 10 minutes, from 21:55 UTC on Dec 21 to 05:05 UTC on Dec 22, without a crash or a restart. Everything is in [`runs/2026-12-21-2/`](runs/2026-12-21-2/): the [morning report](runs/2026-12-21-2/morning-report.md), the ledger and the full log.

- 89 pages audited on 3 sites: 4,317 accessibility and 11 SEO findings, grouped into 112 problems.
- 25 new pull requests, each after the build, the tests and a re-audit passed: 24 on [theSVG](https://github.com/Marvelousmicheal/thesvg/pulls) and 1 on [confs.tech](https://github.com/Marvelousmicheal/confs.tech/pulls). Two of the 25 were fixes written in earlier runs, which the crew checked and opened that night. Three more confs.tech fixes already had open pull requests, so the crew left them alone.
- Tirion ran 160 times. It hit the usage limit once. The crew waited about 28 minutes, until just after the reset, then carried on.

What went wrong:

- kana-dojo got no pull requests. All 45 problems the crew tried there ended as "needs a human": 16 failed its tests, 11 failed because the build command stopped to show an upgrade notice, in 10 Tirion changed nothing, and in 8 Tirion ended with an error.
- On theSVG, 21 problems ended as "needs a human": 11 fixes left the problem in place or caused new ones, 5 could not be re-audited because pages timed out, 2 changed more files than allowed, and in 3 Tirion ended with an error. One theSVG page never loaded during the audit.
- `SONAR_TOKEN` was not set, so the SonarQube check on the target pull requests was skipped. This repo's own quality gate passes.

## License

[MIT](LICENSE)
