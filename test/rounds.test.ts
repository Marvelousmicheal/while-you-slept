import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { groupIssues } from "../src/agents/fixer/group.js";
import type { Schedule } from "../src/ledger/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { advanceStage, moveIssues, targetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { runRounds, turnFolder, turnRunId, type RoundsDeps, type Turn, type TurnOutcome } from "../src/run/rounds.js";
import { candidate, tempDir } from "./helpers.js";

const AT = "2026-12-20T01:00:00.000Z";
const ORDER = ["a", "b", "c"];

interface Harness {
  ledger: LedgerStore;
  turns: Turn[];
  calls: () => string[];
  events: () => { event: string; round?: number; target?: string }[];
  deps: (overrides?: Partial<RoundsDeps>) => RoundsDeps;
}

function addGroups(draft: Parameters<Parameters<LedgerStore["update"]>[0]>[0], target: string, count: number): void {
  for (let i = 0; i < count; i += 1) upsertIssue(draft, candidate({ target, rule: `rule-${i}`, selector: `#${target}-${i}` }), AT);
}

async function fakeTurn(ledger: LedgerStore, turn: Turn, groupsPerTarget: number): Promise<TurnOutcome> {
  if (turn.workflow === "full") {
    await ledger.update((draft) => {
      advanceStage(targetRecord(draft, turn.target), "audited", AT);
      addGroups(draft, turn.target, groupsPerTarget);
    });
  }
  const groups = groupIssues(ledger.snapshot().issues, turn.target).slice(0, turn.maxFixes);
  const ids = groups.flatMap((g) => g.issues.map((i) => i.id));
  await ledger.update((draft) => {
    for (const state of ["assigned", "fixing", "verifying", "pr_opened"] as const) moveIssues(draft, ids, state, AT);
  });
  return { fixesUsed: groups.length, usageLimited: false };
}

async function harness(groupsPerTarget = 2): Promise<Harness> {
  const dir = tempDir();
  const logFile = join(dir, "log.jsonl");
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", AT);
  const log = new Logger(logFile, {}, false);
  const turns: Turn[] = [];
  return {
    ledger,
    turns,
    calls: () => turns.map((t) => `${t.target}:${t.number}:${t.workflow}${t.resumed ? ":resumed" : ""}`),
    events: () => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { event: string }),
    deps: (overrides = {}) => ({
      ledger,
      log,
      order: ORDER,
      fixesPerTurn: 1,
      noPr: false,
      runTurn: (turn) => {
        turns.push(turn);
        return fakeTurn(ledger, turn, groupsPerTarget);
      },
      ...overrides,
    }),
  };
}

describe("runRounds", () => {
  it("takes turns A, B, C, A, B, C: the first turn scouts and audits, later turns go straight to the Fixer", async () => {
    const h = await harness(2);
    expect(await runRounds(h.deps())).toEqual({ failed: [] });
    expect(h.calls()).toEqual(["a:1:full", "b:1:full", "c:1:full", "a:2:fix", "b:2:fix", "c:2:fix"]);
    expect(h.ledger.snapshot().issues.every((i) => i.state === "pr_opened")).toBe(true);
    const logged = h.events();
    expect(logged.filter((e) => e.event === "round.start").map((e) => e.round)).toEqual([1, 2]);
    expect(logged.filter((e) => e.event === "turn.start").map((e) => `${e.round}:${e.target}`)).toEqual(["1:a", "1:b", "1:c", "2:a", "2:b", "2:c"]);
    expect(h.ledger.snapshot().schedule).toMatchObject({ round: 2, current: null, turns: { a: 2, b: 2, c: 2 } });
  });

  it("gives each turn at most fixesPerTurn groups and stops when --max-fixes is spent", async () => {
    const h = await harness(3);
    await runRounds(h.deps({ fixesPerTurn: 2, maxFixes: 5 }));
    expect(h.turns.map((t) => `${t.target}:${t.maxFixes}`)).toEqual(["a:2", "b:2", "c:1"]);
    expect(h.ledger.snapshot().issues.filter((i) => i.state === "pr_opened")).toHaveLength(5);
  });

  it("still scouts and audits every target with --max-fixes 0, then stops", async () => {
    const h = await harness(2);
    await runRounds(h.deps({ maxFixes: 0 }));
    expect(h.turns.map((t) => `${t.target}:${t.workflow}:${t.maxFixes}`)).toEqual(["a:full:0", "b:full:0", "c:full:0"]);
  });

  it("stops fixing after a usage limit but lets the remaining targets audit", async () => {
    const h = await harness(2);
    const deps = h.deps();
    const run = deps.runTurn;
    deps.runTurn = async (turn) => ({ ...(await run(turn)), usageLimited: turn.target === "a" });
    await runRounds(deps);
    expect(h.turns.map((t) => `${t.target}:${t.maxFixes}`)).toEqual(["a:1", "b:0", "c:0"]);
  });

  it("carries on fixing with the next turn once the usage limit has reset", async () => {
    const h = await harness(2);
    const deps = h.deps();
    const run = deps.runTurn;
    let limited = true;
    const steps: string[] = [];
    deps.runTurn = async (turn) => {
      steps.push(`${turn.target}:${turn.maxFixes}`);
      return { ...(await run(turn)), usageLimited: limited };
    };
    deps.waitForReset = () => {
      expect(h.ledger.snapshot().schedule.current).toBeNull();
      steps.push("wait");
      limited = false;
      return Promise.resolve(true);
    };
    await runRounds(deps);
    expect(steps).toEqual(["a:1", "wait", "b:1", "c:1", "a:1", "b:1", "c:1"]);
  });

  it("does not call a round stalled when a usage limit it waited out kept it from changing anything", async () => {
    const h = await harness(1);
    await h.ledger.update((draft) => {
      for (const name of ORDER) advanceStage(targetRecord(draft, name), "audited", AT);
      addGroups(draft, "a", 1);
    });
    const deps = h.deps();
    const run = deps.runTurn;
    let waits = 0;
    deps.runTurn = (turn) => (waits === 0 ? Promise.resolve({ fixesUsed: 0, usageLimited: true }) : run(turn));
    deps.waitForReset = () => Promise.resolve((waits += 1) > 0);
    await runRounds(deps);
    expect(waits).toBe(1);
    expect(h.ledger.snapshot().issues[0]?.state).toBe("pr_opened");
  });

  it("audits the remaining targets without fixing when the limit is not waited out", async () => {
    const h = await harness(2);
    const deps = h.deps({ waitForReset: () => Promise.resolve(false) });
    const run = deps.runTurn;
    deps.runTurn = async (turn) => ({ ...(await run(turn)), usageLimited: turn.target === "a" });
    await runRounds(deps);
    expect(h.turns.map((t) => `${t.target}:${t.maxFixes}`)).toEqual(["a:1", "b:0", "c:0"]);
  });

  it("does not wait when --max-fixes is already spent", async () => {
    const h = await harness(2);
    let waits = 0;
    const deps = h.deps({ maxFixes: 1, waitForReset: () => Promise.resolve((waits += 1) > 0) });
    const run = deps.runTurn;
    deps.runTurn = async (turn) => ({ ...(await run(turn)), usageLimited: true });
    await runRounds(deps);
    expect(waits).toBe(0);
  });

  it("starts no new turn once the run's end has passed", async () => {
    const h = await harness(2);
    await runRounds(h.deps({ timeUp: () => h.turns.length >= 2 }));
    expect(h.calls()).toEqual(["a:1:full", "b:1:full"]);
    expect(h.events().at(-1)?.event).toBe("run.time_up");
  });

  it("logs a failed target and skips it for the rest of the run while the others go on", async () => {
    const h = await harness(2);
    const deps = h.deps();
    const run = deps.runTurn;
    const started: string[] = [];
    deps.runTurn = (turn) => {
      started.push(`${turn.target}:${turn.number}`);
      return turn.target === "b" ? Promise.reject(new Error("build exited with code 1")) : run(turn);
    };
    const result = await runRounds(deps);
    expect(result.failed).toEqual(["b"]);
    expect(started).toEqual(["a:1", "b:1", "c:1", "a:2", "c:2"]);
    expect(h.events()).toContainEqual(expect.objectContaining({ event: "target.failed", target: "b", round: 1 }));
    expect(h.ledger.snapshot().schedule.current).toBeNull();
  });

  it("carries the failed targets and the fixes left over to the rounds of the night watch", async () => {
    const h = await harness(2);
    const result = await runRounds(h.deps({ maxFixes: 2, alreadyFailed: ["b"] }));
    expect(result).toEqual({ failed: ["b"], fixesLeft: 0 });
    expect(h.calls()).toEqual(["a:1:full", "c:1:full"]);
  });

  it("stops when a whole round changes nothing", async () => {
    const h = await harness(1);
    await h.ledger.update((draft) => {
      for (const name of ORDER) advanceStage(targetRecord(draft, name), "audited", AT);
      addGroups(draft, "a", 1);
    });
    const turns: string[] = [];
    await runRounds(h.deps({ runTurn: (turn) => (turns.push(turn.target), Promise.resolve({ fixesUsed: 0, usageLimited: false })) }));
    expect(turns).toEqual(["a"]);
    expect(h.events().map((e) => e.event)).toContain("round.stalled");
  });

  it("resumes mid-round at the turn that was running, with its number and workflow, then goes on", async () => {
    const h = await harness(1);
    const schedule: Schedule = { round: 2, current: { target: "b", turn: 2, workflow: "fix" }, finished: ["a"], turns: { a: 2, b: 2, c: 1 } };
    await h.ledger.update((draft) => {
      for (const name of ORDER) {
        advanceStage(targetRecord(draft, name), "audited", AT);
        addGroups(draft, name, 1);
      }
      draft.schedule = schedule;
    });
    await runRounds(h.deps());
    expect(h.calls()).toEqual(["b:2:fix:resumed", "c:2:fix", "a:3:fix"]);
    expect(h.turns.map((t) => t.round)).toEqual([2, 2, 3]);
  });
});

describe("turn ids", () => {
  it("gives every turn of every target its own journal run id and folder", () => {
    expect(turnRunId("2026-12-20", "thesvg", 2)).toBe("2026-12-20:thesvg:turn-2");
    expect(turnFolder("kana-dojo", 1)).toBe("kana-dojo/turn-1");
    const ids = ["a", "b"].flatMap((t) => [1, 2].map((n) => turnRunId("r", t, n)));
    expect(new Set(ids).size).toBe(4);
  });
});
