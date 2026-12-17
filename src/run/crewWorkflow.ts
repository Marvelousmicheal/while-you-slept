import {
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type JsonObject,
} from "@future-agi/omega-core";
import { z } from "zod";
import type { AuditorHandoff } from "../agents/auditor/index.js";
import type { ReporterHandoff } from "../agents/reporter/index.js";
import type { ScoutHandoff } from "../agents/scout/index.js";

/**
 * The crew as an Omega durable workflow, one run per target:
 *
 *   input -> scout -> auditor -> reporter -> output
 *
 * Each role is an Omega tool. A step receives the previous role's handoff (`{{nodes.<step>.content}}`)
 * and checks it before doing any work, so a role never runs on another role's missing or wrong output.
 * The runner checkpoints after every superstep; a restarted run resumes from the last checkpoint.
 * Each role also checks the ledger first, so a step Omega replays after a crash repeats no finished work.
 */

export const CREW_WORKFLOW_ID = "while-you-slept.phase1";
export const ROLE_TOOLS = { scout: "scout", auditor: "auditor", reporter: "reporter" } as const;

export interface CrewRoles {
  scout(target: string): Promise<ScoutHandoff>;
  auditor(target: string, fromScout: ScoutHandoff): Promise<AuditorHandoff>;
  reporter(target: string, fromAuditor: AuditorHandoff): Promise<ReporterHandoff>;
}

export const scoutHandoffSchema = z.object({
  role: z.literal("scout"),
  target: z.string(),
  baseUrl: z.string(),
  pageCount: z.number().int().positive(),
  sources: z.object({ seed: z.number(), sitemap: z.number(), crawl: z.number() }),
  skipped: z.boolean(),
});

export const auditorHandoffSchema = z.object({
  role: z.literal("auditor"),
  target: z.string(),
  pagesTotal: z.number(),
  pagesAuditedNow: z.number(),
  pagesFailed: z.number(),
  issues: z.object({ a11y: z.number(), seo: z.number() }),
  newIssues: z.number(),
  skipped: z.boolean(),
});

const toolInput = z.object({ target: z.string().min(1), handoff: z.unknown().optional() }).loose();

/** Reads and checks a handoff; a handoff for another target or from the wrong role is refused. */
export function acceptHandoff<T extends { target: string }>(schema: z.ZodType<T>, raw: unknown, target: string, from: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`Refused handoff from ${from}: ${parsed.error.message}`);
  if (parsed.data.target !== target) throw new Error(`Refused handoff from ${from}: it is for ${parsed.data.target}, not ${target}`);
  return parsed.data;
}

function json(value: object): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

const INPUT_SCHEMA: JsonObject = {
  type: "object",
  properties: { target: { type: "string" }, handoff: { type: "object" } },
  required: ["target"],
  additionalProperties: true,
};

/** The three role tools, registered with an Omega tool registry. */
export function crewTools(roles: CrewRoles, stepTimeoutMs: number): ToolRegistry {
  const registry = new ToolRegistry();
  const define = (name: string, description: string, run: (target: string, handoff: unknown) => Promise<object>): void => {
    registry.register(
      tool({
        name,
        description,
        inputSchema: INPUT_SCHEMA,
        annotations: {
          title: name,
          idempotent: true,
          readOnly: false,
          destructive: false,
          approval: { mode: "never" },
          timeoutMs: stepTimeoutMs,
        },
        execute: async (input) => {
          const { target, handoff } = toolInput.parse(input);
          return json(await run(target, handoff));
        },
      }),
    );
  };
  define(ROLE_TOOLS.scout, "Scout: build and serve the target, then list the pages to audit.", (target) => roles.scout(target));
  define(ROLE_TOOLS.auditor, "Auditor: run axe-core and SEO checks on the pages the Scout handed over.", (target, handoff) =>
    roles.auditor(target, acceptHandoff(scoutHandoffSchema, handoff, target, "scout")),
  );
  define(ROLE_TOOLS.reporter, "Reporter: write the morning report from the ledger.", (target, handoff) =>
    roles.reporter(target, acceptHandoff(auditorHandoffSchema, handoff, target, "auditor")),
  );
  return registry;
}

/** The workflow graph: each role's output is the next role's `handoff` argument. */
export function crewWorkflow(): AgentWorkflow {
  return defineWorkflow({
    id: CREW_WORKFLOW_ID,
    name: "While You Slept: scout, audit, report",
    steps: [
      inputStep(),
      toolStep("scout", ROLE_TOOLS.scout, { arguments: { target: "{{input.target}}" }, failOnError: true }),
      toolStep("auditor", ROLE_TOOLS.auditor, {
        arguments: { target: "{{input.target}}", handoff: "{{nodes.scout.content}}" },
        failOnError: true,
      }),
      toolStep("reporter", ROLE_TOOLS.reporter, {
        arguments: { target: "{{input.target}}", handoff: "{{nodes.auditor.content}}" },
        failOnError: true,
      }),
      outputStep("output", { inputFrom: "nodes.reporter.content" }),
    ],
  }).workflow;
}
