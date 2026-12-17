import {
  ledgerSchema,
  type CheckResult,
  type Impact,
  type Issue,
  type IssueState,
  type Ledger,
  type TargetRecord,
  type TargetStage,
} from "../ledger/schema.js";

/** The steps a target card shows; `fixing` and `verifying` come from its issues. */
export const DISPLAY_STAGES = ["scouting", "auditing", "fixing", "verifying", "done"] as const;
export type DisplayStage = (typeof DISPLAY_STAGES)[number] | "pending";

export interface ScreenshotView {
  url: string;
  label: string;
}

export interface TargetView {
  name: string;
  stage: DisplayStage;
  pagesAudited: number;
  pagesTotal: number;
  a11yAverage: number | null;
  seoAverage: number | null;
  robots: CheckResult | null;
  sitemap: CheckResult | null;
  screenshots: ScreenshotView[];
}

export interface IssueView {
  id: string;
  target: string;
  kind: Issue["kind"];
  rule: string;
  impact: Impact;
  state: IssueState;
  pageCount: number;
  sourceFile: string | null;
  prUrl: string | null;
}

export interface Summary {
  sites: number;
  pagesAudited: number;
  pagesTotal: number;
  issues: number;
  prsOpened: number;
  needsHuman: number;
}

export interface DashboardView {
  runId: string;
  startedAt: string | null;
  endedAt: string | null;
  resumes: number;
  summary: Summary;
  targets: TargetView[];
  issues: IssueView[];
  reportAvailable: boolean;
}

/** What the run folder holds besides the ledger: screenshot file names per target, and the report. */
export interface RunFiles {
  screenshots: Record<string, string[]>;
  reportAvailable: boolean;
}

/** Parses ledger text; undefined when it is torn, half-written or does not match the schema. */
export function parseLedgerText(text: string): Ledger | undefined {
  try {
    const parsed = ledgerSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function displayStage(stage: TargetStage, issues: readonly Issue[]): DisplayStage {
  if (stage === "done") return "done";
  if (issues.some((issue) => issue.state === "verifying")) return "verifying";
  if (issues.some((issue) => issue.state === "assigned" || issue.state === "fixing")) return "fixing";
  if (stage === "auditing" || stage === "audited") return "auditing";
  return stage === "pending" ? "pending" : "scouting";
}

/** Rounded mean of the known values; null when there are none. */
export function average(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  return Math.round(known.reduce((sum, value) => sum + value, 0) / known.length);
}

function screenshotViews(record: TargetRecord, files: readonly string[]): ScreenshotView[] {
  return files.map((file) => {
    const page = record.pages.find((p) => p.screenshot?.replaceAll("\\", "/") === `screenshots/${record.name}/${file}`);
    return { url: `/screenshots/${encodeURIComponent(record.name)}/${encodeURIComponent(file)}`, label: page?.path ?? file };
  });
}

function targetView(record: TargetRecord, issues: readonly Issue[], files: readonly string[]): TargetView {
  return {
    name: record.name,
    stage: displayStage(record.stage, issues.filter((issue) => issue.target === record.name)),
    pagesAudited: record.pages.filter((p) => p.audited).length,
    pagesTotal: record.pages.length,
    a11yAverage: average(record.pages.map((p) => p.a11yScore)),
    seoAverage: average(record.pages.map((p) => p.seoScore)),
    robots: record.siteChecks.robots,
    sitemap: record.siteChecks.sitemap,
    screenshots: screenshotViews(record, files),
  };
}

function issueView(issue: Issue): IssueView {
  return {
    id: issue.id,
    target: issue.target,
    kind: issue.kind,
    rule: issue.rule,
    impact: issue.impact,
    state: issue.state,
    pageCount: issue.pages.length,
    sourceFile: issue.sourceFile?.path ?? null,
    prUrl: issue.prUrl,
  };
}

function summarize(targets: readonly TargetView[], issues: readonly Issue[]): Summary {
  return {
    sites: targets.length,
    pagesAudited: targets.reduce((sum, t) => sum + t.pagesAudited, 0),
    pagesTotal: targets.reduce((sum, t) => sum + t.pagesTotal, 0),
    issues: issues.length,
    prsOpened: issues.filter((issue) => issue.state === "pr_opened").length,
    needsHuman: issues.filter((issue) => issue.state === "needs_human").length,
  };
}

/** Builds what the page shows from the last good ledger; an empty view until the ledger first reads. */
export function buildView(runId: string, ledger: Ledger | undefined, files: RunFiles): DashboardView {
  const issues = ledger?.issues ?? [];
  const targets = Object.values(ledger?.targets ?? {}).map((record) =>
    targetView(record, issues, files.screenshots[record.name] ?? []),
  );
  return {
    runId,
    startedAt: ledger?.startedAt ?? null,
    endedAt: ledger?.endedAt ?? null,
    resumes: ledger?.resumes.length ?? 0,
    summary: summarize(targets, issues),
    targets,
    issues: issues.map(issueView),
    reportAvailable: files.reportAvailable,
  };
}
