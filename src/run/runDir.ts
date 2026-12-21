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

const RUN_ID = /^(\d{4}-\d{2}-\d{2})(?:-([2-9]|[1-9]\d{1,2}))?$/;

function parseRunId(runId: string): { date: string; number: number } | null {
  const [, date, number] = RUN_ID.exec(runId) ?? [];
  return date === undefined ? null : { date, number: Number(number ?? 1) };
}

export function isRunId(name: string): boolean {
  return parseRunId(name) !== null;
}

/** The night's date, without the number of a second or later run on that date. */
export function runDate(runId: string): string {
  return parseRunId(runId)?.date ?? runId;
}

function compareRunIds(a: string, b: string): number {
  return runDate(a).localeCompare(runDate(b)) || (parseRunId(a)?.number ?? 0) - (parseRunId(b)?.number ?? 0);
}

/** Newest first. */
export function listRunIds(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => isRunId(name) && existsSync(join(runsDir, name, "ledger.json")))
    .sort((a, b) => compareRunIds(b, a));
}

function isPlugTestRun(runsDir: string, runId: string): boolean {
  return existsSync(runPaths(runsDir, runId).plugTest);
}

/** A folder without a ledger is free: its crew was stopped before it recorded anything. */
function freeRunId(runsDir: string, date: string): string {
  const isTaken = (runId: string): boolean => existsSync(runPaths(runsDir, runId).ledger) || isPlugTestRun(runsDir, runId);
  let runId = date;
  for (let n = 2; isTaken(runId); n += 1) runId = `${date}-${n}`;
  return runId;
}

/** The newest unfinished run is reused because a run can cross midnight. The plug test's folders are evidence, so no other run goes in them. */
export function chooseRunId(runsDir: string, isUnfinished: (runId: string) => boolean, now: Date = new Date()): string {
  const unfinished = listRunIds(runsDir).find((runId) => !isPlugTestRun(runsDir, runId) && isUnfinished(runId));
  return unfinished ?? freeRunId(runsDir, localDate(now));
}

export function choosePlugTestRunId(runsDir: string, isUnfinished: (runId: string) => boolean, now: Date = new Date()): string {
  const today = localDate(now);
  const runs = listRunIds(runsDir);
  if (runs.includes(today)) return today;
  return runs.find((runId) => isUnfinished(runId)) ?? today;
}
