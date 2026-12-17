import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import type { PageRecord } from "../../ledger/schema.js";
import { advanceStage, reached, targetRecord } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import { runCommand } from "../../util/exec.js";
import { crawlSite } from "./crawl.js";
import { mergePageLists, parseSitemap, sitemapPaths } from "./urls.js";

/** What the Scout hands to the Auditor. */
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
  /** Starts the site (once) and returns its base URL. */
  ensureSite(): Promise<string>;
  browser(): Promise<Browser>;
}

async function runStep(label: string, command: string, deps: ScoutDeps, timeoutMs: number): Promise<void> {
  deps.log.info(`${label}.start`, { message: command });
  const started = Date.now();
  const result = await runCommand(command, {
    cwd: deps.target.folder,
    env: deps.target.env,
    timeoutMs,
    onLine: (line) => deps.log.info(`${label}.output`, { line }),
  });
  if (result.timedOut || result.code !== 0) {
    const why = result.timedOut ? `timed out after ${timeoutMs} ms` : `exited with code ${result.code}`;
    throw new Error(`${label} (${command}) ${why}:\n${result.tail.join("\n")}`);
  }
  deps.log.info(`${label}.done`, { ms: Date.now() - started });
}

/** Installs and builds the target unless its dependencies and build output are already there. */
export async function ensureBuilt(deps: ScoutDeps): Promise<void> {
  const { target, config } = deps;
  if (!existsSync(join(target.folder, "node_modules"))) {
    await runStep("install", target.install, deps, config.timeouts.installMs);
  } else deps.log.info("install.skipped", { message: "node_modules present" });
  if (!existsSync(join(target.folder, target.buildOutput))) {
    await runStep("build", target.build, deps, config.timeouts.buildMs);
  } else deps.log.info("build.skipped", { message: `${target.buildOutput}/ present` });
}

/** Pages from the sitemap when it is usable, else from a crawl; seed pages always come first. */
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
 * The Scout: builds and serves the target, then finds the pages to audit and records them in the ledger.
 * Idempotent: a target the ledger shows as scouted is not built or crawled again.
 */
export async function runScout(deps: ScoutDeps): Promise<ScoutHandoff> {
  const { target, ledger, log } = deps;
  const record = ledger.snapshot().targets[target.name];
  if (record && reached(record, "scouted")) {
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
