import { IMPACTS, type Issue, type Ledger, type TargetRecord } from "../../ledger/schema.js";
import { pathSlug } from "../../util/hash.js";
import { countHeldGroups, countPullRequests, isAlreadyProposed, isHeld, isStillOpen } from "../../ledger/transitions.js";
import { formatDuration } from "../../util/time.js";

const IMPACT_ORDER = [...IMPACTS].reverse();

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function average(values: readonly (number | null)[]): string {
  const nums = values.filter((v): v is number => v !== null);
  return nums.length === 0 ? "n/a" : String(Math.round(nums.reduce((a, b) => a + b, 0) / nums.length));
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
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
  const lines = ["| Impact | Kind | Rule | Issues | Pages | Example | Likely source |", "|---|---|---|---|---|---|---|"];
  for (const [rule, group] of rules) {
    const first = group[0];
    if (!first) continue;
    const pages = [...new Set(group.flatMap((i) => i.pages))];
    const source = first.sourceFile ? `\`${first.sourceFile.path}\` (${first.sourceFile.confidence})` : "unknown";
    const ruleCell = first.helpUrl ? `[${rule}](${first.helpUrl})` : rule;
    const example = first.kind === "seo" ? cell(first.message) : `\`${cell(first.selector)}\``;
    lines.push(`| ${first.impact} | ${kindCell(first)} | ${ruleCell} | ${group.length} | ${pagesCell(pages)} | ${example} | ${source} |`);
  }
  return lines;
}

function siteChecks(record: TargetRecord): string[] {
  const lines: string[] = [];
  for (const [name, result] of [["robots.txt", record.siteChecks.robots], ["sitemap.xml", record.siteChecks.sitemap]] as const) {
    if (!result) lines.push(`- ${name}: not checked`);
    else if (result.ok) lines.push(`- ${name}: ok`);
    else lines.push(`- ${name}: ${result.problems.map(cell).join("; ")}`);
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
    `### Issues found (${issues.length})`,
    "",
    ...issueTable(issues),
    "",
  ];
  if (failed.length > 0) lines.push("### Pages that failed", "", ...failed.map((p) => `- \`${p.path}\`: ${cell(p.error ?? "")}`), "");
  const shots = audited.filter((p) => p.screenshot);
  if (shots.length > 0) lines.push("### Screenshots", "", ...shots.map((p) => `- [\`${p.path}\`](${p.screenshot})`), "");
  return lines;
}

function stateSection(title: string, issues: readonly Issue[], line: (issue: Issue) => string): string[] {
  return [`## ${title}`, "", ...(issues.length === 0 ? ["None yet."] : issues.map(line)), ""];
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

/** Target, rules, source file and attempts of one fix group, as table cells. */
function groupCells(issues: readonly Issue[], first: Issue): { target: string; rules: string; file: string; attempts: number } {
  return {
    target: first.target,
    rules: [...new Set(issues.map((i) => i.rule))].sort().join(", "),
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
  const byBranch = groupBy(ledger.issues.filter(isHeld), (issue) => issue.branch ?? issue.id);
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

function humanLine(issue: Issue): string {
  const pr = issue.prUrl ? ` (PR: ${issue.prUrl})` : "";
  return `- ${issue.rule} on ${issue.target}${issue.sourceFile ? ` in \`${issue.sourceFile.path}\`` : ""}: ${issue.reason ?? ""}${pr}`;
}

function turnsText(ledger: Ledger): string {
  return Object.entries(ledger.schedule.turns).map(([name, n]) => `${name}: ${plural(n, "turn")}`).join(", ");
}

/** Built from the ledger alone, so `crew report` can rewrite it at any time. */
export function renderReport(ledger: Ledger, order: readonly string[], generatedAt: string): string {
  const names = [...order.filter((n) => ledger.targets[n]), ...Object.keys(ledger.targets).filter((n) => !order.includes(n))];
  const records = names.map((n) => ledger.targets[n]).filter((r): r is TargetRecord => r !== undefined);
  const pages = records.reduce((sum, r) => sum + r.pages.filter((p) => p.audited && !p.error).length, 0);
  const a11y = ledger.issues.filter((i) => i.kind === "a11y").length;
  const prs = countPullRequests(ledger.issues);
  const human = ledger.issues.filter((i) => i.state === "needs_human");
  const held = countHeldGroups(ledger.issues);
  const open = ledger.issues.filter(isStillOpen).length;
  const end = ledger.endedAt ?? generatedAt;
  const lines = [
    `# Morning report: ${ledger.runId}`,
    "",
    "Good morning. Here is what happened while you were asleep.",
    "",
    `**${plural(pages, "page")} audited on ${plural(records.length, "site")}: ${plural(ledger.issues.length, "issue")} found (${a11y} accessibility, ${ledger.issues.length - a11y} SEO), ${plural(prs, "pull request")} opened, ${plural(held, "fix", "fixes")} passed checks with the PR held, ${human.length} need a human, ${open} still open.**`,
    "",
    `- Started: ${ledger.startedAt}`,
    `- ${ledger.endedAt ? "Ended" : "Report written"}: ${end}`,
    `- Duration: ${formatDuration(Date.parse(end) - Date.parse(ledger.startedAt))}`,
    ...(ledger.schedule.round > 0 ? [`- Rounds of turns between sites: ${ledger.schedule.round} (${turnsText(ledger)})`] : []),
    `- Resumes: ${ledger.resumes.length === 0 ? "none" : ledger.resumes.length}`,
    ...ledger.resumes.map((r) => `  - ${r.at}: ${r.message}`),
    "",
  ];
  for (const record of records) lines.push(...targetSection(record, ledger.issues.filter((i) => i.target === record.name)));
  lines.push(...fixesSection(ledger));
  lines.push(...heldSection(ledger));
  lines.push(...stateSection("Needs a human", human, humanLine));
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
