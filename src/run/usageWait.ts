import type { UsageLimit } from "../ledger/schema.js";
import type { LedgerStore } from "../ledger/store.js";
import type { Logger } from "../log/logger.js";
import { localClock, type Clock } from "../util/time.js";

/** Slack after the reset, so the provider has surely renewed the allowance. */
export const RESET_MARGIN_MS = 2 * 60_000;
export const WAIT_HEARTBEAT_MS = 10 * 60_000;
/** Short, so a laptop that slept through the reset carries on soon after it wakes. */
const SLEEP_STEP_MS = 15_000;

export interface UsageWaitDeps {
  enabled: boolean;
  endsAt?: number;
  ledger: LedgerStore;
  log: Logger;
  clock: Clock;
  writeReport(): Promise<void>;
}

/** Sleeps in short steps, and beats at most once per `WAIT_HEARTBEAT_MS` over all of its sleeps, so the log shows the crew is alive. */
export class HeartbeatSleeper {
  private nextBeatAt = -Infinity;

  constructor(private readonly clock: Clock) {}

  async sleepUntil(until: number, beat: () => void): Promise<void> {
    const { clock } = this;
    while (clock.now() < until) {
      if (clock.now() >= this.nextBeatAt) {
        beat();
        this.nextBeatAt = clock.now() + WAIT_HEARTBEAT_MS;
      }
      await clock.sleep(Math.min(SLEEP_STEP_MS, until - clock.now()));
    }
  }
}

export type WaitDecision = { wait: true; until: number } | { wait: false; reason: string };

export function decideWait(input: { resetsAt: string | null; now: number; endsAt?: number }): WaitDecision {
  const { resetsAt, now, endsAt } = input;
  if (resetsAt === null) return { wait: false, reason: "Tirion gave no reset time" };
  // Counted from now when the reset has passed, so a limit that is still on is not retried in a tight loop.
  const until = Math.max(Date.parse(resetsAt), now) + RESET_MARGIN_MS;
  if (endsAt !== undefined && until >= endsAt) {
    return { wait: false, reason: `the limit resets at ${localClock(new Date(resetsAt))}, too late for the run's end at ${localClock(new Date(endsAt))}` };
  }
  return { wait: true, until };
}

async function setWaitingUntil(ledger: LedgerStore, until: number | null): Promise<void> {
  await ledger.update((draft) => {
    if (draft.usageLimit) draft.usageLimit.waitingUntil = until === null ? null : new Date(until).toISOString();
  });
}

async function sleepUntil(deps: UsageWaitDeps, limit: UsageLimit, until: number): Promise<void> {
  const { clock, log } = deps;
  const resetsAt = limit.resetsAt ?? new Date(until).toISOString();
  const message = `waiting for the usage limit to reset at ${localClock(new Date(resetsAt))}; carrying on at ${localClock(new Date(until))}`;
  await new HeartbeatSleeper(clock).sleepUntil(until, () => log.info("run.waiting", { message, resetsAt, until: new Date(until).toISOString() }));
  await setWaitingUntil(deps.ledger, null);
  log.info("run.wait_over", { message: "the usage limit has reset; carrying on" });
}

export async function waitForReset(deps: UsageWaitDeps): Promise<boolean> {
  const limit = deps.ledger.snapshot().usageLimit;
  if (!deps.enabled || !limit) return false;
  const decision = decideWait({ resetsAt: limit.resetsAt, now: deps.clock.now(), endsAt: deps.endsAt });
  if (!decision.wait) {
    deps.log.warn("run.not_waiting", { message: `no more fixes this run: ${decision.reason}`, resetsAt: limit.resetsAt });
    return false;
  }
  await setWaitingUntil(deps.ledger, decision.until);
  await deps.writeReport();
  await sleepUntil(deps, limit, decision.until);
  return true;
}

/** A run killed while waiting goes back to waiting, instead of spending a Tirion run on a limit it knows is on. */
export async function resumeWait(deps: UsageWaitDeps): Promise<void> {
  const limit = deps.ledger.snapshot().usageLimit;
  if (!limit?.waitingUntil) return;
  const until = Date.parse(limit.waitingUntil);
  const beforeEnd = deps.endsAt === undefined || until < deps.endsAt;
  if (deps.enabled && beforeEnd) await sleepUntil(deps, limit, until);
  else await setWaitingUntil(deps.ledger, null);
}
