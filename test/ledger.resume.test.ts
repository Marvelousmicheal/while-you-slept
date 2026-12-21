import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findResumePoint, resumeMessage } from "../src/ledger/resume.js";
import { newLedger } from "../src/ledger/store.js";
import { emptyTargetRecord, transitionIssue, upsertIssue } from "../src/ledger/transitions.js";
import { choosePlugTestRunId, chooseRunId, isRunId, listRunIds, runDate } from "../src/run/runDir.js";
import { chooseWatchRun } from "../src/watch/index.js";
import { candidate, page, tempDir } from "./helpers.js";

const AT = "2026-12-17T23:00:00.000Z";

describe("findResumePoint", () => {
  it("starts a fresh ledger at the first target, pending", () => {
    const point = findResumePoint(newLedger("r", AT), ["a", "b"]);
    expect(point).toMatchObject({ target: "a", step: "pending", issueNumber: 0, total: 0 });
  });

  it("resumes mid-audit with page progress", () => {
    const ledger = newLedger("r", AT);
    ledger.targets.a = {
      ...emptyTargetRecord("a"),
      stage: "auditing",
      pages: [page("/", { audited: true }), page("/x", { audited: true }), page("/y")],
    };
    upsertIssue(ledger, candidate({ target: "a" }), AT);
    const point = findResumePoint(ledger, ["a"]);
    expect(resumeMessage(point)).toBe("resumed at issue 1 of 1, step: auditing (a: 2 of 3 pages audited)");
  });

  it("skips finished targets and reports the first unfinished issue's state", () => {
    const ledger = newLedger("r", AT);
    ledger.targets.a = { ...emptyTargetRecord("a"), stage: "done" };
    ledger.targets.b = { ...emptyTargetRecord("b"), stage: "audited" };
    for (const selector of ["#one", "#two", "#three"]) upsertIssue(ledger, candidate({ target: "b", selector }), AT);
    const [first, second] = ledger.issues;
    if (!first || !second) throw new Error("missing issues");
    ledger.issues[0] = transitionIssue(first, "needs_human", AT, "x");
    ledger.issues[1] = transitionIssue(transitionIssue(transitionIssue(second, "assigned", AT), "fixing", AT), "verifying", AT);
    const point = findResumePoint(ledger, ["a", "b"]);
    expect(resumeMessage(point)).toBe("resumed at issue 2 of 3, step: verifying (b: audited)");
  });

  it("resumes at the target whose turn was running, with the round and turn", () => {
    const ledger = newLedger("r", AT);
    ledger.targets.a = { ...emptyTargetRecord("a"), stage: "audited" };
    ledger.targets.b = { ...emptyTargetRecord("b"), stage: "audited" };
    upsertIssue(ledger, candidate({ target: "a" }), AT);
    upsertIssue(ledger, candidate({ target: "b" }), AT);
    ledger.schedule = { round: 3, current: { target: "b", turn: 3, workflow: "fix" }, finished: ["a"], turns: { a: 3, b: 3 } };
    expect(resumeMessage(findResumePoint(ledger, ["a", "b"]))).toBe("resumed at issue 1 of 2, step: found (b: audited), round 3, b turn 3");
    ledger.schedule.current = null;
    expect(resumeMessage(findResumePoint(ledger, ["a", "b"]))).toBe("resumed at issue 1 of 2, step: found (a: audited), round 3, between turns");
  });

  it("reports done when every target is done", () => {
    const ledger = newLedger("r", AT);
    ledger.targets.a = { ...emptyTargetRecord("a"), stage: "done" };
    expect(findResumePoint(ledger, ["a"]).step).toBe("done");
  });
});

function makeRun(runsDir: string, id: string, files: readonly string[] = ["ledger.json"]): void {
  mkdirSync(join(runsDir, id), { recursive: true });
  for (const file of files) writeFileSync(join(runsDir, id, file), "{}");
}

const PLUG_TEST = ["ledger.json", "plug-test.md"];

describe("run ids", () => {
  it("are a date, with a number from 2 for a later run on that date", () => {
    expect(["2026-12-21", "2026-12-21-2", "2026-12-21-10"].every((id) => isRunId(id))).toBe(true);
    for (const bad of ["2026-12-21-", "2026-12-21-0", "2026-12-21-1", "2026-12-21-02", "2026-12-21-x", "2026-12-21-2-3", "../2026-12-21"]) expect(isRunId(bad), bad).toBe(false);
    expect(["2026-12-21", "2026-12-21-2"].map((id) => runDate(id))).toEqual(["2026-12-21", "2026-12-21"]);
  });

  it("sort by date, then by number, newest first", () => {
    const dir = tempDir();
    for (const id of ["2026-12-21-2", "2026-12-22", "2026-12-21-10", "2026-12-21", "2026-12-20-3"]) makeRun(dir, id);
    expect(listRunIds(dir)).toEqual(["2026-12-22", "2026-12-21-10", "2026-12-21-2", "2026-12-21", "2026-12-20-3"]);
    expect(chooseWatchRun(dir, "2026-12-21-2")).toBe("2026-12-21-2");
  });
});

describe("choosePlugTestRunId", () => {
  it("stays with today's folder, even when it holds an earlier plug test", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-18", PLUG_TEST);
    makeRun(dir, "2026-12-18-2");
    expect(choosePlugTestRunId(dir, () => true, new Date(2026, 11, 18, 22))).toBe("2026-12-18");
  });
});

describe("chooseRunId", () => {
  const now = new Date(2026, 11, 18, 1, 30);

  it.each(["2026-12-18", "2026-12-17"])("never goes into the plug test's folder %s, though its run is unfinished", (plugTest) => {
    const dir = tempDir();
    makeRun(dir, plugTest, PLUG_TEST);
    expect(chooseRunId(dir, () => true, now)).toBe(plugTest === "2026-12-18" ? "2026-12-18-2" : "2026-12-18");
  });

  it("takes the next free number when today is taken by finished runs", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-18");
    expect(chooseRunId(dir, () => false, now)).toBe("2026-12-18-2");
    makeRun(dir, "2026-12-18-2");
    expect(chooseRunId(dir, () => false, now)).toBe("2026-12-18-3");
  });

  it("resumes a crashed night beside the plug test, on the same day and after midnight", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-17", PLUG_TEST);
    makeRun(dir, "2026-12-17-2");
    for (const at of [new Date(2026, 11, 17, 23), now]) expect(chooseRunId(dir, () => true, at)).toBe("2026-12-17-2");
  });

  it("reuses a folder whose crew stopped before it wrote a ledger", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-18", ["log.jsonl"]);
    expect(chooseRunId(dir, () => true, now)).toBe("2026-12-18");
  });

  it("uses today's folder when it exists", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-18");
    makeRun(dir, "2026-12-17");
    expect(chooseRunId(dir, () => true, now)).toBe("2026-12-18");
  });

  it("continues last night's unfinished run after midnight", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-17");
    expect(chooseRunId(dir, (id) => id === "2026-12-17", now)).toBe("2026-12-17");
  });

  it("starts a new folder when the last run finished", () => {
    const dir = tempDir();
    makeRun(dir, "2026-12-17");
    expect(chooseRunId(dir, () => false, now)).toBe("2026-12-18");
  });
});
