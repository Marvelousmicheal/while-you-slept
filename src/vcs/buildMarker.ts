import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../util/atomicWrite.js";
import { BASE_BRANCH, currentBranch, gitPath, headSha, status, type Git } from "./git.js";

export const BUILD_MARKER = ".night-shift-build.json";
const EXCLUDE_LINE = `/${BUILD_MARKER}*`;

const markerSchema = z.object({
  sha: z.string().min(1),
  clean: z.boolean(),
  builtAt: z.string(),
});

export type BuildMarker = z.infer<typeof markerSchema>;

export interface TreeState {
  branch: string;
  sha: string;
  clean: boolean;
}

export interface FreshnessInput {
  tree: TreeState;
  mainSha: string;
  marker: BuildMarker | null;
  outputPresent: boolean;
}

export type Freshness = { fresh: true } | { fresh: false; reason: string };

const short = (sha: string): string => sha.slice(0, 7);

function staleReason({ tree, mainSha, marker, outputPresent }: FreshnessInput): string | null {
  if (tree.branch !== BASE_BRANCH) return `the target is on ${tree.branch}, not ${BASE_BRANCH}`;
  if (!tree.clean) return "the working tree has uncommitted changes";
  if (!outputPresent) return "the build output is missing";
  if (marker === null) return "the build marker is missing";
  if (!marker.clean) return "the build was made from a dirty working tree";
  if (marker.sha !== mainSha) return `the build was made from ${short(marker.sha)}, ${BASE_BRANCH} is at ${short(mainSha)}`;
  return null;
}

export function decideFreshness(input: FreshnessInput): Freshness {
  const reason = staleReason(input);
  return reason === null ? { fresh: true } : { fresh: false, reason };
}

export async function readTreeState(repo: Git): Promise<TreeState> {
  const [branch, sha, changes] = [await currentBranch(repo), await headSha(repo), await status(repo)];
  return { branch, sha, clean: changes === "" };
}

function markerPath(repo: Git): string {
  return join(repo.cwd, BUILD_MARKER);
}

/** An unreadable or malformed marker vouches for nothing, so it counts as missing. */
export async function readMarker(repo: Git): Promise<BuildMarker | null> {
  try {
    return markerSchema.parse(JSON.parse(await readFile(markerPath(repo), "utf8")));
  } catch {
    return null;
  }
}

export function invalidateMarker(repo: Git): Promise<void> {
  return rm(markerPath(repo), { force: true });
}

/** Excluded so the marker never makes the tree dirty and `git add -A` on a fix branch never commits it. */
async function excludeMarker(repo: Git): Promise<void> {
  const path = resolve(repo.cwd, await gitPath(repo, "info/exclude"));
  const current = await readFile(path, "utf8").catch(() => "");
  if (current.split(/\r?\n/).includes(EXCLUDE_LINE)) return;
  await mkdir(dirname(path), { recursive: true });
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${separator}${EXCLUDE_LINE}\n`);
}

export async function writeMarker(repo: Git, source: TreeState, builtAt: string): Promise<void> {
  await excludeMarker(repo);
  const marker: BuildMarker = { sha: source.sha, clean: source.clean, builtAt };
  await writeFileAtomic(markerPath(repo), `${JSON.stringify(marker)}\n`);
}

/**
 * The old marker is removed before building, so a build that fails or is killed half-way
 * leaves no marker vouching for its output. The source is read before the build may touch the tree.
 */
export async function markedBuild<T>(repo: Git, build: () => Promise<T>, succeeded: (result: T) => boolean): Promise<T> {
  const source = await readTreeState(repo);
  await invalidateMarker(repo);
  const result = await build();
  if (succeeded(result)) await writeMarker(repo, source, new Date().toISOString());
  return result;
}
