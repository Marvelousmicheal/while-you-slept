import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext } from "playwright";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { CheckResult, IssueCandidate, Ledger, PageRecord, SourceGuess } from "../../ledger/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import { advanceStage, reached, targetRecord, upsertIssue } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import { pathSlug } from "../../util/hash.js";
import { settleWithin, withTimeout } from "../../util/timeout.js";
import { runAxe } from "./axe.js";
import { checkPageSeo, duplicateTitleGroups, pageCheckSource } from "./seo/checks.js";
import { checkRobots, checkSitemap, fetchText } from "./seo/site.js";
import { headFile, rankFiles, readSourceFiles, tokensFor, type SourceFile } from "./sourceGuess.js";
import { scoreFindings, type Finding } from "./types.js";

export interface AuditorHandoff {
  role: "auditor";
  target: string;
  pagesTotal: number;
  pagesAuditedNow: number;
  pagesFailed: number;
  issues: { a11y: number; seo: number };
  newIssues: number;
  skipped: boolean;
}

export interface AuditorDeps {
  config: CrewConfig;
  target: TargetConfig;
  ledger: LedgerStore;
  log: Logger;
  runDir: string;
  ensureSite(): Promise<string>;
  browser(): Promise<Browser>;
}

const now = (): string => new Date().toISOString();

/** SEO findings merge per rule, so one root cause is one issue. */
function toCandidates(target: TargetConfig, pagePath: string, kind: "a11y" | "seo", findings: readonly Finding[], guess: (f: Finding) => SourceGuess | null): IssueCandidate[] {
  return findings.map((f) => ({
    target: target.name,
    kind,
    rule: f.rule,
    impact: f.impact,
    selector: f.selector,
    snippet: f.snippet,
    message: f.message,
    helpUrl: f.helpUrl,
    pages: [pagePath],
    sourceFile: guess(f),
    ...(kind === "seo" ? { key: f.rule, seoSource: f.source } : {}),
  }));
}

function countIssues(ledger: Ledger, target: string): { a11y: number; seo: number } {
  const mine = ledger.issues.filter((issue) => issue.target === target);
  return { a11y: mine.filter((i) => i.kind === "a11y").length, seo: mine.filter((i) => i.kind === "seo").length };
}

function siteFileGuess(folder: string, name: "robots.txt" | "sitemap.xml"): SourceGuess | null {
  const stem = name.split(".")[0] ?? name;
  const candidates = [`public/${name}`, `static/${name}`, `app/${stem}.ts`, `src/app/${stem}.ts`];
  const path = candidates.find((candidate) => existsSync(join(folder, candidate)));
  return path ? { path, confidence: "high", matchedOn: [name] } : null;
}

export const SITE_FILE_PAGES = ["/robots.txt", "/sitemap.xml"] as const;

export interface SiteChecks {
  robots: CheckResult;
  sitemap: CheckResult;
}

export async function checkSiteFiles(baseUrl: string, timeoutMs: number): Promise<SiteChecks> {
  const robots = checkRobots(await fetchText(new URL("/robots.txt", baseUrl).href, timeoutMs));
  const sitemap = checkSitemap(await fetchText(new URL("/sitemap.xml", baseUrl).href, timeoutMs));
  return { robots, sitemap };
}

export function siteCandidates(target: TargetConfig, checks: SiteChecks): IssueCandidate[] {
  const results = [["robots.txt", checks.robots], ["sitemap.xml", checks.sitemap]] as const;
  return results
    .filter(([, result]) => !result.ok)
    .map(([name, result]) => {
      const rule = `seo-${name.replace(".", "-")}`;
      return {
        target: target.name, kind: "seo", rule, impact: "moderate", selector: name,
        snippet: "", message: result.problems.join("; "), helpUrl: null, pages: [`/${name}`],
        sourceFile: siteFileGuess(target.folder, name),
        key: rule,
        seoSource: "raw",
      };
    });
}

async function auditSite(deps: AuditorDeps, baseUrl: string): Promise<void> {
  const { target, ledger, log } = deps;
  if (ledger.snapshot().targets[target.name]?.siteChecks.robots) return;
  const checks = await checkSiteFiles(baseUrl, deps.config.timeouts.fetchMs);
  const { robots, sitemap } = checks;
  await ledger.update((draft) => {
    targetRecord(draft, target.name).siteChecks = { robots, sitemap };
    for (const c of siteCandidates(target, checks)) upsertIssue(draft, c, now());
  });
  log.info("site.checked", { message: `robots ${robots.ok ? "ok" : "problems"}, sitemap ${sitemap.ok ? "ok" : "problems"}`, robots, sitemap });
}

export interface PageResult {
  record: Partial<PageRecord>;
  candidates: IssueCandidate[];
}

export type PageAuditContext = Pick<AuditorDeps, "target" | "config" | "runDir">;

type AuditedPage = Pick<PageRecord, "path" | "url">;

async function auditInContext(deps: PageAuditContext, context: BrowserContext, page: AuditedPage, sources: readonly SourceFile[], shotDir: string): Promise<PageResult> {
  const { target, config } = deps;
  const { pageLoadMs, fetchMs } = config.timeouts;
  const tab = await context.newPage();
  const response = await tab.goto(page.url, { waitUntil: "networkidle", timeout: pageLoadMs });
  if (!response?.ok()) throw new Error(`HTTP ${response?.status() ?? "no response"}`);
  const a11y = await runAxe(tab);
  const shotRel = join(shotDir, `${pathSlug(page.path)}.png`);
  await mkdir(join(deps.runDir, shotDir), { recursive: true });
  await tab.screenshot({ path: join(deps.runDir, shotRel), fullPage: true, timeout: pageLoadMs });
  const rendered = await tab.content();
  const raw = await fetch(page.url, { signal: AbortSignal.timeout(fetchMs) }).then((r) => r.text());
  const seo = checkPageSeo({ raw, rendered }, target.rendering);
  const head = headFile(target.folder);
  const a11yGuess = (f: Finding): SourceGuess | null => rankFiles(tokensFor(f.selector, f.snippet), sources);
  return {
    record: { title: seo.title, screenshot: shotRel, a11yScore: scoreFindings(a11y), seoScore: scoreFindings(seo.findings), error: null },
    candidates: [...toCandidates(target, page.path, "a11y", a11y, a11yGuess), ...toCandidates(target, page.path, "seo", seo.findings, () => head)],
  };
}

/** `shotDir` lets a re-audit keep its own screenshots instead of overwriting the originals. */
export async function auditPage(
  deps: PageAuditContext,
  browser: Browser,
  page: AuditedPage,
  sources: readonly SourceFile[],
  shotDir = join("screenshots", deps.target.name),
): Promise<PageResult> {
  const { browserMs, pageAuditMs } = deps.config.timeouts;
  const context = await withTimeout(browser.newContext({ viewport: { width: 1280, height: 800 } }), browserMs, "opening a browser context");
  try {
    return await withTimeout(auditInContext(deps, context, page, sources, shotDir), pageAuditMs, `the audit of ${page.path}`);
  } finally {
    await settleWithin(context.close(), browserMs);
  }
}

export function titleCandidates(target: TargetConfig, pages: readonly Pick<PageRecord, "path" | "title" | "error">[]): IssueCandidate[] {
  return duplicateTitleGroups(pages.filter((p) => !p.error)).map((group) => ({
    target: target.name, kind: "seo", rule: "seo-title-duplicate", impact: "serious",
    selector: "head > title", snippet: `<title>${group.title}</title>`,
    message: `${group.paths.length} pages share the title "${group.title}".`, helpUrl: null,
    pages: group.paths, sourceFile: headFile(target.folder), key: `seo-title-duplicate:${group.title}`,
    seoSource: pageCheckSource(target.rendering),
  }));
}

async function recordDuplicateTitles(deps: AuditorDeps): Promise<void> {
  const { target } = deps;
  await deps.ledger.update((draft) => {
    for (const c of titleCandidates(target, targetRecord(draft, target.name).pages)) upsertIssue(draft, c, now());
  });
}

export function auditorHandoff(snap: Ledger, target: string, pagesAuditedNow = 0, newIssues = 0, skipped = true): AuditorHandoff {
  const pages = snap.targets[target]?.pages ?? [];
  return { role: "auditor", target, pagesTotal: pages.length, pagesAuditedNow, pagesFailed: pages.filter((p) => p.error).length, issues: countIssues(snap, target), newIssues, skipped };
}

/** The ledger is saved after each page, so a restart audits only the pages still marked `audited: false`. */
export async function runAuditor(deps: AuditorDeps): Promise<AuditorHandoff> {
  const { target, ledger, log } = deps;
  const before = ledger.snapshot();
  const record = before.targets[target.name];
  if (!record || !reached(record, "scouted")) throw new Error(`${target.name} has not been scouted; the Auditor needs the Scout's page list`);
  const result = (pagesAuditedNow: number, newIssues: number, skipped: boolean): AuditorHandoff =>
    auditorHandoff(ledger.snapshot(), target.name, pagesAuditedNow, newIssues, skipped);
  if (reached(record, "audited")) {
    log.info("audit.skipped", { message: "already audited" });
    return result(0, 0, true);
  }
  await ledger.update((draft) => advanceStage(targetRecord(draft, target.name), "auditing", now()));
  const baseUrl = await deps.ensureSite();
  await auditSite(deps, baseUrl);
  const sources = readSourceFiles(target.folder, target.sourceDirs);
  const todo = record.pages.filter((p) => !p.audited);
  log.info("audit.start", { message: `${todo.length} of ${record.pages.length} pages left`, sourceFiles: sources.length });
  // A browser that cannot start is fatal: the pages stay unaudited for the next run, not marked failed.
  const browser = await deps.browser();
  let newIssues = 0;
  for (const [index, page] of todo.entries()) {
    let outcome: PageResult;
    try {
      outcome = await auditPage(deps, browser, page, sources);
    } catch (error) {
      outcome = { record: { error: error instanceof Error ? error.message : String(error) }, candidates: [] };
    }
    await ledger.update((draft) => {
      for (const c of outcome.candidates) if (upsertIssue(draft, c, now())) newIssues += 1;
      const rec = targetRecord(draft, target.name);
      const stored = rec.pages.find((p) => p.path === page.path);
      if (stored) Object.assign(stored, outcome.record, { audited: true });
    });
    const message = `${index + 1}/${todo.length} ${page.path}: ${outcome.candidates.length} findings`;
    if (outcome.record.error) log.warn("page.failed", { message: `${message} (${outcome.record.error})`, page: page.path });
    else log.info("page.audited", { message, page: page.path, a11yScore: outcome.record.a11yScore, seoScore: outcome.record.seoScore });
  }
  await recordDuplicateTitles(deps);
  await ledger.update((draft) => advanceStage(targetRecord(draft, target.name), "audited", now()));
  const handoff = result(todo.length, newIssues, false);
  log.info("audit.done", { message: `${handoff.issues.a11y} a11y and ${handoff.issues.seo} SEO issues`, ...handoff });
  return handoff;
}
