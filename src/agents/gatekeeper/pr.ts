import type { Issue } from "../../ledger/schema.js";
import { groupRules, type IssueGroup } from "../fixer/group.js";

export interface PageScores {
  a11y: number | null;
  seo: number | null;
}

export interface ScoreRow {
  path: string;
  before: PageScores;
  after: PageScores;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function score(value: number | null): string {
  return value === null ? "n/a" : String(value);
}

export function commitMessage(group: IssueGroup): string {
  const where = group.file ? ` in ${group.file}` : "";
  return `Fix ${groupRules(group).join(", ")}${where}`;
}

export function prTitle(group: IssueGroup): string {
  return `Night Shift: ${commitMessage(group)}`;
}

function issueRow(issue: Issue): string {
  const rule = issue.helpUrl ? `[${issue.rule}](${issue.helpUrl})` : issue.rule;
  return `| ${rule} | ${issue.kind} | ${issue.impact} | ${issue.pages.map((p) => `\`${p}\``).join(", ")} | \`${cell(issue.selector)}\` | present | fixed |`;
}

/** The PR body: what was fixed, a before/after table, and how it was checked. */
export function prBody(group: IssueGroup, scores: readonly ScoreRow[], checks: readonly string[]): string {
  const lines = [
    "While You Slept, the overnight accessibility and SEO crew, found and fixed these issues.",
    "",
    "| Rule | Kind | Impact | Pages | Selector | Before | After |",
    "|---|---|---|---|---|---|---|",
    ...group.issues.map(issueRow),
  ];
  if (scores.length > 0) {
    lines.push("", "| Page | Accessibility before | after | SEO before | after |", "|---|---|---|---|---|");
    for (const row of scores) lines.push(`| \`${row.path}\` | ${score(row.before.a11y)} | ${score(row.after.a11y)} | ${score(row.before.seo)} | ${score(row.after.seo)} |`);
  }
  lines.push("", "Checks:", ...checks.map((check) => `- ${check}`), "", "Scores are 100 minus the weighted failing rules on that page.");
  return lines.join("\n");
}
