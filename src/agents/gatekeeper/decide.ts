export interface CheckOutcome {
  ok: boolean;
  detail: string;
}

export interface GateInput {
  targeted: readonly string[];
  /** Every issue id the ledger already knew on the affected pages, fixed or not. */
  known: readonly string[];
  found: readonly string[];
  build: CheckOutcome;
  /** Null when the target has no test script. */
  tests: CheckOutcome | null;
  auditErrors: readonly string[];
}

export interface GateDecision {
  pass: boolean;
  stillPresent: string[];
  newIssues: string[];
  problems: string[];
}

export function decideGate(input: GateInput): GateDecision {
  const found = new Set(input.found);
  const known = new Set(input.known);
  const stillPresent = input.targeted.filter((id) => found.has(id));
  const newIssues = [...found].filter((id) => !known.has(id));
  const problems: string[] = [];
  if (!input.build.ok) problems.push(`build failed: ${input.build.detail}`);
  if (input.tests && !input.tests.ok) problems.push(`tests failed: ${input.tests.detail}`);
  if (input.auditErrors.length > 0) problems.push(`re-audit could not load: ${input.auditErrors.join("; ")}`);
  if (stillPresent.length > 0) problems.push(`${stillPresent.length} targeted issue(s) still present: ${stillPresent.join(", ")}`);
  if (newIssues.length > 0) problems.push(`${newIssues.length} new issue(s) appeared: ${newIssues.join(", ")}`);
  return { pass: problems.length === 0, stillPresent, newIssues, problems };
}
