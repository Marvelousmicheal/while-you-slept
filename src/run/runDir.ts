import { existsSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { localDate } from "../util/time.js";

export interface RunPaths {
  runId: string;
  dir: string;
  ledger: string;
  log: string;
  screenshots: string;
  report: string;
  omega: string;
  servers: string;
  fixer: string;
  plugTest: string;
  lock: string;
  children: string;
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
    servers: join(dir, "servers"),
    fixer: fixerDir(dir),
    plugTest: join(dir, "plug-test.md"),
    lock: join(dir, "crew.lock"),
    children: join(dir, "children.json"),
  };
}

export function fixerDir(runDir: string): string {
  return join(runDir, "fixer");
}

/** Tirion is started with `--prompt @<task file>`, so this names every Tirion run of one crew run and nothing else. */
export function fixerTaskMarker(runDir: string): string {
  return `@${resolve(fixerDir(runDir))}${sep}`;
}

const RUN_ID = /^\d{4}-\d{2}-\d{2}$/;

export function isRunId(name: string): boolean {
  return RUN_ID.test(name);
}

export function listRunIds(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => isRunId(name) && existsSync(join(runsDir, name, "ledger.json")))
    .sort()
    .reverse();
}

/** The newest unfinished run is reused because a run can cross midnight. */
export function chooseRunId(runsDir: string, isUnfinished: (runId: string) => boolean, now: Date = new Date()): string {
  const today = localDate(now);
  const runs = listRunIds(runsDir);
  if (runs.includes(today)) return today;
  return runs.find((runId) => isUnfinished(runId)) ?? today;
}
