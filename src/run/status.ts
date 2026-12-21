import { IMPACTS, ISSUE_STATES, type Issue, type Ledger, type Schedule, type TargetRecord } from "../ledger/schema.js";
import { formatCount, groupProblems, isProblemHeld, isProblemOpen, problemCount } from "../ledger/problems.js";

function count<T extends string>(keys: readonly T[], values: readonly T[]): string {
  return keys.map((k) => `${k} ${values.filter((v) => v === k).length}`).join(", ");
}

function targetLines(record: TargetRecord, issues: readonly Issue[]): string[] {
  const audited = record.pages.filter((p) => p.audited).length;
  const problems = groupProblems(issues);
  const held = problems.filter((problem) => isProblemHeld(problem));
  const elements = (kind: Issue["kind"]): string => formatCount(issues.filter((i) => i.kind === kind).length);
  return [
    "",
    `${record.name}  stage: ${record.stage}  pages audited: ${audited}/${record.pages.length}`,
    `  ${problemCount(issues)} (a11y ${elements("a11y")}, seo ${elements("seo")})`,
    `  problems by state: ${count(ISSUE_STATES, problems.map((p) => p.state))}`,
    `  problems still open: ${problems.filter((problem) => isProblemOpen(problem)).length}; passed checks, PR held: ${held.length}`,
    `  elements by impact: ${count(IMPACTS, issues.map((i) => i.impact))}`,
  ];
}

export function scheduleLine(schedule: Schedule): string | null {
  if (schedule.round === 0) return null;
  const now = schedule.current ? `${schedule.current.target}'s turn ${schedule.current.turn} running` : "between turns";
  const turns = Object.entries(schedule.turns).map(([name, n]) => `${name} ${n}`).join(", ");
  return `Round ${schedule.round}: ${now}; turns taken: ${turns}`;
}

export function statusLines(ledger: Ledger): string[] {
  const lines = [`Run ${ledger.runId}: started ${ledger.startedAt}, ${ledger.endedAt ? `ended ${ledger.endedAt}` : "not finished"}, resumes ${ledger.resumes.length}`];
  const schedule = scheduleLine(ledger.schedule);
  if (schedule) lines.push(schedule);
  for (const record of Object.values(ledger.targets)) lines.push(...targetLines(record, ledger.issues.filter((i) => i.target === record.name)));
  return lines;
}
