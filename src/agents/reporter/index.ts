import type { LedgerStore } from "../../ledger/store.js";
import { groupProblems, isProblemHeld, isProblemOpen } from "../../ledger/problems.js";
import { advanceStage, isTerminal, reached, targetRecord } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import { writeFileAtomic } from "../../util/atomicWrite.js";
import { renderReport } from "./render.js";

export interface ReporterHandoff {
  role: "reporter";
  target: string;
  reportPath: string;
  issues: number;
}

export interface ReporterDeps {
  target: string;
  order: readonly string[];
  ledger: LedgerStore;
  log: Logger;
  reportPath: string;
}

/** Rendering is pure, so running it again is harmless. */
export async function writeReport(ledger: LedgerStore, order: readonly string[], reportPath: string): Promise<void> {
  await writeFileAtomic(reportPath, renderReport(ledger.snapshot(), order, new Date().toISOString()));
}

/** Done only once every issue is finished, so issues left by `--max-fixes` or a usage limit are picked up by the next `crew run`. */
export async function runReporter(deps: ReporterDeps): Promise<ReporterHandoff> {
  const before = deps.ledger.snapshot();
  const record = before.targets[deps.target];
  if (!record || !reached(record, "audited")) throw new Error(`${deps.target} has not been audited; the Reporter needs the Auditor's results`);
  const issues = before.issues.filter((i) => i.target === deps.target);
  // Held groups keep the target from being done, so a later run without --no-pr still opens their PRs.
  const unfinished = issues.filter((i) => !isTerminal(i.state)).length;
  if (unfinished === 0) await deps.ledger.update((draft) => advanceStage(targetRecord(draft, deps.target), "done", new Date().toISOString()));
  await writeReport(deps.ledger, deps.order, deps.reportPath);
  const problems = groupProblems(issues);
  const open = problems.filter((problem) => isProblemOpen(problem)).length;
  const held = problems.filter((problem) => isProblemHeld(problem)).length;
  const notes = [...(open > 0 ? [`${open} problems still open`] : []), ...(held > 0 ? [`${held} passed checks, PR held`] : [])];
  deps.log.info("report.written", { message: notes.length === 0 ? deps.reportPath : `${deps.reportPath} (${notes.join(", ")})`, problems: problems.length, issues: issues.length, open, held });
  return { role: "reporter", target: deps.target, reportPath: deps.reportPath, issues: issues.length };
}
