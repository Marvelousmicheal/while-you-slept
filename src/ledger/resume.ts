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
  /** The round in progress; 0 before the first round. */
  round: number;
  /** Set when a turn was running: the restart continues this target's turn. */
  turn?: number;
}

function pageProgress(record: TargetRecord): string {
  const audited = record.pages.filter((p) => p.audited).length;
  return `${audited} of ${record.pages.length} pages audited`;
}

/** The target whose turn was running wins; otherwise the first target in order that is not done. */
export function findResumePoint(ledger: Ledger, order: readonly string[]): ResumePoint {
  const total = ledger.issues.length;
  const firstOpen = ledger.issues.findIndex((issue) => !isTerminal(issue.state));
  const issueNumber = firstOpen === -1 ? total : firstOpen + 1;
  const { round, current } = ledger.schedule;
  const base = { issueNumber, total, round, turn: current?.turn };
  const target = current?.target ?? order.find((name) => ledger.targets[name]?.stage !== "done");
  if (target === undefined) return { ...base, step: "done", detail: "all targets done" };
  const record = ledger.targets[target];
  if (!record) return { ...base, target, step: "pending", detail: `${target} not started` };
  if (!reached(record, "audited")) return { ...base, target, step: record.stage, detail: `${target}: ${pageProgress(record)}` };
  const openIssue = ledger.issues.find((issue) => issue.target === target && !isTerminal(issue.state));
  return { ...base, target, step: openIssue?.state ?? record.stage, detail: `${target}: ${record.stage}` };
}

function turnText(point: ResumePoint): string {
  if (point.turn !== undefined) return `, round ${point.round}, ${point.target ?? "?"} turn ${point.turn}`;
  return point.round > 0 ? `, round ${point.round}, between turns` : "";
}

export function resumeMessage(point: ResumePoint): string {
  return `resumed at issue ${point.issueNumber} of ${point.total}, step: ${point.step} (${point.detail})${turnText(point)}`;
}
