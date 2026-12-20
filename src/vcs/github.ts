import { z } from "zod";
import { mustRun, type FileRunner } from "../util/runFile.js";
import { BASE_BRANCH, assertFixBranch } from "./git.js";

export interface GitHub {
  run: FileRunner;
  cwd: string;
  /** The fork as `owner/repo`; PRs are only ever opened here. */
  repo: string;
}

const prListSchema = z.array(z.object({ url: z.string(), number: z.number(), state: z.string() }));

export interface PullRequest {
  url: string;
  number: number;
}

export type PrState = "open" | "merged" | "closed";

export interface BranchPr extends PullRequest {
  state: PrState;
}

const PR_STATES: Readonly<Record<string, PrState>> = { OPEN: "open", MERGED: "merged", CLOSED: "closed" };

async function listPrs(gh: GitHub, branch: string): Promise<BranchPr[]> {
  const out = await mustRun(gh.run, "gh", ["pr", "list", "--repo", gh.repo, "--head", branch, "--state", "all", "--json", "url,number,state"], { cwd: gh.cwd, timeoutMs: 60_000 });
  return prListSchema.parse(JSON.parse(out || "[]")).map((pr) => ({ url: pr.url, number: pr.number, state: PR_STATES[pr.state] ?? "closed" }));
}

/** The branch's PR on the fork that matters most: an open one, else a merged one, else a closed one. */
export async function branchPr(gh: GitHub, branch: string): Promise<BranchPr | null> {
  const prs = await listPrs(gh, branch);
  for (const state of ["open", "merged", "closed"] as const) {
    const found = prs.find((pr) => pr.state === state);
    if (found) return found;
  }
  return null;
}

/** An open or merged PR for the branch on the fork, so a repeated step never opens a second one. */
export async function findPr(gh: GitHub, branch: string): Promise<PullRequest | null> {
  const pr = await branchPr(gh, branch);
  return pr && pr.state !== "closed" ? { url: pr.url, number: pr.number } : null;
}

export function prNumberFromUrl(url: string): number | null {
  const match = /\/pull\/(\d+)/.exec(url);
  return match?.[1] ? Number(match[1]) : null;
}

export async function createPr(gh: GitHub, branch: string, title: string, body: string): Promise<PullRequest> {
  assertFixBranch(branch);
  const out = await mustRun(
    gh.run,
    "gh",
    ["pr", "create", "--repo", gh.repo, "--base", BASE_BRANCH, "--head", branch, "--title", title, "--body", body],
    { cwd: gh.cwd, timeoutMs: 2 * 60_000 },
  );
  const url = out.split(/\s+/).find((word) => word.includes("/pull/"));
  const number = url ? prNumberFromUrl(url) : null;
  if (!url || number === null) throw new Error(`gh pr create gave no PR URL: ${out}`);
  return { url, number };
}
