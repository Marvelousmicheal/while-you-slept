# Phase 3 brief: theSVG and KanaDojo, taking turns

Phases 1 and 2 work on confs.tech: the crew audits, Tirion fixes, the Gatekeeper checks and opens a PR on the fork (Marvelousmicheal/confs.tech#1). Now add the other two targets and make the crew take turns between sites. Read `docs/TIRION_KICKOFF.md`, the Targets section of `docs/PLAN.md` and the current code first; keep everything that works.

## Facts about the two new targets (checked on this Mac)

- **theSVG** (`targets/thesvg`, pnpm, Next.js static export to `out/`, about 9,700 pages, `out/` is 3.7 GB). Build is a chain of generator scripts then `next build`, about 1 min 40 s. Its `test` script is `pnpm test:brand && pnpm test:ui`. Rendering: `server`.
- **KanaDojo** (`targets/kana-dojo`, npm, Next.js served with `npx next start -p 4103`). Build is `node scripts/generate-commit-info.mjs && next build`, then `postbuild` runs `next-sitemap`. Google Fonts can time out on a cold build; a retry uses the cache. Its `test` script is `vitest run`. Its sitemap lists production URLs (`https://kanadojo.com/...`). Rendering: `server`.
- Both ship `AGENTS.md` / `CLAUDE.md` for AI agents; the Fixer's own rules win (already in its task text).
- **Both builds rewrite tracked files.** theSVG rewrites `public/llms-full.txt`, `src/data/drawio-library-counts.json`, `src/data/excalidraw-library-counts.json` and `src/data/thesvg-version.json`. KanaDojo rewrites `public/sitemap.xml` (and possibly `public/robots.txt` via next-sitemap). After a build the tree is dirty, which the Scout's freshness check and the Fixer's clean-tree check correctly refuse.

## What to build

1. **Generated files.** Add a per-target `generatedPaths` (globs) to the config, filled in for theSVG and KanaDojo as above. After every build (Scout and Gatekeeper, pass or fail), restore those paths with `git restore --source=HEAD --staged --worktree -- <paths>` so the tree is clean again. `generatedPaths` are also blocked for fixes (add them to the scope check's blocked list). Never restore or touch any path that is not listed.
2. **Enable both targets** in `crew.config.ts` with correct `rendering`, `fixScope.allowedPaths` (theSVG: `src/**` and `public/**`, with `src/scripts/**` blocked because those are build generators; KanaDojo: `app/**`, `features/**`, `widgets/**`, `entities/**`, `shared/**`, `core/**`, `public/**`; generated paths are blocked in both), seed pages (`/`, a few `/icon/<slug>` pages for theSVG; `/`, `/kana`, `/kanji`, `/vocabulary` for KanaDojo) and a page cap of 40 each.
3. **Per-target build and test settings.** Optional per-target `buildTimeoutMs`, `testCommand` (`null` skips tests, with the reason logged) and `testTimeoutMs`. Defaults stay as now. Use them where these targets need it, and say why in the config.
4. **Sitemaps with production hosts.** When a sitemap lists URLs on another host (for example `https://kanadojo.com/kana`), the Scout keeps the path and fetches it from the target's local `baseUrl`. Check this already works and add a test if missing.
5. **Taking turns.** Change `runCrew` so a night is a series of rounds. In each round every enabled target with work left gets one turn: its Omega workflow runs, and the Fixer handles at most `fixesPerTurn` issue groups (new config value, default 1) before the next target's turn. Rounds repeat until no target has fixable work left, the global `--max-fixes` budget is spent, or a usage limit is hit. Scout and Auditor work happens once per run per target (the ledger already records it); later turns go straight to the Fixer. Each turn gets its own Omega journal run id (for example `<runId>:<target>:turn-<n>`) so a finished turn's journal is never replayed as the next turn. Stop each target's server and browser between turns. One target failing (build error, server never ready) is logged and that target is skipped for the rest of the run; the others go on. Log `round.start` and `turn.start` with the round number and target.
6. **Resume across turns.** Pull-the-plug during any turn must resume at the right target, turn and step. Store the round number and whose turn it is in the ledger.
7. **Report and dashboard.** The morning report has one section per target (it should already) and the summary line counts all three sites. The dashboard should show all three target cards; check it handles three.
8. **Docs.** Update `docs/PLAN.md`'s checklist and the README for three targets and taking turns.

## Tests and checks

Unit tests for: restoring generated paths after a build (and only those), generated paths blocked for fixes, `testCommand: null` skipping tests, production-host sitemap URLs mapped to `baseUrl`, the round-robin order (A, B, C, A, B, C), `fixesPerTurn` and `--max-fixes` together, a failed target being skipped while others continue, the per-turn journal ids, and resuming mid-round. Mock builds, servers, Playwright, `tirion`, `git` and `gh`. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in the kickoff doc.

You cannot launch Chromium or run the real crew in your sandbox; I will run the end-to-end test on all three sites.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
