import { readFileSync } from "node:fs";
import type { LedgerStore } from "../ledger/store.js";
import { finishedAt, parseLogText } from "../watch/logEntries.js";
import { endWatch } from "./nightWatch.js";
import { runPaths } from "./runDir.js";

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function ledgerEndedAt(text: string): unknown {
  const ledger: unknown = JSON.parse(text);
  return typeof ledger === "object" && ledger !== null && "endedAt" in ledger ? ledger.endedAt : null;
}

/** Runs from before `endedAt` was written show their end only in the log. A ledger that cannot be read is never resumed. */
export function isRunUnfinished(runsDir: string, runId: string): boolean {
  const paths = runPaths(runsDir, runId);
  try {
    const endedAt = ledgerEndedAt(readFileSync(paths.ledger, "utf8"));
    if (endedAt !== null && endedAt !== undefined) return false;
  } catch {
    return false;
  }
  return finishedAt(parseLogText(readText(paths.log) ?? "")) === null;
}

/** Called just before `run.finished` is logged; a run killed before this keeps `endedAt: null`, so it is resumed. */
export async function markRunEnded(ledger: LedgerStore, at: string): Promise<void> {
  await endWatch(ledger, at);
  await ledger.update((draft) => {
    draft.endedAt = at;
  });
}
