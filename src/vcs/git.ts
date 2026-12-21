import { mustRun, type FileRunner } from "../util/runFile.js";

export const FIX_BRANCH_PREFIX = "night-shift/";
export const BASE_BRANCH = "main";

export interface Git {
  run: FileRunner;
  cwd: string;
}

function git(repo: Git, args: readonly string[]): Promise<string> {
  return mustRun(repo.run, "git", args, { cwd: repo.cwd });
}

/** Safety rule: the crew only ever writes to its own fix branches, never to `main`. */
export function assertFixBranch(branch: string): void {
  if (!branch.startsWith(FIX_BRANCH_PREFIX) || branch === BASE_BRANCH) {
    throw new Error(`Refusing to write to "${branch}": only ${FIX_BRANCH_PREFIX}* branches may be changed`);
  }
}

export function currentBranch(repo: Git): Promise<string> {
  return git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

export async function branchExists(repo: Git, branch: string): Promise<boolean> {
  const result = await repo.run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo.cwd });
  return result.code === 0;
}

export async function localBranches(repo: Git, prefix: string): Promise<string[]> {
  const out = await git(repo, ["for-each-ref", "--format=%(refname:short)", `refs/heads/${prefix}`]);
  return out.split("\n").filter(Boolean);
}

export function headSha(repo: Git, ref = "HEAD"): Promise<string> {
  return git(repo, ["rev-parse", ref]);
}

export function status(repo: Git): Promise<string> {
  return git(repo, ["status", "--porcelain"]);
}

/** Git may answer relative to `repo.cwd`, so the caller must resolve the path. */
export function gitPath(repo: Git, path: string): Promise<string> {
  return git(repo, ["rev-parse", "--git-path", path]);
}

export async function changedTrackedFiles(repo: Git): Promise<string[]> {
  const out = await git(repo, ["diff", "--name-only", "--no-renames", "HEAD"]);
  return out.split("\n").filter(Boolean);
}

/** `:(literal)` keeps git from reading a file name as a pattern, so nothing but the named files is restored. */
export async function restoreFromHead(repo: Git, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  await git(repo, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...paths.map((path) => `:(literal)${path}`)]);
}

export function checkout(repo: Git, ref: string): Promise<string> {
  return git(repo, ["checkout", ref]);
}

/** Creates the branch only when it does not exist yet, so a repeated step reuses it. */
export async function ensureBranch(repo: Git, branch: string): Promise<{ created: boolean }> {
  assertFixBranch(branch);
  if (await branchExists(repo, branch)) {
    if ((await currentBranch(repo)) !== branch) await checkout(repo, branch);
    return { created: false };
  }
  await git(repo, ["checkout", "-b", branch, BASE_BRANCH]);
  return { created: true };
}

export async function commitAll(repo: Git, message: string): Promise<string> {
  assertFixBranch(await currentBranch(repo));
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-m", message]);
  return headSha(repo);
}

export async function squashBranch(repo: Git, message: string): Promise<string> {
  assertFixBranch(await currentBranch(repo));
  const base = await git(repo, ["merge-base", BASE_BRANCH, "HEAD"]);
  await git(repo, ["reset", "--soft", base]);
  if ((await status(repo)) === "") throw new Error("The branch has no changes against main");
  await git(repo, ["commit", "-m", message]);
  return headSha(repo);
}

export function diffNumstat(repo: Git): Promise<string> {
  return git(repo, ["diff", "--numstat", "--no-renames", `${BASE_BRANCH}...HEAD`]);
}

export function lastCommitSubject(repo: Git): Promise<string> {
  return git(repo, ["log", "-1", "--format=%s"]);
}

/** Keeps a failed attempt's changes recoverable in the stash and leaves the tree clean for the next group. */
export async function stashChanges(repo: Git, message: string): Promise<boolean> {
  if ((await status(repo)) === "") return false;
  await git(repo, ["stash", "push", "--include-untracked", "-m", message]);
  return true;
}

export async function remoteBranchSha(repo: Git, branch: string): Promise<string | null> {
  const out = await git(repo, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
  return out.split(/\s+/)[0] || null;
}

/** True when `origin` points at the fork, so a push can never reach the upstream repo. */
export async function originIsFork(repo: Git, fork: string): Promise<boolean> {
  const url = (await git(repo, ["remote", "get-url", "origin"])).replace(/\.git$/, "");
  return url.endsWith(`github.com/${fork}`) || url.endsWith(`github.com:${fork}`);
}

export async function commitsAhead(repo: Git, ref: string): Promise<string[]> {
  const out = await git(repo, ["log", "--format=%h %s", `${BASE_BRANCH}..${ref}`]);
  return out.split("\n").filter(Boolean);
}

/** Updates only the remote-tracking ref, which it returns; no local branch is created or moved. */
export async function fetchBranch(repo: Git, branch: string): Promise<string> {
  const tracking = `refs/remotes/origin/${branch}`;
  await git(repo, ["fetch", "--no-tags", "origin", `+refs/heads/${branch}:${tracking}`]);
  return tracking;
}

/** False when the local `main` has commits of its own. */
export async function canFastForwardMain(repo: Git, tracking: string): Promise<boolean> {
  return (await git(repo, ["merge-base", BASE_BRANCH, tracking])) === (await headSha(repo, BASE_BRANCH));
}

/** The one move of `main` the safety rule allows: `--ff-only` only ever takes over commits that are already on the fork. */
export async function fastForwardMain(repo: Git, tracking: string): Promise<void> {
  const branch = await currentBranch(repo);
  if (branch !== BASE_BRANCH) throw new Error(`Refusing to fast-forward ${branch}: only ${BASE_BRANCH} follows the fork`);
  await git(repo, ["merge", "--ff-only", tracking]);
}

export async function createBranchAt(repo: Git, branch: string, ref: string): Promise<void> {
  assertFixBranch(branch);
  await git(repo, ["branch", "--no-track", branch, ref]);
}

export async function pushBranch(repo: Git, branch: string): Promise<void> {
  assertFixBranch(branch);
  await git(repo, ["push", "--force-with-lease", "origin", `${branch}:${branch}`]);
}
