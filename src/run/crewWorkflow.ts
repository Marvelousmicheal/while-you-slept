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
import type { TurnWorkflow } from "../ledger/schema.js";
import { z } from "zod";
import type { AuditorHandoff } from "../agents/auditor/index.js";
import type { FixerHandoff } from "../agents/fixer/index.js";
import type { GatekeeperHandoff } from "../agents/gatekeeper/index.js";
import type { ReporterHandoff } from "../agents/reporter/index.js";
import type { ScoutHandoff } from "../agents/scout/index.js";

/*
 * Each step checks the previous role's handoff before doing any work, so a role never runs on another
 * role's missing or wrong output. Each role also checks the ledger first, so a step Omega replays after
 * a crash repeats no finished work.
 */

export const CREW_WORKFLOW_IDS: Readonly<Record<TurnWorkflow, string>> = {
  full: "while-you-slept.phase3",
  fix: "while-you-slept.phase3.fix-turn",
};
export const ROLE_TOOLS = { scout: "scout", auditor: "auditor", fixer: "fixer", gatekeeper: "gatekeeper", reporter: "reporter" } as const;

export interface CrewRoles {
  scout(target: string): Promise<ScoutHandoff>;
  auditor(target: string, fromScout: ScoutHandoff): Promise<AuditorHandoff>;
  fixer(target: string, fromAuditor: AuditorHandoff): Promise<FixerHandoff>;
  gatekeeper(target: string, fromFixer: FixerHandoff): Promise<GatekeeperHandoff>;
  reporter(target: string, fromGatekeeper: GatekeeperHandoff): Promise<ReporterHandoff>;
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

export const fixerHandoffSchema = z.object({
  role: z.literal("fixer"),
  target: z.string(),
  groupsReady: z.number().int().nonnegative(),
  groupsFailed: z.number().int().nonnegative(),
  groupsLeft: z.number().int().nonnegative(),
  // A default, so a checkpoint saved before this field existed still resumes.
  prsFound: z.number().int().nonnegative().default(0),
  usageLimited: z.boolean(),
  skipped: z.boolean(),
});

export const gatekeeperHandoffSchema = z.object({
  role: z.literal("gatekeeper"),
  target: z.string(),
  groupsChecked: z.number().int().nonnegative(),
  prsOpened: z.number().int().nonnegative(),
  needsHuman: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
  usageLimited: z.boolean(),
  skipped: z.boolean(),
});

const toolInput = z.object({ target: z.string().min(1), handoff: z.unknown().optional() }).loose();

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

/** Fixer and Gatekeeper run Tirion, so they get the longer `fixStepMs`. */
export function crewTools(roles: CrewRoles, stepTimeoutMs: number, fixStepMs = stepTimeoutMs): ToolRegistry {
  const registry = new ToolRegistry();
  const define = (name: string, description: string, run: (target: string, handoff: unknown) => Promise<object>, timeoutMs = stepTimeoutMs): void => {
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
          timeoutMs,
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
  define(
    ROLE_TOOLS.fixer,
    "Fixer: hand each group of issues to Tirion on its own branch.",
    (target, handoff) => roles.fixer(target, acceptHandoff(auditorHandoffSchema, handoff, target, "auditor")),
    fixStepMs,
  );
  define(
    ROLE_TOOLS.gatekeeper,
    "Gatekeeper: verify each fix, then commit, push and open a PR on the fork.",
    (target, handoff) => roles.gatekeeper(target, acceptHandoff(fixerHandoffSchema, handoff, target, "fixer")),
    fixStepMs,
  );
  define(ROLE_TOOLS.reporter, "Reporter: write the morning report from the ledger.", (target, handoff) =>
    roles.reporter(target, acceptHandoff(gatekeeperHandoffSchema, handoff, target, "gatekeeper")),
  );
  return registry;
}

type WorkflowStep = ReturnType<typeof toolStep>;

function fixOnwards(auditorHandoff: string): WorkflowStep[] {
  return [
    toolStep("fixer", ROLE_TOOLS.fixer, {
      arguments: { target: "{{input.target}}", handoff: auditorHandoff },
      failOnError: true,
    }),
    toolStep("gatekeeper", ROLE_TOOLS.gatekeeper, {
      arguments: { target: "{{input.target}}", handoff: "{{nodes.fixer.content}}" },
      failOnError: true,
    }),
    toolStep("reporter", ROLE_TOOLS.reporter, {
      arguments: { target: "{{input.target}}", handoff: "{{nodes.gatekeeper.content}}" },
      failOnError: true,
    }),
    outputStep("output", { inputFrom: "nodes.reporter.content" }),
  ];
}

/**
 * A target's first turn scouts and audits; later turns go straight to the Fixer, given the audit the
 * ledger recorded as `input.handoff`.
 */
export function crewWorkflow(kind: TurnWorkflow = "full"): AgentWorkflow {
  if (kind === "fix") {
    return defineWorkflow({
      id: CREW_WORKFLOW_IDS.fix,
      name: "While You Slept: fix, verify, report",
      steps: [inputStep(), ...fixOnwards("{{input.handoff}}")],
    }).workflow;
  }
  return defineWorkflow({
    id: CREW_WORKFLOW_IDS.full,
    name: "While You Slept: scout, audit, fix, verify, report",
    steps: [
      inputStep(),
      toolStep("scout", ROLE_TOOLS.scout, { arguments: { target: "{{input.target}}" }, failOnError: true }),
      toolStep("auditor", ROLE_TOOLS.auditor, {
        arguments: { target: "{{input.target}}", handoff: "{{nodes.scout.content}}" },
        failOnError: true,
      }),
      ...fixOnwards("{{nodes.auditor.content}}"),
    ],
  }).workflow;
}
