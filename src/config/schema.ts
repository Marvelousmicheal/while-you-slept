import { z } from "zod";

export const serveSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("static"),
    /** Build output folder, relative to the target folder. */
    dir: z.string().min(1),
    /** Answer unknown paths with index.html, as a single-page app host does. */
    spaFallback: z.boolean(),
  }),
  z.object({
    kind: z.literal("command"),
    command: z.string().min(1),
  }),
]);

export const fixScopeSchema = z.object({
  /** Globs a fix may change. */
  allowedPaths: z.array(z.string().min(1)).optional(),
  /** Globs a fix must never change; checked before `allowedPaths`. */
  blockedPaths: z.array(z.string().min(1)).optional(),
  maxChangedFiles: z.number().int().positive().optional(),
  /** Added plus removed lines. */
  maxChangedLines: z.number().int().positive().optional(),
});

export const RENDERING_MODES = ["client", "server"] as const;

export const targetSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
  /** Folder of the target's git repo, relative to the crew repo root. */
  folder: z.string().min(1),
  install: z.string().min(1),
  build: z.string().min(1),
  /** Folder the build writes; its presence means the target was built before. */
  buildOutput: z.string().min(1),
  serve: serveSchema,
  port: z.number().int().positive(),
  baseUrl: z.url(),
  fork: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  sonarProjectKey: z.string().min(1),
  /** Paths audited first, before sitemap or crawl results. */
  seedPages: z.array(z.string().startsWith("/")),
  /** Folders searched when guessing the source file of an issue. */
  sourceDirs: z.array(z.string().min(1)).min(1),
  env: z.record(z.string(), z.string()).default({}),
  /** `client` pages build their head and content in the browser, so SEO checks read the rendered DOM. */
  rendering: z.enum(RENDERING_MODES).default("server"),
  fixScope: fixScopeSchema.default({}),
  /** Tracked files the build rewrites; restored from HEAD after every build and never changed by a fix. */
  generatedPaths: z.array(z.string().min(1)).default([]),
  /** Overrides `timeouts.buildMs` for this target. */
  buildTimeoutMs: z.number().int().positive().optional(),
  /** Overrides the detected test command; `null` skips the target's tests. */
  testCommand: z.string().min(1).nullable().optional(),
  /** Overrides `gatekeeper.testMs` for this target. */
  testTimeoutMs: z.number().int().positive().optional(),
});

export const timeoutsSchema = z.object({
  installMs: z.number().int().positive(),
  buildMs: z.number().int().positive(),
  serveReadyMs: z.number().int().positive(),
  pageLoadMs: z.number().int().positive(),
  /** Upper bound for a whole agent step (one Omega tool call). */
  stepMs: z.number().int().positive(),
  /** Upper bound for the Fixer and Gatekeeper steps, which run Tirion once or more per issue group. */
  fixStepMs: z.number().int().positive().default(6 * 60 * 60_000),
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
  /** Crew-wide defaults; a target's own `fixScope` wins field by field. */
  fixScope: fixScopeSchema.default({}),
  /** Issue groups the Fixer handles in one target's turn before the next target's turn. */
  fixesPerTurn: z.number().int().positive().default(1),
  /** On a usage limit, sleep until it resets and carry on, instead of ending the run without more fixes. */
  waitForReset: z.boolean().default(false),
  targets: z.array(targetSchema).min(1),
});

export type ServeConfig = z.infer<typeof serveSchema>;
export type TargetConfig = z.infer<typeof targetSchema>;
export type FixerConfig = z.infer<typeof fixerSchema>;
export type FixScopeInput = z.infer<typeof fixScopeSchema>;
export type Rendering = (typeof RENDERING_MODES)[number];
export type CrewConfig = z.infer<typeof crewConfigSchema>;
export type CrewConfigInput = z.input<typeof crewConfigSchema>;
