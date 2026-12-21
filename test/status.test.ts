import { describe, expect, it } from "vitest";
import { newLedger } from "../src/ledger/store.js";
import { groupProblems, isProblemHeld } from "../src/ledger/problems.js";
import { emptyTargetRecord, HELD_REASON, isHeld, isStillOpen, upsertIssue } from "../src/ledger/transitions.js";
import { statusLines } from "../src/run/status.js";
import { candidate } from "./helpers.js";

const START = "2026-12-17T22:00:00.000Z";

function ledgerWithHeldGroup() {
  const l = newLedger("2026-12-17", START);
  l.targets.site = emptyTargetRecord("site");
  const sourceFile = { path: "src/App.js", confidence: "high" as const, matchedOn: ["logo"] };
  upsertIssue(l, candidate({ rule: "image-alt", sourceFile }), START);
  upsertIssue(l, candidate({ rule: "label", selector: "input", sourceFile }), START);
  upsertIssue(l, candidate({ rule: "region", selector: "main" }), START);
  upsertIssue(l, candidate({ rule: "list", selector: "ul" }), START);
  const [a, b, c, d] = l.issues;
  if (!a || !b || !c || !d) throw new Error("no issues");
  Object.assign(a, { state: "verifying", branch: "night-shift/site/app-1", reason: HELD_REASON });
  Object.assign(b, { state: "verifying", branch: "night-shift/site/app-1", reason: HELD_REASON });
  Object.assign(c, { state: "verifying", branch: "night-shift/site/nav-2", reason: null });
  Object.assign(d, { state: "pr_opened", prUrl: "https://github.com/me/site/pull/1" });
  return l;
}

describe("held groups", () => {
  const l = ledgerWithHeldGroup();

  it("counts a group held by --no-pr once, and its issues as not still open", () => {
    expect(l.issues.map((issue) => isHeld(issue))).toEqual([true, true, false, false]);
    expect(l.issues.map((issue) => isStillOpen(issue))).toEqual([false, false, true, false]);
    expect(groupProblems(l.issues).filter((problem) => isProblemHeld(problem))).toHaveLength(1);
  });

  it("is no longer held once its PR is recorded", () => {
    const [first] = ledgerWithHeldGroup().issues;
    if (!first) throw new Error("no issue");
    expect(isHeld({ ...first, prUrl: "https://github.com/me/site/pull/2" })).toBe(false);
  });

  it("shows the round and whose turn is running", () => {
    const ledger = ledgerWithHeldGroup();
    expect(statusLines(ledger)[1]).not.toMatch(/^Round/);
    ledger.schedule = { round: 2, current: { target: "thesvg", turn: 2, workflow: "fix" }, finished: ["confs.tech"], turns: { "confs.tech": 2, thesvg: 2, "kana-dojo": 1 } };
    expect(statusLines(ledger)[1]).toBe("Round 2: thesvg's turn 2 running; turns taken: confs.tech 2, thesvg 2, kana-dojo 1");
  });

  it("shows in crew status as passed checks, PR held", () => {
    expect(statusLines(l)).toContain("  problems still open: 1; passed checks, PR held: 1");
  });

  it("counts problems, with the elements as detail", () => {
    expect(statusLines(l)).toContain("  3 problems on 4 elements (a11y 4, seo 0)");
    expect(statusLines(l)).toContain("  problems by state: found 0, assigned 0, fixing 0, verifying 2, pr_opened 1, needs_human 0");
  });
});
