import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Logger } from "../src/log/logger.js";
import { commitRun } from "../src/run/night.js";
import { runPaths } from "../src/run/runDir.js";
import type { FileResult, FileRunner } from "../src/util/runFile.js";
import { tempDir } from "./helpers.js";

const OK: FileResult = { code: 0, stdout: "", stderr: "", timedOut: false };

function setup(present: readonly ("ledger" | "report" | "plugTest")[], commit: FileResult = OK) {
  const paths = runPaths(tempDir(), "2026-12-20");
  mkdirSync(paths.dir);
  for (const name of ["log", ...present] as const) writeFileSync(paths[name], "");
  const calls: string[][] = [];
  const logAtCommit: string[] = [];
  const run: FileRunner = (command, args) => {
    calls.push([command, ...args]);
    if (args[0] !== "commit") return Promise.resolve(OK);
    logAtCommit.push(readFileSync(paths.log, "utf8"));
    return Promise.resolve(commit);
  };
  const deps = { run, cwd: "/repo", log: new Logger(paths.log, {}, false) };
  return { paths, calls, logAtCommit, commit: () => commitRun(paths, deps), log: () => readFileSync(paths.log, "utf8") };
}

describe("commitRun", () => {
  it("commits only the run's tracked files, with the plain message, and never pushes", async () => {
    const s = setup(["ledger", "report", "plugTest"]);
    expect(await s.commit()).toBe(true);
    const files = [s.paths.ledger, s.paths.log, s.paths.report, s.paths.plugTest];
    expect(s.calls).toEqual([
      ["git", "add", "--", ...files],
      ["git", "commit", "-m", "Night Shift run 2026-12-20", "--", ...files],
    ]);
  });

  it("leaves the committed log unchanged after the commit", async () => {
    const s = setup(["ledger", "report"]);
    await s.commit();
    expect(s.log()).toBe(s.logAtCommit[0]);
  });

  it("skips files that do not exist", async () => {
    const s = setup(["ledger"]);
    await s.commit();
    expect(s.calls[0]).toEqual(["git", "add", "--", s.paths.ledger, s.paths.log]);
  });

  it("logs why a commit failed and does nothing else", async () => {
    const s = setup(["ledger", "report"], { ...OK, code: 128, stderr: "fatal: Unable to create '.git/index.lock': File exists." });
    expect(await s.commit()).toBe(false);
    expect(s.log()).toContain("night.commit_failed");
    expect(s.log()).toContain("index.lock");
    expect(s.calls).toHaveLength(2);
  });
});
