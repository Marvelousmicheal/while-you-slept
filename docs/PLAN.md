# Plan: Accessibility + SEO Night Shift

A crew of AI agents that audits a website overnight for accessibility and SEO problems, fixes them in the source code, proves each fix, and leaves pull requests plus a morning report.

## What it checks

| Area | Tool | Examples |
|---|---|---|
| Accessibility | [axe-core](https://github.com/dequelabs/axe-core) in Playwright | missing alt text, low contrast, unlabeled buttons and inputs, bad heading order, missing landmarks, keyboard traps |
| SEO | Lighthouse SEO audits + our own checks | missing or duplicate `<title>` and meta description, missing canonical, no Open Graph tags, broken links, non-crawlable links, missing `lang`, images without dimensions, invalid structured data, missing `robots.txt` or sitemap |
| Code quality | SonarQube Cloud | every change must pass the quality gate; SonarQube's own JSX accessibility rules double-check the fixes |

## The crew

| Agent | Job | Hands off to |
|---|---|---|
| **Scout** | Builds and starts the target site, finds every page (sitemap, then link crawl), saves the page list | Auditor |
| **Auditor** | Runs axe-core and the SEO checks on each page, takes a screenshot, records each issue with its selector, severity and the source file it most likely comes from | Fixer |
| **Fixer** | Groups issues by source file and hands each group to Tirion (`tirion --prompt`) on its own branch | Gatekeeper |
| **Gatekeeper** | Rebuilds, re-audits the page, runs the target's tests, waits for SonarQube's quality gate. Opens a PR only if the issue is gone, nothing new broke, and the gate passes. Otherwise sends it back to Fixer once, then marks it "needs a human" | Reporter |
| **Reporter** | Writes the morning report: scores before and after, what was fixed, PR links, before/after screenshots, what needs a human and why | — |

## Surviving a restart (pull-the-plug test)

Every issue moves through saved states:

```
found → assigned → fixing → verifying → pr_opened | needs_human
```

A group whose branch already holds a fix from an earlier run skips `fixing`: it goes from `assigned` straight to `verifying`.

- State lives on disk (Omega durable runs plus a `runs/<date>/ledger.json`), written after every step.
- On restart the crew reads the ledger and picks up the first unfinished step. Finished issues are never redone.
- The log records the resume, for example `resumed at issue 14 of 37, step: verifying`.

## How the crew runs on Omega

Each turn of a target runs one Omega durable workflow (`src/run/crewWorkflow.ts`, built with `defineWorkflow` from `@future-agi/omega-core` and run by `AgentWorkflowRunner`). A target's first turn runs the full workflow; later turns start at the Fixer, handed the audit the ledger recorded:

```
first turn:  input → scout → auditor → fixer → gatekeeper → reporter → output
later turns: input → fixer → gatekeeper → reporter → output
```

- **Roles are Omega tools.** Scout, Auditor and Reporter are each registered as an Omega `tool` and run as a `toolStep`. Phase 1 needs no model, and Omega's `agentStep` drives an LLM agent, so the non-LLM roles use tool steps. The Fixer (phase 2) will be an LLM `agent` step in the same graph.
- **Explicit handoffs.** Each step gets the previous role's output as its `handoff` argument (`{{nodes.scout.content}}`, `{{nodes.auditor.content}}`). The receiving role checks the handoff with a zod schema (right role, right target) before doing any work, and refuses it otherwise.
- **Durable checkpoints.** The runner checkpoints after every superstep. The crew saves each checkpoint atomically to `runs/<date>/omega/<target>/turn-<n>/checkpoint.json`, keeps a failed run's checkpoint separately in `checkpoint.failed.json`, and keeps Omega's tool journal in `journal.json` under the run id `<runId>:<target>:turn-<n>`, so a finished turn's journal is never replayed as the next turn. On restart, `crew run` resumes the turn that was running from its last good checkpoint, so finished steps are not run again.
- **Taking turns.** `runCrew` runs rounds (`src/run/rounds.ts`). In each round every target with work left gets one turn, in config order, and the Fixer handles at most `fixesPerTurn` issue groups per turn (default 1). Rounds repeat until no target has fixable work left, `--max-fixes` is spent, the run's end (`--until` or `--hours`) passes or a usage limit is hit; after a usage limit, targets not yet audited still get their first turn. With `--wait-for-reset` the crew instead sleeps until the limit resets (`src/run/usageWait.ts`) and goes on; the ledger's `usageLimit` holds the reset time and whether the crew is waiting, so a restart goes back to waiting. A round that changes nothing ends the rounds. With an end time the crew then keeps watch until it passes (`src/run/nightWatch.ts`, `src/run/patrol.ts`): it checks the pull requests every 30 minutes and each fork's `main` every 2 hours, and starts rounds again only when a check finds work. The ledger's `watch` holds the start and the next checks, so a restart goes on with the same watch. A target that fails is logged and skipped for the rest of the run. The ledger's `schedule` holds the round, whose turn is running, and each target's turn count, so a restart resumes the right target, turn and step. The log has `round.start` and `turn.start` lines with the round and target.
- **The ledger stays the source of truth.** Every role reads the ledger first and skips work it already shows as done. For example, the Auditor audits only pages still marked `audited: false`. A step Omega replays after a crash in the middle of that step therefore repeats nothing.

## Targets

Three forks of open-source sites, cloned into `targets/` (ignored by this repo's git). Each clone has `origin` (our fork) and `upstream` (the original). All three were built and served locally on 2026-12-17 on Node 26.

| Site | Fork | Stack | Install | Build | Serve locally | Build time | Starting scores (a11y / SEO) |
|---|---|---|---|---|---|---|---|
| confs.tech | [Marvelousmicheal/confs.tech](https://github.com/Marvelousmicheal/confs.tech) | React (Create React App), npm | `npm ci` | `npm run build` → `build/` | static server on `build/` with SPA fallback to `index.html`, port 4101 (built by the crew itself; the CRA dev server's overlay would add axe noise) | ~10 s | 93 / 100 on `/javascript` |
| theSVG | [Marvelousmicheal/thesvg](https://github.com/Marvelousmicheal/thesvg) | Next.js static export, pnpm | `pnpm install --frozen-lockfile` | `pnpm run build` → `out/` | static server on `out/`, port 4102 (`next start` does not work with `output: "export"`) | ~1 min 40 s | 89 / 92 on `/icon/github` |
| KanaDojo | [Marvelousmicheal/kana-dojo](https://github.com/Marvelousmicheal/kana-dojo) | Next.js, npm | `npm ci` | `npm run build` | `npx next start -p 4103` | ~15 s cached, ~1 min cold | 86 / 100 on `/kana` |

What the crew should know:
- **confs.tech** renders everything in the browser, so its raw HTML has the same title (`confs.tech`) on every page, no canonical link, a relative `og:image`, and no `<h1>`. Its `robots.txt` has a stray `Allow: /` after the `Sitemap:` line. Lighthouse renders JavaScript and still scores SEO 100, so the crew's own raw-HTML SEO checks matter here.
- **theSVG** has about 9,700 pages. Icon pages live at `/icon/<slug>`. Its titles end in a duplicated "| theSVG | theSVG", and `robots.txt` fails Lighthouse.
- **KanaDojo** downloads many Google Fonts during the build. On a slow connection the first build can time out; a retry uses the cache. It builds without any `.env` values.
- **KanaDojo and theSVG** ship their own `CLAUDE.md` / `AGENTS.md` files with instructions for AI agents. The crew's own prompts must take priority.
- Run the builds with `NEXT_TELEMETRY_DISABLED=1`.
- **Both Next.js builds rewrite tracked files**: theSVG `public/llms-full.txt`, `src/data/drawio-library-counts.json`, `src/data/excalidraw-library-counts.json` and `src/data/thesvg-version.json`; KanaDojo `public/sitemap.xml` and `public/robots.txt` (next-sitemap, with production URLs). Each target lists them as `generatedPaths`; the crew restores exactly those files from `HEAD` after every build, pass or fail, and blocks them for fixes. theSVG's `src/scripts/**` (build generators) is blocked too.
- KanaDojo's sitemap lists `https://kanadojo.com/...`; the Scout keeps each path and audits it on `http://localhost:4103`.

## Hackathon checklist

- [ ] Built with Tirion; repo connected to SonarQube; quality gate passing on main
- [x] Three targets enabled (confs.tech, theSVG, KanaDojo), the crew taking turns between them (end-to-end run on all three still to do)
- [ ] Runs on Omega for 6+ hours unattended; log saved in `runs/`
- [ ] Pull-the-plug test: stop mid-job, restart, resumes from the last saved step
- [ ] Demo video, 3 minutes or less
- [ ] README explains what the agents do and how to run them
- [ ] Morning report (bonus prize)

## Open questions

- Which target project?
- Model API key for Omega (the Claude plan works for Tirion but not for Omega)
- Vortex needs a paid SonarQube plan; ask the organizers about a hackathon trial. Without it, the Gatekeeper reads SonarQube results through its web API.
