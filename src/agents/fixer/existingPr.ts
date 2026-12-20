import { alreadyProposedReason, moveIssues } from "../../ledger/transitions.js";
import { branchPr, type GitHub } from "../../vcs/github.js";
import { branchName, branchSlug, type IssueGroup } from "./group.js";
import type { FixerDeps } from "./index.js";

export type PrCheck = { kind: "resolved"; state: "open" | "closed" } | { kind: "fix"; group: IssueGroup };

const MAX_BRANCH_NUMBER = 9;
const now = (): string => new Date().toISOString();

/** The default branch, then `-2`, `-3` and so on: a merged branch is never reused. */
export function numberedBranch(base: string, n: number): string {
  return n === 1 ? base : `${base}-${n}`;
}

function onBranch(group: IssueGroup, branch: string): IssueGroup {
  return { ...group, branch, slug: branchSlug(branch) };
}

async function resolve(deps: FixerDeps, group: IssueGroup, branch: string, to: "pr_opened" | "needs_human", prUrl: string | null, reason: string): Promise<void> {
  const ids = group.issues.map((issue) => issue.id);
  await deps.ledger.update((draft) => moveIssues(draft, ids, to, now(), { branch, prUrl, reason }));
}

async function walkBranches(deps: FixerDeps, group: IssueGroup): Promise<PrCheck> {
  const gh: GitHub = { run: deps.run, cwd: deps.target.folder, repo: deps.target.fork };
  const base = branchName(deps.target.name, group.key);
  for (let n = 1; n <= MAX_BRANCH_NUMBER; n += 1) {
    const branch = numberedBranch(base, n);
    const pr = await branchPr(gh, branch);
    if (pr === null) return { kind: "fix", group: onBranch(group, branch) };
    if (pr.state === "open") {
      await resolve(deps, group, branch, "pr_opened", pr.url, alreadyProposedReason(pr.url));
      deps.log.info("fixer.pr_exists", { message: `${branch}: ${pr.url} is open, waiting for review`, branch, prUrl: pr.url });
      return { kind: "resolved", state: "open" };
    }
    if (pr.state === "closed") {
      await resolve(deps, group, branch, "needs_human", pr.url, `a maintainer closed ${pr.url} without merging`);
      deps.log.warn("fixer.pr_closed", { message: `${branch}: ${pr.url} was closed without merging`, branch, prUrl: pr.url });
      return { kind: "resolved", state: "closed" };
    }
    deps.log.warn("fixer.pr_merged", { message: `${branch}: ${pr.url} was merged but the issue is still there; fixing on a new branch`, branch, prUrl: pr.url });
  }
  await resolve(deps, group, numberedBranch(base, MAX_BRANCH_NUMBER), "needs_human", null, `${MAX_BRANCH_NUMBER} merged fixes did not hold`);
  return { kind: "resolved", state: "closed" };
}

/**
 * Checks the fork before any Tirion run, so a fix already waiting for review is never made again.
 * When `gh` fails the group is fixed on its usual branch, as before this check existed.
 */
export async function checkExistingPr(deps: FixerDeps, group: IssueGroup): Promise<PrCheck> {
  try {
    return await walkBranches(deps, group);
  } catch (error) {
    deps.log.warn("fixer.pr_check_failed", { message: `${group.branch}: ${error instanceof Error ? error.message : String(error)}; fixing as usual`, branch: group.branch });
    return { kind: "fix", group };
  }
}
