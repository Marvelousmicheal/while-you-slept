import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { groupIssues } from "../src/agents/fixer/group.js";
import { runFixer, type FixerDeps } from "../src/agents/fixer/index.js";
import type { SubagentOutcome } from "../src/agents/fixer/tirion.js";
import { parseConfig } from "../src/config/load.js";
import { LedgerStore } from "../src/ledger/store.js";
import { moveIssues, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, tempDir, testTarget } from "./helpers.js";

const NOW = "2026-12-21T11:37:58.000Z";
const succeeded: SubagentOutcome = { status: "succeeded", exitCode: 0, output: "done", durationMs: 5 };
const sourceFile = { path: "public/robots.txt", confidence: "high" as const, matchedOn: [] };

/** Leaves the last group as a kill during its first Tirion run would. */
async function killedDuringTirion(tirion: (repo: FakeRepo) => SubagentOutcome, issues = [candidate({ sourceFile })]) {
  const dir = tempDir();
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-21", NOW);
  await ledger.update((draft) => {
    for (const found of issues) upsertIssue(draft, found, NOW);
  });
  const group = groupIssues(ledger.snapshot().issues, "site").at(-1);
  if (!group) throw new Error("no group");
  const ids = group.issues.map((issue) => issue.id);
  await ledger.update((draft) => {
    for (const state of ["assigned", "fixing"] as const) moveIssues(draft, ids, state, NOW, { branch: group.branch });
  });
  const repo = new FakeRepo();
  repo.heads.set(group.branch, "sha0");
  repo.current = group.branch;
  repo.edit();
  const treesAtStart: string[] = [];
  const deps: FixerDeps = {
    config: parseConfig(rawConfig),
    target: testTarget({ folder: join(dir, "site") }),
    ledger,
    log: new Logger(join(dir, "log.jsonl"), {}, false),
    runDir: dir,
    run: repo.run,
    tirion: () => {
      treesAtStart.push(repo.dirty);
      return Promise.resolve(tirion(repo));
    },
  };
  return {
    deps, repo, group, treesAtStart,
    log: () => readFileSync(join(dir, "log.jsonl"), "utf8"),
    issue: () => ledger.snapshot().issues.find((issue) => ids.includes(issue.id)),
  };
}

const fixes = (repo: FakeRepo): SubagentOutcome => {
  repo.edit();
  return succeeded;
};

describe("a group whose last attempt was cut off by a kill", () => {
  it("has its partial edits stashed, then runs Tirion on a clean branch", async () => {
    const s = await killedDuringTirion(fixes);
    expect(await runFixer(s.deps)).toMatchObject({ groupsReady: 1, groupsFailed: 0 });
    expect(s.repo.stashes).toEqual([`${s.group.branch}: partial edits from an interrupted attempt`]);
    expect(s.treesAtStart).toEqual([""]);
    expect(s.log()).toContain('"event":"fixer.partial_stashed"');
  });

  it("does not count the interrupted attempt, and records it in the ledger", async () => {
    const s = await killedDuringTirion(fixes);
    await runFixer(s.deps);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 1 });
    expect(s.issue()?.history.filter((step) => step.interrupted)).toHaveLength(1);
  });

  it("still has all its attempts, and each one that fails counts", async () => {
    const s = await killedDuringTirion(() => succeeded);
    await runFixer(s.deps);
    expect(s.treesAtStart).toHaveLength(s.deps.config.fixer.maxAttempts);
    expect(s.issue()).toMatchObject({ state: "needs_human", attempts: 2 });
  });

  it("stashes nothing when Tirion had not edited anything yet", async () => {
    const s = await killedDuringTirion(fixes);
    s.repo.dirty = "";
    await runFixer(s.deps);
    expect(s.repo.stashes).toEqual([]);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 1 });
  });

  it("goes before a more severe group, which could not switch branches over its edits", async () => {
    const minor = candidate({ sourceFile, impact: "minor" });
    const severe = candidate({ rule: "label", selector: "input", sourceFile: { ...sourceFile, path: "src/App.js" } });
    const s = await killedDuringTirion(fixes, [severe, minor]);
    expect(await runFixer({ ...s.deps, maxFixes: 1 })).toMatchObject({ groupsReady: 1, groupsLeft: 1 });
    expect(s.issue()?.state).toBe("verifying");
  });
});

describe("a failed attempt followed by a kill", () => {
  it("still counts, and its edits are left for the next attempt", async () => {
    const s = await killedDuringTirion((repo) => {
      repo.dirty += "\n M src/index.html";
      return succeeded;
    });
    await s.deps.ledger.update((draft) => {
      for (const issue of draft.issues) issue.reason = "Tirion timed out";
    });
    await runFixer(s.deps);
    expect(s.repo.stashes).toEqual([]);
    expect(s.issue()).toMatchObject({ state: "verifying", attempts: 2 });
  });

  it("has its reason in the ledger before the next attempt starts", async () => {
    const reasons: (string | null | undefined)[] = [];
    const s = await killedDuringTirion(() => succeeded);
    const update = s.deps.ledger.update.bind(s.deps.ledger);
    s.deps.ledger.update = async (change) => {
      const saved = await update(change);
      const [issue] = saved.issues;
      if (issue?.state === "fixing") reasons.push(issue.reason);
      return saved;
    };
    await runFixer(s.deps);
    expect(reasons).toEqual([null, expect.stringContaining("changed nothing"), null]);
  });
});
