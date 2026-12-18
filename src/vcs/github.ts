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

/** An open or merged PR for the branch on the fork, so a repeated step never opens a second one. */
export async function findPr(gh: GitHub, branch: string): Promise<PullRequest | null> {
  const out = await mustRun(gh.run, "gh", ["pr", "list", "--repo", gh.repo, "--head", branch, "--state", "all", "--json", "url,number,state"], { cwd: gh.cwd, timeoutMs: 60_000 });
  const live = prListSchema.parse(JSON.parse(out || "[]")).find((pr) => pr.state !== "CLOSED");
  return live ? { url: live.url, number: live.number } : null;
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
