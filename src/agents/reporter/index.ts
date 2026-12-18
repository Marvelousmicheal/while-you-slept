import type { LedgerStore } from "../../ledger/store.js";
import { advanceStage, isTerminal, reached, targetRecord } from "../../ledger/transitions.js";
import type { Logger } from "../../log/logger.js";
import { writeFileAtomic } from "../../util/atomicWrite.js";
import { renderReport } from "./render.js";

/** What the Reporter hands back as the workflow's output. */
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

/** Writes the morning report from the ledger. Rendering is pure, so running it again is harmless. */
export async function writeReport(ledger: LedgerStore, order: readonly string[], reportPath: string): Promise<void> {
  await writeFileAtomic(reportPath, renderReport(ledger.snapshot(), order, new Date().toISOString()));
}

/**
 * The Reporter: (re)writes the morning report. The target is marked done only once every issue is
 * finished, so issues left by `--max-fixes` or a usage limit are picked up by the next `crew run`.
 */
export async function runReporter(deps: ReporterDeps): Promise<ReporterHandoff> {
  const before = deps.ledger.snapshot();
  const record = before.targets[deps.target];
  if (!record || !reached(record, "audited")) throw new Error(`${deps.target} has not been audited; the Reporter needs the Auditor's results`);
  const issues = before.issues.filter((i) => i.target === deps.target);
  const open = issues.filter((i) => !isTerminal(i.state)).length;
  if (open === 0) await deps.ledger.update((draft) => advanceStage(targetRecord(draft, deps.target), "done", new Date().toISOString()));
  await writeReport(deps.ledger, deps.order, deps.reportPath);
  deps.log.info("report.written", { message: open === 0 ? deps.reportPath : `${deps.reportPath} (${open} issues still open)`, issues: issues.length, open });
  return { role: "reporter", target: deps.target, reportPath: deps.reportPath, issues: issues.length };
}
