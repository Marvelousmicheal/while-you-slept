import { IMPACTS, ISSUE_STATES, type Issue, type Ledger, type Schedule, type TargetRecord } from "../ledger/schema.js";
import { countHeldGroups, isHeld, isStillOpen } from "../ledger/transitions.js";

function count<T extends string>(keys: readonly T[], values: readonly T[]): string {
  return keys.map((k) => `${k} ${values.filter((v) => v === k).length}`).join(", ");
}

function targetLines(record: TargetRecord, issues: readonly Issue[]): string[] {
  const audited = record.pages.filter((p) => p.audited).length;
  const held = issues.filter(isHeld).length;
  return [
    "",
    `${record.name}  stage: ${record.stage}  pages audited: ${audited}/${record.pages.length}`,
    `  issues: ${issues.length} (a11y ${issues.filter((i) => i.kind === "a11y").length}, seo ${issues.filter((i) => i.kind === "seo").length})`,
    `  by state: ${count(ISSUE_STATES, issues.map((i) => i.state))}`,
    `  still open: ${issues.filter(isStillOpen).length}; passed checks, PR held: ${countHeldGroups(issues)} group(s), ${held} issue(s)`,
    `  by impact: ${count(IMPACTS, issues.map((i) => i.impact))}`,
  ];
}

export function scheduleLine(schedule: Schedule): string | null {
  if (schedule.round === 0) return null;
  const now = schedule.current ? `${schedule.current.target}'s turn ${schedule.current.turn} running` : "between turns";
  const turns = Object.entries(schedule.turns).map(([name, n]) => `${name} ${n}`).join(", ");
  return `Round ${schedule.round}: ${now}; turns taken: ${turns}`;
}

/** What `pnpm crew status` prints. */
export function statusLines(ledger: Ledger): string[] {
  const lines = [`Run ${ledger.runId}: started ${ledger.startedAt}, ${ledger.endedAt ? `ended ${ledger.endedAt}` : "not finished"}, resumes ${ledger.resumes.length}`];
  const schedule = scheduleLine(ledger.schedule);
  if (schedule) lines.push(schedule);
  for (const record of Object.values(ledger.targets)) lines.push(...targetLines(record, ledger.issues.filter((i) => i.target === record.name)));
  return lines;
}
