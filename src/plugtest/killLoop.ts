import type { Ledger } from "../ledger/schema.js";
import type { Clock } from "../util/time.js";
import type { LogEntry } from "../watch/logEntries.js";
import { MOMENT_LABELS, type KillPlanner, type Moment } from "./planner.js";

export interface CrewProcess {
  /** Undefined while it runs; null when a signal ended it. */
  exitCode(): number | null | undefined;
  /** SIGKILL, resolved once it is gone. */
  kill(): Promise<void>;
}

export interface KillLoopDeps {
  startCrew(restarted: boolean): CrewProcess;
  /** Log lines written since the last call. */
  readNewEntries(): LogEntry[];
  readLedger(): Promise<Ledger | undefined>;
  planner: KillPlanner;
  clock: Clock;
  runTimeoutMs: number;
  say(message: string): void;
}

export interface KillRecord {
  at: string;
  moment: Moment;
  /** The last line the crew logged before it died. */
  step: string;
  resume: { at: string; message: string } | null;
}

export interface KillLoopResult {
  kills: KillRecord[];
  missed: readonly Moment[];
  /** One ledger after each kill, then the last one. */
  ledgers: Ledger[];
  exitCode: number | null;
  timedOut: boolean;
}

const POLL_MS = 100;

type RunEnd = { kind: "killed"; moment: Moment; at: string } | { kind: "exited"; exitCode: number | null } | { kind: "timed_out" };

class LogFollower {
  last: LogEntry | undefined;

  constructor(
    private readonly deps: KillLoopDeps,
    private readonly kills: KillRecord[],
  ) {}

  follow(): void {
    for (const entry of this.deps.readNewEntries()) {
      this.last = entry;
      this.deps.planner.observe(entry, this.deps.clock.now());
      const kill = this.kills.at(-1);
      if (entry.event === "run.resumed" && kill?.resume === null) kill.resume = { at: entry.ts, message: entry.message };
    }
  }

  step(): string {
    if (!this.last) return "nothing logged yet";
    const { agent, event, message } = this.last;
    return `${agent}: ${event} ${message}`.trim();
  }
}

async function superviseRun(deps: KillLoopDeps, crew: CrewProcess, log: LogFollower): Promise<RunEnd> {
  const { clock, planner } = deps;
  const giveUpAt = clock.now() + deps.runTimeoutMs;
  for (;;) {
    const exitCode = crew.exitCode();
    log.follow();
    if (exitCode !== undefined) return { kind: "exited", exitCode };
    const moment = planner.due(clock.now());
    if (moment !== undefined || clock.now() >= giveUpAt) {
      const at = new Date(clock.now()).toISOString();
      await crew.kill();
      log.follow();
      return moment === undefined ? { kind: "timed_out" } : { kind: "killed", moment, at };
    }
    await clock.sleep(POLL_MS);
  }
}

/** Kills and restarts the crew until every planned kill is done, or until a run ends by itself first. */
export async function killAndRestart(deps: KillLoopDeps): Promise<KillLoopResult> {
  const kills: KillRecord[] = [];
  const ledgers: Ledger[] = [];
  const log = new LogFollower(deps, kills);
  for (;;) {
    deps.planner.startRun();
    const end = await superviseRun(deps, deps.startCrew(kills.length > 0), log);
    const ledger = await deps.readLedger();
    if (ledger) ledgers.push(ledger);
    if (end.kind !== "killed") {
      return { kills, missed: [...deps.planner.missed], ledgers, exitCode: end.kind === "exited" ? end.exitCode : null, timedOut: end.kind === "timed_out" };
    }
    deps.planner.killed(end.moment);
    kills.push({ at: end.at, moment: end.moment, step: log.step(), resume: null });
    deps.say(`killed the crew ${MOMENT_LABELS[end.moment]} (${log.step()}); restarting it`);
  }
}
