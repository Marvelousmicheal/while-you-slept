import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { z } from "zod";
import { isAlive } from "../util/processes.js";

const ownerSchema = z.object({ pid: z.number().int().positive(), startedAt: z.string() });
export type LockOwner = z.infer<typeof ownerSchema>;

export interface LockHost {
  pid: number;
  now: number;
  bootedAt: number;
  isAlive(pid: number): boolean;
}

export interface RunLock {
  /** The dead crew this lock was taken from, if any. */
  takenOverFrom: LockOwner | null;
  release: () => void;
}

export class RunLockedError extends Error {}

export function bootTime(now: number = Date.now()): number {
  return now - uptime() * 1_000;
}

function thisHost(): LockHost {
  return { pid: process.pid, now: Date.now(), bootedAt: bootTime(), isAlive };
}

export function readLockOwner(path: string): LockOwner | null {
  try {
    return ownerSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

/** `link` fails when the lock exists and puts it there whole, so no other crew ever reads a half-written lock. */
function tryLink(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** After a restart of the machine another program may have the dead crew's pid. */
function isHeld(owner: LockOwner | null, host: LockHost): owner is LockOwner {
  return owner !== null && owner.pid !== host.pid && Date.parse(owner.startedAt) >= host.bootedAt && host.isAlive(owner.pid);
}

/** Moved aside before it is deleted: if another crew took over first, its fresh lock is put back. */
function removeStale(path: string, host: LockHost): void {
  const aside = `${path}.stale-${host.pid}`;
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  if (isHeld(readLockOwner(aside), host)) tryLink(aside, path);
  rmSync(aside, { force: true });
}

function lockedError(path: string, owner: LockOwner): RunLockedError {
  return new RunLockedError(
    `Another crew (pid ${owner.pid}, started ${owner.startedAt}) is working on this run. Stop it first, or delete ${path} if that process is not a crew.`,
  );
}

export function acquireRunLock(path: string, host: LockHost = thisHost()): RunLock {
  const mine: LockOwner = { pid: host.pid, startedAt: new Date(host.now).toISOString() };
  const draft = `${path}.new-${host.pid}`;
  writeFileSync(draft, `${JSON.stringify(mine)}\n`);
  let takenOverFrom: LockOwner | null = null;
  try {
    while (!tryLink(draft, path)) {
      const owner = readLockOwner(path);
      if (isHeld(owner, host)) throw lockedError(path, owner);
      takenOverFrom = owner;
      removeStale(path, host);
    }
  } finally {
    rmSync(draft, { force: true });
  }
  return {
    takenOverFrom,
    release: () => {
      if (readLockOwner(path)?.pid === host.pid) rmSync(path, { force: true });
    },
  };
}
