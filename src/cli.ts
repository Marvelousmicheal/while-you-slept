import { Command, InvalidArgumentError, Option } from "commander";
import { writeReport } from "./agents/reporter/index.js";
import { loadConfig } from "./config/load.js";
import type { Ledger } from "./ledger/schema.js";
import { LedgerStore, readLedger } from "./ledger/store.js";
import { hoursFrom, nextClockTime } from "./run/deadline.js";
import { isRunId, listRunIds, runPaths } from "./run/runDir.js";
import { PLUG_TEST_TARGET, runPlugTest } from "./plugtest/index.js";
import { runNight } from "./run/night.js";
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

function parseCount(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("must be a whole number, 0 or more");
  return n;
}

function parseRunIdOption(value: string): string {
  if (!isRunId(value)) throw new InvalidArgumentError("must be a run id, such as 2026-12-21 or 2026-12-21-2");
  return value;
}

const RUN_OPTION_TEXT = "a run id (YYYY-MM-DD, or YYYY-MM-DD-N for a later run on that date) instead of the latest";

function endTimeParser(parse: (value: string, now: Date) => Date): (value: string) => Date {
  return (value) => {
    try {
      return parse(value, new Date());
    } catch (error) {
      throw new InvalidArgumentError(error instanceof Error ? error.message : String(error));
    }
  };
}

interface RunFlags {
  target?: string;
  maxFixes?: number;
  pr: boolean;
  waitForReset?: boolean;
  until?: Date;
  hours?: Date;
  run?: string;
}

const program = new Command()
  .name("crew")
  .description("While You Slept: an overnight crew that audits, fixes and verifies accessibility and SEO issues.");

program
  .command("run")
  .description("Run (or resume) tonight's crew on the enabled targets.")
  .option("-t, --target <name>", "run one target only")
  .option("--max-fixes <n>", "fix at most this many issue groups in this run", parseCount)
  .option("--no-pr", "stop after the Gatekeeper's checks: no push, no pull request")
  .option("--wait-for-reset", "on a usage limit, sleep until it resets, then carry on")
  .addOption(new Option("--until <HH:MM>", "start no new turn after this local time").argParser(endTimeParser(nextClockTime)).conflicts("hours"))
  .addOption(new Option("--hours <n>", "start no new turn after this many hours").argParser(endTimeParser(hoursFrom)))
  .addOption(new Option("--run <id>", "work in this run folder (used by plug-test)").argParser(parseRunIdOption).hideHelp())
  .action(async (flags: RunFlags) => {
    const { exitCode } = await runCrew(loadConfig(), {
      target: flags.target,
      maxFixes: flags.maxFixes,
      noPr: !flags.pr,
      waitForReset: flags.waitForReset,
      endsAt: flags.until ?? flags.hours,
      runId: flags.run,
    });
    process.exitCode = exitCode;
  });

program
  .command("night")
  .description("The real run: all enabled targets, waiting out usage limits, then a local commit of the run's files. Never pushes this repo.")
  .addOption(new Option("--until <HH:MM>", "start no new turn after this local time").argParser(endTimeParser(nextClockTime)).makeOptionMandatory())
  .action(async (flags: { until: Date }) => {
    process.exitCode = await runNight(loadConfig(), flags.until);
  });

program
  .command("plug-test")
  .description("Kill the real crew with SIGKILL at chosen moments, restart it, and check that nothing was lost or done twice.")
  .option("-t, --target <name>", "the target to run on", PLUG_TEST_TARGET)
  .option("--kills <n>", "extra kills at random moments, on top of the three chosen ones", parseCount, 0)
  .option("--allow-prs", "let the restarted runs push and open pull requests", false)
  .action(async (flags: { target: string; kills: number; allowPrs: boolean }) => {
    process.exitCode = await runPlugTest(loadConfig(), { target: flags.target, extraKills: flags.kills, allowPrs: flags.allowPrs });
  });

program
  .command("status")
  .description("Show the progress of the latest run.")
  .option("-r, --run <id>", RUN_OPTION_TEXT, parseRunIdOption)
  .action(async (options: { run?: string }) => {
    console.log(statusLines((await latestLedger(loadConfig().runsDir, options.run)).ledger).join("\n"));
  });

program
  .command("report")
  .description("Write the morning report again from the ledger.")
  .option("-r, --run <id>", RUN_OPTION_TEXT, parseRunIdOption)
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
  .option("-r, --run <id>", RUN_OPTION_TEXT, parseRunIdOption)
  .action(async (options: { port: string; run?: string }) => {
    const watch = await startWatch({ runsDir: loadConfig().runsDir, runId: options.run, port: parsePort(options.port) });
    console.log(`Watching run ${watch.runId} at ${watch.url} (Ctrl+C to stop)`);
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
