import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLaunchRefusal } from "../src/agents/fixer/command.js";
import { runTirionSubagent } from "../src/agents/fixer/tirion.js";
import { Logger } from "../src/log/logger.js";
import { resolveCrewPrograms } from "../src/run/crewPrograms.js";
import { runCommand } from "../src/util/exec.js";
import { leadingProgram, programPath, withProgramPath } from "../src/util/programs.js";
import { runFile } from "../src/util/runFile.js";
import { tempDir, testTarget } from "./helpers.js";

let bin: string;
let next = 0;

/** A new name each time, since a name is looked up only once per process. */
function install(output: string): { name: string; path: string } {
  next += 1;
  const name = `crew-tool-${next}`;
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\necho ${output} "$@"\n`);
  chmodSync(path, 0o755);
  return { name, path };
}

beforeEach(() => {
  bin = join(tempDir(), "it's bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", [bin, process.env.PATH].join(delimiter));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("program paths", () => {
  it("are looked up on PATH once", () => {
    const { name, path } = install("first");
    expect(programPath(name)).toBe(path);
    vi.stubEnv("PATH", "/usr/bin:/bin");
    expect(programPath(name)).toBe(path);
  });

  it("are null for a missing program and a shell builtin, and kept when absolute", () => {
    expect(programPath("crew-no-such-tool")).toBeNull();
    expect(programPath("cd")).toBeNull();
    expect(programPath(process.execPath)).toBe(process.execPath);
  });

  it("replace only the program a command starts with", () => {
    const { name } = install("x");
    expect(withProgramPath(`${name} run build`)).toMatch(/^'.*' run build$/);
    for (const command of ["cd site && npm ci", "CI=1 npm ci", "./build.sh", "crew-no-such-tool x"]) expect(withProgramPath(command)).toBe(command);
    expect(leadingProgram("npx next start")).toBe("npx");
  });
});

describe("child processes", () => {
  it("run a target's command by its path, even when that needs quoting", async () => {
    const { name } = install("built");
    expect(await runCommand(`${name} "a b"`, { cwd: ".", timeoutMs: 5_000 })).toMatchObject({ code: 0, tail: ["built a b"] });
  });

  it("report a missing program as a failure instead of throwing", async () => {
    expect(await runFile("crew-no-such-tool", [], { cwd: ".", timeoutMs: 1_000 })).toMatchObject({ code: 127, stderr: "crew-no-such-tool: command not found" });
  });

  it("start Tirion by its path inside Omega's allowlist", async () => {
    bin = join(tempDir(), "bin");
    mkdirSync(bin);
    vi.stubEnv("PATH", [bin, process.env.PATH].join(delimiter));
    const { name } = install("fixed");
    const outcome = await runTirionSubagent({ command: name, args: ["--prompt"] }, { cwd: tempDir(), timeoutMs: 10_000, task: "t", onOutput: () => undefined });
    expect(outcome).toMatchObject({ status: "succeeded", exitCode: 0 });
    expect(outcome.output).toContain("fixed --prompt");
  });

  it("treat a missing Tirion as a launch refusal", async () => {
    const outcome = await runTirionSubagent({ command: "crew-no-such-tool", args: [] }, { cwd: ".", timeoutMs: 1_000, task: "t", onOutput: () => undefined });
    expect(isLaunchRefusal(outcome)).toBe(true);
  });
});

describe("resolveCrewPrograms", () => {
  it("logs the path of each program and warns about a missing one", () => {
    const { name, path } = install("x");
    const file = join(tempDir(), "log.jsonl");
    resolveCrewPrograms([testTarget({ install: `${name} ci`, build: "crew-no-such-tool build" })], new Logger(file, {}, false));
    const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { event: string; programs?: Record<string, string | null> });
    expect(lines[0]).toMatchObject({ event: "run.programs", programs: { git: programPath("git"), [name]: path } });
    expect(lines[1]).toMatchObject({ event: "run.programs_missing", missing: expect.arrayContaining(["crew-no-such-tool"]) as unknown });
  });
});
