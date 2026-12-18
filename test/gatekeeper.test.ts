import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { groupIssues, type IssueGroup } from "../src/agents/fixer/group.js";
import type { FixOutcome } from "../src/agents/fixer/index.js";
import { testCommand, testScript } from "../src/agents/gatekeeper/checks.js";
import { decideGate, type CheckOutcome } from "../src/agents/gatekeeper/decide.js";
import { runGatekeeper, type GatekeeperDeps, type ReauditResult } from "../src/agents/gatekeeper/index.js";
import { commitMessage } from "../src/agents/gatekeeper/pr.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetConfig } from "../src/config/schema.js";
import type { SonarResult } from "../src/ledger/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { moveIssues, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, tempDir } from "./helpers.js";

const NOW = "2026-12-18T01:00:00.000Z";
const PASS: CheckOutcome = { ok: true, detail: "" };
const FAIL: CheckOutcome = { ok: false, detail: "exit code 1" };

describe("decideGate", () => {
  const base = { targeted: ["a", "b"], known: ["a", "b", "c"], found: ["c"], build: PASS, tests: PASS, auditErrors: [] };

  it("passes when the targeted issues are gone, nothing is new and build and tests pass", () => {
    expect(decideGate(base)).toMatchObject({ pass: true, problems: [] });
    expect(decideGate({ ...base, tests: null }).pass).toBe(true);
  });

  it("fails when a targeted issue is still there", () => {
    expect(decideGate({ ...base, found: ["a", "c"] })).toMatchObject({ pass: false, stillPresent: ["a"] });
  });

  it("fails when a new issue appeared", () => {
    expect(decideGate({ ...base, found: ["z"] })).toMatchObject({ pass: false, newIssues: ["z"] });
  });

  it("fails on a broken build, failing tests or an unloadable page", () => {
    expect(decideGate({ ...base, build: FAIL }).problems).toEqual(["build failed: exit code 1"]);
    expect(decideGate({ ...base, tests: FAIL }).problems).toEqual(["tests failed: exit code 1"]);
    expect(decideGate({ ...base, auditErrors: ["/: HTTP 500"] }).pass).toBe(false);
  });
});

describe("target tests", () => {
  it("finds a real test script and ignores npm's placeholder", () => {
    expect(testScript('{"scripts":{"test":"node scripts/test.js"}}')).toBe("node scripts/test.js");
    expect(testScript('{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}')).toBeNull();
    expect(testScript("{}")).toBeNull();
  });

  it("runs the tests with the install command's package manager", () => {
    expect(testCommand("npm ci")).toBe("npm test");
    expect(testCommand("pnpm install --frozen-lockfile")).toBe("pnpm test");
  });
});

interface Setup {
  deps: GatekeeperDeps;
  repo: FakeRepo;
  group: IssueGroup;
  refixes: string[];
}

interface SetupOptions {
  found?: string[][];
  sonar?: Omit<SonarResult, "at">;
  noPr?: boolean;
  refix?: FixOutcome;
}

async function setup(options: SetupOptions = {}): Promise<Setup> {
  const dir = tempDir();
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-18", NOW);
  const repo = new FakeRepo();
  const snap = await ledger.update((draft) => {
    upsertIssue(draft, candidate({ sourceFile: { path: "src/App.js", confidence: "high", matchedOn: [] } }), NOW);
  });
  const [group] = groupIssues(snap.issues, "site");
  if (!group) throw new Error("no group");
  await ledger.update((draft) => {
    const issueIds = group.issues.map((i) => i.id);
    moveIssues(draft, issueIds, "assigned", NOW);
    moveIssues(draft, issueIds, "fixing", NOW, { branch: group.branch });
    moveIssues(draft, issueIds, "verifying", NOW);
  });
  repo.heads.set(group.branch, "sha-attempt");
  const audits = [...(options.found ?? [[]])];
  const refixes: string[] = [];
  const target = { name: "site", folder: join(dir, "site"), fork: "me/site", sonarProjectKey: "me_site" } as TargetConfig;
  const deps: GatekeeperDeps = {
    config: parseConfig(rawConfig),
    target,
    ledger,
    log: new Logger(join(dir, "log.jsonl"), {}, false),
    run: repo.run,
    noPr: options.noPr ?? false,
    checks: {
      rebuild: () => Promise.resolve(PASS),
      runTests: () => Promise.resolve(null),
      reaudit: (): Promise<ReauditResult> => Promise.resolve({ found: audits.shift() ?? [], errors: [], scores: { "/": { a11y: 100, seo: 100 } } }),
    },
    refix: (_group, reason) => {
      refixes.push(reason);
      return Promise.resolve(options.refix ?? { kind: "ready" });
    },
    sonar: () => Promise.resolve(options.sonar ?? { status: "passed", detail: "quality gate passed" }),
  };
  return { deps, repo, group, refixes };
}

const issueState = (s: Setup) => s.deps.ledger.snapshot().issues[0];

describe("runGatekeeper", () => {
  it("commits, pushes and opens a PR on the fork when the checks pass", async () => {
    const s = await setup();
    const handoff = await runGatekeeper(s.deps);
    expect(handoff).toMatchObject({ role: "gatekeeper", groupsChecked: 1, prsOpened: 1, needsHuman: 0 });
    expect(s.repo.subjects.get(s.group.branch)).toBe(commitMessage(s.group));
    expect(s.repo.remote.get(s.group.branch)).toBe(s.repo.heads.get(s.group.branch));
    const create = s.repo.commands("gh").find((args) => args[1] === "create");
    expect(create).toEqual(expect.arrayContaining(["--repo", "me/site", "--base", "main", "--head", s.group.branch]));
    expect(issueState(s)).toMatchObject({ state: "pr_opened", prUrl: "https://github.com/me/site/pull/1", sonar: { status: "passed" } });
    expect(issueState(s)?.commit).toBe(s.repo.heads.get(s.group.branch));
    expect(s.repo.current).toBe("main");
  });

  it("never pushes to main or upstream: it refuses when origin is not the fork", async () => {
    const s = await setup();
    s.repo.originUrl = "https://github.com/upstream/site.git";
    expect((await runGatekeeper(s.deps)).needsHuman).toBe(1);
    expect(s.repo.commands("git").some((args) => args[0] === "push")).toBe(false);
    expect(issueState(s)?.reason).toMatch(/not the fork/);
  });

  it("reuses an existing PR for the branch instead of opening another", async () => {
    const s = await setup();
    s.repo.prs.push({ url: "https://github.com/me/site/pull/7", number: 7, state: "OPEN", head: s.group.branch });
    await runGatekeeper(s.deps);
    expect(s.repo.commands("gh").some((args) => args[1] === "create")).toBe(false);
    expect(issueState(s)?.prUrl).toBe("https://github.com/me/site/pull/7");
  });

  it("does not push again when origin already has the commit, nor commit twice", async () => {
    const s = await setup();
    await runGatekeeper(s.deps);
    const sha = s.repo.heads.get(s.group.branch);
    await s.deps.ledger.update((draft) => {
      draft.issues = draft.issues.map((i) => ({ ...i, state: "verifying", prUrl: null }));
    });
    s.repo.calls.length = 0;
    s.repo.prs.length = 0;
    await runGatekeeper(s.deps);
    expect(s.repo.heads.get(s.group.branch)).toBe(sha);
    expect(s.repo.commands("git").some((args) => args[0] === "push" || args[0] === "reset")).toBe(false);
  });

  it("skips straight to Sonar when the PR was already recorded before a crash", async () => {
    const s = await setup();
    await s.deps.ledger.update((draft) => moveIssues(draft, draft.issues.map((i) => i.id), "verifying", NOW, { prUrl: "https://github.com/me/site/pull/3" }));
    await runGatekeeper(s.deps);
    expect(s.repo.commands("git").some((args) => ["push", "commit", "reset"].includes(args[0] ?? ""))).toBe(false);
    expect(issueState(s)).toMatchObject({ state: "pr_opened", prUrl: "https://github.com/me/site/pull/3" });
  });

  it("sends a failed group back to the Fixer once, with the reason", async () => {
    const s = await setup();
    const targeted = s.group.issues[0]?.id ?? "";
    s.deps.checks.reaudit = (() => {
      const runs = [[targeted], []];
      return () => Promise.resolve({ found: runs.shift() ?? [], errors: [], scores: {} });
    })();
    expect((await runGatekeeper(s.deps)).prsOpened).toBe(1);
    expect(s.refixes).toHaveLength(1);
    expect(s.refixes[0]).toMatch(/still present/);
  });

  it("marks the group needs_human once the attempts are used up", async () => {
    const s = await setup({ found: [["new-issue"]] });
    await s.deps.ledger.update((draft) => {
      draft.issues = draft.issues.map((i) => ({ ...i, attempts: 2 }));
    });
    expect((await runGatekeeper(s.deps)).needsHuman).toBe(1);
    expect(s.refixes).toHaveLength(0);
    expect(issueState(s)).toMatchObject({ state: "needs_human", reason: expect.stringMatching(/new issue/) as unknown });
  });

  it("marks the issue needs_human when the Sonar quality gate fails", async () => {
    const s = await setup({ sonar: { status: "failed", detail: "new_coverage 10 (threshold 80)" } });
    expect((await runGatekeeper(s.deps)).needsHuman).toBe(1);
    expect(issueState(s)).toMatchObject({ state: "needs_human", prUrl: "https://github.com/me/site/pull/1", sonar: { status: "failed" } });
  });

  it("stops after the checks with --no-pr", async () => {
    const s = await setup({ noPr: true });
    expect((await runGatekeeper(s.deps)).held).toBe(1);
    expect(s.repo.commands("gh")).toHaveLength(0);
    expect(s.repo.commands("git").some((args) => args[0] === "push")).toBe(false);
    expect(issueState(s)).toMatchObject({ state: "verifying", reason: expect.stringMatching(/--no-pr/) as unknown });
  });
});
