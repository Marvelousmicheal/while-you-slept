import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LedgerStore } from "../src/ledger/store.js";
import { Logger } from "../src/log/logger.js";
import { hoursFrom, nextClockTime } from "../src/run/deadline.js";
import { decideWait, RESET_MARGIN_MS, resumeWait, waitForReset, WAIT_HEARTBEAT_MS, type Clock, type UsageWaitDeps } from "../src/run/usageWait.js";
import { tempDir } from "./helpers.js";

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 20, 10, 1).getTime();
const at = (minutes: number): string => new Date(NOW + minutes * MINUTE).toISOString();

class FakeClock implements Clock {
  time = NOW;
  longestSleep = 0;
  /** Throws after this many sleeps, as a killed process would stop. */
  killAfter = Infinity;
  private sleeps = 0;

  now(): number {
    return this.time;
  }

  sleep(ms: number): Promise<void> {
    this.sleeps += 1;
    if (this.sleeps > this.killAfter) return Promise.reject(new Error("killed"));
    this.longestSleep = Math.max(this.longestSleep, ms);
    this.time += ms;
    return Promise.resolve();
  }
}

interface Harness {
  clock: FakeClock;
  deps: UsageWaitDeps;
  reportFile: string;
  events: () => { event: string; resetsAt?: string; message?: string }[];
}

async function harness(resetsAt: string | null, overrides: Partial<UsageWaitDeps> = {}): Promise<Harness> {
  const dir = tempDir();
  const [logFile, reportFile] = [join(dir, "log.jsonl"), join(dir, "report.md")];
  const ledger = await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", at(0));
  await ledger.update((draft) => {
    draft.usageLimit = { hitAt: at(0), resetsAt, waitingUntil: null };
  });
  const clock = new FakeClock();
  const writeReport = (): Promise<void> => Promise.resolve(writeFileSync(reportFile, "report"));
  return {
    clock,
    reportFile,
    deps: { enabled: true, ledger, log: new Logger(logFile, {}, false), clock, writeReport, ...overrides },
    events: () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { event: string }) : []),
  };
}

describe("decideWait", () => {
  it("waits until the reset plus the margin when the run has no end or ends later", () => {
    const until = NOW + 239 * MINUTE + RESET_MARGIN_MS;
    expect(decideWait({ resetsAt: at(239), now: NOW })).toEqual({ wait: true, until });
    expect(decideWait({ resetsAt: at(239), now: NOW, endsAt: NOW + 360 * MINUTE })).toEqual({ wait: true, until });
  });

  it("does not wait when the reset is after the run's end, or too close to it to do anything", () => {
    for (const end of [120, 239, 240]) {
      expect(decideWait({ resetsAt: at(239), now: NOW, endsAt: NOW + end * MINUTE })).toMatchObject({ wait: false });
    }
  });

  it("does not wait without a reset time", () => {
    expect(decideWait({ resetsAt: null, now: NOW })).toEqual({ wait: false, reason: "Tirion gave no reset time" });
  });

  it("still pauses for the margin when the reset has already passed", () => {
    expect(decideWait({ resetsAt: at(-5), now: NOW })).toEqual({ wait: true, until: NOW + RESET_MARGIN_MS });
  });
});

describe("waitForReset", () => {
  it("writes the report, sleeps in short steps with a heartbeat every 10 minutes, then goes on", async () => {
    const h = await harness(at(33));
    expect(await waitForReset(h.deps)).toBe(true);
    expect(h.clock.time).toBe(NOW + 35 * MINUTE);
    expect(h.clock.longestSleep).toBeLessThanOrEqual(MINUTE);
    expect(WAIT_HEARTBEAT_MS).toBe(10 * MINUTE);
    expect(h.events().map((e) => e.event)).toEqual(["run.waiting", "run.waiting", "run.waiting", "run.waiting", "run.wait_over"]);
    expect(h.events()[0]).toMatchObject({ resetsAt: at(33), message: expect.stringContaining("10:34") as unknown });
    expect(existsSync(h.reportFile)).toBe(true);
    expect(h.deps.ledger.snapshot().usageLimit).toMatchObject({ resetsAt: at(33), waitingUntil: null });
  });

  it("does not sleep when it is off", async () => {
    const h = await harness(at(33), { enabled: false });
    expect(await waitForReset(h.deps)).toBe(false);
    expect(h.clock.time).toBe(NOW);
    expect(h.events()).toEqual([]);
  });

  it("logs why it does not wait when the reset is after the run's end", async () => {
    const h = await harness(at(33), { endsAt: NOW + 20 * MINUTE });
    expect(await waitForReset(h.deps)).toBe(false);
    expect(h.clock.time).toBe(NOW);
    expect(h.events()).toMatchObject([{ event: "run.not_waiting", resetsAt: at(33) }]);
  });
});

describe("resumeWait", () => {
  async function killedWhileWaiting(): Promise<Harness> {
    const h = await harness(at(33));
    h.clock.killAfter = 4;
    await expect(waitForReset(h.deps)).rejects.toThrow("killed");
    expect(h.deps.ledger.snapshot().usageLimit?.waitingUntil).toBe(at(35));
    h.clock.killAfter = Infinity;
    return h;
  }

  it("goes back to waiting after a restart, until the same time", async () => {
    const h = await killedWhileWaiting();
    await resumeWait(h.deps);
    expect(h.clock.time).toBe(NOW + 35 * MINUTE);
    expect(h.deps.ledger.snapshot().usageLimit?.waitingUntil).toBeNull();
  });

  it.each([{ enabled: false }, { endsAt: NOW + 20 * MINUTE }])("clears the wait without sleeping when restarted with %j", async (overrides) => {
    const h = await killedWhileWaiting();
    const before = h.clock.time;
    await resumeWait({ ...h.deps, ...overrides });
    expect(h.clock.time).toBe(before);
    expect(h.deps.ledger.snapshot().usageLimit?.waitingUntil).toBeNull();
  });

  it("does nothing when the run was not waiting", async () => {
    const h = await harness(at(33));
    await resumeWait(h.deps);
    expect(h.clock.time).toBe(NOW);
  });
});

describe("the run's end", () => {
  const evening = new Date(2026, 11, 20, 23, 30);

  it("takes the next time the clock shows --until", () => {
    expect(nextClockTime("23:45", evening)).toEqual(new Date(2026, 11, 20, 23, 45));
    expect(nextClockTime("07:00", evening)).toEqual(new Date(2026, 11, 21, 7, 0));
    expect(nextClockTime("23:30", evening)).toEqual(new Date(2026, 11, 21, 23, 30));
  });

  it("counts --hours from now", () => {
    expect(hoursFrom("1.5", evening)).toEqual(new Date(2026, 11, 21, 1, 0));
  });

  it("rejects other values", () => {
    for (const bad of ["24:00", "7", "07:60", "7am", ""]) expect(() => nextClockTime(bad, evening), bad).toThrow(/not a time/);
    for (const bad of ["0", "-1", "six", "", "Infinity"]) expect(() => hoursFrom(bad, evening), bad).toThrow(/number of hours/);
  });
});
