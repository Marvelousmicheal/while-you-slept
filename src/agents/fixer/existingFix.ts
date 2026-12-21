import { branchExists, commitsAhead, createBranchAt, fetchBranch, originIsFork, remoteBranchSha, status, type Git } from "../../vcs/git.js";
import type { FixerDeps } from "./index.js";

/** Brings the fork's branch over only when it is ahead, so an empty one still starts fresh from `main`. */
async function commitsFromFork(deps: FixerDeps, repo: Git, branch: string): Promise<string[]> {
  if (!(await originIsFork(repo, deps.target.fork)) || (await remoteBranchSha(repo, branch)) === null) return [];
  const tracking = await fetchBranch(repo, branch);
  const commits = await commitsAhead(repo, tracking);
  if (commits.length > 0) await createBranchAt(repo, branch, tracking);
  return commits;
}

/**
 * The commits an earlier run left on the group's branch, or none when Tirion has to write the fix.
 * When the fork cannot be read the group is fixed as usual.
 */
export async function existingFixCommits(deps: FixerDeps, branch: string): Promise<string[]> {
  const repo: Git = { run: deps.run, cwd: deps.target.folder };
  // Uncommitted changes are an attempt that was cut off, which Tirion still has to finish.
  if ((await status(repo)) !== "") return [];
  if (await branchExists(repo, branch)) return commitsAhead(repo, branch);
  try {
    return await commitsFromFork(deps, repo, branch);
  } catch (error) {
    deps.log.warn("fixer.fork_check_failed", { message: `${branch}: ${error instanceof Error ? error.message : String(error)}; fixing as usual`, branch });
    return [];
  }
}
