import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { branchName } from "../src/agents/fixer/group.js";
import { runFixer } from "../src/agents/fixer/index.js";
import { parseConfig } from "../src/config/load.js";
import { LedgerStore } from "../src/ledger/store.js";
import { advanceStage, moveIssues, targetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { endWatch, keepWatch, type NightWatchDeps } from "../src/run/nightWatch.js";
import { FakeRepo } from "./fakeRepo.js";
import { candidate, FakeClock, tempDir, testTarget } from "./helpers.js";

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 22, 1, 0).getTime();
const BRANCH = branchName("site", "rule:image-alt");
const PR = "https://github.com/me/site/pull/1";
const at = (minutes: number): string => new Date(NOW + minutes * MINUTE).toISOString();

class KillableClock extends FakeClock {
  killAt = Infinity;

  override sleep(ms: number): Promise<void> {
    return this.now() >= this.killAt ? Promise.reject(new Error("killed")) : super.sleep(ms);
  }
}

interface LogLine {
  event: string;
  message: string;
}

async function setup(minutes: number) {
  const dir = tempDir();
  const path = join(dir, "ledger.json");
  const logFile = join(dir, "log.jsonl");
  const ledger = await LedgerStore.open(path, "2026-12-21-2", at(-60));
  await ledger.update((draft) => {
    upsertIssue(draft, candidate(), at(-60));
    const ids = draft.issues.map((issue) => issue.id);
    for (const state of ["assigned", "fixing", "verifying", "pr_opened"] as const) moveIssues(draft, ids, state, at(-30), { branch: BRANCH, prUrl: PR });
    const record = targetRecord(draft, "site");
    record.mainSha = "sha0";
    advanceStage(record, "done", at(-30));
  });
  const repo = new FakeRepo();
  repo.remote.set("main", "sha0");
  repo.prs.push({ url: PR, number: 1, state: "OPEN", head: BRANCH });
  const clock = new KillableClock(NOW);
  const worked: string[] = [];
  const retried: string[] = [];
  const timed: { event: string; minute: number }[] = [];
  const log = new Logger(logFile, {}, false);
  const info = log.info.bind(log);
  log.info = (event, data) => {
    timed.push({ event, minute: (clock.now() - NOW) / MINUTE });
    info(event, data);
  };
  const deps: NightWatchDeps = {
    endsAt: NOW + minutes * MINUTE,
    targets: [testTarget({ folder: join(dir, "site"), fork: "me/site" })],
    ledger,
    log,
    run: repo.run,
    clock,
    work: () => {
      worked.push(deps.ledger.snapshot().targets.site?.stage ?? "");
      return Promise.resolve();
    },
    retryTarget: (name) => void retried.push(name),
    writeReport: () => Promise.resolve(),
  };
  return {
    deps, repo, clock, worked, retried,
    lines: () => readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as LogLine),
    minutesOf: (event: string) => timed.filter((line) => line.event === event).map((line) => line.minute),
    issue: () => deps.ledger.snapshot().issues[0],
    watch: () => deps.ledger.snapshot().watch,
    reopenLedger: async () => {
      deps.ledger = await LedgerStore.open(path, "2026-12-21-2", at(0));
    },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Stands in for the turn that audits a moved main; the problem is found again unless it is fixed. */
function auditOnWork(s: Setup, stillThere: boolean): void {
  s.deps.work = async () => {
    s.worked.push(s.deps.ledger.snapshot().targets.site?.stage ?? "");
    await s.deps.ledger.update((draft) => {
      const record = targetRecord(draft, "site");
      if (record.stage === "pending" && stillThere) upsertIssue(draft, candidate(), at(40));
      advanceStage(record, "audited", at(40));
    });
  };
}

describe("keepWatch", () => {
  it("watches until the end time, checking PRs every 30 minutes and main every 2 hours, without any work", async () => {
    const s = await setup(330);
    await keepWatch(s.deps);
    expect(s.clock.now()).toBe(s.deps.endsAt);
    expect(s.minutesOf("patrol.prs")).toEqual([30, 60, 90, 120, 150, 180, 210, 240, 270, 300]);
    expect(s.minutesOf("patrol.unchanged")).toEqual([120, 240]);
    expect(s.worked).toEqual([]);
    expect(s.watch()).toMatchObject({ since: at(0), prChecks: 10, mainChecks: 2, findings: [] });
    const messages = s.lines().map((line) => `${line.event} ${line.message}`);
    expect(messages[0]).toBe("patrol.started keeping watch until 06:30");
    expect(messages).toContain("patrol.prs 1 pull request open, 0 merged, 0 closed");
    expect(messages).toContain("patrol.waiting next check at 01:30");
  });

  it("logs that it waits at most every 10 minutes", async () => {
    const s = await setup(150);
    await keepWatch(s.deps);
    const beats = s.minutesOf("patrol.waiting");
    expect(beats[0]).toBe(0);
    expect(beats.slice(1).every((minute, i) => minute - (beats[i] ?? 0) === 10)).toBe(true);
  });

  it("does not start once the end has passed", async () => {
    const s = await setup(0);
    await keepWatch(s.deps);
    expect(s.watch()).toBeNull();
  });

  it("goes on after a SIGKILL with the same start and the same next checks", async () => {
    const s = await setup(150);
    s.clock.killAt = NOW + 45 * MINUTE;
    await expect(keepWatch(s.deps)).rejects.toThrow("killed");
    const before = s.watch();
    expect(before).toMatchObject({ since: at(0), nextPrCheckAt: at(60), nextMainCheckAt: at(120), endedAt: null });
    s.clock.killAt = Infinity;
    await s.reopenLedger();
    expect(s.watch()).toEqual(before);
    await keepWatch(s.deps);
    expect(s.minutesOf("patrol.prs")).toEqual([30, 60, 90, 120]);
    expect(s.minutesOf("patrol.unchanged")).toEqual([120]);
    expect(s.minutesOf("patrol.started")).toEqual([0]);
    expect(s.minutesOf("patrol.resumed")).toEqual([45]);
    expect(s.watch()).toMatchObject({ since: at(0), prChecks: 4, mainChecks: 1 });
  });

  it("makes a check again when a kill cut it off", async () => {
    const s = await setup(50);
    s.repo.prs[0]!.state = "CLOSED";
    await expect(keepWatch({ ...s.deps, work: () => Promise.reject(new Error("killed")) })).rejects.toThrow("killed");
    expect(s.watch()).toMatchObject({ prChecks: 0, nextPrCheckAt: at(30) });
    await s.reopenLedger();
    await keepWatch(s.deps);
    expect(s.minutesOf("patrol.prs")).toEqual([30, 30]);
    expect(s.watch()).toMatchObject({ prChecks: 1, findings: [`${PR} was closed without merging`] });
  });

  it("starts a new watch when the last one has ended", async () => {
    const s = await setup(20);
    await keepWatch(s.deps);
    await endWatch(s.deps.ledger, at(20));
    expect(s.watch()?.endedAt).toBe(at(20));
    s.deps.endsAt += 20 * MINUTE;
    await keepWatch(s.deps);
    expect(s.watch()).toMatchObject({ since: at(20), endedAt: null });
  });
});

describe("pull request checks", () => {
  it("send a closed PR's issue back into the flow, where the Fixer hands it to a human without running Tirion", async () => {
    const s = await setup(70);
    s.repo.prs[0]!.state = "CLOSED";
    let tirionRuns = 0;
    const states: (string | undefined)[] = [];
    s.deps.work = async () => {
      states.push(s.issue()?.state);
      await runFixer({
        config: parseConfig(rawConfig), target: s.deps.targets[0]!, ledger: s.deps.ledger, log: s.deps.log, runDir: tempDir(), run: s.repo.run, maxFixes: 1,
        tirion: () => Promise.reject(new Error(`Tirion run ${(tirionRuns += 1)}`)),
      });
    };
    await keepWatch(s.deps);
    expect(states).toEqual(["found"]);
    expect(tirionRuns).toBe(0);
    expect(s.issue()).toMatchObject({ state: "needs_human", prUrl: PR, reason: `a maintainer closed ${PR} without merging` });
    expect(s.deps.ledger.snapshot().targets.site?.stage).toBe("audited");
    expect(s.watch()).toMatchObject({ prChecks: 2, findings: [`${PR} was closed without merging`] });
  });

  it("audit the new main of a merged PR, and reopen its issue as new when the problem is still there", async () => {
    const s = await setup(40);
    s.repo.prs[0]!.state = "MERGED";
    s.repo.remote.set("main", "sha-merged");
    auditOnWork(s, true);
    await keepWatch(s.deps);
    expect(s.repo.heads.get("main")).toBe("sha-merged");
    expect(s.worked).toEqual(["pending", "audited"]);
    expect(s.issue()).toMatchObject({ state: "found", prUrl: null, branch: null, commit: null, attempts: 0 });
    expect(s.watch()?.findings).toEqual([`${PR} was merged`, "main moved on site", `the problem ${PR} was meant to fix is still there`]);
  });

  it("leave a merged PR alone when the problem is gone, and audit its main only once", async () => {
    const s = await setup(100);
    s.repo.prs[0]!.state = "MERGED";
    s.repo.remote.set("main", "sha-merged");
    auditOnWork(s, false);
    await keepWatch(s.deps);
    expect(s.worked).toEqual(["pending"]);
    expect(s.issue()).toMatchObject({ state: "pr_opened", prUrl: PR });
  });

  it("say so when GitHub cannot be reached, and change nothing", async () => {
    const s = await setup(40);
    s.repo.ghError = "no network";
    await keepWatch(s.deps);
    expect(s.lines().find((line) => line.event === "patrol.prs")?.message).toBe("0 pull requests open, 0 merged, 0 closed, 1 could not be checked");
    expect(s.issue()?.state).toBe("pr_opened");
    expect(s.worked).toEqual([]);
  });
});

describe("main checks", () => {
  it("fast-forward a moved main and audit that target again, once", async () => {
    const s = await setup(250);
    s.repo.remote.set("main", "sha-new");
    auditOnWork(s, true);
    await keepWatch(s.deps);
    expect(s.worked).toEqual(["pending"]);
    expect(s.retried).toEqual(["site"]);
    expect(s.minutesOf("patrol.main_moved")).toEqual([120]);
    expect(s.minutesOf("patrol.unchanged")).toEqual([240]);
    expect(s.issue()?.state).toBe("pr_opened");
    expect(s.repo.commands("git")).toContainEqual(["merge", "--ff-only", "refs/remotes/origin/main"]);
  });

  it("still audit a main that a killed crew had already pulled", async () => {
    const s = await setup(130);
    s.repo.remote.set("main", "sha-new");
    s.repo.heads.set("main", "sha-new");
    await keepWatch(s.deps);
    expect(s.worked).toEqual(["pending"]);
    expect(s.deps.ledger.snapshot().targets.site?.mainSha).toBe("sha-new");
  });

  it("go on with the watch when the fork cannot be reached or the tree is dirty", async () => {
    for (const breakIt of [(repo: FakeRepo) => (repo.fetchError = "no network"), (repo: FakeRepo) => (repo.dirty = " M src/App.js")]) {
      const s = await setup(130);
      s.repo.remote.set("main", "sha-new");
      breakIt(s.repo);
      await keepWatch(s.deps);
      expect(s.lines().map((line) => line.event)).toContain("patrol.main_check_failed");
      expect(s.repo.heads.get("main")).toBe("sha0");
      expect(s.worked).toEqual([]);
      expect(s.clock.now()).toBe(s.deps.endsAt);
    }
  });
});
