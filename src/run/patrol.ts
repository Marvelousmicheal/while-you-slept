import { ensureOnCleanMain } from "../agents/scout/index.js";
import type { TargetConfig } from "../config/schema.js";
import type { Issue, Ledger } from "../ledger/schema.js";
import type { LedgerStore } from "../ledger/store.js";
import { countOf } from "../ledger/problems.js";
import { reopenIssues, restartAudit } from "../ledger/transitions.js";
import type { Logger } from "../log/logger.js";
import type { FileRunner } from "../util/runFile.js";
import type { Clock } from "../util/time.js";
import { BASE_BRANCH, canFastForwardMain, commitsAhead, fastForwardMain, fetchBranch, headSha, type Git } from "../vcs/git.js";
import { branchPr, type PrState } from "../vcs/github.js";

export interface PatrolDeps {
  targets: readonly TargetConfig[];
  ledger: LedgerStore;
  log: Logger;
  run: FileRunner;
  clock: Clock;
  /** Takes turns until no target has work left, as at the start of the night. */
  work(): Promise<void>;
  /** A target that failed earlier may work again on a newer main. */
  retryTarget(name: string): void;
}

interface WatchedPr {
  target: TargetConfig;
  branch: string;
  url: string;
}

type CheckedPr = WatchedPr & { state: PrState | "unknown" };
type MainState = "moved" | "unchanged" | "unknown";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function noteFinding(draft: Ledger, finding: string): void {
  if (draft.watch && !draft.watch.findings.includes(finding)) draft.watch.findings.push(finding);
}

function watchedPrs({ targets, ledger }: PatrolDeps): WatchedPr[] {
  const byUrl = new Map<string, WatchedPr>();
  for (const { target: name, prUrl: url, branch } of ledger.snapshot().issues) {
    const target = targets.find((t) => t.name === name);
    if (target && url && branch) byUrl.set(url, { target, branch, url });
  }
  return [...byUrl.values()];
}

async function checkPr(deps: PatrolDeps, pr: WatchedPr): Promise<CheckedPr> {
  const { target, branch, url } = pr;
  try {
    const found = await branchPr({ run: deps.run, cwd: target.folder, repo: target.fork }, branch);
    return { ...pr, state: found?.state ?? "unknown" };
  } catch (error) {
    deps.log.warn("patrol.pr_check_failed", { message: `${url}: ${errorText(error)}`, target: target.name, prUrl: url });
    return { ...pr, state: "unknown" };
  }
}

function logPrs(log: Logger, prs: readonly CheckedPr[]): void {
  const count = (state: CheckedPr["state"]): number => prs.filter((pr) => pr.state === state).length;
  const [open, merged, closed, unknown] = [count("open"), count("merged"), count("closed"), count("unknown")];
  const missing = unknown > 0 ? `, ${unknown} could not be checked` : "";
  log.info("patrol.prs", { message: `${countOf(open, "pull request")} open, ${merged} merged, ${closed} closed${missing}`, open, merged, closed, unknown });
}

function proposedIssues(deps: PatrolDeps, url: string): Issue[] {
  return deps.ledger.snapshot().issues.filter((issue) => issue.state === "pr_opened" && issue.prUrl === url);
}

async function reopen(deps: PatrolDeps, { target, url }: WatchedPr, issues: readonly Issue[], finding: string): Promise<boolean> {
  if (issues.length === 0) return false;
  const at = new Date(deps.clock.now()).toISOString();
  await deps.ledger.update((draft) => {
    reopenIssues(draft, target.name, issues.map((issue) => issue.id), at);
    noteFinding(draft, finding);
  });
  deps.log.info("patrol.reopened", { message: `${finding}; ${countOf(issues.length, "issue")} back to found`, target: target.name, prUrl: url });
  return true;
}

async function pullMain(deps: PatrolDeps, target: TargetConfig, repo: Git): Promise<void> {
  const tracking = await fetchBranch(repo, BASE_BRANCH);
  if ((await commitsAhead(repo, tracking)).length === 0) return;
  if (!(await canFastForwardMain(repo, tracking))) throw new Error(`the local ${BASE_BRANCH} has commits the fork does not have`);
  await ensureOnCleanMain({ run: deps.run, target, log: deps.log.child({ target: target.name }) });
  await fastForwardMain(repo, tracking);
}

/** Compares with the commit the ledger says was audited, so a move is not lost when a kill comes right after the pull. */
async function followMain(deps: PatrolDeps, target: TargetConfig): Promise<MainState> {
  const repo: Git = { run: deps.run, cwd: target.folder };
  try {
    const before = await headSha(repo, BASE_BRANCH);
    await pullMain(deps, target, repo);
    const mainSha = await headSha(repo, BASE_BRANCH);
    if (mainSha === (deps.ledger.snapshot().targets[target.name]?.mainSha ?? before)) return "unchanged";
    await deps.ledger.update((draft) => {
      restartAudit(draft, target.name, mainSha);
      noteFinding(draft, `${BASE_BRANCH} moved on ${target.name}`);
    });
    deps.retryTarget(target.name);
    deps.log.info("patrol.main_moved", { message: `${BASE_BRANCH} is now at ${mainSha.slice(0, 7)}; auditing again`, target: target.name });
    return "moved";
  } catch (error) {
    deps.log.warn("patrol.main_check_failed", { message: `${target.name}: ${errorText(error)}`, target: target.name });
    return "unknown";
  }
}

/** The fetch comes after GitHub said "merged", so an unchanged main means that the last audit already saw the merge. */
async function settleMerged(deps: PatrolDeps, target: TargetConfig, merged: readonly CheckedPr[]): Promise<boolean> {
  const proposed = merged.filter((pr) => proposedIssues(deps, pr.url).length > 0);
  if (proposed.length === 0) return false;
  await deps.ledger.update((draft) => {
    for (const { url } of proposed) noteFinding(draft, `${url} was merged`);
  });
  const main = await followMain(deps, target);
  if (main !== "unchanged") return main === "moved";
  let reopened = false;
  for (const pr of proposed) {
    const foundAgain = proposedIssues(deps, pr.url).filter((issue) => issue.foundAgainAt !== undefined);
    if (await reopen(deps, pr, foundAgain, `the problem ${pr.url} was meant to fix is still there`)) reopened = true;
  }
  return reopened;
}

/** True when the crew has something to do again. */
async function settlePrs(deps: PatrolDeps, prs: readonly CheckedPr[]): Promise<boolean> {
  let hasWork = false;
  for (const pr of prs.filter(({ state }) => state === "closed")) {
    if (await reopen(deps, pr, proposedIssues(deps, pr.url), `${pr.url} was closed without merging`)) hasWork = true;
  }
  for (const target of deps.targets) {
    const merged = prs.filter((pr) => pr.state === "merged" && pr.target.name === target.name);
    if (await settleMerged(deps, target, merged)) hasWork = true;
  }
  return hasWork;
}

/** Safe to repeat: only an issue still in `pr_opened` goes back into the flow, and the Fixer looks up its PR before it runs Tirion. */
export async function patrolPrs(deps: PatrolDeps): Promise<void> {
  const prs: CheckedPr[] = [];
  for (const pr of watchedPrs(deps)) prs.push(await checkPr(deps, pr));
  logPrs(deps.log, prs);
  if (!(await settlePrs(deps, prs))) return;
  await deps.work();
  // The audit of a moved main may have found a merged PR's problem again.
  if (await settlePrs(deps, prs)) await deps.work();
}

export async function patrolMains(deps: PatrolDeps): Promise<void> {
  let moved = false;
  for (const target of deps.targets) {
    const main = await followMain(deps, target);
    if (main === "moved") moved = true;
    if (main === "unchanged") deps.log.info("patrol.unchanged", { message: `${BASE_BRANCH} has not changed on ${target.name}`, target: target.name });
  }
  if (moved) await deps.work();
}
