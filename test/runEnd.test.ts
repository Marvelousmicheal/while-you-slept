import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { LedgerStore, newLedger, readLedger } from "../src/ledger/store.js";
import { TSX_CLI } from "../src/plugtest/crewProcess.js";
import { choosePlugTestRunId, chooseRunId, runPaths } from "../src/run/runDir.js";
import { isRunUnfinished, markRunEnded } from "../src/run/runEnd.js";
import { sleep } from "../src/util/time.js";
import { tempDir } from "./helpers.js";

const START = "2026-12-21T22:00:00.000Z";
const END = "2026-12-22T05:05:17.502Z";
const DEC_22_EVENING = new Date(2026, 11, 22, 22);

function logLine(event: string, ts = START): string {
  return `${JSON.stringify({ ts, level: "info", agent: "crew", event, message: "" })}\n`;
}

/** Writes a run folder the way runs from before `endedAt` was set were left. */
function oldRun(runsDir: string, runId: string, events: readonly string[], files: Record<string, string> = {}): void {
  const paths = runPaths(runsDir, runId);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.ledger, JSON.stringify(newLedger(runId, START)));
  writeFileSync(paths.log, events.map((event) => logLine(event)).join(""));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(paths.dir, name), text);
}

const unfinishedIn = (runsDir: string) => (runId: string) => isRunUnfinished(runsDir, runId);

describe("markRunEnded", () => {
  it("sets endedAt and closes the watch, so the run is no longer resumed", async () => {
    const runsDir = tempDir();
    const paths = runPaths(runsDir, "2026-12-21");
    const ledger = await LedgerStore.open(paths.ledger, paths.runId, START);
    await ledger.update((draft) => {
      draft.watch = { since: START, until: END, endedAt: null, nextPrCheckAt: END, nextMainCheckAt: END, prChecks: 0, mainChecks: 0, findings: [] };
    });
    expect(isRunUnfinished(runsDir, paths.runId)).toBe(true);
    await markRunEnded(ledger, END);
    const saved = await readLedger(paths.ledger);
    expect(saved).toMatchObject({ endedAt: END, watch: { endedAt: END } });
    expect(isRunUnfinished(runsDir, paths.runId)).toBe(false);
  });

  it("is never reached by a crew killed with SIGKILL, so endedAt stays null and the run is resumed", async () => {
    const runsDir = tempDir();
    const paths = runPaths(runsDir, "2026-12-21");
    const ready = join(runsDir, "ready");
    const url = (file: string) => JSON.stringify(pathToFileURL(file).href);
    const script = `(async () => {
      const { LedgerStore } = await import(${url("src/ledger/store.ts")});
      const { Logger } = await import(${url("src/log/logger.ts")});
      await LedgerStore.open(${JSON.stringify(paths.ledger)}, "2026-12-21", ${JSON.stringify(START)});
      new Logger(${JSON.stringify(paths.log)}, { agent: "crew" }, false).info("run.started", { message: "run 2026-12-21: site" });
      require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");
      setInterval(() => {}, 1000);
    })();`;
    const crew = spawn(process.execPath, [TSX_CLI, "-e", script], { stdio: "ignore", detached: true });
    const exited = new Promise((resolve) => crew.once("exit", resolve));
    for (let tries = 0; tries < 500 && !existsSync(ready); tries += 1) await sleep(20);
    // The group, so the node process tsx starts dies with it.
    process.kill(-(crew.pid ?? 0), "SIGKILL");
    await exited;
    expect(existsSync(ready)).toBe(true);
    expect((await readLedger(paths.ledger))?.endedAt).toBeNull();
    expect(isRunUnfinished(runsDir, paths.runId)).toBe(true);
    expect(chooseRunId(runsDir, unfinishedIn(runsDir), DEC_22_EVENING)).toBe("2026-12-21");
  }, 15_000);
});

describe("isRunUnfinished", () => {
  it("counts an old run whose log has run.finished as finished, though its ledger has endedAt null", () => {
    const runsDir = tempDir();
    oldRun(runsDir, "2026-12-21", ["run.started", "run.finished", "report.written"]);
    expect(isRunUnfinished(runsDir, "2026-12-21")).toBe(false);
  });

  it("counts a run as unfinished when it was resumed after its finish, or never finished", () => {
    const runsDir = tempDir();
    oldRun(runsDir, "2026-12-20", ["run.started", "run.finished", "run.resumed"]);
    oldRun(runsDir, "2026-12-21", ["run.started"]);
    expect(isRunUnfinished(runsDir, "2026-12-20")).toBe(true);
    expect(isRunUnfinished(runsDir, "2026-12-21")).toBe(true);
  });

  it("never resumes a run whose ledger cannot be read", () => {
    const runsDir = tempDir();
    oldRun(runsDir, "2026-12-21", ["run.started"]);
    writeFileSync(runPaths(runsDir, "2026-12-21").ledger, "{ torn");
    expect(isRunUnfinished(runsDir, "2026-12-21")).toBe(false);
  });
});

describe("choosing a run folder after last night", () => {
  it("skips runs that finished before endedAt was written", () => {
    const runsDir = tempDir();
    oldRun(runsDir, "2026-12-21", ["run.started", "run.resumed", "run.finished"], { "plug-test.md": "# Plug test\n" });
    oldRun(runsDir, "2026-12-21-2", ["run.started", "run.finished"]);
    expect(chooseRunId(runsDir, unfinishedIn(runsDir), DEC_22_EVENING)).toBe("2026-12-22");
    expect(choosePlugTestRunId(runsDir, unfinishedIn(runsDir), DEC_22_EVENING)).toBe("2026-12-22");
  });

  it("starts the night of Dec 22 in a new folder beside the runs kept in this repo", () => {
    expect(chooseRunId("runs", unfinishedIn("runs"), DEC_22_EVENING)).toBe("2026-12-22");
    expect(choosePlugTestRunId("runs", unfinishedIn("runs"), DEC_22_EVENING)).toBe("2026-12-22");
  });
});
