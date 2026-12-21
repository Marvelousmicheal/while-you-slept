import { IMPACTS, type Issue, type Ledger, type TargetRecord } from "../../ledger/schema.js";
import { pathSlug } from "../../util/hash.js";
import { countOf, formatCount, groupProblems, isProblemHeld, isProblemOpen, problemCount, type Problem } from "../../ledger/problems.js";
import { countPullRequests, isAlreadyProposed, isHeld } from "../../ledger/transitions.js";
import { formatDuration } from "../../util/time.js";

const IMPACT_ORDER = [...IMPACTS].reverse();

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function average(values: readonly (number | null)[]): string {
  const nums = values.filter((v): v is number => v !== null);
  return nums.length === 0 ? "n/a" : String(Math.round(nums.reduce((a, b) => a + b, 0) / nums.length));
}

function groupBy(issues: readonly Issue[], key: (issue: Issue) => string): Map<string, Issue[]> {
  const groups = new Map<string, Issue[]>();
  for (const issue of issues) groups.set(key(issue), [...(groups.get(key(issue)) ?? []), issue]);
  return groups;
}

function byImpactThenRule(a: Issue, b: Issue): number {
  return IMPACT_ORDER.indexOf(a.impact) - IMPACT_ORDER.indexOf(b.impact) || a.rule.localeCompare(b.rule);
}

function pagesCell(pages: readonly string[]): string {
  const shown = pages.slice(0, 3).map((p) => `\`${p}\``).join(", ");
  return pages.length > 3 ? `${shown} +${pages.length - 3}` : shown;
}

const SOURCE_LABEL = { raw: "raw HTML", rendered: "rendered page" } as const;

function kindCell(issue: Issue): string {
  return issue.seoSource ? `${issue.kind} (${SOURCE_LABEL[issue.seoSource]})` : issue.kind;
}

function issueTable(issues: readonly Issue[]): string[] {
  if (issues.length === 0) return ["No issues found."];
  const rules = new Map<string, Issue[]>();
  for (const issue of [...issues].sort(byImpactThenRule)) rules.set(issue.rule, [...(rules.get(issue.rule) ?? []), issue]);
  const lines = ["| Impact | Kind | Rule | Elements | Pages | Example | Likely source |", "|---|---|---|---|---|---|---|"];
  for (const [rule, group] of rules) {
    const first = group[0];
    if (!first) continue;
    const pages = [...new Set(group.flatMap((i) => i.pages))];
    const source = first.sourceFile ? `\`${first.sourceFile.path}\` (${first.sourceFile.confidence})` : "unknown";
    const ruleCell = first.helpUrl ? `[${rule}](${first.helpUrl})` : rule;
    const example = first.kind === "seo" ? cell(first.message) : `\`${cell(first.selector)}\``;
    lines.push(`| ${first.impact} | ${kindCell(first)} | ${ruleCell} | ${formatCount(group.length)} | ${pagesCell(pages)} | ${example} | ${source} |`);
  }
  return lines;
}

function siteChecks(record: TargetRecord): string[] {
  const lines: string[] = [];
  for (const [name, result] of [["robots.txt", record.siteChecks.robots], ["sitemap.xml", record.siteChecks.sitemap]] as const) {
    if (!result) lines.push(`- ${name}: not checked`);
    else if (result.ok) lines.push(`- ${name}: ok`);
    else lines.push(`- ${name}: ${result.problems.map((problem) => cell(problem)).join("; ")}`);
  }
  return lines;
}

function targetSection(record: TargetRecord, issues: readonly Issue[]): string[] {
  const audited = record.pages.filter((p) => p.audited && !p.error);
  const failed = record.pages.filter((p) => p.error);
  const lines = [
    `## ${record.name}`,
    "",
    `Stage: ${record.stage}. Pages audited: ${audited.length} of ${record.pages.length}${failed.length ? ` (${failed.length} failed to load)` : ""}.`,
    `Average scores: accessibility ${average(audited.map((p) => p.a11yScore))}, SEO ${average(audited.map((p) => p.seoScore))} (100 minus weighted failing rules).`,
    "",
    "### Site files",
    "",
    ...siteChecks(record),
    "",
    `### Found ${problemCount(issues)}`,
    "",
    ...issueTable(issues),
    "",
  ];
  if (failed.length > 0) lines.push("### Pages that failed", "", ...failed.map((p) => `- \`${p.path}\`: ${cell(p.error ?? "")}`), "");
  const shots = audited.filter((p) => p.screenshot);
  if (shots.length > 0) lines.push("### Screenshots", "", ...shots.map((p) => `- [\`${p.path}\`](${p.screenshot})`), "");
  return lines;
}

function humanSection(problems: readonly Problem[]): string[] {
  return ["## Needs a human", "", ...(problems.length === 0 ? ["None yet."] : problems.flatMap((problem) => humanLines(problem))), ""];
}

function sonarCell(issue: Issue): string {
  return issue.sonar ? `${issue.sonar.status}: ${cell(issue.sonar.detail)}` : "not checked";
}

function screenshotsCell(issue: Issue, ledger: Ledger): string {
  const path = issue.pages[0];
  const before = ledger.targets[issue.target]?.pages.find((p) => p.path === path)?.screenshot;
  if (!path || !before || !issue.branch) return "";
  const slug = issue.branch.split("/").pop() ?? "";
  return `[before](${before}) / [after](screenshots/${issue.target}/after/${slug}/${pathSlug(path)}.png)`;
}

function groupCells(issues: readonly Issue[], first: Issue): { target: string; rules: string; file: string; attempts: number } {
  return {
    target: first.target,
    rules: [...new Set(issues.map((i) => i.rule))].sort((a, b) => a.localeCompare(b)).join(", "),
    file: first.sourceFile ? `\`${first.sourceFile.path}\`` : "unknown",
    attempts: Math.max(...issues.map((i) => i.attempts)),
  };
}

function fixesSection(ledger: Ledger): string[] {
  const byPr = groupBy(ledger.issues.filter((issue) => issue.prUrl), (issue) => issue.prUrl ?? "");
  if (byPr.size === 0) return ["## Fixes opened as pull requests", "", "None yet.", ""];
  const lines = ["## Fixes opened as pull requests", "", "| Target | Rules fixed | Source file | Pull request | Sonar | Attempts | Screenshots |", "|---|---|---|---|---|---|---|"];
  for (const [url, issues] of byPr) {
    const first = issues[0];
    if (!first) continue;
    const c = groupCells(issues, first);
    const note = isAlreadyProposed(first) ? " (already open)" : "";
    lines.push(`| ${c.target} | ${c.rules} | ${c.file} | [#${url.split("/").pop() ?? ""}](${url})${note} | ${sonarCell(first)} | ${c.attempts} | ${screenshotsCell(first, ledger)} |`);
  }
  return [...lines, ""];
}

function heldSection(ledger: Ledger): string[] {
  const byBranch = groupBy(ledger.issues.filter((issue) => isHeld(issue)), (issue) => issue.branch ?? issue.id);
  if (byBranch.size === 0) return [];
  const lines = ["## Passed checks, PR held", "", "These fixes passed every check; `--no-pr` kept them local. Run again without it to open the PRs.", "", "| Target | Rules fixed | Source file | Branch | Attempts |", "|---|---|---|---|---|"];
  for (const [branch, issues] of byBranch) {
    const first = issues[0];
    if (!first) continue;
    const c = groupCells(issues, first);
    lines.push(`| ${c.target} | ${c.rules} | ${c.file} | \`${branch}\` | ${c.attempts} |`);
  }
  return [...lines, ""];
}

function humanLines({ issues }: Problem): string[] {
  const stuck = issues.filter((issue) => issue.state === "needs_human");
  const [first] = stuck;
  if (!first) return [];
  const pr = first.prUrl ? ` (PR: ${first.prUrl})` : "";
  const elements = stuck.length > 1 ? ` (${countOf(stuck.length, "element")})` : "";
  const { rules, file } = groupCells(stuck, first);
  return [`- ${rules} on ${first.target}${first.sourceFile ? ` in ${file}` : ""}${elements}: ${first.reason ?? ""}${pr}`];
}

function turnsText(ledger: Ledger): string {
  return Object.entries(ledger.schedule.turns).map(([name, n]) => `${name}: ${countOf(n, "turn")}`).join(", ");
}

function newProblems(ledger: Ledger, since: string): number {
  return groupProblems(ledger.issues.filter((issue) => (issue.history[0]?.at ?? "") > since)).length;
}

function watchLines(ledger: Ledger, now: string): string[] {
  const { watch } = ledger;
  if (!watch) return [];
  const added = newProblems(ledger, watch.since);
  const found = [...watch.findings, ...(added > 0 ? [countOf(added, "new problem")] : [])];
  const checks = `${countOf(watch.prChecks, "pull request check")} and ${countOf(watch.mainChecks, "main branch check")}`;
  return [`- Kept watch: from ${watch.since} to ${watch.endedAt ?? now}, ${checks}; ${found.length > 0 ? `found: ${found.join("; ")}` : "nothing new found"}`];
}

/** Built from the ledger alone, so `crew report` can rewrite it at any time. */
export function renderReport(ledger: Ledger, order: readonly string[], generatedAt: string): string {
  const names = [...order.filter((n) => ledger.targets[n]), ...Object.keys(ledger.targets).filter((n) => !order.includes(n))];
  const records = names.map((n) => ledger.targets[n]).filter((r): r is TargetRecord => r !== undefined);
  const pages = records.reduce((sum, r) => sum + r.pages.filter((p) => p.audited && !p.error).length, 0);
  const a11y = ledger.issues.filter((i) => i.kind === "a11y").length;
  const prs = countPullRequests(ledger.issues);
  const problems = groupProblems(ledger.issues);
  const human = problems.filter((problem) => problem.state === "needs_human");
  const held = problems.filter((problem) => isProblemHeld(problem)).length;
  const open = problems.filter((problem) => isProblemOpen(problem)).length;
  const end = ledger.endedAt ?? generatedAt;
  const lines = [
    `# Morning report: ${ledger.runId}`,
    "",
    "Good morning. Here is what happened while you were asleep.",
    "",
    `**${countOf(pages, "page")} audited on ${countOf(records.length, "site")}: ${problemCount(ledger.issues)} found (${formatCount(a11y)} accessibility, ${formatCount(ledger.issues.length - a11y)} SEO), ${countOf(prs, "pull request")} opened, ${countOf(held, "fix", "fixes")} passed checks with the PR held, ${human.length} need a human, ${open} still open.**`,
    "",
    `- Started: ${ledger.startedAt}`,
    `- ${ledger.endedAt ? "Ended" : "Report written"}: ${end}`,
    `- Duration: ${formatDuration(Date.parse(end) - Date.parse(ledger.startedAt))}`,
    ...(ledger.schedule.round > 0 ? [`- Rounds of turns between sites: ${ledger.schedule.round} (${turnsText(ledger)})`] : []),
    ...(ledger.usageLimit ? [`- Last usage limit: hit at ${ledger.usageLimit.hitAt}, resets at ${ledger.usageLimit.resetsAt ?? "an unknown time"}`] : []),
    ...watchLines(ledger, end),
    `- Resumes: ${ledger.resumes.length === 0 ? "none" : ledger.resumes.length}`,
    ...ledger.resumes.map((r) => `  - ${r.at}: ${r.message}`),
    "",
  ];
  for (const record of records) lines.push(...targetSection(record, ledger.issues.filter((i) => i.target === record.name)));
  lines.push(...fixesSection(ledger));
  lines.push(...heldSection(ledger));
  lines.push(...humanSection(human));
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
