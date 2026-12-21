import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { realChecks } from "../src/agents/gatekeeper/checks.js";
import { ensureBuilt } from "../src/agents/scout/index.js";
import { parseConfig } from "../src/config/load.js";
import { LedgerStore } from "../src/ledger/store.js";
import { Logger } from "../src/log/logger.js";
import { OutputFile } from "../src/log/outputFile.js";
import { assertFreeDisk, freeDiskGb, LowDiskError } from "../src/util/disk.js";
import { FakeRepo } from "./fakeRepo.js";
import { tempDir, testTarget } from "./helpers.js";

async function setup(free: number) {
  const dir = tempDir();
  const target = testTarget({ folder: join(dir, "site") });
  mkdirSync(join(target.folder, "node_modules"), { recursive: true });
  const logFile = join(dir, "log.jsonl");
  const log = new Logger(logFile, {}, false);
  const commands: string[] = [];
  const checkDisk = () => assertFreeDisk({ target: target.name, folder: target.folder, minGb: 8, log, freeGb: () => Promise.resolve(free) });
  const shared = {
    config: parseConfig(rawConfig), target, log, checkDisk,
    ledger: await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", "2026-12-20T01:00:00.000Z"),
    run: new FakeRepo().run,
    exec: (command: string) => Promise.resolve({ code: commands.push(command) * 0, timedOut: false, tail: [] }),
    output: new OutputFile(join(dir, "site.log")),
    browser: () => Promise.reject(new Error("no browser in unit tests")),
  };
  return { dir, shared, commands, checkDisk, log: () => readFileSync(logFile, "utf8") };
}

describe("the disk check", () => {
  it("defaults to 8 GB", () => {
    const { minFreeDiskGb: _min, ...rest } = rawConfig;
    expect(parseConfig(rest).minFreeDiskGb).toBe(8);
  });

  it("passes with exactly the minimum free", async () => {
    await expect((await setup(8)).checkDisk()).resolves.toBeUndefined();
  });

  it("stops the Scout before it builds, with a clear error", async () => {
    const s = await setup(7.94);
    await expect(ensureBuilt({ ...s.shared, ensureSite: () => Promise.resolve("") })).rejects.toThrow(LowDiskError);
    expect(s.commands).toEqual([]);
    expect(s.log()).toContain('"event":"target.low_disk"');
    expect(s.log()).toContain("only 7.9 GB free on site's volume, below minFreeDiskGb (8)");
  });

  it("stops the Gatekeeper before it rebuilds", async () => {
    const s = await setup(1);
    const checks = realChecks({ ...s.shared, runDir: s.dir, restartSite: () => Promise.resolve("") });
    await expect(checks.rebuild()).rejects.toThrow(LowDiskError);
    expect(s.commands).toEqual([]);
  });

  it("reads the real free space of a folder", async () => {
    expect(await freeDiskGb(tempDir())).toBeGreaterThan(0);
  });
});
