import type { Issue, IssueState } from "./schema.js";
import { isHeld, isStillOpen } from "./transitions.js";

/** One thing to fix, on one or more elements: all of a target's issues in one source file, or of one rule when no file was guessed. */
export interface Problem {
  target: string;
  key: string;
  state: IssueState;
  /** One per element. */
  issues: Issue[];
}

/** A problem is in the first of these states any element is in, so finished elements never hide work left. */
const STATE_PRECEDENCE: readonly IssueState[] = ["needs_human", "found", "assigned", "fixing", "verifying", "pr_opened"];

export function problemKey(issue: Issue): string {
  return issue.sourceFile?.path ?? `rule:${issue.rule}`;
}

function problemState(issues: readonly Issue[]): IssueState {
  return STATE_PRECEDENCE.find((state) => issues.some((issue) => issue.state === state)) ?? "found";
}

export function groupProblems(issues: readonly Issue[]): Problem[] {
  const groups = new Map<string, Issue[]>();
  for (const issue of issues) {
    const id = JSON.stringify([issue.target, problemKey(issue)]);
    const members = groups.get(id);
    if (members) members.push(issue);
    else groups.set(id, [issue]);
  }
  return [...groups.values()].flatMap((members) => {
    const [first] = members;
    return first ? [{ target: first.target, key: problemKey(first), state: problemState(members), issues: members }] : [];
  });
}

export function isProblemOpen(problem: Problem): boolean {
  return problem.state !== "needs_human" && problem.issues.some(isStillOpen);
}

export function isProblemHeld(problem: Problem): boolean {
  return problem.issues.every(isHeld);
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

export function countOf(n: number, word: string, many = `${word}s`): string {
  return `${formatCount(n)} ${n === 1 ? word : many}`;
}

/** For example `57 problems on 2,426 elements`. */
export function problemCount(issues: readonly Issue[]): string {
  return `${countOf(groupProblems(issues).length, "problem")} on ${countOf(issues.length, "element")}`;
}
