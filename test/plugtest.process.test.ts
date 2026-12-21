import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { parseConfig } from "../src/config/load.js";
import { newLedger } from "../src/ledger/store.js";
import { upsertIssue } from "../src/ledger/transitions.js";
import { CREW_CLI, TSX_CLI, crewArgs, followLog, startCrewProcess } from "../src/plugtest/crewProcess.js";
import { answers, gatherEvidence, readBaseline, type EvidenceDeps } from "../src/plugtest/evidence.js";
import type { KillLoopResult } from "../src/plugtest/killLoop.js";
import { runPaths } from "../src/run/runDir.js";
import { isAlive } from "../src/util/processes.js";
import { sleep } from "../src/util/time.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, tempDir, testTarget } from "./helpers.js";

const AT = "2026-12-20T23:00:00.000Z";
const OLD_BRANCH = "night-shift/site/old-aaaaaa";
const NEW_BRANCH = "night-shift/site/nav-abc123";

async function listen(): Promise<{ port: number; close: () => Promise<unknown> }> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { port: (server.address() as AddressInfo).port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function freePort(): Promise<number> {
  const { port, close } = await listen();
  await close();
  return port;
}

async function until(ready: () => boolean): Promise<void> {
  while (!ready()) await sleep(20);
}

describe("the crew as a child process", () => {
  it("runs crew run on one target, holding PRs unless told otherwise", () => {
    expect([TSX_CLI, CREW_CLI].every((path) => isAbsolute(path) && existsSync(path))).toBe(true);
    const start = [TSX_CLI, CREW_CLI, "run", "--target", "confs.tech", "--run", "2026-12-21"];
    expect(crewArgs("confs.tech", "2026-12-21", true)).toEqual([...start, "--no-pr", "--wait-for-reset"]);
    expect(crewArgs("confs.tech", "2026-12-21", false)).toEqual([...start, "--wait-for-reset"]);
  });

  it("is really gone after a kill, not only the tsx that started it", async () => {
    const lock = join(tempDir(), "crew.lock");
    const script = `require("fs").writeFileSync(${JSON.stringify(lock)}, JSON.stringify({ pid: process.pid, startedAt: "${AT}" })); setInterval(() => {}, 1000)`;
    const crew = startCrewProcess([TSX_CLI, "-e", script], lock);
    await until(() => existsSync(lock) && readFileSync(lock, "utf8").endsWith("}"));
    const { pid } = JSON.parse(readFileSync(lock, "utf8")) as { pid: number };
    expect(crew.exitCode()).toBeUndefined();
    expect(isAlive(pid)).toBe(true);
    await crew.kill();
    expect(isAlive(pid)).toBe(false);
    expect(crew.exitCode()).not.toBe(0);
  }, 20_000);

  it("passes on the exit code of a run that ends by itself", async () => {
    const crew = startCrewProcess([TSX_CLI, "-e", "process.exit(0)"], join(tempDir(), "crew.lock"));
    await until(() => crew.exitCode() !== undefined);
    expect(crew.exitCode()).toBe(0);
  }, 20_000);

  it("reads only new, complete log lines", () => {
    const file = join(tempDir(), "log.jsonl");
    const line = (event: string): string => JSON.stringify({ ts: AT, event });
    writeFileSync(file, `${line("old")}\n`);
    const read = followLog(file);
    expect(read()).toEqual([]);
    appendFileSync(file, `${line("a")}\n${line("b").slice(0, 10)}`);
    expect(read().map((e) => e.event)).toEqual(["a"]);
    appendFileSync(file, `${line("b").slice(10)}\n`);
    expect(read().map((e) => e.event)).toEqual(["b"]);
    expect(followLog(join(tempDir(), "missing.jsonl"))()).toEqual([]);
  });
});

async function evidenceSetup(allowPrs = false) {
  const dir = tempDir();
  const folder = join(dir, "site");
  mkdirSync(join(folder, ".git"), { recursive: true });
  const repo = new FakeRepo();
  repo.heads.set(OLD_BRANCH, "sha-old");
  const processes = ["  70     1    70    10:00 /cache/ms-playwright/chromium/chrome --mine"];
  const deps: EvidenceDeps = {
    config: parseConfig(rawConfig),
    target: testTarget({ folder, fork: "me/site", port: await freePort() }),
    paths: runPaths(dir, "2026-12-20"),
    allowPrs,
    run: (command, args, options) =>
      command === "ps" ? Promise.resolve({ code: 0, stdout: processes.join("\n"), stderr: "", timedOut: false }) : repo.run(command, args, options),
  };
  const ledger = newLedger("2026-12-20", AT);
  upsertIssue(ledger, candidate({}), AT);
  for (const issue of ledger.issues) issue.branch = NEW_BRANCH;
  const result: KillLoopResult = { kills: [], missed: [], ledgers: [ledger], exitCode: 0, timedOut: false };
  return { deps, repo, folder, processes, result };
}

describe("gatherEvidence", () => {
  it("tells what the test made from what was there before", async () => {
    const { deps, repo, folder, result } = await evidenceSetup();
    const before = await readBaseline(deps);
    repo.heads.set(NEW_BRANCH, "sha-new");
    repo.subjects.set(NEW_BRANCH, "attempt 1");
    writeFileSync(join(folder, ".git", "index.lock"), "");
    const evidence = await gatherEvidence(deps, before, result);
    expect(evidence.repo).toMatchObject({
      branch: "main",
      status: "",
      newBranches: [NEW_BRANCH],
      commits: [{ branch: OLD_BRANCH, newSubjects: [] }, { branch: NEW_BRANCH, newSubjects: ["attempt 1"] }],
      locks: [join(folder, ".git", "index.lock")],
    });
    expect(evidence).toMatchObject({ leftovers: [], prs: null });
  });

  it("finds a browser started during the test that is still running", async () => {
    const { deps, processes, result } = await evidenceSetup();
    const before = await readBaseline(deps);
    processes.push("  80     1    80    00:10 /cache/ms-playwright/chromium_headless_shell/headless_shell --headless");
    const { leftovers } = await gatherEvidence(deps, before, result);
    expect(leftovers).toEqual(["pid 80: /cache/ms-playwright/chromium_headless_shell/headless_shell --headless"]);
  }, 10_000);

  it("lists the PRs of the ledger's branches only when PRs are allowed", async () => {
    const { deps, repo, result } = await evidenceSetup(true);
    repo.prs.push({ url: "https://github.com/me/site/pull/1", number: 1, state: "OPEN", head: NEW_BRANCH });
    const evidence = await gatherEvidence(deps, await readBaseline(deps), result);
    expect(evidence.prs).toEqual([{ branch: NEW_BRANCH, urls: ["https://github.com/me/site/pull/1"] }]);
  });

  it("says why evidence is missing instead of passing without it", async () => {
    const { deps, repo, result } = await evidenceSetup(true);
    const before = await readBaseline(deps);
    repo.ghError = "no network";
    expect((await gatherEvidence(deps, before, result)).prs).toContain("no network");
  });

  it("sees whether a server still answers", async () => {
    const { port, close } = await listen();
    expect(await answers(port)).toBe(true);
    await close();
    expect(await answers(port)).toBe(false);
  });
});
