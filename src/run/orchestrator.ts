import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
  type JsonObject,
} from "@future-agi/omega-core";
import { chromium, type Browser } from "playwright";
import { auditorHandoff, runAuditor } from "../agents/auditor/index.js";
import { fixGroup, runFixer, type FixerDeps, type FixerHandoff } from "../agents/fixer/index.js";
import { runTirionSubagent } from "../agents/fixer/tirion.js";
import { realChecks } from "../agents/gatekeeper/checks.js";
import { runGatekeeper, type GatekeeperDeps } from "../agents/gatekeeper/index.js";
import { pollSonar } from "../agents/gatekeeper/sonar.js";
import { runReporter, writeReport } from "../agents/reporter/index.js";
import { startSite, type RunningSite } from "../agents/scout/server.js";
import { runScout } from "../agents/scout/index.js";
import { selectTargets } from "../config/load.js";
import type { CrewConfig, TargetConfig, Timeouts } from "../config/schema.js";
import { findResumePoint, resumeMessage } from "../ledger/resume.js";
import type { TurnWorkflow } from "../ledger/schema.js";
import { LedgerStore } from "../ledger/store.js";
import { targetRecord } from "../ledger/transitions.js";
import { Logger } from "../log/logger.js";
import { OutputFile } from "../log/outputFile.js";
import { writeFileAtomic } from "../util/atomicWrite.js";
import { crewChildren } from "../util/children.js";
import { LowDiskError, assertFreeDisk } from "../util/disk.js";
import { runCommand } from "../util/exec.js";
import { fileRunner, type FileRunner } from "../util/runFile.js";
import { systemClock } from "../util/time.js";
import { settleWithin } from "../util/timeout.js";
import { watchClock } from "./clockJump.js";
import { CREW_WORKFLOW_IDS, crewTools, crewWorkflow, type CrewRoles } from "./crewWorkflow.js";
import { resolveCrewPrograms } from "./crewPrograms.js";
import { keepAwake } from "./keepAwake.js";
import { recoverFromCrash } from "./recover.js";
import { endWatch, keepWatch } from "./nightWatch.js";
import { runRounds, turnFolder, turnRunId, type RoundsResult, type Turn, type TurnOutcome } from "./rounds.js";
import { choosePlugTestRunId, chooseRunId, runPaths, type RunPaths } from "./runDir.js";
import { acquireRunLock } from "./runLock.js";
import { resumeWait, waitForReset, type UsageWaitDeps } from "./usageWait.js";

const now = (): string => new Date().toISOString();

export interface RunOptions {
  target?: string;
  maxFixes?: number;
  noPr: boolean;
  waitForReset?: boolean;
  endsAt?: Date;
  /** Set by the plug test, whose crews must all work in the folder it watches. */
  runId?: string;
}

export interface CrewResult {
  exitCode: number;
  runId: string;
}

interface RunContext {
  config: CrewConfig;
  paths: RunPaths;
  run: FileRunner;
  ledger: LedgerStore;
  log: Logger;
  order: string[];
  options: RunOptions;
}

interface TurnState {
  maxFixes: number;
  fixesUsed: number;
  usageLimited: boolean;
  lowDisk: boolean;
}

class TargetResources {
  private site?: Promise<RunningSite>;
  private chromium?: Promise<Browser>;

  constructor(
    private readonly target: TargetConfig,
    private readonly timeouts: Timeouts,
    private readonly log: Logger,
    private readonly output: OutputFile,
  ) {}

  async baseUrl(): Promise<string> {
    this.site ??= startSite(this.target, this.timeouts, this.log, this.output);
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
    this.chromium ??= chromium.launch({ headless: true, timeout: this.timeouts.browserMs });
    return this.chromium;
  }

  async close(): Promise<void> {
    const [site, browser] = [this.site, this.chromium];
    this.site = undefined;
    this.chromium = undefined;
    await Promise.allSettled([site?.then((s) => s.stop()), browser?.then((b) => settleWithin(b.close(), this.timeouts.browserMs))]);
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

function targetOutput(ctx: RunContext, target: TargetConfig): OutputFile {
  return OutputFile.forTarget(ctx.paths.servers, target.name);
}

function fixerDeps(ctx: RunContext, target: TargetConfig): FixerDeps {
  return {
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log: ctx.log.child({ agent: "fixer", target: target.name }),
    runDir: ctx.paths.dir,
    run: ctx.run,
    tirion: runTirionSubagent,
  };
}

async function fixer(ctx: RunContext, target: TargetConfig, turn: TurnState): Promise<FixerHandoff> {
  const handoff = await runFixer({ ...fixerDeps(ctx, target), maxFixes: turn.maxFixes });
  turn.fixesUsed += handoff.groupsReady + handoff.groupsFailed;
  if (handoff.usageLimited) turn.usageLimited = true;
  return handoff;
}

/** The turn remembers it, since Omega passes on only the text of a role's error. */
function diskCheck(ctx: RunContext, target: TargetConfig, log: Logger, turn: TurnState): () => Promise<void> {
  return async () => {
    try {
      await assertFreeDisk({ target: target.name, folder: target.folder, minGb: ctx.config.minFreeDiskGb, log });
    } catch (error) {
      turn.lowDisk = error instanceof LowDiskError;
      throw error;
    }
  };
}

function gatekeeperDeps(ctx: RunContext, target: TargetConfig, resources: TargetResources, turn: TurnState): GatekeeperDeps {
  const log = ctx.log.child({ agent: "gatekeeper", target: target.name });
  const { gatekeeper } = ctx.config;
  return {
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log,
    run: ctx.run,
    noPr: ctx.options.noPr,
    checks: realChecks({
      config: ctx.config, target, ledger: ctx.ledger, log, runDir: ctx.paths.dir, run: ctx.run, exec: runCommand, output: targetOutput(ctx, target),
      checkDisk: diskCheck(ctx, target, log, turn),
      restartSite: () => resources.restartSite(),
      browser: () => resources.browser(),
    }),
    refix: (group, reason) => fixGroup(fixerDeps(ctx, target), group, reason),
    sonar: (pullRequest) =>
      pollSonar({
        token: process.env.SONAR_TOKEN, projectKey: target.sonarProjectKey, pullRequest,
        timeoutMs: gatekeeper.sonarTimeoutMs, pollMs: gatekeeper.sonarPollMs, requestMs: gatekeeper.sonarRequestMs,
      }),
  };
}

function roles(ctx: RunContext, target: TargetConfig, resources: TargetResources, turn: TurnState): CrewRoles {
  const deps = (agent: string) => ({
    config: ctx.config,
    target,
    ledger: ctx.ledger,
    log: ctx.log.child({ agent, target: target.name }),
    run: ctx.run,
    exec: runCommand,
    output: targetOutput(ctx, target),
    checkDisk: diskCheck(ctx, target, ctx.log.child({ agent, target: target.name }), turn),
    ensureSite: () => resources.baseUrl(),
    browser: () => resources.browser(),
  });
  return {
    scout: () => runScout(deps("scout")),
    auditor: () => runAuditor({ ...deps("auditor"), runDir: ctx.paths.dir }),
    fixer: () => fixer(ctx, target, turn),
    gatekeeper: async () => {
      const handoff = await runGatekeeper(gatekeeperDeps(ctx, target, resources, turn));
      if (handoff.usageLimited) turn.usageLimited = true;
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

function turnInput(ctx: RunContext, target: string, workflow: TurnWorkflow): JsonObject {
  if (workflow === "full") return { target };
  return { target, handoff: JSON.parse(JSON.stringify(auditorHandoff(ctx.ledger.snapshot(), target))) as JsonObject };
}

/** Each turn has its own folder and journal run id, so a restart resumes only the turn that was running. */
async function runTurnWorkflow(ctx: RunContext, target: TargetConfig, turn: Turn, crewRoles: CrewRoles): Promise<void> {
  const log = ctx.log.child({ agent: "omega", target: target.name });
  const dir = join(ctx.paths.omega, turnFolder(target.name, turn.number));
  await mkdir(dir, { recursive: true });
  const checkpointPath = join(dir, "checkpoint.json");
  const checkpoint = readCheckpoint(checkpointPath);
  if (checkpoint?.phase === "finished") {
    log.info("omega.turn_finished", { message: `turn ${turn.number} finished before the restart` });
    return;
  }
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: crewTools(crewRoles, ctx.config.timeouts.stepMs, ctx.config.timeouts.fixStepMs) }),
    journal: { store: new FileOmegaDurableTaskJournalStore(join(dir, "journal.json")), runId: turnRunId(ctx.paths.runId, target.name, turn.number) },
    onEvent: eventHandler(log, checkpointPath),
  });
  const workflow = crewWorkflow(turn.workflow);
  const input = turnInput(ctx, target.name, turn.workflow);
  let out: AgentWorkflowRunOutput;
  if (checkpoint?.phase === "after_superstep") {
    log.info("omega.resume", { message: `resuming turn ${turn.number} at ${checkpoint.nextNodeIds.join(", ") || "output"}`, checkpoint: checkpoint.id });
    out = await runner.resume(workflow, { input }, { checkpoint });
  } else {
    log.info("omega.start", { message: `workflow ${CREW_WORKFLOW_IDS[turn.workflow]}, turn ${turn.number}` });
    out = await runner.run(workflow, { input });
  }
  if (out.status !== "succeeded") throw new Error(`Workflow for ${target.name} ${out.status}: ${failureOf(out)}`);
  log.info("omega.finished", { message: `${out.supersteps} supersteps`, output: out.output });
}

/** The server and browser are stopped after every turn, so the next target's turn starts with none running. */
async function runTurn(ctx: RunContext, target: TargetConfig, turn: Turn): Promise<TurnOutcome> {
  const state: TurnState = { maxFixes: turn.maxFixes, fixesUsed: 0, usageLimited: false, lowDisk: false };
  const log = ctx.log.child({ agent: "scout", target: target.name });
  const resources = new TargetResources(target, ctx.config.timeouts, log, targetOutput(ctx, target));
  const detach = onInterrupt(ctx.log, () => resources.close());
  try {
    await runTurnWorkflow(ctx, target, turn, roles(ctx, target, resources, state));
  } catch (error) {
    // Low disk skips only this turn: space may be back by the target's next one.
    if (!state.lowDisk) throw error;
  } finally {
    detach();
    await resources.close();
  }
  return { fixesUsed: state.fixesUsed, usageLimited: state.usageLimited };
}

/** So no server outlives the crew when the process is interrupted. */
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

function nextRunId(runsDir: string): string {
  return chooseRunId(runsDir, (id) => isUnfinished(runsDir, id));
}

export function plugTestRunId(runsDir: string): string {
  return choosePlugTestRunId(runsDir, (id) => isUnfinished(runsDir, id));
}

async function openRun(start: Omit<RunContext, "ledger">): Promise<RunContext> {
  const { paths, log, order } = start;
  const { runId } = paths;
  const ledger = await LedgerStore.open(paths.ledger, runId, now());
  if (ledger.resumed) {
    const message = resumeMessage(findResumePoint(ledger.snapshot(), order));
    await ledger.update((draft) => {
      draft.resumes.push({ at: now(), message });
      draft.endedAt = null;
    });
    log.info("run.resumed", { message, runId });
  } else log.info("run.started", { message: `run ${runId}: ${order.join(", ")}`, runId });
  // Every target gets a record up front, so the report and the dashboard show all of them from the start.
  await ledger.update((draft) => {
    for (const name of order) targetRecord(draft, name);
  });
  return { ...start, ledger };
}

function targetNamed(targets: readonly TargetConfig[], name: string): TargetConfig {
  const target = targets.find((t) => t.name === name);
  if (!target) throw new Error(`No target named ${name}`);
  return target;
}

function usageWaitDeps(ctx: RunContext): UsageWaitDeps {
  return {
    enabled: ctx.options.waitForReset ?? ctx.config.waitForReset,
    endsAt: ctx.options.endsAt?.getTime(),
    ledger: ctx.ledger,
    log: ctx.log,
    clock: systemClock,
    writeReport: () => writeReport(ctx.ledger, ctx.order, ctx.paths.report),
  };
}

/** The lock comes first: opening the ledger clears temp files that a crew still at work may be writing. */
export async function runCrew(config: CrewConfig, options: RunOptions): Promise<CrewResult> {
  const targets = selectTargets(config, options.target);
  const paths = runPaths(config.runsDir, options.runId ?? nextRunId(config.runsDir));
  const log = new Logger(paths.log, { agent: "crew" });
  const lock = acquireRunLock(paths.lock);
  process.once("exit", lock.release);
  const stopClock = watchClock(log, () => crewChildren.list());
  try {
    resolveCrewPrograms(targets, log);
    const run = fileRunner(config.timeouts);
    await recoverFromCrash({ paths, targets, crashed: lock.takenOverFrom, run, log });
    crewChildren.recordIn(paths.children);
    const ctx = await openRun({ config, paths, run, log, order: targets.map((t) => t.name), options });
    keepAwake(log);
    return { exitCode: await runAllRounds(ctx, targets), runId: paths.runId };
  } finally {
    stopClock();
    lock.release();
    process.off("exit", lock.release);
  }
}

async function runAllRounds(ctx: RunContext, targets: readonly TargetConfig[]): Promise<number> {
  const { config, options, ledger, log } = ctx;
  const waiting = usageWaitDeps(ctx);
  const { endsAt } = waiting;
  let progress: RoundsResult = { failed: [], fixesLeft: options.maxFixes };
  const work = async (): Promise<void> => {
    progress = await runRounds({
      ledger,
      log,
      order: ctx.order,
      fixesPerTurn: config.fixesPerTurn,
      maxFixes: progress.fixesLeft,
      noPr: options.noPr,
      runTurn: (turn) => runTurn(ctx, targetNamed(targets, turn.target), turn),
      waitForReset: () => waitForReset(waiting),
      timeUp: () => endsAt !== undefined && Date.now() >= endsAt,
      alreadyFailed: progress.failed,
    });
  };
  const retryTarget = (name: string): void => {
    progress.failed = progress.failed.filter((failed) => failed !== name);
  };
  await resumeWait(waiting);
  await work();
  if (endsAt !== undefined) await keepWatch({ endsAt, targets, ledger, log, run: ctx.run, clock: systemClock, work, retryTarget, writeReport: () => waiting.writeReport() });
  return finishRun(ctx, progress.failed.length);
}

async function finishRun(ctx: RunContext, failures: number): Promise<number> {
  await endWatch(ctx.ledger, now());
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
