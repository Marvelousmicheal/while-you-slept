import type { NightWatch } from "../ledger/schema.js";
import type { LedgerStore } from "../ledger/store.js";
import { localClock } from "../util/time.js";
import { patrolMains, patrolPrs, type PatrolDeps } from "./patrol.js";
import { HeartbeatSleeper } from "./usageWait.js";

export const PR_CHECK_MS = 30 * 60_000;
export const MAIN_CHECK_MS = 2 * 60 * 60_000;

export interface NightWatchDeps extends PatrolDeps {
  endsAt: number;
  writeReport(): Promise<void>;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** Never with a date, since a watch ends within a day. */
function clockText(ms: number): string {
  const date = new Date(ms);
  return localClock(date, date);
}

function openWatch(ledger: LedgerStore): NightWatch | null {
  const { watch } = ledger.snapshot();
  return watch?.endedAt === null ? watch : null;
}

async function updateWatch(ledger: LedgerStore, change: (watch: NightWatch) => void): Promise<void> {
  await ledger.update((draft) => {
    if (draft.watch) change(draft.watch);
  });
}

/** A watch that a kill cut off keeps its start and its next checks. */
async function startOrResume({ ledger, log, clock, endsAt }: NightWatchDeps): Promise<void> {
  const until = iso(endsAt);
  const message = `keeping watch until ${clockText(endsAt)}`;
  if (openWatch(ledger)) {
    await updateWatch(ledger, (watch) => {
      watch.until = until;
    });
    log.info("patrol.resumed", { message, until });
    return;
  }
  const now = clock.now();
  await ledger.update((draft) => {
    draft.watch = {
      since: iso(now), until, endedAt: null, nextPrCheckAt: iso(now + PR_CHECK_MS), nextMainCheckAt: iso(now + MAIN_CHECK_MS), prChecks: 0, mainChecks: 0, findings: [],
    };
  });
  log.info("patrol.started", { message, until });
}

/** The next time is saved only after a check, so a check cut off by a kill is made again. */
async function runDueChecks(deps: NightWatchDeps, { nextPrCheckAt, nextMainCheckAt }: NightWatch): Promise<void> {
  const { clock, ledger } = deps;
  const now = clock.now();
  if (now >= Date.parse(nextPrCheckAt)) {
    await patrolPrs(deps);
    await updateWatch(ledger, (watch) => {
      watch.prChecks += 1;
      watch.nextPrCheckAt = iso(clock.now() + PR_CHECK_MS);
    });
  }
  if (now >= Date.parse(nextMainCheckAt) && clock.now() < deps.endsAt) {
    await patrolMains(deps);
    await updateWatch(ledger, (watch) => {
      watch.mainChecks += 1;
      watch.nextMainCheckAt = iso(clock.now() + MAIN_CHECK_MS);
    });
  }
}

/** Uses no Tirion by itself: only a check that finds work starts turns again. */
export async function keepWatch(deps: NightWatchDeps): Promise<void> {
  const { clock, endsAt, ledger, log } = deps;
  if (clock.now() >= endsAt) return;
  await startOrResume(deps);
  await deps.writeReport();
  const sleeper = new HeartbeatSleeper(clock);
  for (let watch = openWatch(ledger); watch; watch = openWatch(ledger)) {
    const next = Math.min(Date.parse(watch.nextPrCheckAt), Date.parse(watch.nextMainCheckAt));
    const message = next < endsAt ? `next check at ${clockText(next)}` : `no more checks before the end at ${clockText(endsAt)}`;
    await sleeper.sleepUntil(Math.min(next, endsAt), () => log.info("patrol.waiting", { message }));
    if (clock.now() >= endsAt) return;
    await runDueChecks(deps, watch);
  }
}

/** Also for a watch that an earlier start left open, when this one has no end time. */
export async function endWatch(ledger: LedgerStore, at: string): Promise<void> {
  if (!openWatch(ledger)) return;
  await updateWatch(ledger, (watch) => {
    watch.endedAt = at;
  });
}
