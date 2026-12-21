import { z } from "zod";

export const ISSUE_STATES = ["found", "assigned", "fixing", "verifying", "pr_opened", "needs_human"] as const;
export const TERMINAL_STATES: readonly IssueState[] = ["pr_opened", "needs_human"];
export const IMPACTS = ["minor", "moderate", "serious", "critical"] as const;
/** `done` means every issue is finished and the report is written. */
export const TARGET_STAGES = ["pending", "scouting", "scouted", "auditing", "audited", "done"] as const;

/** Raw HTML is what crawlers and social previews that run no JavaScript see; rendered is the DOM after load. */
export const HTML_SOURCES = ["raw", "rendered"] as const;

export const issueStateSchema = z.enum(ISSUE_STATES);
export const htmlSourceSchema = z.enum(HTML_SOURCES);
export const impactSchema = z.enum(IMPACTS);
export const targetStageSchema = z.enum(TARGET_STAGES);

export const sourceGuessSchema = z.object({
  path: z.string(),
  confidence: z.enum(["high", "low"]),
  matchedOn: z.array(z.string()),
});

export const sonarResultSchema = z.object({
  status: z.enum(["passed", "failed", "skipped", "timeout"]),
  detail: z.string(),
  at: z.string(),
});

export const issueSchema = z.object({
  /** Hash of target, kind, rule and key: the same finding always gets the same id. */
  id: z.string(),
  target: z.string(),
  kind: z.enum(["a11y", "seo"]),
  rule: z.string(),
  impact: impactSchema,
  selector: z.string(),
  snippet: z.string(),
  message: z.string(),
  helpUrl: z.string().nullable(),
  /** Every page path the issue was seen on (repeated findings are merged into one issue). */
  pages: z.array(z.string()).min(1),
  sourceFile: sourceGuessSchema.nullable(),
  /** Which HTML an SEO issue was found in; null for accessibility issues and older ledgers. */
  seoSource: htmlSourceSchema.nullable().default(null),
  state: issueStateSchema,
  branch: z.string().nullable(),
  prUrl: z.string().nullable(),
  // Defaults keep phase 1 ledgers readable.
  commit: z.string().nullable().default(null),
  sonar: sonarResultSchema.nullable().default(null),
  attempts: z.number().int().nonnegative(),
  /** The first fix checked was already on the branch, not written by a Tirion attempt of this run. */
  existingFix: z.boolean().default(false),
  reason: z.string().nullable(),
  history: z.array(z.object({ state: issueStateSchema, at: z.string() })),
});

export const checkResultSchema = z.object({
  ok: z.boolean(),
  problems: z.array(z.string()),
});

export const pageSchema = z.object({
  path: z.string(),
  url: z.string(),
  source: z.enum(["seed", "sitemap", "crawl"]),
  audited: z.boolean(),
  /** The `<title>` the SEO checks read (rendered for client-rendered targets), kept for the cross-page uniqueness check. */
  title: z.string().nullable(),
  screenshot: z.string().nullable(),
  a11yScore: z.number().nullable(),
  seoScore: z.number().nullable(),
  error: z.string().nullable(),
});

export const targetRecordSchema = z.object({
  name: z.string(),
  stage: targetStageSchema,
  builtAt: z.string().nullable(),
  pages: z.array(pageSchema),
  siteChecks: z.object({
    robots: checkResultSchema.nullable(),
    sitemap: checkResultSchema.nullable(),
  }),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});

/** `full` runs scout and auditor first; `fix` starts at the Fixer with the recorded audit. */
export const TURN_WORKFLOWS = ["full", "fix"] as const;

export const scheduleSchema = z.object({
  /** 0 until the first round starts. */
  round: z.number().int().nonnegative(),
  /** Whose turn is running; a restart resumes this turn's Omega checkpoint. Null between turns. */
  current: z.object({ target: z.string(), turn: z.number().int().positive(), workflow: z.enum(TURN_WORKFLOWS) }).nullable(),
  /** Targets whose turn in the current round is over. */
  finished: z.array(z.string()),
  /** Turns started per target in this run. */
  turns: z.record(z.string(), z.number().int().nonnegative()),
});

export function emptySchedule(): Schedule {
  return { round: 0, current: null, finished: [], turns: {} };
}

export const usageLimitSchema = z.object({
  hitAt: z.string(),
  /** Null when Tirion's output named no reset time. */
  resetsAt: z.string().nullable(),
  /** Set only while the crew sleeps until the reset, so a restart goes back to waiting. */
  waitingUntil: z.string().nullable(),
});

export const ledgerSchema = z.object({
  version: z.literal(1),
  runId: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  resumes: z.array(z.object({ at: z.string(), message: z.string() })),
  targets: z.record(z.string(), targetRecordSchema),
  issues: z.array(issueSchema),
  // A function default, so each ledger gets its own object; older ledgers have no schedule.
  schedule: scheduleSchema.default(emptySchedule),
  /** The latest usage limit the Fixer hit. */
  usageLimit: usageLimitSchema.nullable().default(null),
});

export type IssueState = z.infer<typeof issueStateSchema>;
export type HtmlSource = z.infer<typeof htmlSourceSchema>;
export type Impact = z.infer<typeof impactSchema>;
export type TargetStage = z.infer<typeof targetStageSchema>;
export type SourceGuess = z.infer<typeof sourceGuessSchema>;
export type Issue = z.infer<typeof issueSchema>;
export type SonarResult = z.infer<typeof sonarResultSchema>;
export type CheckResult = z.infer<typeof checkResultSchema>;
export type PageRecord = z.infer<typeof pageSchema>;
export type TargetRecord = z.infer<typeof targetRecordSchema>;
export type Ledger = z.infer<typeof ledgerSchema>;
export type UsageLimit = z.infer<typeof usageLimitSchema>;
export type Schedule = z.infer<typeof scheduleSchema>;
export type TurnWorkflow = (typeof TURN_WORKFLOWS)[number];

export type IssueCandidate = Pick<
  Issue,
  "target" | "kind" | "rule" | "impact" | "selector" | "snippet" | "message" | "helpUrl" | "pages" | "sourceFile"
> & {
  /** What makes two findings the same issue; defaults to the selector. */
  key?: string;
  seoSource?: HtmlSource;
};
