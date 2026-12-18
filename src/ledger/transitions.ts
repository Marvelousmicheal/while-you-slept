import { stableId } from "../util/hash.js";
import {
  TARGET_STAGES,
  TERMINAL_STATES,
  type Issue,
  type IssueCandidate,
  type IssueState,
  type Ledger,
  type TargetRecord,
  type TargetStage,
} from "./schema.js";

const ALLOWED: Readonly<Record<IssueState, readonly IssueState[]>> = {
  found: ["assigned", "needs_human"],
  assigned: ["fixing", "needs_human"],
  // Back to assigned when Tirion hit a usage limit: the fix was never tried.
  // A failed Tirion run is tried again (fixing -> fixing) until the attempts run out.
  fixing: ["fixing", "verifying", "assigned", "needs_human"],
  // The Gatekeeper may send an issue back to the Fixer once.
  verifying: ["pr_opened", "fixing", "needs_human"],
  pr_opened: [],
  needs_human: [],
};

/** Several issues fixed in one group share one PR, so PRs are counted by URL. */
export function countPullRequests(issues: readonly Issue[]): number {
  return new Set(issues.filter((issue) => issue.state === "pr_opened").map((issue) => issue.prUrl ?? issue.id)).size;
}

export function isTerminal(state: IssueState): boolean {
  return TERMINAL_STATES.includes(state);
}

export function canTransition(from: IssueState, to: IssueState): boolean {
  return ALLOWED[from].includes(to);
}

function attemptsAfter(issue: Issue, to: IssueState): number {
  if (to === "fixing") return issue.attempts + 1;
  if (issue.state === "fixing" && to === "assigned") return Math.max(0, issue.attempts - 1);
  return issue.attempts;
}

/** Returns the issue moved to `to`; throws on a move the state machine does not allow. */
export function transitionIssue(issue: Issue, to: IssueState, at: string, reason?: string): Issue {
  if (!canTransition(issue.state, to)) {
    throw new Error(`Issue ${issue.id}: cannot move from ${issue.state} to ${to}`);
  }
  return {
    ...issue,
    state: to,
    attempts: attemptsAfter(issue, to),
    reason: reason ?? issue.reason,
    history: [...issue.history, { state: to, at }],
  };
}

/**
 * Moves the issues with `ids` to `to` and applies `fields`. An issue already in `to` keeps its state
 * (except `fixing`, which counts a new attempt), so replaying a step after a crash moves nothing twice.
 */
export function moveIssues(
  draft: Ledger,
  ids: readonly string[],
  to: IssueState,
  at: string,
  fields: Partial<Pick<Issue, "reason" | "branch" | "commit" | "prUrl" | "sonar">> = {},
): void {
  draft.issues = draft.issues.map((issue) => {
    if (!ids.includes(issue.id)) return issue;
    const moved = issue.state === to && to !== "fixing" ? issue : transitionIssue(issue, to, at, fields.reason ?? undefined);
    return { ...moved, ...fields };
  });
}

export function issueId(candidate: IssueCandidate): string {
  return stableId(candidate.target, candidate.kind, candidate.rule, candidate.key ?? candidate.selector);
}

/**
 * Adds a finding to the ledger, or merges its pages into the existing issue with the same id.
 * Re-auditing a page therefore never duplicates an issue or resets its state.
 * Returns true when a new issue was added.
 */
export function upsertIssue(ledger: Ledger, candidate: IssueCandidate, at: string): boolean {
  const id = issueId(candidate);
  const existing = ledger.issues.find((issue) => issue.id === id);
  if (existing) {
    existing.pages = [...new Set([...existing.pages, ...candidate.pages])];
    existing.sourceFile ??= candidate.sourceFile;
    return false;
  }
  const { key: _key, ...fields } = candidate;
  ledger.issues.push({
    ...fields,
    id,
    pages: [...new Set(candidate.pages)],
    state: "found",
    branch: null,
    prUrl: null,
    commit: null,
    sonar: null,
    attempts: 0,
    reason: null,
    history: [{ state: "found", at }],
  });
  return true;
}

export function emptyTargetRecord(name: string): TargetRecord {
  return {
    name,
    stage: "pending",
    builtAt: null,
    pages: [],
    siteChecks: { robots: null, sitemap: null },
    startedAt: null,
    finishedAt: null,
  };
}

/** The record for a target, created on first use. */
export function targetRecord(ledger: Ledger, name: string): TargetRecord {
  ledger.targets[name] ??= emptyTargetRecord(name);
  return ledger.targets[name];
}

export function stageIndex(stage: TargetStage): number {
  return TARGET_STAGES.indexOf(stage);
}

/** True when the target has reached `stage` or a later one. */
export function reached(record: TargetRecord, stage: TargetStage): boolean {
  return stageIndex(record.stage) >= stageIndex(stage);
}

/** Moves a target forward to `stage`; never moves it backwards. */
export function advanceStage(record: TargetRecord, stage: TargetStage, at: string): void {
  if (reached(record, stage)) return;
  record.stage = stage;
  if (stage === "scouting") record.startedAt ??= at;
  if (stage === "done") record.finishedAt = at;
}
