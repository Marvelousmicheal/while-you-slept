import { describe, expect, it } from "vitest";
import { groupIssues } from "../src/agents/fixer/group.js";
import { groupProblems, isProblemHeld, isProblemOpen, problemCount } from "../src/ledger/problems.js";
import { newLedger } from "../src/ledger/store.js";
import { HELD_REASON, upsertIssue } from "../src/ledger/transitions.js";
import type { Issue, IssueCandidate } from "../src/ledger/schema.js";
import { candidate } from "./helpers.js";

const AT = "2026-12-20T01:00:00.000Z";
const APP = { path: "src/App.js", confidence: "high" as const, matchedOn: ["app"] };

function issuesFrom(candidates: Partial<IssueCandidate>[]): Issue[] {
  const ledger = newLedger("2026-12-20", AT);
  for (const c of candidates) upsertIssue(ledger, candidate(c), AT);
  return ledger.issues;
}

const contrast = (count: number, target = "site") => Array.from({ length: count }, (_, i) => ({ target, rule: "color-contrast", selector: `#c${i}` }));

describe("groupProblems", () => {
  it("counts one problem per source file, or per rule without one, for each target", () => {
    const issues = issuesFrom([...contrast(3), ...contrast(2, "other"), { rule: "label", sourceFile: APP }, { rule: "image-alt", sourceFile: APP }]);
    expect(groupProblems(issues).map((p) => [p.target, p.key, p.issues.length])).toEqual([
      ["site", "rule:color-contrast", 3],
      ["other", "rule:color-contrast", 2],
      ["site", "src/App.js", 2],
    ]);
  });

  it("counts the same groups the Fixer works on", () => {
    const issues = issuesFrom([...contrast(5), { rule: "label", sourceFile: APP }, { rule: "region", selector: "main" }]);
    expect(groupProblems(issues)).toHaveLength(groupIssues(issues, "site").length);
  });

  it("puts a problem in the state of the element that needs attention most", () => {
    const issues = issuesFrom(contrast(3));
    const stateWith = (...states: Issue["state"][]) => {
      const [problem] = groupProblems(issues.map((issue, i) => ({ ...issue, state: states[i] ?? "pr_opened" })));
      return problem && [problem.state, isProblemOpen(problem)];
    };
    expect(stateWith("pr_opened")).toEqual(["pr_opened", false]);
    expect(stateWith("pr_opened", "fixing", "found")).toEqual(["found", true]);
    expect(stateWith("pr_opened", "needs_human", "found")).toEqual(["needs_human", false]);
  });

  it("is held only when every element is", () => {
    const held = issuesFrom(contrast(2)).map((issue): Issue => ({ ...issue, state: "verifying", reason: HELD_REASON }));
    expect(groupProblems(held).map((p) => [isProblemHeld(p), isProblemOpen(p)])).toEqual([[true, false]]);
    const [first] = held;
    if (first) first.reason = null;
    expect(groupProblems(held).map((p) => [isProblemHeld(p), isProblemOpen(p)])).toEqual([[false, true]]);
  });
});

describe("problemCount", () => {
  it("names the elements as detail", () => {
    expect(problemCount(issuesFrom(contrast(2426)))).toBe("1 problem on 2,426 elements");
    expect(problemCount(issuesFrom(contrast(1)))).toBe("1 problem on 1 element");
    expect(problemCount([])).toBe("0 problems on 0 elements");
  });
});
