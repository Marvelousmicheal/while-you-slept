import { connect } from "node:net";
import type { CrewConfig, TargetConfig } from "../config/schema.js";
import type { Ledger } from "../ledger/schema.js";
import type { RunPaths } from "../run/runDir.js";
import { fixerTaskMarker } from "../run/runDir.js";
import { bootTime } from "../run/runLock.js";
import { readChildRecords } from "../util/children.js";
import { crewProcesses, listProcesses, type ProcessInfo } from "../util/processes.js";
import type { FileRunner } from "../util/runFile.js";
import { systemClock } from "../util/time.js";
import { FIX_BRANCH_PREFIX, commitsAhead, currentBranch, localBranches, status, type Git } from "../vcs/git.js";
import { listPrs } from "../vcs/github.js";
import { findGitLocks } from "../vcs/locks.js";
import { ledgerBranches, type Collected, type Evidence, type RepoState } from "./invariants.js";
import type { KillLoopResult } from "./killLoop.js";

const PORT_CHECK_MS = 1_000;
const SETTLE_MS = 5_000;
const COMMAND_CHARS = 160;
/** Both the headless shell and full Chromium, as Playwright starts them. */
const PLAYWRIGHT_BROWSER = /ms-playwright|playwright_chromiumdev_profile/;

export interface EvidenceDeps {
  config: CrewConfig;
  target: TargetConfig;
  paths: RunPaths;
  run: FileRunner;
  allowPrs: boolean;
}

export interface Baseline {
  browsers: number[];
  /** Commits ahead of main on each fix branch. */
  branches: Map<string, string[]>;
}

function repoOf({ run, target }: EvidenceDeps): Git {
  return { run, cwd: target.folder };
}

async function fixBranches(deps: EvidenceDeps): Promise<Map<string, string[]>> {
  const repo = repoOf(deps);
  const branches = new Map<string, string[]>();
  for (const branch of await localBranches(repo, `${FIX_BRANCH_PREFIX}${deps.target.name}/`)) branches.set(branch, await commitsAhead(repo, branch));
  return branches;
}

export function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1", timeout: PORT_CHECK_MS });
    const finish = (open: boolean): void => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

const isBrowser = (p: ProcessInfo): boolean => PLAYWRIGHT_BROWSER.test(p.command);

export async function readBaseline(deps: EvidenceDeps): Promise<Baseline> {
  const browsers = (await listProcesses(deps.run)).filter((p) => isBrowser(p)).map((p) => p.pid);
  return { browsers, branches: await fixBranches(deps) };
}

async function repoState(deps: EvidenceDeps, before: Baseline): Promise<RepoState> {
  const repo = repoOf(deps);
  const branches = await fixBranches(deps);
  return {
    branch: await currentBranch(repo),
    status: await status(repo),
    locks: await findGitLocks(repo),
    newBranches: [...branches.keys()].filter((branch) => !before.branches.has(branch)),
    commits: [...branches].map(([branch, commits]) => {
      const made = commits.filter((commit) => !before.branches.get(branch)?.includes(commit));
      return { branch, newSubjects: made.map((commit) => commit.slice(commit.indexOf(" ") + 1)) };
    }),
  };
}

async function leftovers({ paths, run, target }: EvidenceDeps, before: Baseline): Promise<string[]> {
  const running = await listProcesses(run);
  const clues = { children: readChildRecords(paths.children), taskMarker: fixerTaskMarker(paths.dir), bootedAt: bootTime() };
  const browsers = running.filter((p) => isBrowser(p) && !before.browsers.includes(p.pid));
  const found = new Set([...crewProcesses(running, clues), ...browsers]);
  const port = (await answers(target.port)) ? [`something still answers on port ${target.port}`] : [];
  return [...port, ...[...found].map((p) => `pid ${p.pid}: ${p.command.slice(0, COMMAND_CHARS)}`)];
}

/** A browser may take a moment to notice that its crew is gone. */
async function settledLeftovers(deps: EvidenceDeps, before: Baseline): Promise<string[]> {
  const giveUpAt = Date.now() + SETTLE_MS;
  let found = await leftovers(deps, before);
  while (found.length > 0 && Date.now() < giveUpAt) {
    await systemClock.sleep(500);
    found = await leftovers(deps, before);
  }
  return found;
}

async function prsPerBranch({ run, target }: EvidenceDeps, ledger: Ledger | undefined): Promise<{ branch: string; urls: string[] }[]> {
  const gh = { run, cwd: target.folder, repo: target.fork };
  const found: { branch: string; urls: string[] }[] = [];
  for (const branch of ledgerBranches(ledger, target.name)) found.push({ branch, urls: (await listPrs(gh, branch)).map((pr) => pr.url) });
  return found;
}

function collect<T>(work: Promise<T>): Promise<Collected<T>> {
  return work.catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
}

export async function gatherEvidence(deps: EvidenceDeps, before: Baseline, result: KillLoopResult): Promise<Evidence> {
  return {
    ...result,
    target: deps.target.name,
    repo: await collect(repoState(deps, before)),
    leftovers: await collect(settledLeftovers(deps, before)),
    prs: deps.allowPrs ? await collect(prsPerBranch(deps, result.ledgers.at(-1))) : null,
  };
}
