import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveFixScope } from "../../config/fixScope.js";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import type { Ledger } from "../../ledger/schema.js";
import { moveIssues, recordInterruption } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import { fixerDir } from "../../run/runDir.js";
import type { FileRunner } from "../../util/runFile.js";
import { restoreGenerated } from "../../vcs/generated.js";
import { BASE_BRANCH, checkout, commitAll, commitsAhead, currentBranch, ensureBranch, headSha, stashChanges, status, type Git } from "../../vcs/git.js";
import { fixerCommand, isLaunchRefusal, isUsageLimit, trimOutput, unsafeArgumentReason } from "./command.js";
import { existingFixCommits } from "./existingFix.js";
import { checkExistingPr } from "./existingPr.js";
import { fixesTried, groupAttempts, groupIssues, groupRules, isInterrupted, type IssueGroup } from "./group.js";
import { buildTask } from "./task.js";
import type { SubagentOutcome, TirionRunner } from "./tirion.js";
import { parseResetTime } from "./usageReset.js";

export interface FixerHandoff {
  role: "fixer";
  target: string;
  groupsReady: number;
  groupsFailed: number;
  groupsLeft: number;
  prsFound: number;
  usageLimited: boolean;
  skipped: boolean;
}

export interface FixerDeps {
  config: CrewConfig;
  target: TargetConfig;
  ledger: LedgerStore;
  log: Logger;
  runDir: string;
  run: FileRunner;
  tirion: TirionRunner;
  maxFixes?: number;
}

export type DeferredOutcome = { kind: "usage_limit"; reason: string; resetsAt: string | null } | { kind: "launch_failed"; reason: string };
export type FixOutcome = { kind: "ready" } | { kind: "failed"; reason: string } | DeferredOutcome;

const now = (): string => new Date().toISOString();

function ids(group: IssueGroup): string[] {
  return group.issues.map((issue) => issue.id);
}

function repoOf(deps: FixerDeps): Git {
  return { run: deps.run, cwd: deps.target.folder };
}

export function refreshGroup(deps: Pick<FixerDeps, "ledger">, group: IssueGroup): IssueGroup {
  const issues = deps.ledger.snapshot().issues.filter((issue) => group.issues.some((old) => old.id === issue.id));
  return { ...group, issues };
}

/** Another group's or a person's uncommitted changes are never carried onto a fix branch. */
async function assertCleanFor(repo: Git, branch: string): Promise<void> {
  const dirty = (await status(repo)) !== "";
  if (dirty && (await currentBranch(repo)) !== branch) {
    throw new Error(`${repo.cwd} has uncommitted changes outside ${branch}; refusing to switch branches`);
  }
}

function failureReason(outcome: SubagentOutcome, timeoutMs: number): string {
  if (outcome.status === "timed_out") return `Tirion timed out after ${timeoutMs} ms and was stopped`;
  if (outcome.status === "cancelled") return "Tirion was cancelled";
  return `Tirion exited with code ${outcome.exitCode}: ${trimOutput(outcome.output, 500)}`;
}

/** The attempt is committed locally so the next group starts from a clean tree. */
async function attempt(deps: FixerDeps, group: IssueGroup, previousFailure?: string): Promise<FixOutcome> {
  const { target, config, log } = deps;
  const repo = repoOf(deps);
  await ensureBranch(repo, group.branch);
  const before = { head: await headSha(repo), status: await status(repo) };
  const logDir = fixerDir(deps.runDir);
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `${target.name}-${group.slug}.log`);
  const number = groupAttempts(group);
  appendFileSync(logFile, `\n===== attempt ${number} at ${now()} =====\n`);
  const task = buildTask(group, { target: target.name, scope: resolveFixScope(config, target) }, previousFailure);
  const taskFile = resolve(logDir, `${group.slug}.attempt-${number}.task.md`);
  writeFileSync(taskFile, task);
  const folder = resolve(target.folder);
  const command = fixerCommand(config.fixer, folder, taskFile);
  const unsafe = unsafeArgumentReason(command);
  if (unsafe) return { kind: "failed", reason: unsafe };
  log.info("tirion.start", { message: `${group.branch}: ${group.issues.length} issues, attempt ${number}`, branch: group.branch, file: group.file, taskFile });
  const outcome = await deps.tirion(command, {
    cwd: folder,
    timeoutMs: config.fixer.timeoutMs,
    task,
    onOutput: (chunk) => appendFileSync(logFile, chunk),
  });
  log.info("tirion.finished", { message: `${outcome.status} in ${outcome.durationMs} ms`, branch: group.branch, status: outcome.status, output: trimOutput(outcome.output), logFile });
  const after = { head: await headSha(repo), status: await status(repo) };
  const changed = after.head !== before.head || after.status !== before.status;
  if (isLaunchRefusal(outcome) && !changed) return { kind: "launch_failed", reason: `Tirion did not start: ${trimOutput(outcome.output, 300)}` };
  if (isUsageLimit(outcome.output) && (outcome.status !== "succeeded" || !changed)) {
    return { kind: "usage_limit", reason: `usage limit: ${trimOutput(outcome.output, 300)}`, resetsAt: parseResetTime(outcome.output, new Date()) };
  }
  if (outcome.status !== "succeeded") return { kind: "failed", reason: failureReason(outcome, config.fixer.timeoutMs) };
  if (!changed) {
    const commits = await commitsAhead(repo, group.branch);
    if (commits.length === 0) return { kind: "failed", reason: "Tirion finished but changed nothing in the target repo" };
    log.info("fixer.fix_judged_complete", { message: `${group.branch}: Tirion changed nothing and judged the existing fix complete`, branch: group.branch, commits });
  }
  if (after.status !== "") await commitAll(repo, `night-shift: attempt ${number} on ${group.file ?? groupRules(group).join(", ")}`);
  return { kind: "ready" };
}

async function park(deps: FixerDeps, group: IssueGroup, label: string): Promise<void> {
  const repo = repoOf(deps);
  if (await stashChanges(repo, `${group.branch}: ${label}`)) deps.log.info("fixer.stashed", { message: `kept ${label} changes in git stash`, branch: group.branch });
  await checkout(repo, BASE_BRANCH);
}

async function putBack(deps: FixerDeps, group: IssueGroup, outcome: DeferredOutcome): Promise<void> {
  await deps.ledger.update((draft) => {
    moveIssues(draft, ids(group), "assigned", now(), { reason: outcome.reason });
    if (outcome.kind === "usage_limit") draft.usageLimit = { hitAt: now(), resetsAt: outcome.resetsAt, waitingUntil: null };
  });
  const data = { message: `${group.branch}: ${outcome.reason}`, branch: group.branch };
  if (outcome.kind === "usage_limit") deps.log.warn("fixer.usage_limit", { ...data, resetsAt: outcome.resetsAt });
  else deps.log.error("fixer.launch_failed", data);
  await park(deps, group, outcome.kind === "usage_limit" ? "usage-limited attempt" : "unlaunched attempt");
}

/** Safe to repeat: the stash comes first, so a kill in between leaves the group interrupted with a clean branch. */
async function recoverInterrupted(deps: FixerDeps, group: IssueGroup): Promise<void> {
  const { branch } = group;
  if (await stashChanges(repoOf(deps), `${branch}: partial edits from an interrupted attempt`)) {
    deps.log.info("fixer.partial_stashed", { message: `${branch}: kept the partial edits of an interrupted attempt in git stash`, branch });
  }
  await deps.ledger.update((draft) => recordInterruption(draft, ids(group), now()));
  deps.log.info("fixer.attempt_interrupted", { message: `${branch}: the last attempt was cut off and does not count`, branch });
}

function assignFound(draft: Ledger, group: IssueGroup): void {
  const found = draft.issues.filter((issue) => issue.state === "found").map((issue) => issue.id);
  moveIssues(draft, ids(group).filter((id) => found.includes(id)), "assigned", now());
}

async function handOverExistingFix(deps: FixerDeps, group: IssueGroup): Promise<boolean> {
  const commits = await existingFixCommits(deps, group.branch);
  if (commits.length === 0) return false;
  deps.log.info("fixer.existing_fix", { message: `${group.branch}: already has a fix (${commits.join("; ")}); checking it without running Tirion`, branch: group.branch, commits });
  await deps.ledger.update((draft) => {
    assignFound(draft, group);
    const attempted = draft.issues.some((issue) => ids(group).includes(issue.id) && issue.attempts > 0);
    moveIssues(draft, ids(group), "verifying", now(), { branch: group.branch, reason: null, existingFix: !attempted });
  });
  return true;
}

/** Keeps a kill before the next attempt from passing this one off as interrupted. */
function recordFailure(draft: Ledger, failed: readonly string[], reason: string): void {
  for (const issue of draft.issues) if (failed.includes(issue.id)) issue.reason = reason;
}

/** The interrupted group goes first, since its edits would keep any other group from switching branches. */
function openGroups(deps: FixerDeps): IssueGroup[] {
  const groups = groupIssues(deps.ledger.snapshot().issues, deps.target.name);
  return groups.sort((a, b) => Number(isInterrupted(b)) - Number(isInterrupted(a)));
}

/** With a `previousFailure` the branch's fix is known to fall short, so Tirion always runs. */
export async function fixGroup(deps: FixerDeps, start: IssueGroup, previousFailure?: string): Promise<FixOutcome> {
  await restoreGenerated(repoOf(deps), deps.target, deps.log);
  await assertCleanFor(repoOf(deps), start.branch);
  if (isInterrupted(start)) await recoverInterrupted(deps, start);
  if (previousFailure === undefined && (await handOverExistingFix(deps, start))) return { kind: "ready" };
  let group = start;
  let failure = previousFailure;
  for (;;) {
    await deps.ledger.update((draft) => {
      assignFound(draft, group);
      moveIssues(draft, ids(group), "fixing", now(), { branch: group.branch, reason: null });
    });
    group = refreshGroup(deps, group);
    const outcome = await attempt(deps, group, failure).catch((error: unknown): FixOutcome => ({ kind: "failed", reason: error instanceof Error ? error.message : String(error) }));
    if (outcome.kind === "ready") {
      await deps.ledger.update((draft) => moveIssues(draft, ids(group), "verifying", now(), { reason: null }));
      return outcome;
    }
    if (outcome.kind === "usage_limit" || outcome.kind === "launch_failed") {
      await putBack(deps, group, outcome);
      return outcome;
    }
    deps.log.warn("fixer.attempt_failed", { message: `${group.branch}: ${outcome.reason}`, branch: group.branch });
    if (fixesTried(group) >= deps.config.fixer.maxAttempts) {
      await deps.ledger.update((draft) => moveIssues(draft, ids(group), "needs_human", now(), { reason: outcome.reason }));
      await park(deps, group, "failed attempt");
      return outcome;
    }
    failure = outcome.reason;
    await deps.ledger.update((draft) => recordFailure(draft, ids(group), outcome.reason));
  }
}

/** A launch refusal tries no fix, so it does not count against `maxFixes` and the next group gets its place. */
export async function runFixer(deps: FixerDeps): Promise<FixerHandoff> {
  const { target, log } = deps;
  const groups = openGroups(deps);
  const limit = Math.min(deps.maxFixes ?? groups.length, groups.length);
  const handoff: FixerHandoff = { role: "fixer", target: target.name, groupsReady: 0, groupsFailed: 0, groupsLeft: groups.length, prsFound: 0, usageLimited: false, skipped: limit === 0 };
  if (limit === 0) {
    log.info("fixer.skipped", { message: groups.length === 0 ? "no open issues to fix" : "no fixes left in this turn's budget" });
    return handoff;
  }
  log.info("fixer.start", { message: `up to ${limit} of ${groups.length} issue groups`, groups: groups.map((g) => g.branch) });
  for (const found of groups) {
    if (handoff.groupsReady + handoff.groupsFailed >= limit) break;
    const check = await checkExistingPr(deps, found);
    if (check.kind === "resolved") {
      handoff.groupsLeft -= 1;
      handoff.prsFound += 1;
      continue;
    }
    const outcome = await fixGroup(deps, check.group);
    if (outcome.kind === "usage_limit") {
      handoff.usageLimited = true;
      break;
    }
    if (outcome.kind === "launch_failed") continue;
    handoff.groupsLeft -= 1;
    if (outcome.kind === "ready") handoff.groupsReady += 1;
    else handoff.groupsFailed += 1;
  }
  await checkout(repoOf(deps), BASE_BRANCH);
  log.info("fixer.done", { message: `${handoff.groupsReady} ready, ${handoff.groupsFailed} failed, ${handoff.prsFound} settled by an earlier PR, ${handoff.groupsLeft} left`, ...handoff });
  return handoff;
}
