import { z } from "zod";

/** How a target is served once built: our own static server, or the target's own command. */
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
  /** The GitHub fork, as `owner/repo`. */
  fork: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  sonarProjectKey: z.string().min(1),
  /** Paths audited first, before sitemap or crawl results. */
  seedPages: z.array(z.string().startsWith("/")),
  /** Folders searched when guessing the source file of an issue. */
  sourceDirs: z.array(z.string().min(1)).min(1),
  env: z.record(z.string(), z.string()).default({}),
});

export const timeoutsSchema = z.object({
  installMs: z.number().int().positive(),
  buildMs: z.number().int().positive(),
  serveReadyMs: z.number().int().positive(),
  pageLoadMs: z.number().int().positive(),
  /** Upper bound for a whole agent step (one Omega tool call). */
  stepMs: z.number().int().positive(),
});

export const crewConfigSchema = z.object({
  /** Model used by the LLM agents (phase 2+), as `anthropic:<model>`. */
  model: z.string().regex(/^anthropic:.+/),
  pageCap: z.number().int().positive(),
  runsDir: z.string().min(1),
  timeouts: timeoutsSchema,
  targets: z.array(targetSchema).min(1),
});

export type ServeConfig = z.infer<typeof serveSchema>;
export type TargetConfig = z.infer<typeof targetSchema>;
export type CrewConfig = z.infer<typeof crewConfigSchema>;
export type CrewConfigInput = z.input<typeof crewConfigSchema>;
