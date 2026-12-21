import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { groupIssues } from "../src/agents/fixer/group.js";
import { fixGroup, runFixer, type FixerDeps } from "../src/agents/fixer/index.js";
import type { SubagentOutcome } from "../src/agents/fixer/tirion.js";
import { runGatekeeper, type GatekeeperDeps } from "../src/agents/gatekeeper/index.js";
import { parseConfig } from "../src/config/load.js";
import { LedgerStore } from "../src/ledger/store.js";
import { moveIssues, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, tempDir, testTarget } from "./helpers.js";

const NOW = "2026-12-20T01:00:00.000Z";
const unchanged: SubagentOutcome = { status: "succeeded", exitCode: 0, output: "already fixed", durationMs: 5 };
const quota: SubagentOutcome = { status: "failed", exitCode: 1, output: "error: quota exhausted; resets in 1h 0m", durationMs: 5 };

async function setup(tirion: (repo: FakeRepo) => SubagentOutcome = () => unchanged) {
  const dir = tempDir();
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", NOW);
  await ledger.update((draft) => {
    upsertIssue(draft, candidate({ sourceFile: { path: "src/App.js", confidence: "high", matchedOn: [] } }), NOW);
  });
  const [group] = groupIssues(ledger.snapshot().issues, "site");
  if (!group) throw new Error("no group");
  const repo = new FakeRepo();
  const prompts: string[] = [];
  const logFile = join(dir, "log.jsonl");
  const deps: FixerDeps = {
    config: parseConfig(rawConfig),
    target: testTarget({ folder: join(dir, "site"), fork: "me/site" }),
    ledger,
    log: new Logger(logFile, {}, false),
    runDir: dir,
    run: repo.run,
    tirion: (_command, options) => {
      prompts.push(options.task);
      return Promise.resolve(tirion(repo));
    },
  };
  const events = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { event: string }) : []);
  return { deps, repo, group, prompts, events, issue: () => ledger.snapshot().issues[0] };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Each check still finds the targeted issue until `passesAt`. */
function gatekeeper(s: Setup, passesAt = Infinity): GatekeeperDeps {
  let audits = 0;
  return {
    ...s.deps,
    noPr: true,
    checks: {
      rebuild: () => Promise.resolve({ ok: true, detail: "" }),
      runTests: () => Promise.resolve(null),
      reaudit: () => {
        audits += 1;
        return Promise.resolve({ found: audits >= passesAt ? [] : s.group.issues.map((i) => i.id), errors: [], scores: {} });
      },
      invalidateBuild: () => Promise.resolve(),
    },
    refix: (group, reason) => fixGroup(s.deps, group, reason),
    sonar: () => Promise.reject(new Error("no PR in these tests")),
  };
}

describe("a fix an earlier run left on the branch", () => {
  it("goes to the Gatekeeper without running Tirion, using a fix slot but no attempt", async () => {
    const s = await setup();
    s.repo.heads.set(s.group.branch, "sha-left");
    expect(await runFixer({ ...s.deps, maxFixes: 1 })).toMatchObject({ groupsReady: 1, groupsFailed: 0, groupsLeft: 0 });
    expect(s.prompts).toEqual([]);
    expect(s.issue()).toMatchObject({ state: "verifying", branch: s.group.branch, attempts: 0 });
    expect(s.events()).toContainEqual(expect.objectContaining({ event: "fixer.existing_fix", branch: s.group.branch, commits: ["sha-left earlier fix"] }));
    expect(await runGatekeeper(gatekeeper(s, 1))).toMatchObject({ held: 1 });
  });

  it("is brought over when only the fork has the branch", async () => {
    const s = await setup();
    s.repo.remote.set(s.group.branch, "sha-fork");
    expect(await runFixer(s.deps)).toMatchObject({ groupsReady: 1 });
    expect(s.prompts).toEqual([]);
    expect(s.repo.heads.get(s.group.branch)).toBe("sha-fork");
  });

  it("goes back to Tirion once with the reason when the checks fail, then needs a human", async () => {
    const s = await setup((repo) => {
      repo.edit();
      return unchanged;
    });
    s.repo.heads.set(s.group.branch, "sha-left");
    await runFixer(s.deps);
    expect(await runGatekeeper(gatekeeper(s))).toMatchObject({ needsHuman: 1 });
    expect(s.prompts).toHaveLength(1);
    expect(s.prompts[0]).toMatch(/still present/);
    expect(s.issue()).toMatchObject({ state: "needs_human", attempts: 1 });
  });

  it("keeps its try with the reason when a usage limit stops that Tirion run", async () => {
    const outcomes = [quota];
    const s = await setup(() => outcomes.shift() ?? unchanged);
    s.repo.heads.set(s.group.branch, "sha-left");
    await runFixer(s.deps);
    expect(await runGatekeeper(gatekeeper(s))).toMatchObject({ usageLimited: true, needsHuman: 0 });
    expect(s.issue()).toMatchObject({ state: "assigned", attempts: 0 });
    await runFixer(s.deps);
    expect(await runGatekeeper(gatekeeper(s))).toMatchObject({ needsHuman: 1 });
    expect(s.prompts).toHaveLength(2);
  });

  it("is checked after a restart that cut off a Tirion run, giving the attempt back", async () => {
    const s = await setup();
    s.repo.heads.set(s.group.branch, "sha-left");
    await s.deps.ledger.update((draft) => {
      for (const state of ["assigned", "fixing", "verifying", "fixing"] as const) moveIssues(draft, s.group.issues.map((i) => i.id), state, NOW);
    });
    await runFixer(s.deps);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 1, existingFix: false });
  });

  it("is left to Tirion while the branch has uncommitted changes", async () => {
    const s = await setup();
    s.repo.heads.set(s.group.branch, "sha-left");
    s.repo.current = s.group.branch;
    s.repo.edit();
    await runFixer(s.deps);
    expect(s.prompts).toHaveLength(1);
  });
});

describe("an attempt that changes nothing", () => {
  it("goes to the Gatekeeper when the branch is already ahead of main", async () => {
    const s = await setup();
    s.repo.heads.set(s.group.branch, "sha-left");
    expect(await fixGroup(s.deps, s.group, "image-alt still present")).toEqual({ kind: "ready" });
    expect(s.prompts).toHaveLength(1);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 1 });
    expect(s.events().map((e) => e.event)).toContain("fixer.fix_judged_complete");
  });
});

describe("a fresh branch", () => {
  it("starts from main and runs Tirion, as before", async () => {
    const s = await setup((repo) => {
      repo.edit();
      return unchanged;
    });
    expect(await runFixer(s.deps)).toMatchObject({ groupsReady: 1 });
    expect(s.repo.commands("git")).toContainEqual(["checkout", "-b", s.group.branch, "main"]);
    expect(s.prompts).toHaveLength(1);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 1 });
    expect(s.events().map((e) => e.event)).not.toContain("fixer.existing_fix");
  });

  it("ignores a fork branch that is not ahead of main", async () => {
    const s = await setup();
    s.repo.remote.set(s.group.branch, "sha0");
    await runFixer(s.deps);
    expect(s.repo.commands("git")).toContainEqual(["checkout", "-b", s.group.branch, "main"]);
    expect(s.prompts.length).toBeGreaterThan(0);
  });

  it("warns and fixes as usual when the fork cannot be read", async () => {
    const s = await setup();
    s.repo.remote.set(s.group.branch, "sha-fork");
    s.repo.fetchError = "could not resolve host";
    await runFixer(s.deps);
    expect(s.prompts.length).toBeGreaterThan(0);
    expect(s.events().map((e) => e.event)).toContain("fixer.fork_check_failed");
  });
});
