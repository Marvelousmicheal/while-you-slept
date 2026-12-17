import type { Impact } from "../../ledger/schema.js";

/** One problem found by a check, before it is turned into a ledger issue. */
export interface Finding {
  rule: string;
  impact: Impact;
  message: string;
  selector: string;
  snippet: string;
  helpUrl: string | null;
}

export const IMPACT_WEIGHT: Readonly<Record<Impact, number>> = { critical: 10, serious: 5, moderate: 2, minor: 1 };

/** 100 minus the impact-weighted count of distinct rules that failed; used for before/after comparison. */
export function scoreFindings(findings: readonly Pick<Finding, "rule" | "impact">[]): number {
  const worst = new Map<string, number>();
  for (const f of findings) worst.set(f.rule, Math.max(worst.get(f.rule) ?? 0, IMPACT_WEIGHT[f.impact]));
  const penalty = [...worst.values()].reduce((sum, weight) => sum + weight, 0);
  return Math.max(0, 100 - penalty);
}
