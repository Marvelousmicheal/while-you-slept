import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Logger } from "../src/log/logger.js";
import { recoverFromCrash, type RecoverDeps } from "../src/run/recover.js";
import { fixerTaskMarker } from "../src/run/runDir.js";
import { crewProcesses, listProcesses, parseElapsed, type ProcessInfo } from "../src/util/processes.js";
import type { FileRunner } from "../src/util/runFile.js";
import { FakeRepo } from "./fakeRepo.js";
import { FakeClock, tempDir } from "./helpers.js";

const NOW = Date.now();
const MINUTE = 60_000;
const MARKER = "@/runs/2026-12-20/fixer/";

const proc = (pid: number, ppid: number, pgid: number, command: string, minutesOld = 1): ProcessInfo => ({ pid, ppid, pgid, startedAt: NOW - minutesOld * MINUTE, command });
const child = (pid: number, minutesOld = 1) => ({ pid, command: "npm run build", startedAt: NOW - minutesOld * MINUTE });
const clues = { children: [child(10)], taskMarker: MARKER, bootedAt: NOW - 60 * MINUTE };

describe("process list", () => {
  it.each([
    ["00:05", 5],
    ["02:03", 123],
    ["01:00:00", 3_600],
    ["2-01:00:01", 176_401],
  ])("reads the elapsed time %s", (elapsed, seconds) => {
    expect(parseElapsed(elapsed)).toBe(seconds * 1_000);
  });

  it("reads ps output", async () => {
    const run: FileRunner = () => Promise.resolve({ code: 0, stdout: "  10     1    10    01:00 /bin/sh -c npm run build\n", stderr: "", timedOut: false });
    expect(await listProcesses(run, NOW)).toEqual([proc(10, 1, 10, "/bin/sh -c npm run build")]);
  });

  it("finds a command's group, a Tirion run by its task file, and what they started", () => {
    const all = [
      proc(10, 1, 10, "npm run build"),
      proc(11, 10, 10, "node build.js"),
      proc(12, 11, 12, "esbuild"),
      proc(20, 1, 20, `tirion --prompt ${MARKER}nav.task.md`),
      proc(30, 1, 30, "vim notes.md"),
    ];
    expect(crewProcesses(all, clues).map((p) => p.pid)).toEqual([10, 11, 12, 20]);
  });

  it("finds what is left of a group whose first process has ended", () => {
    expect(crewProcesses([proc(11, 1, 10, "node build.js")], clues).map((p) => p.pid)).toEqual([11]);
  });

  it("leaves a process alone that got the same pid later, or after a restart of the machine", () => {
    expect(crewProcesses([proc(10, 1, 10, "someone else", 0.5)], clues)).toEqual([]);
    expect(crewProcesses([proc(11, 1, 10, "someone else")], { ...clues, bootedAt: NOW - 0.5 * MINUTE })).toEqual([]);
  });
});

interface Setup {
  deps: RecoverDeps;
  killed: number[];
  events: () => string[];
  lock: string;
}

const NO_PROCESSES = (): string => "";

function setup(psOutput: ((dir: string) => string) | null): Setup {
  const dir = tempDir();
  const folder = join(dir, "site");
  mkdirSync(join(folder, ".git", "refs", "heads"), { recursive: true });
  const repo = new FakeRepo();
  const killed: number[] = [];
  const logFile = join(dir, "log.jsonl");
  const run: FileRunner = (command, args, options) => {
    if (command !== "ps") return repo.run(command, args, options);
    return Promise.resolve({ code: psOutput === null ? 1 : 0, stdout: psOutput?.(dir) ?? "", stderr: "", timedOut: false });
  };
  return {
    killed,
    lock: join(folder, ".git", "index.lock"),
    events: () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { event: string }).event) : []),
    deps: {
      paths: { dir, children: join(dir, "children.json") },
      targets: [{ name: "site", folder }],
      crashed: { pid: 5, startedAt: new Date(NOW - 10 * MINUTE).toISOString() },
      run,
      log: new Logger(logFile, {}, false),
      processes: { kill: (pid) => killed.push(pid), isAlive: () => false },
      clock: new FakeClock(NOW),
    },
  };
}

describe("recoverFromCrash", () => {
  it("does nothing after a clean end", async () => {
    const s = setup(null);
    await recoverFromCrash({ ...s.deps, crashed: null });
    expect(s.events()).toEqual([]);
  });

  it("logs the takeover and stops the killed crew's Tirion run and build", async () => {
    const s = setup((dir) => `10 1 10 01:00 npm run build\n20 1 20 01:00 tirion --prompt ${fixerTaskMarker(dir)}nav.task.md\n30 1 30 01:00 vim`);
    writeFileSync(s.deps.paths.children, JSON.stringify([child(10)]));
    await recoverFromCrash(s.deps);
    expect(s.killed).toEqual([10, 20]);
    expect(s.events()).toEqual(["run.lock_taken_over", "run.leftovers_stopped"]);
  });

  it("goes on with a warning when it cannot list processes", async () => {
    const s = setup(null);
    await recoverFromCrash(s.deps);
    expect(s.events()).toEqual(["run.lock_taken_over", "run.leftovers_unknown"]);
  });

  it("removes a git lock made while the killed crew ran", async () => {
    const s = setup(NO_PROCESSES);
    writeFileSync(s.lock, "");
    utimesSync(s.lock, new Date(NOW - MINUTE), new Date(NOW - MINUTE));
    await recoverFromCrash(s.deps);
    expect(existsSync(s.lock)).toBe(false);
    expect(s.events()).toEqual(["run.lock_taken_over", "git.lock_removed"]);
  });

  it("leaves a git lock from before the crew started", async () => {
    const s = setup(NO_PROCESSES);
    writeFileSync(s.lock, "");
    utimesSync(s.lock, new Date(NOW - 20 * MINUTE), new Date(NOW - 20 * MINUTE));
    await recoverFromCrash(s.deps);
    expect(existsSync(s.lock)).toBe(true);
  });

  it("marks Tirion runs by the absolute path of the run's task files", () => {
    expect(fixerTaskMarker("runs/2026-12-20")).toBe(`@${resolve("runs/2026-12-20/fixer")}/`);
  });
});
