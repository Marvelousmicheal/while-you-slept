import { describe, expect, it } from "vitest";
import { newLedger } from "../src/ledger/store.js";
import {
  advanceStage,
  canTransition,
  emptyTargetRecord,
  issueId,
  recordInterruption,
  transitionIssue,
  upsertIssue,
} from "../src/ledger/transitions.js";
import { candidate } from "./helpers.js";

const AT = "2026-12-17T23:00:00.000Z";

function foundIssue() {
  const ledger = newLedger("r", AT);
  upsertIssue(ledger, candidate(), AT);
  const issue = ledger.issues[0];
  if (!issue) throw new Error("no issue");
  return issue;
}

describe("issue transitions", () => {
  it("follows the happy path and records history", () => {
    let issue = foundIssue();
    for (const state of ["assigned", "fixing", "verifying", "pr_opened"] as const) {
      issue = transitionIssue(issue, state, AT);
    }
    expect(issue.state).toBe("pr_opened");
    expect(issue.history.map((h) => h.state)).toEqual(["found", "assigned", "fixing", "verifying", "pr_opened"]);
    expect(issue.attempts).toBe(1);
  });

  it("counts a second attempt when the gatekeeper sends an issue back", () => {
    let issue = foundIssue();
    for (const state of ["assigned", "fixing", "verifying", "fixing"] as const) {
      issue = transitionIssue(issue, state, AT);
    }
    expect(issue.attempts).toBe(2);
  });

  it("rejects illegal moves", () => {
    expect(() => transitionIssue(foundIssue(), "verifying", AT)).toThrow(/cannot move from found to verifying/);
    expect(canTransition("pr_opened", "fixing")).toBe(false);
    expect(canTransition("needs_human", "found")).toBe(false);
  });

  it("moves a found issue straight to pr_opened when an earlier run's PR is still open", () => {
    expect(transitionIssue(foundIssue(), "pr_opened", AT)).toMatchObject({ state: "pr_opened", attempts: 0 });
  });

  it("keeps the reason given for needs_human", () => {
    const issue = transitionIssue(foundIssue(), "needs_human", AT, "no source file");
    expect(issue.reason).toBe("no source file");
  });
});

describe("recordInterruption", () => {
  function fixingLedger(reason: string | null) {
    const ledger = newLedger("r", AT);
    const fixing = transitionIssue(transitionIssue(foundIssue(), "assigned", AT), "fixing", AT);
    ledger.issues = [{ ...fixing, reason }];
    return ledger;
  }

  it("gives the attempt back and marks it in the history", () => {
    const ledger = fixingLedger(null);
    recordInterruption(ledger, ledger.issues.map((issue) => issue.id), AT);
    expect(ledger.issues[0]).toMatchObject({ state: "assigned", attempts: 0, reason: expect.stringContaining("interrupted") as unknown });
    expect(ledger.issues[0]?.history.at(-1)).toEqual({ state: "assigned", at: AT, interrupted: true });
  });

  it("leaves a failed attempt and other issues alone", () => {
    const failed = fixingLedger("Tirion timed out");
    recordInterruption(failed, failed.issues.map((issue) => issue.id), AT);
    expect(failed.issues[0]).toMatchObject({ state: "fixing", attempts: 1 });
    const other = fixingLedger(null);
    recordInterruption(other, [], AT);
    expect(other.issues[0]).toMatchObject({ state: "fixing", attempts: 1 });
  });
});

describe("upsertIssue", () => {
  it("gives the same finding the same id", () => {
    expect(issueId(candidate())).toBe(issueId(candidate({ pages: ["/other"] })));
    expect(issueId(candidate())).not.toBe(issueId(candidate({ selector: "img.other" })));
    expect(issueId(candidate({ key: "k" }))).not.toBe(issueId(candidate()));
  });

  it("merges pages instead of duplicating an issue, and keeps its state", () => {
    const ledger = newLedger("r", AT);
    expect(upsertIssue(ledger, candidate({ pages: ["/a"] }), AT)).toBe(true);
    const first = ledger.issues[0];
    if (!first) throw new Error("no issue");
    ledger.issues[0] = transitionIssue(first, "assigned", AT);
    expect(upsertIssue(ledger, candidate({ pages: ["/b", "/a"] }), AT)).toBe(false);
    expect(ledger.issues).toHaveLength(1);
    expect(ledger.issues[0]?.pages).toEqual(["/a", "/b"]);
    expect(ledger.issues[0]?.state).toBe("assigned");
  });

  it("fills in a missing source guess on merge", () => {
    const ledger = newLedger("r", AT);
    upsertIssue(ledger, candidate(), AT);
    const guess = { path: "src/App.tsx", confidence: "high" as const, matchedOn: ["logo"] };
    upsertIssue(ledger, candidate({ sourceFile: guess }), AT);
    expect(ledger.issues[0]?.sourceFile).toEqual(guess);
  });
});

describe("advanceStage", () => {
  it("moves forward, never backwards, and stamps start and finish", () => {
    const record = emptyTargetRecord("site");
    advanceStage(record, "scouting", AT);
    advanceStage(record, "audited", AT);
    advanceStage(record, "scouted", AT);
    expect(record.stage).toBe("audited");
    expect(record.startedAt).toBe(AT);
    advanceStage(record, "done", AT);
    expect(record.finishedAt).toBe(AT);
  });
});
