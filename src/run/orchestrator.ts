import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
} from "@future-agi/omega-core";
import { chromium, type Browser } from "playwright";
import { runAuditor } from "../agents/auditor/index.js";
import { fixGroup, runFixer, type FixerDeps, type FixerHandoff } from "../agents/fixer/index.js";
import { runTirionSubagent } from "../agents/fixer/tirion.js";
import { realChecks } from "../agents/gatekeeper/checks.js";
import { runGatekeeper, type GatekeeperDeps } from "../agents/gatekeeper/index.js";
import { pollSonar } from "../agents/gatekeeper/sonar.js";
import { runReporter, writeReport } from "../agents/reporter/index.js";
import { startSite, type RunningSite } from "../agents/scout/server.js";
import { runScout } from "../agents/scout/index.js";
import { selectTargets } from "../config/load.js";
import type { CrewConfig, TargetConfig } from "../config/schema.js";
import { findResumePoint, resumeMessage } from "../ledger/resume.js";
import { LedgerStore } from "../ledger/store.js";
import { Logger } from "../log/logger.js";
import { writeFileAtomic } from "../util/atomicWrite.js";
import { runFile } from "../util/runFile.js";
import { CREW_WORKFLOW_ID, crewTools, crewWorkflow, type CrewRoles } from "./crewWorkflow.js";
import { chooseRunId, runPaths, type RunPaths } from "./runDir.js";

const now = (): string => new Date().toISOString();

export interface RunOptions {
  target?: string;
  /** Most issue groups the Fixer starts in this run, over all targets. */
  maxFixes?: number;
  /** Stop after the Gatekeeper's checks: no push, no PR. */
  noPr: boolean;
}

interface RunContext {
  config: CrewConfig;
  paths: RunPaths;
  ledger: LedgerStore;
  log: Logger;
  order: string[];
  options: RunOptions;
  fixesLeft?: number;
  /** Set once Tirion hits the plan's usage limit; later targets are then not fixed in this run. */
  usageLimited: boolean;
}

/** Shared resources for one target: its served site and a browser, started on first use. */
class TargetResources {
  private site?: Promise<RunningSite>;
  private chromium?: Promise<Browser>;

  constructor(
    private readonly target: TargetConfig,
    private readonly readyMs: number,
    private readonly log: Logger,
  ) {}

  async baseUrl(): Promise<string> {
    this.site ??= startSite(this.target, this.readyMs, this.log);
    return (await this.site).baseUrl;
  }

  /** Serves a fresh build: a static server reads its file list only when it starts. */
  async restartSite(): Promise<string> {
    const site = this.site;
    this.site = undefined;
    await site?.then((s) => s.stop()).catch(() => undefined);
    return this.baseUrl();
  }

  browser(): Promise<Browser> {
    this.chromium ??= chromium.launch({ headless: true });
    return this.chromium;
  }

  async close(): Promise<void> {
    const [site, browser] = [this.site, this.chromium];
    this.site = undefined;
    this.chromium = undefined;
    await Promise.allSettled([site?.then((s) => s.stop()), browser?.then((b) => b.close())]);
  }
}

function isUnfinished(runsDir: string, runId: string): boolean {
  try {
    const ledger = JSON.parse(readFileSync(join(runsDir, runId, "ledger.json"), "utf8")) as { endedAt?: unknown };
    return ledger.endedAt === null || ledger.endedAt === undefined;
  } catch {
    return false;
  }
}

function fixerDeps(ctx: RunContext, target: TargetConfig): FixerDeps {
  return {
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log: ctx.log.child({ agent: "fixer", target: target.name }),
    runDir: ctx.paths.dir,
    run: runFile,
    tirion: runTirionSubagent,
  };
}

async function fixer(ctx: RunContext, target: TargetConfig): Promise<FixerHandoff> {
  const maxFixes = ctx.usageLimited ? 0 : ctx.fixesLeft;
  const handoff = await runFixer({ ...fixerDeps(ctx, target), maxFixes });
  if (ctx.fixesLeft !== undefined) ctx.fixesLeft = Math.max(0, ctx.fixesLeft - handoff.groupsReady - handoff.groupsFailed);
  if (handoff.usageLimited) ctx.usageLimited = true;
  return handoff;
}

function gatekeeperDeps(ctx: RunContext, target: TargetConfig, resources: TargetResources): GatekeeperDeps {
  const log = ctx.log.child({ agent: "gatekeeper", target: target.name });
  const { gatekeeper } = ctx.config;
  return {
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log,
    run: runFile,
    noPr: ctx.options.noPr,
    checks: realChecks({
      config: ctx.config, target, ledger: ctx.ledger, log, runDir: ctx.paths.dir,
      restartSite: () => resources.restartSite(),
      browser: () => resources.browser(),
    }),
    refix: (group, reason) => fixGroup(fixerDeps(ctx, target), group, reason),
    sonar: (pullRequest) =>
      pollSonar({ token: process.env.SONAR_TOKEN, projectKey: target.sonarProjectKey, pullRequest, timeoutMs: gatekeeper.sonarTimeoutMs, pollMs: gatekeeper.sonarPollMs }),
  };
}

function roles(ctx: RunContext, target: TargetConfig, resources: TargetResources): CrewRoles {
  const deps = (agent: string) => ({
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log: ctx.log.child({ agent, target: target.name }),
    ensureSite: () => resources.baseUrl(),
    browser: () => resources.browser(),
  });
  return {
    scout: () => runScout(deps("scout")),
    auditor: () => runAuditor({ ...deps("auditor"), runDir: ctx.paths.dir }),
    fixer: () => fixer(ctx, target),
    gatekeeper: async () => {
      const handoff = await runGatekeeper(gatekeeperDeps(ctx, target, resources));
      if (handoff.usageLimited) ctx.usageLimited = true;
      return handoff;
    },
    reporter: () =>
      runReporter({ target: target.name, order: ctx.order, ledger: ctx.ledger, log: deps("reporter").log, reportPath: ctx.paths.report }),
  };
}

function readCheckpoint(path: string): AgentWorkflowCheckpoint | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as AgentWorkflowCheckpoint;
  } catch {
    return undefined;
  }
}

/** Logs Omega's step events as role handoffs and saves every checkpoint atomically. */
function eventHandler(log: Logger, checkpointPath: string) {
  return async (event: AgentWorkflowStreamEvent): Promise<void> => {
    if ((event.path?.length ?? 0) > 0) return;
    if (event.kind === "workflow.checkpointed" && event.checkpoint) {
      // A failed checkpoint goes beside the last good one, so a restart resumes at the step that failed.
      const path = event.checkpoint.phase === "failed" ? checkpointPath.replace(/\.json$/, ".failed.json") : checkpointPath;
      await writeFileAtomic(path, `${JSON.stringify(event.checkpoint)}\n`);
      log.info("omega.checkpoint", { phase: event.checkpoint.phase, next: event.checkpoint.nextNodeIds, superstep: event.superstep });
    } else if (event.kind === "workflow.step.started" && event.nodeId) {
      log.info("omega.step.started", { message: event.nodeId, step: event.nodeId });
    } else if (event.kind === "workflow.step.finished" && event.nodeId) {
      log.info("omega.handoff", { message: `${event.nodeId} finished`, step: event.nodeId, output: event.output ?? null });
    } else if (event.kind === "workflow.step.failed") {
      log.error("omega.step.failed", { message: `${event.nodeId ?? "?"}: ${event.error ?? ""}`, step: event.nodeId });
    }
  };
}

function failureOf(out: AgentWorkflowRunOutput): string {
  const failed = out.steps.find((step) => step.status === "failed");
  return failed ? `${failed.nodeId}: ${failed.error ?? "failed"}` : (out.statusReason ?? out.status);
}

/** Runs (or resumes) one target's Omega workflow: scout -> auditor -> reporter. */
async function runTarget(ctx: RunContext, target: TargetConfig, resources: TargetResources): Promise<void> {
  const log = ctx.log.child({ agent: "omega", target: target.name });
  const dir = join(ctx.paths.omega, target.name);
  await mkdir(dir, { recursive: true });
  const checkpointPath = join(dir, "checkpoint.json");
  const journalPath = join(dir, "journal.json");
  const checkpoint = readCheckpoint(checkpointPath);
  if (ctx.ledger.snapshot().targets[target.name]?.stage === "done") {
    log.info("target.skipped", { message: "already done in this run's ledger" });
    return;
  }
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: crewTools(roles(ctx, target, resources), ctx.config.timeouts.stepMs, ctx.config.timeouts.fixStepMs) }),
    journal: { store: new FileOmegaDurableTaskJournalStore(journalPath), runId: `${ctx.paths.runId}:${target.name}` },
    onEvent: eventHandler(log, checkpointPath),
  });
  const workflow = crewWorkflow();
  const input = { target: target.name };
  let out: AgentWorkflowRunOutput;
  if (checkpoint?.phase === "after_superstep") {
    log.info("omega.resume", { message: `resuming workflow at ${checkpoint.nextNodeIds.join(", ") || "output"}`, checkpoint: checkpoint.id });
    out = await runner.resume(workflow, { input }, { checkpoint });
  } else {
    if (checkpoint) await rm(checkpointPath, { force: true });
    // A finished pass's journal would replay its tool results; a target with open issues needs a real new pass.
    if (checkpoint?.phase === "finished") await rm(journalPath, { force: true });
    log.info("omega.start", { message: `workflow ${CREW_WORKFLOW_ID}` });
    out = await runner.run(workflow, { input });
  }
  if (out.status !== "succeeded") throw new Error(`Workflow for ${target.name} ${out.status}: ${failureOf(out)}`);
  log.info("omega.finished", { message: `${out.supersteps} supersteps`, output: out.output });
}

/** Stops the site and browser if the process is interrupted, so no server outlives the crew. */
function onInterrupt(log: Logger, cleanup: () => Promise<void>): () => void {
  const handler = (signal: NodeJS.Signals): void => {
    log.warn("run.interrupted", { message: `${signal}: stopping; the ledger holds all finished work` });
    void cleanup().finally(() => process.exit(130));
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}

async function openRun(config: CrewConfig, order: string[], options: RunOptions): Promise<RunContext> {
  const runId = chooseRunId(config.runsDir, (id) => isUnfinished(config.runsDir, id));
  const paths = runPaths(config.runsDir, runId);
  const ledger = await LedgerStore.open(paths.ledger, runId, now());
  const log = new Logger(paths.log, { agent: "crew" });
  if (ledger.resumed) {
    const message = resumeMessage(findResumePoint(ledger.snapshot(), order));
    await ledger.update((draft) => {
      draft.resumes.push({ at: now(), message });
      draft.endedAt = null;
    });
    log.info("run.resumed", { message, runId });
  } else log.info("run.started", { message: `run ${runId}: ${order.join(", ")}`, runId });
  return { config, paths, ledger, log, order, options, fixesLeft: options.maxFixes, usageLimited: false };
}

/** `crew run`: runs each selected target's workflow in turn. Returns the process exit code. */
export async function runCrew(config: CrewConfig, options: RunOptions): Promise<number> {
  const targets = selectTargets(config, options.target);
  const ctx = await openRun(config, targets.map((t) => t.name), options);
  let failures = 0;
  for (const target of targets) {
    const resources = new TargetResources(target, config.timeouts.serveReadyMs, ctx.log.child({ agent: "scout", target: target.name }));
    const detach = onInterrupt(ctx.log, () => resources.close());
    try {
      await runTarget(ctx, target, resources);
    } catch (error) {
      failures += 1;
      ctx.log.error("target.failed", { message: error instanceof Error ? error.message : String(error), target: target.name });
    } finally {
      detach();
      await resources.close();
    }
  }
  const snap = ctx.ledger.snapshot();
  if (ctx.order.every((name) => snap.targets[name]?.stage === "done")) {
    await ctx.ledger.update((draft) => {
      draft.endedAt = now();
    });
  }
  await writeReport(ctx.ledger, ctx.order, ctx.paths.report);
  ctx.log.info("run.finished", { message: `report: ${ctx.paths.report}`, failures });
  return failures === 0 ? 0 : 1;
}
