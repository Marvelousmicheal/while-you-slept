import { join } from "node:path";
import { resolveFixScope } from "../../config/fixScope.js";
import type { CrewConfig, TargetConfig } from "../../config/schema.js";
import type { SonarResult } from "../../ledger/schema.js";
import type { LedgerStore } from "../../ledger/store.js";
import { HELD_REASON, isHeld, moveIssues } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import type { FileRunner } from "../../util/runFile.js";
import {
  BASE_BRANCH, branchExists, checkout, diffNumstat, ensureBranch, headSha, lastCommitSubject, originIsFork, pushBranch, remoteBranchSha, squashBranch, type Git,
} from "../../vcs/git.js";
import { restoreGenerated } from "../../vcs/generated.js";
import { createPr, findPr, prNumberFromUrl, type GitHub, type PullRequest } from "../../vcs/github.js";
import { groupAttempts, groupIssues, type IssueGroup } from "../fixer/group.js";
import { refreshGroup, type FixOutcome } from "../fixer/index.js";
import { decideGate, type CheckOutcome, type GateDecision } from "./decide.js";
import { commitMessage, prBody, prTitle, type PageScores, type ScoreRow } from "./pr.js";
import { checkScope, parseNumstat, scopeReason, type ScopeVerdict } from "./scope.js";

export interface GatekeeperHandoff {
  role: "gatekeeper";
  target: string;
  groupsChecked: number;
  prsOpened: number;
  needsHuman: number;
  /** Groups that passed but were kept local because of `--no-pr`. */
  held: number;
  usageLimited: boolean;
  skipped: boolean;
}

export interface ReauditResult {
  found: string[];
  errors: string[];
  scores: Record<string, PageScores>;
}

export interface GatekeeperChecks {
  rebuild(): Promise<CheckOutcome>;
  runTests(): Promise<CheckOutcome | null>;
  reaudit(pages: readonly string[], shotDir: string): Promise<ReauditResult>;
  /** Marks the current build as not reusable, since it was made from a fix branch. */
  invalidateBuild(): Promise<void>;
}

export interface GatekeeperDeps {
  config: CrewConfig;
  target: TargetConfig;
  ledger: LedgerStore;
  log: Logger;
  run: FileRunner;
  noPr: boolean;
  checks: GatekeeperChecks;
  refix(group: IssueGroup, reason: string): Promise<FixOutcome>;
  sonar(pullRequest: number): Promise<Omit<SonarResult, "at">>;
}

type GroupResult = "pr_opened" | "needs_human" | "held" | "usage_limit" | "launch_failed";

interface CheckReport {
  decision: GateDecision;
  scores: ScoreRow[];
  summary: string[];
}

type Inspection = { pass: true; report: CheckReport } | { pass: false; reason: string };

const now = (): string => new Date().toISOString();
const ids = (group: IssueGroup): string[] => group.issues.map((issue) => issue.id);

function repoOf(deps: GatekeeperDeps): Git {
  return { run: deps.run, cwd: deps.target.folder };
}

function affectedPages(group: IssueGroup): string[] {
  return [...new Set(group.issues.flatMap((issue) => issue.pages))];
}

function knownIssueIds(deps: GatekeeperDeps, pages: readonly string[]): string[] {
  return deps.ledger
    .snapshot()
    .issues.filter((issue) => issue.target === deps.target.name && issue.pages.some((p) => pages.includes(p)))
    .map((issue) => issue.id);
}

function scoreRows(deps: GatekeeperDeps, after: Record<string, PageScores>): ScoreRow[] {
  const pages = deps.ledger.snapshot().targets[deps.target.name]?.pages ?? [];
  return Object.entries(after).map(([path, scores]) => {
    const before = pages.find((p) => p.path === path);
    return { path, before: { a11y: before?.a11yScore ?? null, seo: before?.seoScore ?? null }, after: scores };
  });
}

async function check(deps: GatekeeperDeps, group: IssueGroup): Promise<CheckReport> {
  const pages = affectedPages(group);
  const build = await deps.checks.rebuild();
  const tests = build.ok ? await deps.checks.runTests() : null;
  const audit = build.ok ? await deps.checks.reaudit(pages, join("screenshots", deps.target.name, "after", group.slug)) : { found: [], errors: [], scores: {} };
  const decision = decideGate({ targeted: ids(group), known: knownIssueIds(deps, pages), found: audit.found, build, tests, auditErrors: audit.errors });
  const summary = [
    `build: ${build.ok ? "passed" : "failed"}`,
    `tests: ${tests === null ? "not run" : tests.ok ? "passed" : "failed"}`,
    `re-audit of ${pages.length} page(s): ${decision.stillPresent.length} targeted issue(s) left, ${decision.newIssues.length} new`,
  ];
  deps.log.info("gate.checked", { message: `${group.branch}: ${decision.pass ? "pass" : decision.problems.join("; ")}`, branch: group.branch, pass: decision.pass });
  return { decision, scores: scoreRows(deps, audit.scores), summary };
}

async function checkGroupScope(deps: GatekeeperDeps, group: IssueGroup): Promise<ScopeVerdict> {
  const verdict = checkScope(parseNumstat(await diffNumstat(repoOf(deps))), resolveFixScope(deps.config, deps.target));
  deps.log.info("gate.scope", {
    message: `${group.branch}: ${verdict.ok ? "in scope" : scopeReason(verdict)}`,
    branch: group.branch,
    verdict: verdict.ok ? "in_scope" : "out_of_scope",
    files: verdict.files,
    changedLines: verdict.changedLines,
  });
  return verdict;
}

/** The scope check runs first, so an out-of-scope attempt is never built, committed for a PR or pushed. */
async function inspect(deps: GatekeeperDeps, group: IssueGroup): Promise<Inspection> {
  const scope = await checkGroupScope(deps, group);
  if (!scope.ok) return { pass: false, reason: scopeReason(scope) };
  const report = await check(deps, group);
  return report.decision.pass ? { pass: true, report } : { pass: false, reason: report.decision.problems.join("; ") };
}

/** Safe to repeat: a commit made before a crash is found by its message and not made twice. */
async function ensureCommit(repo: Git, group: IssueGroup): Promise<string> {
  const message = commitMessage(group);
  const head = await headSha(repo);
  const recorded = group.issues.find((issue) => issue.commit)?.commit;
  if (recorded === head || (await lastCommitSubject(repo)) === message) return head;
  return squashBranch(repo, message);
}

async function ensurePushed(deps: GatekeeperDeps, branch: string, sha: string): Promise<void> {
  const repo = repoOf(deps);
  if ((await remoteBranchSha(repo, branch)) === sha) {
    deps.log.info("gate.push_skipped", { message: `${branch} already on origin`, branch });
    return;
  }
  await pushBranch(repo, branch);
  deps.log.info("gate.pushed", { message: `${branch} pushed to ${deps.target.fork}`, branch, sha });
}

async function ensurePr(deps: GatekeeperDeps, group: IssueGroup, report: CheckReport): Promise<PullRequest> {
  const gh: GitHub = { run: deps.run, cwd: deps.target.folder, repo: deps.target.fork };
  const existing = await findPr(gh, group.branch);
  if (existing) {
    deps.log.info("gate.pr_exists", { message: existing.url, branch: group.branch });
    return existing;
  }
  const pr = await createPr(gh, group.branch, prTitle(group), prBody(group, report.scores, report.summary));
  deps.log.info("gate.pr_opened", { message: pr.url, branch: group.branch });
  return pr;
}

async function finishWithSonar(deps: GatekeeperDeps, group: IssueGroup, prUrl: string): Promise<GroupResult> {
  const number = prNumberFromUrl(prUrl);
  const result = number === null ? { status: "skipped" as const, detail: `no PR number in ${prUrl}` } : await deps.sonar(number);
  const sonar = { ...result, at: now() };
  deps.log.info("gate.sonar", { message: `${sonar.status}: ${sonar.detail}`, branch: group.branch, sonar });
  const failed = sonar.status === "failed";
  await deps.ledger.update((draft) =>
    moveIssues(draft, ids(group), failed ? "needs_human" : "pr_opened", now(), { sonar, reason: failed ? `SonarQube quality gate failed: ${sonar.detail}` : null }),
  );
  return failed ? "needs_human" : "pr_opened";
}

async function publish(deps: GatekeeperDeps, group: IssueGroup, report: CheckReport): Promise<GroupResult> {
  const repo = repoOf(deps);
  if (!(await originIsFork(repo, deps.target.fork))) {
    await deps.ledger.update((draft) => moveIssues(draft, ids(group), "needs_human", now(), { reason: `origin is not the fork ${deps.target.fork}; refusing to push` }));
    return "needs_human";
  }
  const commit = await ensureCommit(repo, group);
  await deps.ledger.update((draft) => moveIssues(draft, ids(group), "verifying", now(), { commit }));
  await ensurePushed(deps, group.branch, commit);
  const pr = await ensurePr(deps, group, report);
  await deps.ledger.update((draft) => moveIssues(draft, ids(group), "verifying", now(), { prUrl: pr.url }));
  return finishWithSonar(deps, group, pr.url);
}

async function giveUp(deps: GatekeeperDeps, group: IssueGroup, reason: string): Promise<GroupResult> {
  await deps.ledger.update((draft) => moveIssues(draft, ids(group), "needs_human", now(), { reason: `Gatekeeper: ${reason}` }));
  return "needs_human";
}

export async function verifyGroup(deps: GatekeeperDeps, start: IssueGroup): Promise<GroupResult> {
  const repo = repoOf(deps);
  await restoreGenerated(repo, deps.target, deps.log);
  for (;;) {
    const group = refreshGroup(deps, start);
    const prUrl = group.issues.find((issue) => issue.prUrl)?.prUrl;
    if (prUrl) return finishWithSonar(deps, group, prUrl);
    if (!(await branchExists(repo, group.branch))) return giveUp(deps, group, `branch ${group.branch} is missing`);
    await ensureBranch(repo, group.branch);
    const inspection = await inspect(deps, group);
    if (inspection.pass && deps.noPr) {
      await deps.ledger.update((draft) => moveIssues(draft, ids(group), "verifying", now(), { reason: HELD_REASON }));
      return "held";
    }
    if (inspection.pass) return publish(deps, group, inspection.report);
    const { reason } = inspection;
    if (groupAttempts(group) >= deps.config.fixer.maxAttempts) return giveUp(deps, group, reason);
    deps.log.warn("gate.back_to_fixer", { message: `${group.branch}: ${reason}`, branch: group.branch });
    const outcome = await deps.refix(group, reason);
    if (outcome.kind === "usage_limit" || outcome.kind === "launch_failed") return outcome.kind;
    if (outcome.kind === "failed") return "needs_human";
  }
}

/**
 * Runs in `finally` so even a crash mid-check never leaves a fix branch's build marked as fresh.
 * The marker goes before the checkout, which can fail on a dirty tree.
 */
async function verifyGroupThenReset(deps: GatekeeperDeps, group: IssueGroup): Promise<GroupResult> {
  try {
    return await verifyGroup(deps, group);
  } finally {
    await deps.checks.invalidateBuild();
    await checkout(repoOf(deps), BASE_BRANCH);
  }
}

const COUNTERS: Record<Exclude<GroupResult, "usage_limit" | "launch_failed">, keyof Pick<GatekeeperHandoff, "prsOpened" | "needsHuman" | "held">> = {
  pr_opened: "prsOpened",
  needs_human: "needsHuman",
  held: "held",
};

/** With `--no-pr`, a group already held passed every check before, so a later turn does not check it again. */
export async function runGatekeeper(deps: GatekeeperDeps): Promise<GatekeeperHandoff> {
  const groups = groupIssues(deps.ledger.snapshot().issues, deps.target.name, ["verifying"]).filter((g) => !(deps.noPr && g.issues.every(isHeld)));
  const handoff: GatekeeperHandoff = { role: "gatekeeper", target: deps.target.name, groupsChecked: 0, prsOpened: 0, needsHuman: 0, held: 0, usageLimited: false, skipped: groups.length === 0 };
  if (groups.length === 0) {
    deps.log.info("gate.skipped", { message: "nothing to verify" });
    return handoff;
  }
  for (const group of groups) {
    const result = await verifyGroupThenReset(deps, group);
    handoff.groupsChecked += 1;
    if (result === "usage_limit") handoff.usageLimited = true;
    else if (result !== "launch_failed") handoff[COUNTERS[result]] += 1;
  }
  deps.log.info("gate.done", { message: `${handoff.prsOpened} PRs, ${handoff.needsHuman} need a human, ${handoff.held} held`, ...handoff });
  return handoff;
}
