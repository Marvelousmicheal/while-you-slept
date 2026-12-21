import { describe, expect, it } from "vitest";
import type { Issue, IssueState, Ledger } from "../src/ledger/schema.js";
import { newLedger } from "../src/ledger/store.js";
import { upsertIssue } from "../src/ledger/transitions.js";
import { checkInvariants, type Evidence, type RepoState } from "../src/plugtest/invariants.js";
import { killAndRestart, type CrewProcess, type KillLoopResult } from "../src/plugtest/killLoop.js";
import { KillPlanner } from "../src/plugtest/planner.js";
import { renderPlugTest } from "../src/plugtest/report.js";
import type { LogEntry } from "../src/watch/logEntries.js";
import { candidate, FakeClock } from "./helpers.js";

const START = Date.parse("2026-12-20T23:00:00.000Z");
const AT = new Date(START).toISOString();

function entry(event: string, message = event): LogEntry {
  return { ts: AT, level: "info", agent: "crew", target: null, event, message, highlight: null, bookkeeping: false, branch: null, story: null };
}

/** One log line per second; the crew ends by itself after its last line. */
type Script = string[];

const RESUMED = "run.resumed";
const AUDIT = ["page.audited", "page.audited", "page.audited", "audit.done"];
const TIRION = ["tirion.start", ...Array.from({ length: 8 }, () => "omega.checkpoint"), "tirion.finished"];
const GATE = ["gate.build.start", "gate.build.done", "gate.tests.start", "gate.tests.done", "gate.checked"];
const FULL_NIGHT: Script[] = [
  ["run.started", ...AUDIT, ...TIRION, ...GATE],
  [RESUMED, ...AUDIT, ...TIRION, ...GATE],
  [RESUMED, ...TIRION, ...GATE],
  [RESUMED, ...GATE, "run.finished"],
];

async function play(scripts: Script[], options: { extraKills?: number; random?: () => number; exitCode?: number; runTimeoutMs?: number } = {}) {
  const clock = new FakeClock(START);
  const planner = new KillPlanner(options.extraKills ?? 0, options.random ?? (() => 0));
  const starts: boolean[] = [];
  let kills = 0;
  let current = { script: [] as Script, startedAt: START, read: 0, dead: false };
  const lines = (): number => Math.floor((clock.now() - current.startedAt) / 1_000);
  const startCrew = (restarted: boolean): CrewProcess => {
    const run = { script: scripts[starts.length] ?? [RESUMED], startedAt: clock.now(), read: 0, dead: false };
    starts.push(restarted);
    current = run;
    return {
      exitCode: () => (lines() > run.script.length ? (options.exitCode ?? 0) : undefined),
      kill: () => {
        kills += 1;
        run.dead = true;
        return Promise.resolve();
      },
    };
  };
  const result = await killAndRestart({
    startCrew,
    readNewEntries: () => {
      const fresh = current.script.slice(current.read, lines());
      current.read += fresh.length;
      return fresh.map((event) => entry(event, event === RESUMED ? "resumed at issue 1 of 5, step: auditing" : event));
    },
    readLedger: () => Promise.resolve(newLedger(`after-${starts.length}`, AT)),
    planner,
    clock,
    runTimeoutMs: options.runTimeoutMs ?? 3_600_000,
    say: () => undefined,
  });
  return { result, starts, kills: () => kills };
}

describe("killAndRestart", () => {
  it("kills once in the audit, once while Tirion runs and once in the Gatekeeper's check, then lets the run finish", async () => {
    const { result, starts, kills } = await play(FULL_NIGHT);
    expect(result.kills.map((kill) => [kill.moment, kill.step])).toEqual([
      ["audit", "crew: page.audited page.audited"],
      ["tirion", "crew: omega.checkpoint omega.checkpoint"],
      ["gatekeeper", "crew: gate.tests.done gate.tests.done"],
    ]);
    expect(kills()).toBe(3);
    expect(starts).toEqual([false, true, true, true]);
    expect(result).toMatchObject({ missed: [], exitCode: 0, timedOut: false });
  });

  it("notes the resume line after each kill and keeps the ledger as each kill left it", async () => {
    const { result } = await play(FULL_NIGHT);
    expect(result.kills.every((kill) => kill.resume?.message === "resumed at issue 1 of 5, step: auditing")).toBe(true);
    expect(result.ledgers.map((ledger) => ledger.runId)).toEqual(["after-1", "after-2", "after-3", "after-4"]);
  });

  it("does not kill for Tirion when it finished first, and waits for its next run", async () => {
    const quick = ["tirion.start", "tirion.finished"];
    const { result } = await play([["run.started", ...AUDIT], [RESUMED, ...quick, ...GATE], [RESUMED, ...quick, ...TIRION], [RESUMED]]);
    expect(result.kills.map((kill) => kill.moment)).toEqual(["audit", "gatekeeper", "tirion"]);
  });

  it("adds random kills, each only after the restarted crew logged where it resumed", async () => {
    const { result } = await play([["run.started", ...AUDIT], [RESUMED, "a", "b"], [RESUMED, ...TIRION], [RESUMED, ...GATE], [RESUMED]], { extraKills: 2 });
    expect(result.kills.map((kill) => kill.moment)).toEqual(["random", "random", "tirion", "gatekeeper"]);
    expect(result.kills.every((kill) => kill.resume !== null)).toBe(true);
    expect(result.missed).toEqual(["audit"]);
  });

  it("stops when a run ends before every planned kill, and says which were missed", async () => {
    const { result, starts } = await play([["run.started", ...AUDIT], [RESUMED]], { exitCode: 1 });
    expect(starts).toHaveLength(2);
    expect(result).toMatchObject({ missed: ["tirion", "gatekeeper"], exitCode: 1 });
  });

  it("kills a run that never ends and reports it", async () => {
    const { result, kills } = await play([Array.from({ length: 100 }, () => "run.waiting")], { runTimeoutMs: 10_000 });
    expect(result).toMatchObject({ timedOut: true, exitCode: null, kills: [] });
    expect(kills()).toBe(1);
  });
});

const BRANCH = "night-shift/site/nav-abc123";

function issueIn(ledger: Ledger, states: IssueState[], branch: string | null = BRANCH, selector = "nav"): Issue {
  upsertIssue(ledger, candidate({ selector, sourceFile: { path: "src/Nav.js", confidence: "high", matchedOn: [] } }), AT);
  const issue = ledger.issues.at(-1);
  if (!issue) throw new Error("no issue");
  Object.assign(issue, { branch, state: states.at(-1), history: states.map((state) => ({ state, at: AT })) });
  return issue;
}

function ledgerWith(states: IssueState[], branch: string | null = BRANCH): Ledger {
  const ledger = newLedger("2026-12-20", AT);
  issueIn(ledger, states, branch);
  return ledger;
}

const CLEAN: RepoState = { branch: "main", status: "", locks: [], newBranches: [BRANCH], commits: [{ branch: BRANCH, newSubjects: ["one", "two"] }] };
const RUN: KillLoopResult = {
  kills: [{ at: AT, moment: "audit", step: "auditor: page.audited", resume: { at: AT, message: "resumed at issue 1 of 1, step: auditing" } }],
  missed: [],
  ledgers: [ledgerWith(["found"], null), ledgerWith(["found", "assigned", "fixing", "verifying"])],
  exitCode: 0,
  timedOut: false,
};

function broken(overrides: Partial<Evidence>): { name: string; detail: string }[] {
  const evidence: Evidence = { ...RUN, target: "site", repo: CLEAN, leftovers: [], prs: null, ...overrides };
  return checkInvariants(evidence).filter((check) => !check.pass);
}

describe("checkInvariants", () => {
  it("passes a run that lost nothing", () => {
    expect(broken({})).toEqual([]);
    expect(broken({ prs: [{ branch: BRANCH, urls: ["https://x/pull/1"] }] })).toEqual([]);
  });

  it("fails on a kill without a resume line, or one that does not say where", () => {
    const [kill] = RUN.kills;
    if (!kill) throw new Error("no kill");
    expect(broken({ kills: [{ ...kill, resume: null }] })).toMatchObject([{ detail: `nothing after the kill at ${AT}` }]);
    expect(broken({ kills: [{ ...kill, resume: { at: AT, message: "" } }] })).toHaveLength(1);
  });

  it("fails on a missed kill, a failed last run and one that never ended", () => {
    expect(broken({ missed: ["tirion"] })).toMatchObject([{ detail: "no kill while Tirion was running" }]);
    expect(broken({ exitCode: 1 })).toMatchObject([{ detail: "it ended with exit code 1" }]);
    expect(broken({ exitCode: null, timedOut: true })).toMatchObject([{ detail: "it did not finish in time" }]);
  });

  it("fails on a move the transitions do not allow, but not on a fix sent back to the Fixer", () => {
    expect(broken({ ledgers: [ledgerWith(["found", "assigned", "found"])] })[0]?.detail).toMatch(/moved from assigned to found/);
    expect(broken({ ledgers: [ledgerWith(["found", "assigned", "fixing", "verifying", "fixing", "verifying"])] })).toEqual([]);
  });

  it("fails when a restart forgets a step an issue had already taken", () => {
    const ledgers = [ledgerWith(["found", "assigned", "fixing"]), ledgerWith(["found", "assigned"])];
    expect(broken({ ledgers })[0]?.detail).toMatch(/lost part of its history/);
  });

  it("fails on a lost issue, even one lost and only in an earlier ledger, and on no ledger at all", () => {
    expect(broken({ ledgers: [ledgerWith(["found"]), newLedger("2026-12-20", AT)] }).map((check) => check.name)).toContain("no issue is lost");
    expect(broken({ ledgers: [] })).toHaveLength(3);
  });

  it("fails when a group has two branches or a new branch belongs to no group", () => {
    const ledger = ledgerWith(["found", "assigned"]);
    issueIn(ledger, ["found", "assigned"], `${BRANCH}-2`, "nav a");
    expect(broken({ ledgers: [ledger] })[0]).toMatchObject({ name: "no group has two branches", detail: `src/Nav.js has ${BRANCH} and ${BRANCH}-2` });
    expect(broken({ repo: { ...CLEAN, newBranches: [BRANCH, "night-shift/site/other"] } })[0]?.detail).toBe("night-shift/site/other belongs to no group");
  });

  it("fails on a duplicated commit", () => {
    const commits = [{ branch: BRANCH, newSubjects: ["fix nav", "fix nav"] }];
    expect(broken({ repo: { ...CLEAN, commits } })[0]?.detail).toBe(`${BRANCH} has "fix nav" more than once`);
  });

  it("fails when the target repo is not left as it was", () => {
    const repo = { ...CLEAN, branch: BRANCH, status: " M a.js\n?? b.js", locks: [".git/index.lock"] };
    expect(broken({ repo })[0]?.detail).toBe(`it is on ${BRANCH}; changed files:  M a.js, ?? b.js; stray lock .git/index.lock`);
  });

  it("fails on processes left running and on a second PR for a branch", () => {
    expect(broken({ leftovers: ["pid 9: next start"] })).toMatchObject([{ detail: "pid 9: next start" }]);
    expect(broken({ prs: [{ branch: BRANCH, urls: ["u1", "u2"] }] })).toMatchObject([{ detail: `${BRANCH} has u1 and u2` }]);
  });

  it("fails, instead of passing, what it could not check", () => {
    expect(broken({ repo: "git failed", leftovers: "ps failed", prs: "gh failed" }).map((check) => check.detail)).toEqual([
      "could not check: git failed",
      "could not check: ps failed",
      "could not check: gh failed",
    ]);
  });
});

describe("renderPlugTest", () => {
  const report = { runId: "2026-12-20", target: "site", allowPrs: false, startedAt: AT, endedAt: AT, kills: RUN.kills };

  it("lists each kill with its step and resume, and each invariant with its result", () => {
    const text = renderPlugTest({ ...report, invariants: [{ name: "a", pass: true, detail: "x|y" }] });
    expect(text).toContain("**PASS: all 1 invariants hold.**");
    expect(text).toContain(`1. ${AT}: killed with SIGKILL during the audit\n   - Last step logged: auditor: page.audited\n   - Resume: ${AT}: resumed at issue 1 of 1`);
    expect(text).toContain("| a | pass | x\\|y |");
  });

  it("says loudly that an invariant broke", () => {
    const text = renderPlugTest({ ...report, invariants: [{ name: "a", pass: false, detail: "line\nbreak" }] });
    expect(text).toContain("**FAIL: 1 of 1 invariants broke.**");
    expect(text).toContain("| a | FAIL | line break |");
  });
});
