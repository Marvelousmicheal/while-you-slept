import { IMPACTS, type Issue, type IssueState } from "../../ledger/schema.js";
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

export function groupKey(issue: Issue): string {
  return issue.sourceFile?.path ?? `rule:${issue.rule}`;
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
  const byKey = new Map<string, Issue[]>();
  for (const issue of issues) {
    if (issue.target !== target || !states.includes(issue.state)) continue;
    const key = groupKey(issue);
    byKey.set(key, [...(byKey.get(key) ?? []), issue]);
  }
  const groups = [...byKey].map(([key, members]) => {
    // The Fixer may have moved the group to a suffixed branch, since the default one's PR was merged.
    const branch = members.find((issue) => issue.branch)?.branch ?? branchName(target, key);
    return { key, file: members[0]?.sourceFile?.path ?? null, slug: branchSlug(branch), branch, issues: members };
  });
  return groups.sort((a, b) => worstImpact(b.issues) - worstImpact(a.issues) || a.key.localeCompare(b.key));
}

export function groupAttempts(group: IssueGroup): number {
  return Math.max(0, ...group.issues.map((issue) => issue.attempts));
}

export function groupRules(group: IssueGroup): string[] {
  return [...new Set(group.issues.map((issue) => issue.rule))].sort();
}
