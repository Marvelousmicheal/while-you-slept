import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { localDate } from "../util/time.js";

export interface RunPaths {
  runId: string;
  dir: string;
  ledger: string;
  log: string;
  screenshots: string;
  report: string;
  /** Omega workflow checkpoints and tool journals, one folder per target. */
  omega: string;
}

export function runPaths(runsDir: string, runId: string): RunPaths {
  const dir = join(runsDir, runId);
  return {
    runId,
    dir,
    ledger: join(dir, "ledger.json"),
    log: join(dir, "log.jsonl"),
    screenshots: join(dir, "screenshots"),
    report: join(dir, "morning-report.md"),
    omega: join(dir, "omega"),
  };
}

const RUN_ID = /^\d{4}-\d{2}-\d{2}$/;

/** True for a run folder name such as `2026-12-17`. */
export function isRunId(name: string): boolean {
  return RUN_ID.test(name);
}

/** Run folders under `runsDir`, newest first. */
export function listRunIds(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => isRunId(name) && existsSync(join(runsDir, name, "ledger.json")))
    .sort()
    .reverse();
}

/**
 * Picks tonight's run folder: today's if it exists, else the newest run that has not ended
 * (a run that crossed midnight), else a new folder for today.
 */
export function chooseRunId(runsDir: string, isUnfinished: (runId: string) => boolean, now: Date = new Date()): string {
  const today = localDate(now);
  const runs = listRunIds(runsDir);
  if (runs.includes(today)) return today;
  return runs.find(isUnfinished) ?? today;
}
