import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import type { PageRecord } from "../../ledger/schema.js";
import { advanceStage, reached, targetRecord } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import type { OutputFile } from "../../log/outputFile.js";
import type { CommandRunner } from "../../util/exec.js";
import type { FileRunner } from "../../util/runFile.js";
import { decideFreshness, markedBuild, readMarker, readTreeState } from "../../vcs/buildMarker.js";
import { restoreGenerated, withGeneratedRestored } from "../../vcs/generated.js";
import { BASE_BRANCH, checkout, headSha, type Git } from "../../vcs/git.js";
import { crawlSite } from "./crawl.js";
import { mergePageLists, parseSitemap, sitemapPaths } from "./urls.js";

export interface ScoutHandoff {
  role: "scout";
  target: string;
  baseUrl: string;
  pageCount: number;
  sources: Record<PageRecord["source"], number>;
  /** True when this call found the work already done in the ledger and repeated nothing. */
  skipped: boolean;
}

export interface ScoutDeps {
  config: CrewConfig;
  target: TargetConfig;
  ledger: LedgerStore;
  log: Logger;
  run: FileRunner;
  exec: CommandRunner;
  output: OutputFile;
  ensureSite(): Promise<string>;
  browser(): Promise<Browser>;
}

async function runStep(label: string, command: string, deps: ScoutDeps, timeoutMs: number): Promise<void> {
  deps.log.info(`${label}.start`, { message: command });
  deps.output.section(`${label}: ${command}`);
  const started = Date.now();
  const result = await deps.exec(command, {
    cwd: deps.target.folder,
    env: deps.target.env,
    timeoutMs,
    onLine: deps.output.line,
  });
  if (result.timedOut || result.code !== 0) {
    const why = result.timedOut ? `timed out after ${timeoutMs} ms` : `exited with code ${result.code}`;
    deps.log.error(`${label}.failed`, { message: `${why}; full output in ${deps.output.path}`, output: result.tail });
    throw new Error(`${label} (${command}) ${why}`);
  }
  deps.log.info(`${label}.done`, { ms: Date.now() - started });
}

function repoOf(deps: ScoutDeps): Git {
  return { run: deps.run, cwd: deps.target.folder };
}

/**
 * Never discards changes: a dirty tree stops the target instead of being reset. Only the generated
 * paths a build killed mid-way may have left changed are restored first.
 */
async function ensureOnCleanMain(deps: ScoutDeps): Promise<void> {
  const repo = repoOf(deps);
  await restoreGenerated(repo, deps.target, deps.log);
  const tree = await readTreeState(repo);
  if (!tree.clean) {
    throw new Error(`${deps.target.name} has uncommitted changes on ${tree.branch}; commit or stash them so the crew can audit a clean ${BASE_BRANCH}`);
  }
  if (tree.branch === BASE_BRANCH) return;
  deps.log.info("scout.checkout", { message: `on ${tree.branch}, checking out ${BASE_BRANCH}`, branch: tree.branch });
  await checkout(repo, BASE_BRANCH);
}

/** Returns true when it built, so a site already serving the old output can be restarted. */
export async function ensureBuilt(deps: ScoutDeps): Promise<boolean> {
  const { target, config } = deps;
  const repo = repoOf(deps);
  await ensureOnCleanMain(deps);
  if (!existsSync(join(target.folder, "node_modules"))) {
    await runStep("install", target.install, deps, config.timeouts.installMs);
  } else deps.log.info("install.skipped", { message: "node_modules present" });
  const freshness = decideFreshness({
    tree: await readTreeState(repo),
    mainSha: await headSha(repo, BASE_BRANCH),
    marker: await readMarker(repo),
    outputPresent: existsSync(join(target.folder, target.buildOutput)),
  });
  if (freshness.fresh) {
    deps.log.info("build.skipped", { message: `${target.buildOutput}/ is a fresh build of ${BASE_BRANCH}` });
    return false;
  }
  deps.log.info("build.stale", { message: freshness.reason, reason: freshness.reason });
  const timeoutMs = target.buildTimeoutMs ?? config.timeouts.buildMs;
  await markedBuild(repo, () => withGeneratedRestored(repo, target, deps.log, () => runStep("build", target.build, deps, timeoutMs)), () => true);
  return true;
}

async function discoverPages(deps: ScoutDeps, baseUrl: string): Promise<PageRecord[]> {
  const { target, config, log } = deps;
  let fromSitemap: string[] = [];
  try {
    const response = await fetch(new URL("/sitemap.xml", baseUrl), { signal: AbortSignal.timeout(10_000) });
    const type = response.headers.get("content-type") ?? "";
    if (response.ok && /xml/.test(type)) {
      const sitemap = parseSitemap(await response.text());
      if (sitemap.kind === "urlset") fromSitemap = sitemapPaths(sitemap.locs, baseUrl);
    }
    log.info("sitemap.read", { message: `${fromSitemap.length} pages`, status: response.status, contentType: type });
  } catch (error) {
    log.warn("sitemap.unreadable", { message: error instanceof Error ? error.message : String(error) });
  }
  let fromCrawl: string[] = [];
  if (fromSitemap.length === 0) {
    fromCrawl = await crawlSite(await deps.browser(), baseUrl, target.seedPages, config.pageCap, config.timeouts.pageLoadMs);
    log.info("crawl.done", { message: `${fromCrawl.length} pages` });
  }
  const paths = mergePageLists(target.seedPages, [...fromSitemap, ...fromCrawl], config.pageCap);
  return paths.map((path) => ({
    path,
    url: new URL(path, baseUrl).href,
    source: target.seedPages.includes(path) ? "seed" : fromSitemap.includes(path) ? "sitemap" : "crawl",
    audited: false,
    title: null,
    screenshot: null,
    a11yScore: null,
    seoScore: null,
    error: null,
  }));
}

function handoff(deps: ScoutDeps, baseUrl: string, skipped: boolean): ScoutHandoff {
  const pages = deps.ledger.snapshot().targets[deps.target.name]?.pages ?? [];
  const sources = { seed: 0, sitemap: 0, crawl: 0 };
  for (const page of pages) sources[page.source] += 1;
  return { role: "scout", target: deps.target.name, baseUrl, pageCount: pages.length, sources, skipped };
}

/**
 * Safe to repeat: a target the ledger shows as scouted is not crawled again. Until its baseline audit
 * is done, a resume still checks the build is fresh, since the audit must see `main`.
 */
export async function runScout(deps: ScoutDeps): Promise<ScoutHandoff> {
  const { target, ledger, log } = deps;
  const record = ledger.snapshot().targets[target.name];
  if (record && reached(record, "scouted")) {
    if (!reached(record, "audited")) await ensureBuilt(deps);
    log.info("scout.skipped", { message: `already scouted: ${record.pages.length} pages` });
    return handoff(deps, target.baseUrl, true);
  }
  const now = (): string => new Date().toISOString();
  await ledger.update((draft) => advanceStage(targetRecord(draft, target.name), "scouting", now()));
  await ensureBuilt(deps);
  const baseUrl = await deps.ensureSite();
  const pages = await discoverPages(deps, baseUrl);
  await ledger.update((draft) => {
    const rec = targetRecord(draft, target.name);
    rec.builtAt ??= now();
    rec.pages = pages;
    advanceStage(rec, "scouted", now());
  });
  log.info("scout.done", { message: `${pages.length} pages to audit`, pages: pages.map((p) => p.path) });
  return handoff(deps, baseUrl, false);
}
