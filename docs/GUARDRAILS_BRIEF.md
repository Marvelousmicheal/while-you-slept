# Guardrails brief: keep fixes small and audit JavaScript sites fairly

Phase 2 works end to end. In the first real run on confs.tech, Tirion's second attempt passed the Gatekeeper, but only by changing `scripts/build.js` and `scripts/heroku-start.js`, adding `scripts/page-heads.js` (per-page HTML generated at build time) and adding a visually hidden `<h1>` for crawlers. The task said not to touch build configuration. A maintainer would reject that PR. The cause: confs.tech is a client-rendered React app, and the Auditor checks title, canonical and h1 in the raw HTML before JavaScript runs, so the only way to pass was to change how the site is built.

Add two guardrails. Read `docs/TIRION_KICKOFF.md` and the current code first; keep everything that works.

## 1. Scope check

- Add a per-target `fixScope` to the config, with crew-wide defaults:
  - `allowedPaths`: globs a fix may change. Default: the target's `sourceDirs` plus `public/**`.
  - `blockedPaths`: globs a fix must never change, checked before `allowedPaths`. Default: `scripts/**`, `config/**`, `.github/**`, `package.json`, lockfiles, `*.config.*`, `Dockerfile`, `Procfile`, `static.json`, server entry files, and any file the target's `build` or `serve` command names.
  - `maxChangedFiles` (default 3) and `maxChangedLines` (default 80, added plus removed).
- The Fixer's task lists the allowed paths, the limits, and two more rules: do not add new files unless a listed issue needs one, and do not add content hidden from users that only crawlers see.
- After each Fixer attempt, before building, the Gatekeeper checks the diff against `main`. If it is out of scope, the build is skipped. The first time, the group goes back to the Fixer with the exact reason (the files and limits). The second time, the group goes to `needs_human` with the reason, for example "the fix needs changes outside the allowed files: scripts/build.js (blocked)". An out-of-scope attempt is never committed to a PR branch that gets pushed.
- Log the check (`gate.scope`) with the files, line counts and verdict.

## 2. Rendering-aware SEO checks

- Add a per-target `rendering: "client" | "server"`. confs.tech is `client`; theSVG (static export) and KanaDojo (Next.js) are `server`.
- For `client` targets, check these on the **rendered** DOM in Playwright, after the page has loaded: title present, title unique across pages, title suffix, meta description, canonical, `lang`, one `<h1>`, image `alt`. That is how search engines that run JavaScript read the page.
- For every target, keep the Open Graph and Twitter tags on the **raw** HTML, because social previews do not run JavaScript. For `server` targets, keep all checks on the raw HTML as now.
- Record in each SEO issue whether it came from the raw or the rendered page, and show that in the morning report's issue details.

## 3. Report fix

- When `--no-pr` holds a group that passed every check, the morning report and `pnpm crew status` list it as "passed checks, PR held" and do not count its issues as still open.

## Tests and checks

Unit tests for the glob matching (blocked wins over allowed), the line and file limits, the scope verdict and its reasons, the back-to-Fixer then `needs_human` path, choosing raw or rendered HTML per check and rendering mode, and the held-group counts. Mock Playwright, `tirion`, `git` and `gh`. `pnpm test`, `pnpm typecheck` and `pnpm lint` must pass. Follow the comment rule in the kickoff doc.

You cannot launch Chromium or run the real crew in your sandbox; I will run the end-to-end test.

Commit in small steps with clear messages ending with:
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
Do not push.
