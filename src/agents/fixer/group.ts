import { IMPACTS, type Issue, type IssueState } from "../../ledger/schema.js";
import { groupProblems } from "../../ledger/problems.js";
import { stableId } from "../../util/hash.js";
import { FIX_BRANCH_PREFIX } from "../../vcs/git.js";

export const FIXABLE_STATES: readonly IssueState[] = ["found", "assigned", "fixing"];

export interface IssueGroup {
  key: string;
  /** The guessed source file, or null when no file was guessed (then the group is one rule). */
  file: string | null;
  slug: string;
  branch: string;
  issues: Issue[];
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** The hash keeps two files with the same base name on different branches. */
export function shortSlug(key: string): string {
  const name = key.startsWith("rule:") ? key.slice(5) : (key.split("/").pop() ?? key).replace(/\.[^.]+$/, "");
  const readable = slugify(name) || "issues";
  return `${readable}-${stableId(key).slice(0, 6)}`;
}

export function branchName(target: string, key: string): string {
  return `${FIX_BRANCH_PREFIX}${target}/${shortSlug(key)}`;
}

export function branchSlug(branch: string): string {
  return branch.split("/").pop() ?? branch;
}

function worstImpact(issues: readonly Issue[]): number {
  return Math.max(...issues.map((issue) => IMPACTS.indexOf(issue.impact)));
}

export function groupIssues(issues: readonly Issue[], target: string, states: readonly IssueState[] = FIXABLE_STATES): IssueGroup[] {
  const matching = issues.filter((issue) => issue.target === target && states.includes(issue.state));
  const groups = groupProblems(matching).map(({ key, issues: members }) => {
    // The Fixer may have moved the group to a suffixed branch, since the default one's PR was merged.
    const branch = members.find((issue) => issue.branch)?.branch ?? branchName(target, key);
    return { key, file: members[0]?.sourceFile?.path ?? null, slug: branchSlug(branch), branch, issues: members };
  });
  return groups.sort((a, b) => worstImpact(b.issues) - worstImpact(a.issues) || a.key.localeCompare(b.key));
}

export function groupAttempts(group: IssueGroup): number {
  return Math.max(0, ...group.issues.map((issue) => issue.attempts));
}

/** Attempts plus a fix found on the branch, which takes the place of a first attempt when deciding whether to try again. */
export function fixesTried(group: IssueGroup): number {
  return groupAttempts(group) + (group.issues.some((issue) => issue.existingFix) ? 1 : 0);
}

export function groupRules(group: IssueGroup): string[] {
  return [...new Set(group.issues.map((issue) => issue.rule))].sort();
}
