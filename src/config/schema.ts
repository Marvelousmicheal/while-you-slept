import { z } from "zod";

export const serveSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("static"),
    dir: z.string().min(1),
    spaFallback: z.boolean(),
  }),
  z.object({
    kind: z.literal("command"),
    command: z.string().min(1),
  }),
]);

export const fixScopeSchema = z.object({
  allowedPaths: z.array(z.string().min(1)).optional(),
  blockedPaths: z.array(z.string().min(1)).optional(),
  maxChangedFiles: z.number().int().positive().optional(),
  maxChangedLines: z.number().int().positive().optional(),
});

export const RENDERING_MODES = ["client", "server"] as const;

export const targetSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
  folder: z.string().min(1),
  install: z.string().min(1),
  build: z.string().min(1),
  buildOutput: z.string().min(1),
  serve: serveSchema,
  port: z.number().int().positive(),
  baseUrl: z.url(),
  fork: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  sonarProjectKey: z.string().min(1),
  seedPages: z.array(z.string().startsWith("/")),
  sourceDirs: z.array(z.string().min(1)).min(1),
  env: z.record(z.string(), z.string()).default({}),
  /** `client` pages build their head and content in the browser, so SEO checks read the rendered DOM. */
  rendering: z.enum(RENDERING_MODES).default("server"),
  fixScope: fixScopeSchema.default({}),
  generatedPaths: z.array(z.string().min(1)).default([]),
  buildTimeoutMs: z.number().int().positive().optional(),
  testCommand: z.string().min(1).nullable().optional(),
  testTimeoutMs: z.number().int().positive().optional(),
});

export const timeoutsSchema = z.object({
  installMs: z.number().int().positive(),
  buildMs: z.number().int().positive(),
  serveReadyMs: z.number().int().positive(),
  pageLoadMs: z.number().int().positive(),
  stepMs: z.number().int().positive(),
  fixStepMs: z.number().int().positive().default(6 * 60 * 60_000),
  /** Everything done to one page: loading it, axe-core, the screenshot and the SEO checks. */
  pageAuditMs: z.number().int().positive().default(4 * 60_000),
  browserMs: z.number().int().positive().default(60_000),
  fetchMs: z.number().int().positive().default(15_000),
  serverStopMs: z.number().int().positive().default(10_000),
  gitMs: z.number().int().positive().default(2 * 60_000),
  gitNetworkMs: z.number().int().positive().default(5 * 60_000),
  ghMs: z.number().int().positive().default(2 * 60_000),
  /** One uninterrupted run inside the plug test, which may wait hours for a usage limit. */
  plugTestRunMs: z.number().int().positive().default(12 * 60 * 60_000),
});

export const DEFAULT_FIXER = {
  providerProfile: "claude-plan",
  model: "claude-sonnet-5-5",
  timeoutMs: 30 * 60_000,
  maxAttempts: 2,
} as const;

export const fixerSchema = z.object({
  providerProfile: z.string().min(1).default(DEFAULT_FIXER.providerProfile),
  model: z.string().min(1).default(DEFAULT_FIXER.model),
  timeoutMs: z.number().int().positive().default(DEFAULT_FIXER.timeoutMs),
  maxAttempts: z.number().int().positive().default(DEFAULT_FIXER.maxAttempts),
});

export const gatekeeperSchema = z.object({
  sonarTimeoutMs: z.number().int().positive().default(15 * 60_000),
  sonarPollMs: z.number().int().positive().default(20_000),
  sonarRequestMs: z.number().int().positive().default(30_000),
  testMs: z.number().int().positive().default(10 * 60_000),
});

export const crewConfigSchema = z.object({
  /** Not used by the Fixer, which runs Tirion with `fixer.model`. */
  model: z.string().regex(/^anthropic:.+/),
  pageCap: z.number().int().positive(),
  runsDir: z.string().min(1),
  timeouts: timeoutsSchema,
  fixer: fixerSchema.prefault({}),
  gatekeeper: gatekeeperSchema.prefault({}),
  fixScope: fixScopeSchema.default({}),
  fixesPerTurn: z.number().int().positive().default(1),
  waitForReset: z.boolean().default(false),
  minFreeDiskGb: z.number().nonnegative().default(8),
  targets: z.array(targetSchema).min(1),
});

export type ServeConfig = z.infer<typeof serveSchema>;
export type TargetConfig = z.infer<typeof targetSchema>;
export type Timeouts = z.infer<typeof timeoutsSchema>;
export type FixerConfig = z.infer<typeof fixerSchema>;
export type FixScopeInput = z.infer<typeof fixScopeSchema>;
export type Rendering = (typeof RENDERING_MODES)[number];
export type CrewConfig = z.infer<typeof crewConfigSchema>;
export type CrewConfigInput = z.input<typeof crewConfigSchema>;
