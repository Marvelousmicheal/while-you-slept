import { existsSync } from "node:fs";
import type { TargetConfig } from "../config/schema.js";
import type { Logger } from "../log/logger.js";
import { readChildRecords } from "../util/children.js";
import { crewProcesses, isAlive, listProcesses, type ProcessInfo } from "../util/processes.js";
import type { FileRunner } from "../util/runFile.js";
import { systemClock, type Clock } from "../util/time.js";
import { clearCrashedLocks } from "../vcs/locks.js";
import { fixerTaskMarker, type RunPaths } from "./runDir.js";
import { bootTime, type LockOwner } from "./runLock.js";

const POLL_MS = 100;
const DEATH_WAIT_MS = 5_000;
const COMMAND_CHARS = 120;

export interface ProcessControl {
  kill(pid: number): void;
  isAlive(pid: number): boolean;
}

export const systemProcesses: ProcessControl = {
  kill: (pid) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It ended by itself.
    }
  },
  isAlive,
};

export interface RecoverDeps {
  paths: Pick<RunPaths, "dir" | "children">;
  targets: readonly Pick<TargetConfig, "name" | "folder">[];
  crashed: LockOwner | null;
  run: FileRunner;
  log: Logger;
  processes?: ProcessControl;
  clock?: Clock;
}

function describe(found: readonly ProcessInfo[]): string {
  return found.map((p) => `${p.pid} ${p.command.slice(0, COMMAND_CHARS)}`).join("; ");
}

async function stopLeftovers(deps: Required<RecoverDeps>): Promise<void> {
  const { log, paths, processes, clock } = deps;
  const children = readChildRecords(paths.children);
  if (deps.crashed === null && children.length === 0) return;
  const running = await listProcesses(deps.run, clock.now()).catch((error: unknown) => {
    log.warn("run.leftovers_unknown", { message: `could not list processes: ${String(error)}` });
    return [];
  });
  const found = crewProcesses(running, { children, taskMarker: fixerTaskMarker(paths.dir), bootedAt: bootTime(clock.now()) });
  if (found.length === 0) return;
  for (const { pid } of found) processes.kill(pid);
  const giveUpAt = clock.now() + DEATH_WAIT_MS;
  while (found.some((p) => processes.isAlive(p.pid)) && clock.now() < giveUpAt) await clock.sleep(POLL_MS);
  log.warn("run.leftovers_stopped", { message: `stopped what the killed crew left running: ${describe(found)}`, pids: found.map((p) => p.pid) });
}

/** A leftover build, server or Tirion run would work on the target at the same time as this crew, so it is stopped before anything else. */
export async function recoverFromCrash(options: RecoverDeps): Promise<void> {
  const deps = { processes: systemProcesses, clock: systemClock, ...options };
  const { crashed, log, clock } = deps;
  if (crashed) log.warn("run.lock_taken_over", { message: `the lock of pid ${crashed.pid}, started ${crashed.startedAt}, was stale; taking over`, pid: crashed.pid });
  await stopLeftovers(deps);
  if (!crashed) return;
  const span = { from: Date.parse(crashed.startedAt), to: clock.now() };
  for (const { name, folder } of deps.targets) {
    if (!existsSync(folder)) continue;
    await clearCrashedLocks({ run: deps.run, cwd: folder }, span, log, clock).catch((error: unknown) =>
      log.warn("git.locks_unknown", { message: `${name}: could not look for git locks: ${String(error)}`, target: name }),
    );
  }
}
