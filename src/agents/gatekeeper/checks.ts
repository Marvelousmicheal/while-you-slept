import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { IssueCandidate } from "../../ledger/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import { issueId } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import type { CommandRunner } from "../../util/exec.js";
import type { FileRunner } from "../../util/runFile.js";
import { invalidateMarker, markedBuild } from "../../vcs/buildMarker.js";
import type { Git } from "../../vcs/git.js";
import { SITE_FILE_PAGES, auditPage, checkSiteFiles, siteCandidates, titleCandidates } from "../auditor/index.js";
import { readSourceFiles } from "../auditor/sourceGuess.js";
import type { CheckOutcome } from "./decide.js";
import type { GatekeeperChecks, ReauditResult } from "./index.js";

export interface CheckContext {
  config: CrewConfig;
  target: TargetConfig;
  ledger: LedgerStore;
  log: Logger;
  runDir: string;
  run: FileRunner;
  exec: CommandRunner;
  restartSite(): Promise<string>;
  browser(): Promise<Browser>;
}

const NPM_PLACEHOLDER = /no test specified/;

/** npm's placeholder test script fails by design, so it counts as no tests. */
export function testScript(packageJson: string): string | null {
  const parsed = JSON.parse(packageJson) as { scripts?: Record<string, string> };
  const script = parsed.scripts?.test;
  return script && !NPM_PLACEHOLDER.test(script) ? script : null;
}

export function testCommand(install: string): string {
  const manager = /^(pnpm|yarn|bun)\b/.exec(install.trim())?.[1] ?? "npm";
  return `${manager} test`;
}

async function runChecked(ctx: CheckContext, label: string, command: string, timeoutMs: number): Promise<CheckOutcome> {
  ctx.log.info(`gate.${label}.start`, { message: command });
  const result = await ctx.exec(command, { cwd: ctx.target.folder, env: ctx.target.env, timeoutMs });
  const ok = !result.timedOut && result.code === 0;
  const detail = result.timedOut ? `timed out after ${timeoutMs} ms` : `exit code ${result.code}: ${result.tail.slice(-10).join("\n")}`;
  ctx.log.info(`gate.${label}.done`, { message: ok ? "passed" : detail, ok });
  return { ok, detail };
}

function readPackageJson(folder: string): string | null {
  try {
    return readFileSync(join(folder, "package.json"), "utf8");
  } catch {
    return null;
  }
}

function touches(candidate: IssueCandidate, pages: readonly string[]): boolean {
  return candidate.pages.some((p) => pages.includes(p));
}

async function reaudit(ctx: CheckContext, baseUrl: string, pages: readonly string[], shotDir: string): Promise<ReauditResult> {
  const { target } = ctx;
  const result: ReauditResult = { found: [], errors: [], scores: {} };
  const candidates: IssueCandidate[] = [];
  if (pages.some((p) => (SITE_FILE_PAGES as readonly string[]).includes(p))) candidates.push(...siteCandidates(target, await checkSiteFiles(baseUrl)));
  const webPages = pages.filter((p) => !(SITE_FILE_PAGES as readonly string[]).includes(p));
  const sources = readSourceFiles(target.folder, target.sourceDirs);
  const browser = await ctx.browser();
  const titles = new Map<string, string | null>();
  for (const path of webPages) {
    try {
      const page = await auditPage(ctx, browser, { path, url: new URL(path, baseUrl).href }, sources, shotDir);
      candidates.push(...page.candidates);
      titles.set(path, page.record.title ?? null);
      result.scores[path] = { a11y: page.record.a11yScore ?? null, seo: page.record.seoScore ?? null };
    } catch (error) {
      result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const known = ctx.ledger.snapshot().targets[target.name]?.pages ?? [];
  const merged = known.map((p) => (titles.has(p.path) ? { ...p, title: titles.get(p.path) ?? null, error: null } : p));
  candidates.push(...titleCandidates(target, merged).filter((c) => touches(c, webPages)));
  result.found = [...new Set(candidates.filter((c) => touches(c, pages)).map(issueId))];
  return result;
}

export function realChecks(ctx: CheckContext): GatekeeperChecks {
  let baseUrl = ctx.target.baseUrl;
  const repo: Git = { run: ctx.run, cwd: ctx.target.folder };
  return {
    rebuild: async () => {
      const build = await markedBuild(repo, () => runChecked(ctx, "build", ctx.target.build, ctx.config.timeouts.buildMs), (outcome) => outcome.ok);
      if (build.ok) baseUrl = await ctx.restartSite();
      return build;
    },
    runTests: async () => {
      const pkg = readPackageJson(ctx.target.folder);
      if (pkg === null || testScript(pkg) === null) return null;
      return runChecked(ctx, "tests", testCommand(ctx.target.install), ctx.config.gatekeeper.testMs);
    },
    reaudit: (pages, shotDir) => reaudit(ctx, baseUrl, pages, shotDir),
    invalidateBuild: () => invalidateMarker(repo),
  };
}
