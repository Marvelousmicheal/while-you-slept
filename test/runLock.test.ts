import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireRunLock, readLockOwner, RunLockedError, type LockHost } from "../src/run/runLock.js";
import { tempDir } from "./helpers.js";

const NOW = Date.parse("2026-12-20T23:00:00.000Z");
const HOUR = 60 * 60_000;

function host(pid: number, alive: number[] = [], overrides: Partial<LockHost> = {}): LockHost {
  return { pid, now: NOW, bootedAt: NOW - 24 * HOUR, isAlive: (other) => alive.includes(other), ...overrides };
}

function lockFile(): { dir: string; path: string } {
  const dir = join(tempDir(), "2026-12-20");
  mkdirSync(dir);
  return { dir, path: join(dir, "crew.lock") };
}

describe("acquireRunLock", () => {
  it("takes a fresh lock with this crew's pid, and leaves nothing behind when released", () => {
    const { dir, path } = lockFile();
    const lock = acquireRunLock(path, host(100));
    expect(lock.takenOverFrom).toBeNull();
    expect(readLockOwner(path)).toEqual({ pid: 100, startedAt: "2026-12-20T23:00:00.000Z" });
    expect(readdirSync(dir)).toEqual(["crew.lock"]);
    lock.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses while the owner is alive, naming its pid, and leaves its lock alone", () => {
    const { dir, path } = lockFile();
    acquireRunLock(path, host(100));
    expect(() => acquireRunLock(path, host(200, [100]))).toThrow(RunLockedError);
    expect(() => acquireRunLock(path, host(200, [100]))).toThrow(/pid 100/);
    expect(readLockOwner(path)?.pid).toBe(100);
    expect(readdirSync(dir)).toEqual(["crew.lock"]);
  });

  it("takes over the lock of a killed process and says whose it was", () => {
    const { dir, path } = lockFile();
    acquireRunLock(path, host(100, [], { now: NOW - HOUR }));
    const lock = acquireRunLock(path, host(200));
    expect(lock.takenOverFrom).toEqual({ pid: 100, startedAt: "2026-12-20T22:00:00.000Z" });
    expect(readLockOwner(path)?.pid).toBe(200);
    expect(readdirSync(dir)).toEqual(["crew.lock"]);
  });

  it("does not trust a live pid from before the machine restarted", () => {
    const { path } = lockFile();
    acquireRunLock(path, host(100, [], { now: NOW - 2 * HOUR }));
    expect(acquireRunLock(path, host(200, [100], { bootedAt: NOW - HOUR })).takenOverFrom?.pid).toBe(100);
  });

  it("replaces an unreadable lock", () => {
    const { path } = lockFile();
    writeFileSync(path, "");
    expect(acquireRunLock(path, host(200)).takenOverFrom).toBeNull();
    expect(readLockOwner(path)?.pid).toBe(200);
  });

  it("does not release a lock another crew has taken over", () => {
    const { path } = lockFile();
    const first = acquireRunLock(path, host(100));
    acquireRunLock(path, host(200));
    first.release();
    expect(existsSync(path)).toBe(true);
    expect(readLockOwner(path)?.pid).toBe(200);
  });
});
