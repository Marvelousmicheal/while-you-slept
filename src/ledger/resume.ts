import { isTerminal, reached } from "./transitions.js";
import type { Ledger, TargetRecord } from "./schema.js";

export interface ResumePoint {
  /** First target with work left, in the order given; undefined when everything is done. */
  target?: string;
  /** 1-based position of the first unfinished issue (equal to `total` when none is unfinished). */
  issueNumber: number;
  total: number;
  /** The stage the target is at, or the first unfinished issue's state once auditing is done. */
  step: string;
  detail: string;
}

function pageProgress(record: TargetRecord): string {
  const audited = record.pages.filter((p) => p.audited).length;
  return `${audited} of ${record.pages.length} pages audited`;
}

/** Finds where a restarted run picks up, for the targets in `order`. */
export function findResumePoint(ledger: Ledger, order: readonly string[]): ResumePoint {
  const total = ledger.issues.length;
  const firstOpen = ledger.issues.findIndex((issue) => !isTerminal(issue.state));
  const issueNumber = firstOpen === -1 ? total : firstOpen + 1;
  const target = order.find((name) => ledger.targets[name]?.stage !== "done");
  if (target === undefined) return { issueNumber, total, step: "done", detail: "all targets done" };
  const record = ledger.targets[target];
  if (!record) return { target, issueNumber, total, step: "pending", detail: `${target} not started` };
  if (!reached(record, "audited")) {
    return { target, issueNumber, total, step: record.stage, detail: `${target}: ${pageProgress(record)}` };
  }
  const openIssue = firstOpen === -1 ? undefined : ledger.issues[firstOpen];
  return { target, issueNumber, total, step: openIssue?.state ?? record.stage, detail: `${target}: ${record.stage}` };
}

/** The log line for a resume, e.g. `resumed at issue 14 of 37, step: verifying (confs.tech: audited)`. */
export function resumeMessage(point: ResumePoint): string {
  return `resumed at issue ${point.issueNumber} of ${point.total}, step: ${point.step} (${point.detail})`;
}
