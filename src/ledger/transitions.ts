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
  // Straight to pr_opened when the fork already has an open PR for the group's branch.
  found: ["assigned", "needs_human", "pr_opened"],
  // Straight to verifying when the group's branch already holds a fix.
  assigned: ["fixing", "verifying", "needs_human", "pr_opened"],
  // Back to assigned when Tirion hit a usage limit, never started or was cut off by a kill: the fix was never tried.
  // A failed Tirion run is tried again (fixing -> fixing) until the attempts run out.
  fixing: ["fixing", "verifying", "assigned", "needs_human", "pr_opened"],
  // The Gatekeeper may send an issue back to the Fixer once.
  verifying: ["pr_opened", "fixing", "needs_human"],
  // Back to found when the night watch sees the PR closed, or merged with the problem still there.
  pr_opened: ["found"],
  needs_human: [],
};

/** Several issues fixed in one group share one PR, so PRs are counted by URL. */
export function countPullRequests(issues: readonly Issue[]): number {
  return new Set(issues.filter((issue) => issue.state === "pr_opened").map((issue) => issue.prUrl ?? issue.id)).size;
}

export function isTerminal(state: IssueState): boolean {
  return TERMINAL_STATES.includes(state);
}

const ALREADY_PROPOSED = "already proposed in ";

export function alreadyProposedReason(prUrl: string): string {
  return `${ALREADY_PROPOSED}${prUrl}, waiting for review`;
}

export function isAlreadyProposed(issue: Issue): boolean {
  return issue.state === "pr_opened" && (issue.reason?.startsWith(ALREADY_PROPOSED) ?? false);
}

export const HELD_REASON = "checks passed; PR not opened (--no-pr)";

export function isHeld(issue: Issue): boolean {
  return issue.state === "verifying" && issue.prUrl === null && issue.reason === HELD_REASON;
}

export function isStillOpen(issue: Issue): boolean {
  return !isTerminal(issue.state) && !isHeld(issue);
}

export function canTransition(from: IssueState, to: IssueState): boolean {
  return ALLOWED[from].includes(to);
}

function attemptsAfter(issue: Issue, to: IssueState): number {
  if (to === "fixing") return issue.attempts + 1;
  if (issue.state === "fixing" && to === "assigned") return Math.max(0, issue.attempts - 1);
  return issue.attempts;
}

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

/** An issue already in `to` keeps its state (except `fixing`, a new attempt), so a step replayed after a crash moves nothing twice. */
export function moveIssues(
  draft: Ledger,
  ids: readonly string[],
  to: IssueState,
  at: string,
  fields: Partial<Pick<Issue, "reason" | "branch" | "commit" | "prUrl" | "sonar" | "existingFix">> = {},
): void {
  draft.issues = draft.issues.map((issue) => {
    if (!ids.includes(issue.id)) return issue;
    const moved = issue.state === to && to !== "fixing" ? issue : transitionIssue(issue, to, at, fields.reason ?? undefined);
    return { ...moved, ...fields };
  });
}

/** A failed attempt leaves its reason, so `fixing` without one means the crew was killed before the attempt ended. */
export function wasCutOff(issue: Issue): boolean {
  return issue.state === "fixing" && issue.reason === null;
}

function interruptAttempt(issue: Issue, at: string): Issue {
  const moved = transitionIssue(issue, "assigned", at, "the attempt was interrupted when the crew was stopped");
  return { ...moved, history: [...issue.history, { state: "assigned", at, interrupted: true }] };
}

/** The move to `assigned` gives the attempt back. */
export function recordInterruption(draft: Ledger, ids: readonly string[], at: string): void {
  draft.issues = draft.issues.map((issue) => (ids.includes(issue.id) && wasCutOff(issue) ? interruptAttempt(issue, at) : issue));
}

export function issueId(candidate: IssueCandidate): string {
  return stableId(candidate.target, candidate.kind, candidate.rule, candidate.key ?? candidate.selector);
}

/** Merges into the issue with the same id, so re-auditing a page never duplicates an issue or resets its state. */
export function upsertIssue(ledger: Ledger, candidate: IssueCandidate, at: string): boolean {
  const id = issueId(candidate);
  const existing = ledger.issues.find((issue) => issue.id === id);
  if (existing) {
    existing.pages = [...new Set([...existing.pages, ...candidate.pages])];
    existing.sourceFile ??= candidate.sourceFile;
    existing.seoSource ??= candidate.seoSource ?? null;
    if (existing.state === "pr_opened") existing.foundAgainAt = at;
    return false;
  }
  const { key: _key, seoSource, ...fields } = candidate;
  ledger.issues.push({
    ...fields,
    id,
    seoSource: seoSource ?? null,
    pages: [...new Set(candidate.pages)],
    state: "found",
    branch: null,
    prUrl: null,
    commit: null,
    sonar: null,
    attempts: 0,
    existingFix: false,
    reason: null,
    history: [{ state: "found", at }],
  });
  return true;
}

export function emptyTargetRecord(name: string): TargetRecord {
  return {
    name,
    stage: "pending",
    mainSha: null,
    builtAt: null,
    pages: [],
    siteChecks: { robots: null, sitemap: null },
    startedAt: null,
    finishedAt: null,
  };
}

export function targetRecord(ledger: Ledger, name: string): TargetRecord {
  ledger.targets[name] ??= emptyTargetRecord(name);
  return ledger.targets[name];
}

/** The old pages stay until the Scout replaces them, so a build that fails does not empty the report. */
export function restartAudit(ledger: Ledger, target: string, mainSha: string): void {
  const record = targetRecord(ledger, target);
  Object.assign(record, { stage: "pending", mainSha, builtAt: null, finishedAt: null, siteChecks: { robots: null, sitemap: null } });
  for (const issue of ledger.issues) if (issue.target === target) delete issue.foundAgainAt;
}

/** As a new run would find them: with the old PR, commit or attempts kept, the Gatekeeper would take the new fix for the old one. */
export function reopenIssues(ledger: Ledger, target: string, ids: readonly string[], at: string): void {
  moveIssues(ledger, ids, "found", at, { branch: null, prUrl: null, commit: null, sonar: null, existingFix: false, reason: null });
  for (const issue of ledger.issues) {
    if (!ids.includes(issue.id)) continue;
    issue.attempts = 0;
    delete issue.foundAgainAt;
  }
  const record = targetRecord(ledger, target);
  if (record.stage === "done") Object.assign(record, { stage: "audited", finishedAt: null });
}

export function stageIndex(stage: TargetStage): number {
  return TARGET_STAGES.indexOf(stage);
}

export function reached(record: TargetRecord, stage: TargetStage): boolean {
  return stageIndex(record.stage) >= stageIndex(stage);
}

/** Never moves backwards, so a replayed step cannot undo progress. */
export function advanceStage(record: TargetRecord, stage: TargetStage, at: string): void {
  if (reached(record, stage)) return;
  record.stage = stage;
  if (stage === "scouting") record.startedAt ??= at;
  if (stage === "done") record.finishedAt = at;
}
