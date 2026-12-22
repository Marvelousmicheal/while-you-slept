import {
  IMPACTS,
  ledgerSchema,
  type CheckResult,
  type Impact,
  type Issue,
  type IssueState,
  type Ledger,
  type TargetRecord,
  type TargetStage,
} from "../ledger/schema.js";
import { groupProblems, type Problem } from "../ledger/problems.js";
import { countPullRequests, reached } from "../ledger/transitions.js";
import { WAIT_HEARTBEAT_MS } from "../run/usageWait.js";
import type { TimelineMarker } from "./logEntries.js";
import { ruleTitle } from "./ruleTitles.js";

export const DISPLAY_STEPS = ["scouting", "auditing", "fixing", "verifying", "done"] as const;
export type DisplayStep = (typeof DISPLAY_STEPS)[number];
export type StepStatus = "done" | "current" | "skipped" | "pending";

export interface TargetStep {
  name: DisplayStep;
  status: StepStatus;
}

export type RunStatus = "live" | "waiting" | "idle" | "finished";
export const LIVE_WINDOW_MS = 60_000;
/** A crew that waits or keeps watch logs only its heartbeat, so it counts as alive until one is a minute late. */
export const WAITING_WINDOW_MS = WAIT_HEARTBEAT_MS + LIVE_WINDOW_MS;

export interface Activity {
  logUpdatedAt: string | null;
  now: number;
  lastLogAt?: string | null;
  finishedAt?: string | null;
  logMarkers?: readonly TimelineMarker[];
}

export interface ScreenshotView {
  url: string;
  label: string;
}

export interface TargetView {
  name: string;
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

export interface ProblemView {
  id: string;
  target: string;
  kinds: Issue["kind"][];
  rules: string[];
  title: string;
  impact: Impact;
  state: IssueState;
  elementCount: number;
  pageCount: number;
  sourceFile: string | null;
  prUrl: string | null;
  branch: string | null;
}

export interface Summary {
  sites: number;
  pagesAudited: number;
  pagesTotal: number;
  problems: number;
  elements: number;
  fixed: number;
  prsOpened: number;
  needsHuman: number;
}

export interface DashboardView {
  runId: string;
  startedAt: string | null;
  endedAt: string | null;
  status: RunStatus;
  finishedAt: string | null;
  /** Null while the run is live, so a busy log does not resend the whole state for every line. */
  lastEventAt: string | null;
  waitingForResetAt: string | null;
  resumes: number;
  summary: Summary;
  targets: TargetView[];
  problems: ProblemView[];
  timeline: TimelineMarker[];
  reportAvailable: boolean;
}

export interface RunFiles {
  screenshots: Record<string, string[]>;
  reportAvailable: boolean;
}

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

function issueStep(issues: readonly Issue[], active: readonly IssueState[], ran: IssueState, targetDone: boolean): StepStatus {
  if (issues.some((issue) => active.includes(issue.state))) return "current";
  if (issues.some((issue) => issue.history.some((h) => h.state === ran))) return "done";
  return targetDone ? "skipped" : "pending";
}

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

export function runStatus(ledger: Ledger | undefined, activity: Activity): { status: RunStatus; finishedAt: string | null } {
  const endedAt = ledger?.endedAt ?? activity.finishedAt;
  if (endedAt) return { status: "finished", finishedAt: endedAt };
  const { logUpdatedAt, now } = activity;
  const quietMs = logUpdatedAt === null ? Infinity : now - Date.parse(logUpdatedAt);
  if (ledger?.usageLimit?.waitingUntil && quietMs < WAITING_WINDOW_MS) return { status: "waiting", finishedAt: null };
  const onWatch = ledger?.watch?.endedAt === null;
  if (quietMs < (onWatch ? WAITING_WINDOW_MS : LIVE_WINDOW_MS)) return { status: "live", finishedAt: null };
  const records = Object.values(ledger?.targets ?? {});
  if (records.length > 0 && records.every((r) => r.stage === "done")) {
    return { status: "finished", finishedAt: latest(records.map((r) => r.finishedAt)) ?? logUpdatedAt };
  }
  return { status: "idle", finishedAt: null };
}

/** Uses times written by the crew, because copying a run folder changes the file times. */
function lastEventAt(ledger: Ledger | undefined, activity: Activity): string | null {
  const resumedAt = ledger?.resumes.map((resume) => resume.at) ?? [];
  return latest([ledger?.startedAt ?? null, activity.lastLogAt ?? null, ...resumedAt]);
}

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

function problemView({ target, key, state, issues }: Problem): ProblemView {
  const worstFirst = [...issues].sort((a, b) => IMPACTS.indexOf(b.impact) - IMPACTS.indexOf(a.impact));
  const [worst] = worstFirst;
  return {
    id: `${target} ${key}`,
    target,
    kinds: [...new Set(worstFirst.map((issue) => issue.kind))],
    rules: [...new Set(worstFirst.map((issue) => issue.rule))],
    title: ruleTitle(worst?.rule ?? key),
    impact: worst?.impact ?? "minor",
    state,
    elementCount: issues.length,
    pageCount: new Set(issues.flatMap((issue) => issue.pages)).size,
    sourceFile: worst?.sourceFile?.path ?? null,
    prUrl: issues.find((issue) => issue.prUrl)?.prUrl ?? null,
    branch: issues.find((issue) => issue.branch)?.branch ?? null,
  };
}

function isFixed({ state, issues }: Problem): boolean {
  return state !== "needs_human" && issues.every((issue) => issue.history.some((h) => h.state === "verifying"));
}

function summarize(targets: readonly TargetView[], issues: readonly Issue[], problems: readonly Problem[]): Summary {
  return {
    sites: targets.length,
    pagesAudited: targets.reduce((sum, t) => sum + t.pagesAudited, 0),
    pagesTotal: targets.reduce((sum, t) => sum + t.pagesTotal, 0),
    problems: problems.length,
    elements: issues.length,
    fixed: problems.filter((problem) => isFixed(problem)).length,
    prsOpened: countPullRequests(issues),
    needsHuman: problems.filter((problem) => problem.state === "needs_human").length,
  };
}

const RESUME_STEPS: Readonly<Record<string, string>> = { scouting: "scouting", auditing: "the audit", fixing: "a fix", verifying: "the checks" };

/** "resumed at issue 1 of 5, step: auditing (site: 2 of 10 pages audited), ..." becomes "Resumed during the audit, 2 of 10 pages". */
export function resumeLabel(message: string): string {
  const step = RESUME_STEPS[/step: (\w+)/.exec(message)?.[1] ?? ""];
  const [, done, total] = /\b(\d{1,6}) of (\d{1,6}) pages audited/.exec(message) ?? [];
  const pages = done && total ? `${done} of ${total}` : null;
  if (!step) return "Resumed after a restart";
  return step === "the audit" && pages ? `Resumed during the audit, ${pages} pages` : `Resumed during ${step}`;
}

function ledgerMarkers(ledger: Ledger): TimelineMarker[] {
  const markers: TimelineMarker[] = ledger.resumes.map((r) => ({ at: r.at, kind: "resume", target: null, label: resumeLabel(r.message) }));
  for (const record of Object.values(ledger.targets)) {
    if (record.startedAt) markers.push({ at: record.startedAt, kind: "stage", target: record.name, label: "Started" });
    if (record.finishedAt) markers.push({ at: record.finishedAt, kind: "stage", target: record.name, label: "Done" });
  }
  return markers;
}

export function buildTimeline(ledger: Ledger | undefined, logMarkers: readonly TimelineMarker[]): TimelineMarker[] {
  if (!ledger) return [];
  const sorted = [...ledgerMarkers(ledger), ...logMarkers]
    .filter((m) => m.at >= ledger.startedAt)
    .sort((a, b) => a.at.localeCompare(b.at));
  // A wait logs a heartbeat every few minutes; only its first one marks the pause.
  return sorted.filter((m, i) => m.kind !== "pause" || sorted[i - 1]?.kind !== "pause");
}

export function buildView(runId: string, ledger: Ledger | undefined, files: RunFiles, activity: Activity): DashboardView {
  const issues = ledger?.issues ?? [];
  const problems = groupProblems(issues);
  const run = runStatus(ledger, activity);
  const targets = Object.values(ledger?.targets ?? {}).map((record) =>
    targetView(record, issues, files.screenshots[record.name] ?? []),
  );
  return {
    runId,
    startedAt: ledger?.startedAt ?? null,
    endedAt: ledger?.endedAt ?? null,
    ...run,
    lastEventAt: run.status === "live" ? null : lastEventAt(ledger, activity),
    waitingForResetAt: run.status === "waiting" ? (ledger?.usageLimit?.resetsAt ?? null) : null,
    resumes: ledger?.resumes.length ?? 0,
    summary: summarize(targets, issues, problems),
    targets,
    problems: problems.map((problem) => problemView(problem)),
    timeline: buildTimeline(ledger, activity.logMarkers ?? []),
    reportAvailable: files.reportAvailable,
  };
}
