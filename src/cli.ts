import { Command, InvalidArgumentError } from "commander";
import { writeReport } from "./agents/reporter/index.js";
import { loadConfig } from "./config/load.js";
import type { Ledger } from "./ledger/schema.js";
import { LedgerStore, readLedger } from "./ledger/store.js";
import { listRunIds, runPaths } from "./run/runDir.js";
import { runCrew } from "./run/orchestrator.js";
import { statusLines } from "./run/status.js";
import { DEFAULT_PORT, parsePort, startWatch } from "./watch/index.js";

async function latestLedger(runsDir: string, runId?: string): Promise<{ ledger: Ledger; runId: string }> {
  const id = runId ?? listRunIds(runsDir)[0];
  if (!id) throw new Error(`No runs in ${runsDir}/ yet. Start one with: pnpm crew run`);
  const ledger = await readLedger(runPaths(runsDir, id).ledger);
  if (!ledger) throw new Error(`No ledger for run ${id}`);
  return { ledger, runId: id };
}


function parseMaxFixes(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("must be a whole number, 0 or more");
  return n;
}

const program = new Command()
  .name("crew")
  .description("While You Slept: an overnight crew that audits, fixes and verifies accessibility and SEO issues.");

program
  .command("run")
  .description("Run (or resume) tonight's crew on the enabled targets.")
  .option("-t, --target <name>", "run one target only")
  .option("--max-fixes <n>", "fix at most this many issue groups in this run", parseMaxFixes)
  .option("--no-pr", "stop after the Gatekeeper's checks: no push, no pull request")
  .action(async (options: { target?: string; maxFixes?: number; pr: boolean }) => {
    process.exitCode = await runCrew(loadConfig(), { target: options.target, maxFixes: options.maxFixes, noPr: !options.pr });
  });

program
  .command("status")
  .description("Show the progress of the latest run.")
  .option("-r, --run <id>", "a run id (YYYY-MM-DD) instead of the latest")
  .action(async (options: { run?: string }) => {
    console.log(statusLines((await latestLedger(loadConfig().runsDir, options.run)).ledger).join("\n"));
  });

program
  .command("report")
  .description("Write the morning report again from the ledger.")
  .option("-r, --run <id>", "a run id (YYYY-MM-DD) instead of the latest")
  .action(async (options: { run?: string }) => {
    const config = loadConfig();
    const { runId } = await latestLedger(config.runsDir, options.run);
    const paths = runPaths(config.runsDir, runId);
    const store = await LedgerStore.open(paths.ledger, runId, new Date().toISOString());
    await writeReport(store, config.targets.map((t) => t.name), paths.report);
    console.log(paths.report);
  });

program
  .command("watch")
  .description("Serve a live, read-only dashboard of a run on 127.0.0.1.")
  .option("-p, --port <port>", "port to listen on", String(DEFAULT_PORT))
  .option("-r, --run <id>", "a run id (YYYY-MM-DD) instead of the latest")
  .action(async (options: { port: string; run?: string }) => {
    const watch = await startWatch({ runsDir: loadConfig().runsDir, runId: options.run, port: parsePort(options.port) });
    console.log(`Watching run ${watch.runId} at ${watch.url} (Ctrl+C to stop)`);
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
