import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { fixerCommand, isLaunchRefusal, isUsageLimit, trimOutput, unsafeArgumentReason } from "../src/agents/fixer/command.js";
import { branchName, groupIssues, shortSlug } from "../src/agents/fixer/group.js";
import { fixGroup, runFixer, type FixerDeps } from "../src/agents/fixer/index.js";
import { buildTask } from "../src/agents/fixer/task.js";
import type { SubagentOutcome, TirionRunner } from "../src/agents/fixer/tirion.js";
import { parseResetTime } from "../src/agents/fixer/usageReset.js";
import { parseConfig } from "../src/config/load.js";
import { resolveFixScope } from "../src/config/fixScope.js";
import type { Issue } from "../src/ledger/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { isAlreadyProposed, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, tempDir, testTarget } from "./helpers.js";

const NOW = "2026-12-18T01:00:00.000Z";
const appJs = { path: "src/App.js", confidence: "high" as const, matchedOn: ["logo"] };
const headerJs = { path: "src/Header.js", confidence: "low" as const, matchedOn: ["nav"] };

function issue(overrides: Partial<Issue>): Issue {
  return {
    id: "i1", target: "site", kind: "a11y", rule: "image-alt", impact: "critical", selector: "img.logo",
    snippet: '<img class="logo">', message: "Images must have alternative text", helpUrl: "https://dequeuniversity.com/rules/axe/image-alt",
    pages: ["/"], sourceFile: appJs, seoSource: null, state: "found", branch: null, prUrl: null, commit: null, sonar: null,
    attempts: 0, existingFix: false, reason: null, history: [{ state: "found", at: NOW }], ...overrides,
  };
}

describe("grouping issues", () => {
  it("groups open issues by guessed file and the rest by rule, most severe first", () => {
    const groups = groupIssues(
      [
        issue({ id: "a", sourceFile: headerJs, impact: "minor", rule: "region" }),
        issue({ id: "b" }),
        issue({ id: "c", rule: "label", impact: "serious" }),
        issue({ id: "d", sourceFile: null, rule: "meta-description", kind: "seo", impact: "moderate" }),
        issue({ id: "e", state: "pr_opened" }),
        issue({ id: "f", target: "other" }),
      ],
      "site",
    );
    expect(groups.map((g) => [g.key, g.issues.map((i) => i.id)])).toEqual([
      ["src/App.js", ["b", "c"]],
      ["rule:meta-description", ["d"]],
      ["src/Header.js", ["a"]],
    ]);
    expect(groups[1]?.file).toBeNull();
  });

  it("can pick the groups in another state, for the Gatekeeper", () => {
    const groups = groupIssues([issue({ id: "a", state: "verifying" }), issue({ id: "b" })], "site", ["verifying"]);
    expect(groups.map((g) => g.issues.map((i) => i.id))).toEqual([["a"]]);
  });
});

describe("branch naming", () => {
  it("names the branch night-shift/<target>/<file slug>-<hash>, stable per key", () => {
    const branch = branchName("confs.tech", "src/components/ConferenceList/ConferenceList.tsx");
    expect(branch).toMatch(/^night-shift\/confs\.tech\/conferencelist-[0-9a-f]{6}$/);
    expect(branchName("confs.tech", "src/components/ConferenceList/ConferenceList.tsx")).toBe(branch);
    expect(branchName("confs.tech", "src/pages/ConferenceList.tsx")).not.toBe(branch);
  });

  it("uses the rule when no file was guessed", () => {
    expect(shortSlug("rule:meta-description")).toMatch(/^meta-description-[0-9a-f]{6}$/);
  });
});

describe("the Fixer command", () => {
  it("is built from the fixer config", () => {
    const config = parseConfig(rawConfig);
    expect(fixerCommand(config.fixer, "/work/site", "/runs/fixer/x.attempt-1.task.md")).toEqual({
      command: "tirion",
      args: ["-C", "/work/site", "--mode", "build", "--access", "workspace", "--build-provider-profile", "claude-plan", "--build-base-model", "claude-sonnet-5-5", "--prompt", "@/runs/fixer/x.attempt-1.task.md"],
    });
  });

  it("follows the env overrides", () => {
    const config = parseConfig(rawConfig, { CREW_FIXER_PROFILE: "anthropic-api", CREW_FIXER_MODEL: "claude-opus-5-5" });
    const { args } = fixerCommand(config.fixer, "/work/site", "/runs/task.md");
    expect(args.slice(6, 10)).toEqual(["--build-provider-profile", "anthropic-api", "--build-base-model", "claude-opus-5-5"]);
  });

  it("accepts plain arguments", () => {
    const config = parseConfig(rawConfig);
    expect(unsafeArgumentReason(fixerCommand(config.fixer, "/work/my-site_2", "/runs/2026-12-18/fixer/app-1a2b3c.attempt-1.task.md"))).toBeUndefined();
  });

  it.each(["/work/my site", "/work/$HOME", "/work/a[1]", "/work/`id`", "/work/a\nb", ""])("flags the folder %j", (folder) => {
    const config = parseConfig(rawConfig);
    expect(unsafeArgumentReason(fixerCommand(config.fixer, folder, "/runs/task.md"))).toMatch(/^crew error: refusing to launch tirion: argument/);
  });
});

const QUOTA_EXHAUSTED = [
  "tirion: failed after 5s, no tool calls, claude-sonnet-5-5",
  "error: quota exhausted; resets in 3h 58m (2026-12-20 14:00)",
  "  next: your allowance with the provider is used up until it resets in 3h 58m: continue it in the session",
].join("\n");

describe("usage-limit reset time", () => {
  const now = new Date(2026, 11, 20, 10, 1, 34);
  const inMinutes = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

  it("prefers the absolute local time in parentheses", () => {
    expect(parseResetTime(QUOTA_EXHAUSTED, now)).toBe(new Date(2026, 11, 20, 14, 0).toISOString());
  });

  it.each([
    ["quota exhausted; resets in 3h 58m", 238],
    ["quota exhausted; resets in 45m", 45],
    ["quota exhausted; resets in 2h", 120],
    ["quota exhausted; resets in 1h 5m (2026-13-40 14:00)", 65],
  ])("reads the relative time in %s", (text, minutes) => expect(parseResetTime(text, now)).toBe(inMinutes(minutes)));

  it.each(["Claude usage limit reached", "quota exhausted; resets in 30s", "built (2026-12-20 14:00)", ""])("finds none in %j", (text) =>
    expect(parseResetTime(text, now)).toBeNull(),
  );
});

describe("usage-limit detection", () => {
  it.each(["Claude usage limit reached. Your limit will reset at 5am", "Error: 429 Too Many Requests", "rate_limit_error: rate-limited", "You are out of extra usage", QUOTA_EXHAUSTED])(
    "spots %s",
    (text) => expect(isUsageLimit(text)).toBe(true),
  );

  it.each(["TypeError: cannot read property of undefined", "Edited src/App.js", ""])("ignores %s", (text) => expect(isUsageLimit(text)).toBe(false));

  it.each([
    "Sandbox command is not in commandAllowlist: an array subscript holding an expansion is evaluated as arithmetic, which runs code",
    "Error: spawn tirion ENOENT",
    "zsh: command not found: tirion",
  ])("treats a failed run saying %s as a launch refusal", (output) => {
    expect(isLaunchRefusal({ status: "failed", output })).toBe(true);
  });

  it("does not treat an ordinary failure or a finished run as a launch refusal", () => {
    expect(isLaunchRefusal({ status: "failed", output: "TypeError: x is undefined" })).toBe(false);
    expect(isLaunchRefusal({ status: "timed_out", output: "spawn tirion ENOENT" })).toBe(false);
  });

  it("trims long output from the start", () => {
    expect(trimOutput("x".repeat(50), 10)).toBe(`…${"x".repeat(10)}`);
  });
});

describe("the Fixer task", () => {
  it("names the issues, selectors, snippets, file and the minimal-change rule", () => {
    const [group] = groupIssues([issue({})], "site");
    if (!group) throw new Error("no group");
    const task = buildTask(group, { target: "site", scope: resolveFixScope(parseConfig(rawConfig), testTarget()) }, "image-alt still present on /");
    expect(task).toContain("src/App.js");
    expect(task).toContain("Selector: img.logo");
    expect(task).toContain('<img class="logo">');
    expect(task).toContain("Change as little as possible");
    expect(task).toContain(group.branch);
    expect(task).toContain("image-alt still present on /");
  });

  it("lists the allowed paths, the limits, and the no-new-files and no-hidden-content rules", () => {
    const [group] = groupIssues([issue({})], "site");
    if (!group) throw new Error("no group");
    const scope = { allowedPaths: ["src/**", "public/**"], blockedPaths: ["scripts/**"], maxChangedFiles: 3, maxChangedLines: 80 };
    const task = buildTask(group, { target: "site", scope });
    expect(task).toContain("Change only files matching: src/**, public/**");
    expect(task).toContain("Never change: scripts/**");
    expect(task).toContain("at most 3 files and 80 lines");
    expect(task).toContain("Do not add new files unless a listed issue needs one.");
    expect(task).toContain("Do not add content hidden from users that only crawlers see");
  });
});

const succeeded: SubagentOutcome = { status: "succeeded", exitCode: 0, output: "done", durationMs: 5 };
const sandboxRefusal: SubagentOutcome = { status: "failed", exitCode: 1, output: "\nSandbox command is not in commandAllowlist: tirion", durationMs: 4 };

interface Harness {
  deps: FixerDeps;
  repo: FakeRepo;
  tirionCalls: string[][];
  /** The task file's text, read when Tirion was called. */
  prompts: string[];
}

function promptText(args: readonly string[]): string {
  const file = args.at(-1) ?? "";
  return file.startsWith("@") ? readFileSync(file.slice(1), "utf8") : "";
}

async function harness(tirion: (repo: FakeRepo) => SubagentOutcome, issues = [candidate({ sourceFile: appJs })]): Promise<Harness> {
  const dir = tempDir();
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-18", NOW);
  await ledger.update((draft) => {
    for (const c of issues) upsertIssue(draft, c, NOW);
  });
  const repo = new FakeRepo();
  const tirionCalls: string[][] = [];
  const prompts: string[] = [];
  const runner: TirionRunner = (command) => {
    tirionCalls.push(command.args);
    prompts.push(promptText(command.args));
    return Promise.resolve(tirion(repo));
  };
  const target = testTarget({ folder: join(dir, "site") });
  const deps: FixerDeps = { config: parseConfig(rawConfig), target, ledger, log: new Logger(join(dir, "log.jsonl"), {}, false), runDir: dir, run: repo.run, tirion: runner };
  return { deps, repo, tirionCalls, prompts };
}

function firstGroup(h: Harness) {
  const [group] = groupIssues(h.deps.ledger.snapshot().issues, "site");
  if (!group) throw new Error("no group");
  return group;
}

describe("fixGroup", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await harness((repo) => {
      repo.edit();
      return succeeded;
    });
  });

  it("creates the branch from main, runs Tirion, commits the attempt and hands over to verifying", async () => {
    const group = firstGroup(h);
    expect(await fixGroup(h.deps, group)).toEqual({ kind: "ready" });
    expect(h.repo.commands("git")).toContainEqual(["checkout", "-b", group.branch, "main"]);
    expect(h.repo.heads.get(group.branch)).not.toBe("sha0");
    expect(h.tirionCalls).toHaveLength(1);
    const [stored] = h.deps.ledger.snapshot().issues;
    expect(stored).toMatchObject({ state: "verifying", branch: group.branch, attempts: 1 });
  });

  it("passes the task as --prompt @<absolute path> to a file in the run's fixer folder", async () => {
    const group = firstGroup(h);
    await fixGroup(h.deps, group);
    const [args] = h.tirionCalls;
    expect(args?.at(-2)).toBe("--prompt");
    const file = args?.at(-1)?.slice(1) ?? "";
    expect(isAbsolute(file)).toBe(true);
    expect(file).toBe(join(h.deps.runDir, "fixer", `${group.slug}.attempt-1.task.md`));
    expect(h.prompts[0]).toContain("Selector: img.logo");
  });

  it("never puts shell-hazardous task text in argv", async () => {
    const selector = 'a[href$="x"]';
    const snippet = "<a href=\"$(rm -rf ~)\">`id` ${HOME}\nnext line</a>";
    h = await harness(
      (repo) => {
        repo.edit();
        return succeeded;
      },
      [candidate({ sourceFile: appJs, selector, snippet })],
    );
    await fixGroup(h.deps, firstGroup(h));
    const argv = h.tirionCalls[0] ?? [];
    for (const hazard of ["$", "`", "\n", "[", "href"]) expect(argv.some((arg) => arg.includes(hazard))).toBe(false);
    expect(h.prompts[0]).toContain(selector);
    expect(h.prompts[0]).toContain(snippet);
  });

  it("reuses a branch that already exists instead of creating it again", async () => {
    const group = firstGroup(h);
    h.repo.heads.set(group.branch, "sha0");
    await fixGroup(h.deps, group);
    expect(h.repo.commands("git").some((args) => args[0] === "checkout" && args[1] === "-b")).toBe(false);
    expect(h.repo.commands("git")).toContainEqual(["checkout", group.branch]);
  });

  it("fails an attempt that changed nothing and marks the group needs_human after the last attempt", async () => {
    h = await harness(() => succeeded);
    expect(await fixGroup(h.deps, firstGroup(h))).toMatchObject({ kind: "failed", reason: expect.stringContaining("changed nothing") as unknown });
    expect(h.tirionCalls).toHaveLength(2);
    expect(h.prompts[1]).toContain("changed nothing");
    expect(h.deps.ledger.snapshot().issues[0]).toMatchObject({ state: "needs_human", attempts: 2 });
    expect(h.repo.current).toBe("main");
  });

  it("fails an attempt with a flagged argument before launching Tirion", async () => {
    h.deps.config = parseConfig(rawConfig, { CREW_FIXER_MODEL: "claude;rm -rf" });
    const outcome = await fixGroup(h.deps, firstGroup(h));
    expect(outcome).toMatchObject({ kind: "failed", reason: expect.stringContaining("crew error: refusing to launch tirion") as unknown });
    expect(h.tirionCalls).toHaveLength(0);
    expect(h.deps.ledger.snapshot().issues[0]).toMatchObject({ state: "needs_human" });
  });

  it("records a timed-out run as a failure", async () => {
    h = await harness(() => ({ status: "timed_out", exitCode: 1, output: "", durationMs: 9 }));
    const outcome = await fixGroup(h.deps, firstGroup(h));
    expect(outcome).toMatchObject({ kind: "failed", reason: expect.stringContaining("timed out") as unknown });
  });

  it("puts the group back to assigned on a usage limit, without using an attempt", async () => {
    h = await harness(() => ({ status: "failed", exitCode: 1, output: "Claude usage limit reached", durationMs: 1 }));
    expect((await fixGroup(h.deps, firstGroup(h))).kind).toBe("usage_limit");
    const [stored] = h.deps.ledger.snapshot().issues;
    expect(stored).toMatchObject({ state: "assigned", attempts: 0 });
    expect(stored?.reason).toMatch(/usage limit/);
    expect(h.tirionCalls).toHaveLength(1);
  });

  it("records Tirion's quota message and reset time in the ledger and the log", async () => {
    h = await harness(() => ({ status: "failed", exitCode: 1, output: QUOTA_EXHAUSTED, durationMs: 1 }));
    const resetsAt = new Date(2026, 11, 20, 14, 0).toISOString();
    expect(await fixGroup(h.deps, firstGroup(h))).toMatchObject({ kind: "usage_limit", resetsAt });
    expect(h.tirionCalls).toHaveLength(1);
    const { issues, usageLimit } = h.deps.ledger.snapshot();
    expect(issues[0]).toMatchObject({ state: "assigned", attempts: 0 });
    expect(usageLimit).toMatchObject({ resetsAt, waitingUntil: null });
    const logged = readFileSync(join(h.deps.runDir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { event: string });
    expect(logged).toContainEqual(expect.objectContaining({ event: "fixer.usage_limit", resetsAt }));
  });

  it("puts the group back to assigned when the sandbox refuses to launch Tirion, without using an attempt", async () => {
    h = await harness(() => sandboxRefusal);
    expect(await fixGroup(h.deps, firstGroup(h))).toMatchObject({ kind: "launch_failed", reason: expect.stringContaining("Tirion did not start") as unknown });
    const [stored] = h.deps.ledger.snapshot().issues;
    expect(stored).toMatchObject({ state: "assigned", attempts: 0 });
    expect(stored?.reason).toMatch(/commandAllowlist/);
    expect(h.tirionCalls).toHaveLength(1);
    expect(h.repo.current).toBe("main");
    const logged = readFileSync(join(h.deps.runDir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { level: string; event: string });
    expect(logged).toContainEqual(expect.objectContaining({ level: "error", event: "fixer.launch_failed" }));
  });

  it("refuses to switch branches over someone else's uncommitted changes", async () => {
    h.repo.dirty = " M README.md";
    await expect(fixGroup(h.deps, firstGroup(h))).rejects.toThrow(/uncommitted changes/);
    expect(h.tirionCalls).toHaveLength(0);
  });
});

describe("runFixer with a PR already on the fork", () => {
  const fixes = (repo: FakeRepo): SubagentOutcome => {
    repo.edit();
    return succeeded;
  };
  const pr = (h: Harness, state: string, head = firstGroup(h).branch) => {
    h.repo.prs.push({ url: "https://github.com/me/site/pull/1", number: 1, state, head });
  };
  const two = [candidate({ sourceFile: appJs }), candidate({ rule: "label", selector: "input", sourceFile: headerJs })];

  it("records an open PR without running Tirion or using a fix slot, then fixes the next group", async () => {
    const h = await harness(fixes, two);
    const [first, second] = groupIssues(h.deps.ledger.snapshot().issues, "site");
    pr(h, "OPEN", first?.branch);
    const handoff = await runFixer({ ...h.deps, maxFixes: 1 });
    expect(handoff).toMatchObject({ groupsReady: 1, prsFound: 1, groupsLeft: 0 });
    expect(h.tirionCalls).toHaveLength(1);
    const issues = h.deps.ledger.snapshot().issues;
    const settled = issues.find((i) => i.branch === first?.branch);
    expect(settled).toMatchObject({ state: "pr_opened", prUrl: "https://github.com/me/site/pull/1", attempts: 0, reason: "already proposed in https://github.com/me/site/pull/1, waiting for review" });
    expect(isAlreadyProposed(settled!)).toBe(true);
    expect(issues.find((i) => i.branch === second?.branch)?.state).toBe("verifying");
    const events = readFileSync(join(h.deps.runDir, "log.jsonl"), "utf8");
    expect(events).toContain('"event":"fixer.pr_exists"');
  });

  it("marks a group needs_human when its PR was closed without merging, without running Tirion", async () => {
    const h = await harness(fixes);
    pr(h, "CLOSED");
    const handoff = await runFixer({ ...h.deps, maxFixes: 1 });
    expect(handoff).toMatchObject({ groupsReady: 0, groupsFailed: 0, prsFound: 1 });
    expect(h.tirionCalls).toHaveLength(0);
    expect(h.deps.ledger.snapshot().issues[0]).toMatchObject({ state: "needs_human", attempts: 0, reason: "a maintainer closed https://github.com/me/site/pull/1 without merging" });
  });

  it("fixes on a new -2 branch when the old PR was merged, and the Gatekeeper's grouping follows it", async () => {
    const h = await harness(fixes);
    const base = firstGroup(h).branch;
    h.repo.heads.set(base, "sha-merged");
    pr(h, "MERGED");
    expect(await runFixer(h.deps)).toMatchObject({ groupsReady: 1, prsFound: 0 });
    expect(h.repo.commands("git")).toContainEqual(["checkout", "-b", `${base}-2`, "main"]);
    expect(h.repo.heads.get(base)).toBe("sha-merged");
    const [verifying] = groupIssues(h.deps.ledger.snapshot().issues, "site", ["verifying"]);
    expect(verifying).toMatchObject({ branch: `${base}-2`, slug: `${base.split("/").pop() ?? ""}-2` });
  });

  it("continues on a branch that exists without a PR", async () => {
    const h = await harness(fixes);
    const { branch } = firstGroup(h);
    h.repo.heads.set(branch, "sha0");
    expect(await runFixer(h.deps)).toMatchObject({ groupsReady: 1 });
    expect(h.repo.commands("git")).toContainEqual(["checkout", branch]);
    expect(h.deps.ledger.snapshot().issues[0]).toMatchObject({ state: "verifying", branch });
  });

  it("warns and fixes as usual when gh fails", async () => {
    const h = await harness(fixes);
    h.repo.ghError = "gh: could not resolve host api.github.com";
    const { branch } = firstGroup(h);
    expect(await runFixer(h.deps)).toMatchObject({ groupsReady: 1, prsFound: 0 });
    expect(h.tirionCalls).toHaveLength(1);
    expect(h.deps.ledger.snapshot().issues[0]).toMatchObject({ state: "verifying", branch });
    expect(readFileSync(join(h.deps.runDir, "log.jsonl"), "utf8")).toContain('"event":"fixer.pr_check_failed"');
  });
});

describe("runFixer", () => {
  it("fixes at most maxFixes groups and leaves the rest for a later run", async () => {
    const h = await harness(
      (repo) => {
        repo.edit();
        return succeeded;
      },
      [candidate({ sourceFile: appJs }), candidate({ rule: "label", selector: "input", sourceFile: headerJs })],
    );
    const handoff = await runFixer({ ...h.deps, maxFixes: 1 });
    expect(handoff).toMatchObject({ role: "fixer", groupsReady: 1, groupsLeft: 1, usageLimited: false });
    expect(h.deps.ledger.snapshot().issues.map((i) => i.state).sort()).toEqual(["found", "verifying"]);
    expect(h.repo.current).toBe("main");
  });

  it("gives a launch-refused group's place in the budget to the next group", async () => {
    let launches = 0;
    const h = await harness(
      (repo) => {
        launches += 1;
        if (launches === 1) return sandboxRefusal;
        repo.edit();
        return succeeded;
      },
      [candidate({ sourceFile: appJs }), candidate({ rule: "label", selector: "input", sourceFile: headerJs })],
    );
    const handoff = await runFixer({ ...h.deps, maxFixes: 1 });
    expect(handoff).toMatchObject({ groupsReady: 1, groupsFailed: 0, groupsLeft: 1 });
    expect(h.deps.ledger.snapshot().issues.map((i) => i.state).sort()).toEqual(["assigned", "verifying"]);
  });

  it("stops at a usage limit and keeps the remaining groups open", async () => {
    const h = await harness(
      () => ({ status: "failed", exitCode: 1, output: "usage limit reached", durationMs: 1 }),
      [candidate({ sourceFile: appJs }), candidate({ rule: "label", selector: "input", sourceFile: headerJs })],
    );
    const handoff = await runFixer(h.deps);
    expect(handoff).toMatchObject({ usageLimited: true, groupsLeft: 2 });
    expect(h.tirionCalls).toHaveLength(1);
  });

  it("moves on past a launch refusal and leaves the group for a later run", async () => {
    const h = await harness(() => sandboxRefusal, [candidate({ sourceFile: appJs }), candidate({ rule: "label", selector: "input", sourceFile: headerJs })]);
    const handoff = await runFixer(h.deps);
    expect(handoff).toMatchObject({ usageLimited: false, groupsReady: 0, groupsFailed: 0, groupsLeft: 2 });
    expect(h.tirionCalls).toHaveLength(2);
    expect(h.deps.ledger.snapshot().issues.map((i) => [i.state, i.attempts])).toEqual([
      ["assigned", 0],
      ["assigned", 0],
    ]);
  });
});
