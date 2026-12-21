import type { Logger } from "../log/logger.js";
import type { ChildRecord } from "../util/children.js";
import { formatDuration } from "../util/time.js";

export const CLOCK_HEARTBEAT_MS = 30_000;
export const CLOCK_JUMP_MS = 2 * 60_000;

export class ClockJumpDetector {
  constructor(private last: number) {}

  /** The gap since the last heartbeat when it is a jump, in either direction. */
  beat(now: number): number | null {
    const gap = now - this.last;
    this.last = now;
    return Math.abs(gap) > CLOCK_JUMP_MS ? gap : null;
  }
}

function logJump(log: Logger, gapMs: number, inFlight: readonly ChildRecord[]): void {
  const direction = gapMs < 0 ? "back" : "forward";
  const suspects = inFlight.map((child) => child.command);
  const note = suspects.length > 0 ? `; suspect until its timeout decides: ${suspects.join(", ")}` : "";
  log.warn("run.clock_jump", { message: `the clock went ${direction} ${formatDuration(Math.abs(gapMs))} between two heartbeats${note}`, gapMs, suspects });
}

/** A sleeping machine runs no timers, so a late heartbeat shows it slept. Nothing is killed here. */
export function watchClock(log: Logger, inFlight: () => readonly ChildRecord[]): () => void {
  const detector = new ClockJumpDetector(Date.now());
  const timer = setInterval(() => {
    const gap = detector.beat(Date.now());
    if (gap !== null) logJump(log, gap, inFlight());
  }, CLOCK_HEARTBEAT_MS);
  timer.unref();
  return () => clearInterval(timer);
}
