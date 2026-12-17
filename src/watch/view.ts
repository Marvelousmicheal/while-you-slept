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
import { reached } from "../ledger/transitions.js";
import type { TimelineMarker } from "./logEntries.js";
import { ruleTitle } from "./ruleTitles.js";

/** The steps a target card shows; `fixing` and `verifying` come from its issues. */
export const DISPLAY_STEPS = ["scouting", "auditing", "fixing", "verifying", "done"] as const;
export type DisplayStep = (typeof DISPLAY_STEPS)[number];
/** `skipped` is a step that never ran although the target moved past it (nothing to fix, for example). */
export type StepStatus = "done" | "current" | "skipped" | "pending";

export interface TargetStep {
  name: DisplayStep;
  status: StepStatus;
}

/** Live: the log changed in the last minute. Finished: the run ended. Idle: neither. */
export type RunStatus = "live" | "idle" | "finished";
export const LIVE_WINDOW_MS = 60_000;

/** What the reader knows besides the ledger: when the log last changed, and the time now. */
export interface Activity {
  logUpdatedAt: string | null;
  now: number;
  /** Stage changes and handoffs found in the log. */
  logMarkers?: readonly TimelineMarker[];
}

export interface ScreenshotView {
  url: string;
  label: string;
}

export interface TargetView {
  name: string;
  /** Where the crew serves the site, from the first page's URL. */
  url: string | null;
  stage: TargetStage;
  steps: TargetStep[];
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
  title: string;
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
  /** Issues with a fix written (it reached verifying) that did not end with a human. */
  fixed: number;
  prsOpened: number;
  needsHuman: number;
}

export interface DashboardView {
  runId: string;
  startedAt: string | null;
  endedAt: string | null;
  status: RunStatus;
  /** When the run finished: the ledger's end, else the last target's finish. */
  finishedAt: string | null;
  resumes: number;
  summary: Summary;
  targets: TargetView[];
  issues: IssueView[];
  /** Oldest first. */
  timeline: TimelineMarker[];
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

function ledgerStep(record: TargetRecord, running: TargetStage, finished: TargetStage): StepStatus {
  if (record.stage === running) return "current";
  return reached(record, finished) ? "done" : "pending";
}

/** A step driven by issue states: current while an issue is in it, done once one went through it. */
function issueStep(issues: readonly Issue[], active: readonly IssueState[], ran: IssueState, targetDone: boolean): StepStatus {
  if (issues.some((issue) => active.includes(issue.state))) return "current";
  if (issues.some((issue) => issue.history.some((h) => h.state === ran))) return "done";
  return targetDone ? "skipped" : "pending";
}

/** Each step's status; a step that never ran is never shown as done. */
export function targetSteps(record: TargetRecord, issues: readonly Issue[]): TargetStep[] {
  const targetDone = record.stage === "done";
  const statuses: Record<DisplayStep, StepStatus> = {
    scouting: ledgerStep(record, "scouting", "scouted"),
    auditing: ledgerStep(record, "auditing", "audited"),
    fixing: issueStep(issues, ["assigned", "fixing"], "fixing", targetDone),
    verifying: issueStep(issues, ["verifying"], "verifying", targetDone),
    done: targetDone ? "done" : "pending",
  };
  return DISPLAY_STEPS.map((name) => ({ name, status: statuses[name] }));
}

function latest(times: readonly (string | null)[]): string | null {
  const known = times.filter((t): t is string => t !== null).sort((a, b) => a.localeCompare(b));
  return known.at(-1) ?? null;
}

/**
 * Finished when the ledger has an end time, or when every target is done and the log went quiet;
 * live while the log changed in the last minute; idle otherwise.
 */
export function runStatus(ledger: Ledger | undefined, activity: Activity): { status: RunStatus; finishedAt: string | null } {
  if (ledger?.endedAt) return { status: "finished", finishedAt: ledger.endedAt };
  const { logUpdatedAt, now } = activity;
  if (logUpdatedAt !== null && now - Date.parse(logUpdatedAt) < LIVE_WINDOW_MS) return { status: "live", finishedAt: null };
  const records = Object.values(ledger?.targets ?? {});
  if (records.length > 0 && records.every((r) => r.stage === "done")) {
    return { status: "finished", finishedAt: latest(records.map((r) => r.finishedAt)) ?? logUpdatedAt };
  }
  return { status: "idle", finishedAt: null };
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

function originOf(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  return new URL(url).origin;
}

function targetView(record: TargetRecord, issues: readonly Issue[], files: readonly string[]): TargetView {
  return {
    name: record.name,
    url: originOf(record.pages[0]?.url),
    stage: record.stage,
    steps: targetSteps(record, issues.filter((issue) => issue.target === record.name)),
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
    title: ruleTitle(issue.rule),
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
    fixed: issues.filter((i) => i.state !== "needs_human" && i.history.some((h) => h.state === "verifying")).length,
    prsOpened: issues.filter((issue) => issue.state === "pr_opened").length,
    needsHuman: issues.filter((issue) => issue.state === "needs_human").length,
  };
}

/** Ledger-side timeline markers: each target's start and finish, and each crew resume. */
function ledgerMarkers(ledger: Ledger): TimelineMarker[] {
  const markers: TimelineMarker[] = ledger.resumes.map((r) => ({ at: r.at, kind: "resume", target: null, label: `Resumed: ${r.message}` }));
  for (const record of Object.values(ledger.targets)) {
    if (record.startedAt) markers.push({ at: record.startedAt, kind: "stage", target: record.name, label: "Started" });
    if (record.finishedAt) markers.push({ at: record.finishedAt, kind: "stage", target: record.name, label: "Done" });
  }
  return markers;
}

/** All timeline markers within the run, oldest first. */
export function buildTimeline(ledger: Ledger | undefined, logMarkers: readonly TimelineMarker[]): TimelineMarker[] {
  if (!ledger) return [];
  return [...ledgerMarkers(ledger), ...logMarkers]
    .filter((m) => m.at >= ledger.startedAt)
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Builds what the page shows from the last good ledger; an empty view until the ledger first reads. */
export function buildView(runId: string, ledger: Ledger | undefined, files: RunFiles, activity: Activity): DashboardView {
  const issues = ledger?.issues ?? [];
  const targets = Object.values(ledger?.targets ?? {}).map((record) =>
    targetView(record, issues, files.screenshots[record.name] ?? []),
  );
  return {
    runId,
    startedAt: ledger?.startedAt ?? null,
    endedAt: ledger?.endedAt ?? null,
    ...runStatus(ledger, activity),
    resumes: ledger?.resumes.length ?? 0,
    summary: summarize(targets, issues),
    targets,
    issues: issues.map(issueView),
    timeline: buildTimeline(ledger, activity.logMarkers ?? []),
    reportAvailable: files.reportAvailable,
  };
}
