import { readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Logger } from "../log/logger.js";
import type { Clock } from "../util/time.js";
import { gitPath, type Git } from "./git.js";

const POLL_MS = 500;
const LOCK_WAIT_MS = 10_000;

function lockFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "objects" ? [] : lockFiles(path);
    return entry.name.endsWith(".lock") ? [path] : [];
  });
}

export async function findGitLocks(repo: Git): Promise<string[]> {
  return lockFiles(resolve(repo.cwd, await gitPath(repo, ".")));
}

/** False when git removed the file meanwhile. */
function madeBetween(path: string, from: number, to: number): boolean {
  const made = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  return made !== undefined && made >= from && made < to;
}

/**
 * Removes the locks git left when the power went. Only locks made while the dead crew ran are touched,
 * and only once they outlast the time a git command that is still finishing would need.
 */
export async function clearCrashedLocks(repo: Git, crashed: { from: number; to: number }, log: Logger, clock: Clock): Promise<void> {
  const giveUpAt = clock.now() + LOCK_WAIT_MS;
  const crashedLocks = async (): Promise<string[]> => (await findGitLocks(repo)).filter((path) => madeBetween(path, crashed.from, crashed.to));
  let locks = await crashedLocks();
  while (locks.length > 0 && clock.now() < giveUpAt) {
    await clock.sleep(POLL_MS);
    locks = await crashedLocks();
  }
  for (const path of locks) {
    rmSync(path, { force: true });
    log.warn("git.lock_removed", { message: `removed ${path}, left by a crew that was killed` });
  }
}
