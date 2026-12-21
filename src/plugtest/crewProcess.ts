import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readLockOwner } from "../run/runLock.js";
import { isAlive } from "../util/processes.js";
import { sleep } from "../util/time.js";
import { completeLines, parseLogText, type LogEntry } from "../watch/logEntries.js";
import type { CrewProcess } from "./killLoop.js";

const DEATH_WAIT_MS = 10_000;
export const TSX_CLI = createRequire(import.meta.url).resolve("tsx/cli");
export const CREW_CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));

export function crewArgs(target: string, runId: string, noPr: boolean): string[] {
  return [TSX_CLI, CREW_CLI, "run", "--target", target, "--run", runId, ...(noPr ? ["--no-pr"] : []), "--wait-for-reset"];
}

function signalKill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Runs in its own process group, so one signal takes tsx and the crew at once. The crew's builds,
 * servers and Tirion runs have groups of their own and live on: the next start has to deal with them.
 */
export function startCrewProcess(nodeArgs: readonly string[], lockPath: string): CrewProcess {
  const child = spawn(process.execPath, [...nodeArgs], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
  let exitCode: number | null | undefined;
  child.once("exit", (code) => {
    exitCode = code;
  });
  child.once("error", () => {
    exitCode = null;
  });
  return {
    exitCode: () => exitCode,
    kill: async () => {
      const crewPid = readLockOwner(lockPath)?.pid;
      if (child.pid !== undefined) signalKill(-child.pid);
      if (crewPid !== undefined) signalKill(crewPid);
      const giveUpAt = Date.now() + DEATH_WAIT_MS;
      while (exitCode === undefined || (crewPid !== undefined && isAlive(crewPid))) {
        if (Date.now() >= giveUpAt) throw new Error(`The crew (pid ${crewPid ?? child.pid ?? "unknown"}) survived SIGKILL for ${DEATH_WAIT_MS} ms`);
        await sleep(50);
      }
    },
  };
}

function readFrom(path: string, offset: number): Buffer {
  const length = existsSync(path) ? statSync(path).size - offset : 0;
  if (length <= 0) return Buffer.alloc(0);
  const bytes = Buffer.alloc(length);
  const file = openSync(path, "r");
  try {
    return bytes.subarray(0, readSync(file, bytes, 0, length, offset));
  } finally {
    closeSync(file);
  }
}

/** Starts at the end of the log, so lines of an earlier run never trigger a kill. */
export function followLog(path: string): () => LogEntry[] {
  let offset = existsSync(path) ? statSync(path).size : 0;
  return () => {
    const { text, consumed } = completeLines(readFrom(path, offset));
    offset += consumed;
    return parseLogText(text);
  };
}
