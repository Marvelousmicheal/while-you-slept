import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findResumePoint, resumeMessage } from "../src/ledger/resume.js";
import { newLedger } from "../src/ledger/store.js";
import { emptyTargetRecord, transitionIssue, upsertIssue } from "../src/ledger/transitions.js";
import { chooseRunId } from "../src/run/runDir.js";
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

describe("chooseRunId", () => {
  const now = new Date(2026, 11, 18, 1, 30);
  function makeRun(runsDir: string, id: string): void {
    mkdirSync(join(runsDir, id), { recursive: true });
    writeFileSync(join(runsDir, id, "ledger.json"), "{}");
  }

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
