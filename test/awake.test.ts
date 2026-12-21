import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/log/logger.js";
import { ClockJumpDetector, CLOCK_HEARTBEAT_MS, watchClock } from "../src/run/clockJump.js";
import { keepAwake } from "../src/run/keepAwake.js";
import { tempDir } from "./helpers.js";

const MINUTE = 60_000;

function logTo(): { log: Logger; lines: () => Record<string, unknown>[] } {
  const file = join(tempDir(), "log.jsonl");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : []);
  return { log: new Logger(file, {}, false), lines };
}

describe("ClockJumpDetector", () => {
  it("reports a gap above 2 minutes once, in either direction", () => {
    const detector = new ClockJumpDetector(0);
    expect(detector.beat(30_000)).toBeNull();
    expect(detector.beat(30_000 + 2 * MINUTE)).toBeNull();
    expect(detector.beat(63 * MINUTE)).toBe(60.5 * MINUTE);
    expect(detector.beat(63.5 * MINUTE)).toBeNull();
    expect(detector.beat(3.5 * MINUTE)).toBe(-60 * MINUTE);
  });
});

describe("watchClock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs the gap and the commands in flight, and kills nothing", () => {
    const { log, lines } = logTo();
    const stop = watchClock(log, () => [{ pid: 7, command: "npm run build", startedAt: 0 }]);
    vi.advanceTimersByTime(CLOCK_HEARTBEAT_MS * 5);
    expect(lines()).toEqual([]);
    vi.setSystemTime(Date.now() + 45 * MINUTE);
    vi.advanceTimersByTime(CLOCK_HEARTBEAT_MS);
    expect(lines()).toMatchObject([{ event: "run.clock_jump", gapMs: 45.5 * MINUTE, suspects: ["npm run build"] }]);
    expect(lines()[0]?.message).toContain("forward 45m 30s");
    stop();
    vi.setSystemTime(Date.now() + 45 * MINUTE);
    vi.advanceTimersByTime(CLOCK_HEARTBEAT_MS);
    expect(lines()).toHaveLength(1);
  });
});

describe("keepAwake", () => {
  function host(platform: NodeJS.Platform) {
    const calls: string[][] = [];
    const child = Object.assign(new EventEmitter(), { pid: 9, unref: () => undefined }) as unknown as ChildProcess;
    const spawn = (command: string, args: string[]): ChildProcess => {
      calls.push([command, ...args]);
      return child;
    };
    return { calls, child, host: { platform, pid: 42, spawn } };
  }

  it("runs caffeinate for as long as the crew lives and logs it", () => {
    const [mac, { log, lines }] = [host("darwin"), logTo()];
    keepAwake(log, mac.host);
    mac.child.emit("spawn");
    expect(mac.calls).toEqual([["/usr/bin/caffeinate", "-i", "-w", "42"]]);
    expect(lines()).toMatchObject([{ event: "run.keep_awake" }]);
  });

  it("skips quietly without caffeinate and on other systems", () => {
    const [mac, linux, { log, lines }] = [host("darwin"), host("linux"), logTo()];
    keepAwake(log, mac.host);
    mac.child.emit("error", new Error("spawn caffeinate ENOENT"));
    keepAwake(log, linux.host);
    expect(linux.calls).toEqual([]);
    expect(lines()).toEqual([]);
  });
});
