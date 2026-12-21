import { existsSync } from "node:fs";
import type { CrewConfig } from "../config/schema.js";
import { Logger } from "../log/logger.js";
import { fileRunner, mustRun, type FileRunner } from "../util/runFile.js";
import { runCrew } from "./orchestrator.js";
import { runPaths, type RunPaths } from "./runDir.js";

export interface CommitDeps {
  run: FileRunner;
  /** This repo, never a target's. */
  cwd: string;
  log: Logger;
}

/** Never pushes. Naming the files on `commit` too leaves anything else a person has staged out of it. */
export async function commitRun(paths: RunPaths, { run, cwd, log }: CommitDeps): Promise<boolean> {
  const files = [paths.ledger, paths.log, paths.report, paths.plugTest].filter((file) => existsSync(file));
  // Logged before the commit, since a line after it would leave the committed log changed.
  log.info("night.commit", { message: `committing ${files.join(", ")}`, files });
  try {
    await mustRun(run, "git", ["add", "--", ...files], { cwd });
    await mustRun(run, "git", ["commit", "-m", `Night Shift run ${paths.runId}`, "--", ...files], { cwd });
    return true;
  } catch (error) {
    log.error("night.commit_failed", { message: `${error instanceof Error ? error.message : String(error)}; the files are left for a person`, files });
    return false;
  }
}

export async function runNight(config: CrewConfig, endsAt: Date): Promise<number> {
  const { exitCode, runId } = await runCrew(config, { noPr: false, waitForReset: true, endsAt });
  const paths = runPaths(config.runsDir, runId);
  const committed = await commitRun(paths, { run: fileRunner(config.timeouts), cwd: process.cwd(), log: new Logger(paths.log, { agent: "crew" }) });
  return committed ? exitCode : 1;
}
