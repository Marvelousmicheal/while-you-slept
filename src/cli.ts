import { Command, InvalidArgumentError } from "commander";
import { writeReport } from "./agents/reporter/index.js";
import { loadConfig } from "./config/load.js";
import { ISSUE_STATES, IMPACTS, type Ledger } from "./ledger/schema.js";
import { LedgerStore, readLedger } from "./ledger/store.js";
import { listRunIds, runPaths } from "./run/runDir.js";
import { runCrew } from "./run/orchestrator.js";
import { DEFAULT_PORT, parsePort, startWatch } from "./watch/index.js";

async function latestLedger(runsDir: string, runId?: string): Promise<{ ledger: Ledger; runId: string }> {
  const id = runId ?? listRunIds(runsDir)[0];
  if (!id) throw new Error(`No runs in ${runsDir}/ yet. Start one with: pnpm crew run`);
  const ledger = await readLedger(runPaths(runsDir, id).ledger);
  if (!ledger) throw new Error(`No ledger for run ${id}`);
  return { ledger, runId: id };
}

function count<T extends string>(keys: readonly T[], values: readonly T[]): string {
  return keys.map((k) => `${k} ${values.filter((v) => v === k).length}`).join(", ");
}

function printStatus(ledger: Ledger): void {
  console.log(`Run ${ledger.runId}: started ${ledger.startedAt}, ${ledger.endedAt ? `ended ${ledger.endedAt}` : "not finished"}, resumes ${ledger.resumes.length}`);
  for (const record of Object.values(ledger.targets)) {
    const issues = ledger.issues.filter((i) => i.target === record.name);
    const audited = record.pages.filter((p) => p.audited).length;
    console.log(`\n${record.name}  stage: ${record.stage}  pages audited: ${audited}/${record.pages.length}`);
    console.log(`  issues: ${issues.length} (a11y ${issues.filter((i) => i.kind === "a11y").length}, seo ${issues.filter((i) => i.kind === "seo").length})`);
    console.log(`  by state: ${count(ISSUE_STATES, issues.map((i) => i.state))}`);
    console.log(`  by impact: ${count(IMPACTS, issues.map((i) => i.impact))}`);
  }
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
    printStatus((await latestLedger(loadConfig().runsDir, options.run)).ledger);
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
