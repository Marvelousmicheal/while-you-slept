import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { IssueCandidate } from "../../ledger/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import { issueId } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import type { OutputFile } from "../../log/outputFile.js";
import type { CommandRunner } from "../../util/exec.js";
import type { FileRunner } from "../../util/runFile.js";
import { invalidateMarker, markedBuild } from "../../vcs/buildMarker.js";
import { withGeneratedRestored } from "../../vcs/generated.js";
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
  output: OutputFile;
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

export function defaultTestCommand(install: string): string {
  const manager = /^(pnpm|yarn|bun)\b/.exec(install.trim())?.[1] ?? "npm";
  return `${manager} test`;
}

async function runChecked(ctx: CheckContext, label: string, command: string, timeoutMs: number): Promise<CheckOutcome> {
  ctx.log.info(`gate.${label}.start`, { message: command });
  ctx.output.section(`gatekeeper ${label}: ${command}`);
  const result = await ctx.exec(command, { cwd: ctx.target.folder, env: ctx.target.env, timeoutMs, onLine: ctx.output.line });
  const ok = !result.timedOut && result.code === 0;
  const why = result.timedOut ? `timed out after ${timeoutMs} ms` : `exit code ${result.code}`;
  if (ok) ctx.log.info(`gate.${label}.done`, { message: "passed", ok });
  else ctx.log.info(`gate.${label}.done`, { message: `${why}; full output in ${ctx.output.path}`, ok, output: result.tail });
  return { ok, detail: result.timedOut ? why : `${why}: ${result.tail.slice(-10).join("\n")}` };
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

/** The command the Gatekeeper runs as the target's tests, or null with the reason none is run. */
export function resolveTestCommand(target: TargetConfig, packageJson: string | null): { command: string } | { command: null; reason: string } {
  if (target.testCommand === null) return { command: null, reason: "testCommand is null in crew.config.ts" };
  if (target.testCommand !== undefined) return { command: target.testCommand };
  if (packageJson === null || testScript(packageJson) === null) return { command: null, reason: "no test script in package.json" };
  return { command: defaultTestCommand(target.install) };
}

export function realChecks(ctx: CheckContext): GatekeeperChecks {
  let baseUrl = ctx.target.baseUrl;
  const repo: Git = { run: ctx.run, cwd: ctx.target.folder };
  const restoring = <T>(step: () => Promise<T>): Promise<T> => withGeneratedRestored(repo, ctx.target, ctx.log, step);
  return {
    rebuild: async () => {
      const timeoutMs = ctx.target.buildTimeoutMs ?? ctx.config.timeouts.buildMs;
      const build = await markedBuild(repo, () => restoring(() => runChecked(ctx, "build", ctx.target.build, timeoutMs)), (outcome) => outcome.ok);
      if (build.ok) baseUrl = await ctx.restartSite();
      return build;
    },
    runTests: async () => {
      const tests = resolveTestCommand(ctx.target, readPackageJson(ctx.target.folder));
      if (tests.command === null) {
        ctx.log.info("gate.tests.skipped", { message: tests.reason });
        return null;
      }
      return restoring(() => runChecked(ctx, "tests", tests.command, ctx.target.testTimeoutMs ?? ctx.config.gatekeeper.testMs));
    },
    reaudit: (pages, shotDir) => reaudit(ctx, baseUrl, pages, shotDir),
    invalidateBuild: () => invalidateMarker(repo),
  };
}
