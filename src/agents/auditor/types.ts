import type { HtmlSource, Impact } from "../../ledger/schema.js";

export interface Finding {
  rule: string;
  impact: Impact;
  message: string;
  selector: string;
  snippet: string;
  helpUrl: string | null;
  /** Set on SEO findings only. */
  source?: HtmlSource;
}

export const IMPACT_WEIGHT: Readonly<Record<Impact, number>> = { critical: 10, serious: 5, moderate: 2, minor: 1 };

export function scoreFindings(findings: readonly Pick<Finding, "rule" | "impact">[]): number {
  const worst = new Map<string, number>();
  for (const f of findings) worst.set(f.rule, Math.max(worst.get(f.rule) ?? 0, IMPACT_WEIGHT[f.impact]));
  const penalty = [...worst.values()].reduce((sum, weight) => sum + weight, 0);
  return Math.max(0, 100 - penalty);
}
