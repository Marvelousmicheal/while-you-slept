import type { Invariant } from "./invariants.js";
import type { KillRecord } from "./killLoop.js";
import { MOMENT_LABELS } from "./planner.js";

export interface PlugTestReport {
  runId: string;
  target: string;
  allowPrs: boolean;
  startedAt: string;
  endedAt: string;
  kills: readonly KillRecord[];
  invariants: readonly Invariant[];
}

/** Log text may hold characters that would break a table or a list. */
function plain(text: string): string {
  return text.replaceAll(/\s+/g, " ").replaceAll("|", "\\|").trim();
}

function killLines(kill: KillRecord, index: number): string[] {
  const resume = kill.resume ? `${kill.resume.at}: ${plain(kill.resume.message)}` : "no `run.resumed` line followed";
  return [`${index + 1}. ${kill.at}: killed with SIGKILL ${MOMENT_LABELS[kill.moment]}`, `   - Last step logged: ${plain(kill.step)}`, `   - Resume: ${resume}`];
}

export function renderPlugTest(report: PlugTestReport): string {
  const failed = report.invariants.filter((check) => !check.pass).length;
  const verdict = failed === 0 ? `PASS: all ${report.invariants.length} invariants hold` : `FAIL: ${failed} of ${report.invariants.length} invariants broke`;
  return [
    `# Pull-the-plug test: ${report.runId}`,
    "",
    `**${verdict}.**`,
    "",
    `- Target: ${report.target}`,
    `- Pull requests: ${report.allowPrs ? "allowed after a restart" : "held (`--no-pr`)"}`,
    `- Started: ${report.startedAt}`,
    `- Ended: ${report.endedAt}`,
    "",
    "## Kills and resumes",
    "",
    ...(report.kills.length === 0 ? ["None."] : report.kills.flatMap((kill, index) => killLines(kill, index))),
    "",
    "## Invariants",
    "",
    "| Invariant | Result | Detail |",
    "|---|---|---|",
    ...report.invariants.map((check) => `| ${plain(check.name)} | ${check.pass ? "pass" : "FAIL"} | ${plain(check.detail)} |`),
    "",
  ].join("\n");
}
