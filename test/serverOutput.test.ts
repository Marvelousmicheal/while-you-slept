import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { realChecks } from "../src/agents/gatekeeper/checks.js";
import { ensureBuilt } from "../src/agents/scout/index.js";
import { startSite } from "../src/agents/scout/server.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetConfig } from "../src/config/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { Logger } from "../src/log/logger.js";
import { OutputFile } from "../src/log/outputFile.js";
import { runCommand } from "../src/util/exec.js";
import { FakeRepo } from "./fakeRepo.js";
import { tempDir, testTarget } from "./helpers.js";

interface LogLine {
  event: string;
  output?: string[];
}

async function setup(overrides: Partial<TargetConfig>) {
  const dir = tempDir();
  const folder = join(dir, "site");
  await mkdir(join(folder, "node_modules"), { recursive: true });
  const logFile = join(dir, "log.jsonl");
  const shared = {
    config: parseConfig(rawConfig),
    target: testTarget({ folder, ...overrides }),
    ledger: await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", "2026-12-20T01:00:00.000Z"),
    log: new Logger(logFile, {}, false),
    run: new FakeRepo().run,
    exec: runCommand,
    checkDisk: () => Promise.resolve(),
    output: OutputFile.forTarget(join(dir, "servers"), "site"),
    browser: () => Promise.reject(new Error("no browser in unit tests")),
  };
  return {
    dir,
    shared,
    events: () => readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as LogLine),
    output: () => readFileSync(join(dir, "servers", "site.log"), "utf8"),
  };
}

function node(script: string): string {
  return `"${process.execPath}" -e "${script}"`;
}

const SITE_TIMEOUTS = { serveReadyMs: 10_000, fetchMs: 5_000, serverStopMs: 5_000 };
const THIRTY_LINES = "for (let i = 1; i <= 30; i++) console.log('line ' + i);";
const lastTwenty = Array.from({ length: 20 }, (_, i) => `line ${i + 11}`);

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe("build output", () => {
  it("goes to the target's own file, with one line for the start and one for the end in the log", async () => {
    const s = await setup({ build: node(THIRTY_LINES) });
    await ensureBuilt({ ...s.shared, ensureSite: () => Promise.resolve("") });
    expect(s.output()).toContain("line 1\nline 2\n");
    expect(s.events().filter((e) => e.event.startsWith("build.")).map((e) => e.event)).toEqual(["build.stale", "build.start", "build.done"]);
    expect(JSON.stringify(s.events())).not.toContain("line 30");
  });

  it("puts the last 20 lines in the log once when the build fails", async () => {
    const s = await setup({ build: node(`${THIRTY_LINES} process.exitCode = 1;`) });
    await expect(ensureBuilt({ ...s.shared, ensureSite: () => Promise.resolve("") })).rejects.toThrow(/exited with code 1$/);
    expect(s.events().find((e) => e.event === "build.failed")?.output).toEqual(lastTwenty);
    expect(s.output()).toContain("line 1\n");
  });

  it("does the same for the Gatekeeper's rebuild", async () => {
    const s = await setup({ build: node(`${THIRTY_LINES} process.exitCode = 1;`) });
    const checks = realChecks({ ...s.shared, runDir: s.dir, restartSite: () => Promise.resolve("") });
    expect((await checks.rebuild()).ok).toBe(false);
    expect(s.events().map((e) => [e.event, e.output?.length])).toEqual([["gate.build.start", undefined], ["gate.build.done", 20]]);
    expect(s.output()).toContain("line 1\n");
  });
});

describe("server output", () => {
  it("goes to the target's own file, with one line for the start and one for the stop in the log", async () => {
    const port = await freePort();
    const command = node(`${THIRTY_LINES} require('http').createServer((q, r) => r.end('ok')).listen(${port})`);
    const s = await setup({ port, baseUrl: `http://localhost:${port}`, serve: { kind: "command", command } });
    const site = await startSite(s.shared.target, SITE_TIMEOUTS, s.shared.log, s.shared.output);
    await site.stop();
    expect(s.events().map((e) => e.event)).toEqual(["server.started", "server.stopped"]);
    expect(s.output()).toContain("line 1\n");
    expect(s.output()).toContain("line 30\n");
  });

  it("puts the last 20 lines in the log when the server never becomes ready", async () => {
    const port = await freePort();
    const s = await setup({ port, baseUrl: `http://localhost:${port}`, serve: { kind: "command", command: node(`${THIRTY_LINES} process.exitCode = 3;`) } });
    await expect(startSite(s.shared.target, SITE_TIMEOUTS, s.shared.log, s.shared.output)).rejects.toThrow(/exited with code 3/);
    expect(s.events().map((e) => e.event)).toEqual(["server.started", "server.not_ready"]);
    expect(s.events()[1]?.output).toEqual(lastTwenty);
  });
});
