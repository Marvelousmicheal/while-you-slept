import { existsSync } from "node:fs";
import { selectTargets } from "../config/load.js";
import type { CrewConfig, TargetConfig } from "../config/schema.js";
import { readLedger } from "../ledger/store.js";
import { reached } from "../ledger/transitions.js";
import { plugTestRunId } from "../run/orchestrator.js";
import { runPaths, type RunPaths } from "../run/runDir.js";
import { readLockOwner } from "../run/runLock.js";
import { writeFileAtomic } from "../util/atomicWrite.js";
import { isAlive } from "../util/processes.js";
import { fileRunner } from "../util/runFile.js";
import { systemClock } from "../util/time.js";
import { crewArgs, followLog, startCrewProcess } from "./crewProcess.js";
import { answers, gatherEvidence, readBaseline, type EvidenceDeps } from "./evidence.js";
import { checkInvariants, type Invariant } from "./invariants.js";
import { killAndRestart, type CrewProcess, type KillLoopResult } from "./killLoop.js";
import { KillPlanner } from "./planner.js";
import { renderPlugTest } from "./report.js";

export const PLUG_TEST_TARGET = "confs.tech";

export interface PlugTestOptions {
  target: string;
  extraKills: number;
  allowPrs: boolean;
}

const say = (message: string): void => console.log(`[plug-test] ${message}`);

/** Fails before the first kill when the test could not prove anything, rather than hours later. */
async function assertCanStart(paths: RunPaths, target: TargetConfig): Promise<void> {
  const owner = readLockOwner(paths.lock);
  if (owner && isAlive(owner.pid)) throw new Error(`A crew (pid ${owner.pid}) is already working on run ${paths.runId}; stop it first`);
  if (await answers(target.port)) throw new Error(`Something already answers on port ${target.port}; stop it first`);
  const record = existsSync(paths.ledger) ? (await readLedger(paths.ledger))?.targets[target.name] : undefined;
  if (record && reached(record, "audited")) {
    throw new Error(`Run ${paths.runId} has already audited ${target.name}, so no kill can land in the audit. Move ${paths.dir} out of the runs folder, then start again`);
  }
}

/** The crew has its own process group, so Ctrl+C reaches only this process and must be passed on. */
function killOnInterrupt(current: () => CrewProcess | undefined): () => void {
  const handler = (): void => {
    void Promise.resolve(current()?.kill()).finally(() => process.exit(130));
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}

async function runKills(deps: EvidenceDeps, options: PlugTestOptions): Promise<KillLoopResult> {
  const { paths, target, config } = deps;
  let crew: CrewProcess | undefined;
  const detach = killOnInterrupt(() => crew);
  try {
    return await killAndRestart({
      startCrew: (restarted) => (crew = startCrewProcess(crewArgs(target.name, paths.runId, !(options.allowPrs && restarted)), paths.lock)),
      readNewEntries: followLog(paths.log),
      readLedger: () => readLedger(paths.ledger),
      planner: new KillPlanner(options.extraKills, Math.random),
      clock: systemClock,
      runTimeoutMs: config.timeouts.plugTestRunMs,
      say,
    });
  } finally {
    detach();
  }
}

function announce(invariants: readonly Invariant[], reportPath: string): number {
  for (const { name, pass, detail } of invariants) say(`${pass ? "pass" : "FAIL"}: ${name} (${detail})`);
  say(`report: ${reportPath}`);
  return invariants.every((check) => check.pass) ? 0 : 1;
}

export async function runPlugTest(config: CrewConfig, options: PlugTestOptions): Promise<number> {
  const [target] = selectTargets(config, options.target);
  if (!target) throw new Error(`No target named ${options.target}`);
  const paths = runPaths(config.runsDir, plugTestRunId(config.runsDir));
  await assertCanStart(paths, target);
  const deps: EvidenceDeps = { config, target, paths, run: fileRunner(config.timeouts), allowPrs: options.allowPrs };
  const before = await readBaseline(deps);
  const startedAt = new Date().toISOString();
  const result = await runKills(deps, options);
  const invariants = checkInvariants(await gatherEvidence(deps, before, result));
  const report = renderPlugTest({
    runId: paths.runId, target: target.name, allowPrs: options.allowPrs, startedAt, endedAt: new Date().toISOString(), kills: result.kills, invariants,
  });
  await writeFileAtomic(paths.plugTest, report);
  return announce(invariants, paths.plugTest);
}
