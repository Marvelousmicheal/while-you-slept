import { FIXABLE_STATES, groupIssues } from "../agents/fixer/group.js";
import type { Ledger, TurnWorkflow } from "../ledger/schema.js";
import type { LedgerStore } from "../ledger/store.js";
import { isHeld, reached } from "../ledger/transitions.js";
import type { Logger } from "../log/logger.js";

export interface Turn {
  round: number;
  target: string;
  number: number;
  workflow: TurnWorkflow;
  resumed: boolean;
  maxFixes: number;
}

export interface TurnOutcome {
  fixesUsed: number;
  usageLimited: boolean;
}

export interface RoundsDeps {
  ledger: LedgerStore;
  log: Logger;
  order: readonly string[];
  fixesPerTurn: number;
  maxFixes?: number;
  noPr: boolean;
  runTurn: (turn: Turn) => Promise<TurnOutcome>;
  waitForReset?: () => Promise<boolean>;
  timeUp?: () => boolean;
  /** Targets that failed in earlier rounds of this run. */
  alreadyFailed?: readonly string[];
}

export interface RoundsResult {
  failed: string[];
  /** Undefined without a limit. */
  fixesLeft?: number;
}

interface Budget {
  fixesLeft?: number;
  usageLimited: boolean;
  /** A round cut short by a usage limit may change nothing without being stalled. */
  waitedThisRound: boolean;
}

/** Each turn gets its own Omega journal, so a finished turn's tool results are never replayed as the next turn. */
export function turnRunId(runId: string, target: string, turn: number): string {
  return `${runId}:${target}:turn-${turn}`;
}

export function turnFolder(target: string, turn: number): string {
  return `${target}/turn-${turn}`;
}

function canFix(budget: Budget): boolean {
  return !budget.usageLimited && budget.fixesLeft !== 0;
}

function turnFixes(budget: Budget, fixesPerTurn: number): number {
  return canFix(budget) ? Math.min(fixesPerTurn, budget.fixesLeft ?? fixesPerTurn) : 0;
}

export function needsAudit(ledger: Ledger, target: string): boolean {
  const record = ledger.targets[target];
  return record === undefined || !reached(record, "audited");
}

/** Verifying needs no fix budget, but a held group waits for a run without `--no-pr`. */
function hasGroupsToVerify(ledger: Ledger, target: string, noPr: boolean): boolean {
  return groupIssues(ledger.issues, target, ["verifying"]).some((group) => !(noPr && group.issues.every((issue) => isHeld(issue))));
}

export function hasWork(ledger: Ledger, target: string, fixAllowed: boolean, noPr: boolean): boolean {
  if (ledger.targets[target]?.stage === "done") return false;
  if (needsAudit(ledger, target) || hasGroupsToVerify(ledger, target, noPr)) return true;
  return fixAllowed && groupIssues(ledger.issues, target, FIXABLE_STATES).length > 0;
}

function progressMark(ledger: Ledger): string {
  const targets = Object.values(ledger.targets).map((r) => [r.name, r.stage, r.pages.filter((p) => p.audited).length]);
  const issues = ledger.issues.map((i) => [i.id, i.state, i.attempts, i.prUrl]);
  return JSON.stringify([targets, issues]);
}

async function startRound(ledger: LedgerStore, resuming: boolean): Promise<number> {
  const { round } = ledger.snapshot().schedule;
  if (resuming && round > 0) return round;
  await ledger.update((draft) => {
    draft.schedule.round = round + 1;
    draft.schedule.finished = [];
  });
  return round + 1;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A turn started before a restart keeps its number and workflow, so it resumes its own checkpoint. */
function planTurn(ledger: Ledger, target: string): Pick<Turn, "number" | "workflow" | "resumed"> {
  const current = ledger.schedule.current;
  if (current?.target === target) return { number: current.turn, workflow: current.workflow, resumed: true };
  return { number: (ledger.schedule.turns[target] ?? 0) + 1, workflow: needsAudit(ledger, target) ? "full" : "fix", resumed: false };
}

async function handleUsageLimit(deps: RoundsDeps, budget: Budget): Promise<void> {
  budget.usageLimited = true;
  if (budget.fixesLeft === 0 || !(await deps.waitForReset?.())) return;
  budget.usageLimited = false;
  budget.waitedThisRound = true;
}

function isTimeUp(deps: RoundsDeps): boolean {
  if (!deps.timeUp?.()) return false;
  deps.log.info("run.time_up", { message: "the run's end has passed; no new turns" });
  return true;
}

async function takeTurn(deps: RoundsDeps, budget: Budget, failed: Set<string>, round: number, target: string): Promise<void> {
  const snap = deps.ledger.snapshot();
  if (!hasWork(snap, target, canFix(budget), deps.noPr)) {
    deps.log.info("turn.skipped", { message: `round ${round}: ${target} has no work left`, round, target });
    return;
  }
  const plan = planTurn(snap, target);
  await deps.ledger.update((draft) => {
    draft.schedule.current = { target, turn: plan.number, workflow: plan.workflow };
    draft.schedule.turns[target] = plan.number;
  });
  const turn: Turn = { round, target, ...plan, maxFixes: turnFixes(budget, deps.fixesPerTurn) };
  deps.log.info("turn.start", { message: `round ${round}: ${target}, turn ${plan.number} (${plan.workflow})`, ...turn });
  let usageLimited = false;
  try {
    const outcome = await deps.runTurn(turn);
    if (budget.fixesLeft !== undefined) budget.fixesLeft = Math.max(0, budget.fixesLeft - outcome.fixesUsed);
    usageLimited = outcome.usageLimited;
  } catch (error) {
    failed.add(target);
    deps.log.error("target.failed", { message: `${errorText(error)}; skipping ${target} for the rest of this run`, target, round, turn: plan.number });
  }
  await deps.ledger.update((draft) => {
    draft.schedule.current = null;
    draft.schedule.finished = [...new Set([...draft.schedule.finished, target])];
  });
  // Only once the turn is closed in the ledger, so a restart during the wait does not replay it.
  if (usageLimited) await handleUsageLimit(deps, budget);
}

export async function runRounds(deps: RoundsDeps): Promise<RoundsResult> {
  const budget: Budget = { fixesLeft: deps.maxFixes, usageLimited: false, waitedThisRound: false };
  const failed = new Set<string>(deps.alreadyFailed);
  const result = (): RoundsResult => ({ failed: [...failed], fixesLeft: budget.fixesLeft });
  let resuming = true;
  for (;;) {
    const eligible = deps.order.filter((t) => !failed.has(t) && hasWork(deps.ledger.snapshot(), t, canFix(budget), deps.noPr));
    if (eligible.length === 0 || isTimeUp(deps)) break;
    const round = await startRound(deps.ledger, resuming);
    resuming = false;
    const finished = deps.ledger.snapshot().schedule.finished;
    const queue = eligible.filter((t) => !finished.includes(t));
    if (queue.length === 0) continue;
    deps.log.info("round.start", { message: `round ${round}: ${queue.join(", ")}`, round, targets: queue });
    const before = progressMark(deps.ledger.snapshot());
    budget.waitedThisRound = false;
    for (const target of queue) {
      if (isTimeUp(deps)) return result();
      await takeTurn(deps, budget, failed, round, target);
    }
    if (!budget.waitedThisRound && progressMark(deps.ledger.snapshot()) === before) {
      deps.log.warn("round.stalled", { message: `round ${round} changed nothing; stopping`, round });
      break;
    }
  }
  return result();
}
