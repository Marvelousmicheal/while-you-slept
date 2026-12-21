import type { LogEntry } from "../watch/logEntries.js";

export const REQUIRED_MOMENTS = ["audit", "tirion", "gatekeeper"] as const;
export type RequiredMoment = (typeof REQUIRED_MOMENTS)[number];
export type Moment = RequiredMoment | "random";

export const MOMENT_LABELS: Readonly<Record<Moment, string>> = {
  audit: "during the audit",
  tirion: "while Tirion was running",
  gatekeeper: "during the Gatekeeper's build or re-audit",
  random: "at a random moment",
};

interface KillWindow {
  opens: string;
  closes: string;
  /** Long enough for the step to be well under way. */
  delayMs: number;
}

const WINDOWS: Readonly<Record<RequiredMoment, KillWindow>> = {
  audit: { opens: "page.audited", closes: "audit.done", delayMs: 500 },
  tirion: { opens: "tirion.start", closes: "tirion.finished", delayMs: 5_000 },
  gatekeeper: { opens: "gate.build.start", closes: "gate.checked", delayMs: 3_000 },
};

const RUN_STARTED = new Set(["run.started", "run.resumed"]);
const RANDOM_LINES = 25;
const RANDOM_DELAY_MS = 3_000;

/** Chooses when to kill, from the log lines of the crew that is running now. */
export class KillPlanner {
  private readonly pending: Moment[];
  private readonly dueAt = new Map<Moment, number>();
  private linesUntilRandom = Infinity;

  constructor(extraKills: number, private readonly random: () => number) {
    this.pending = [...REQUIRED_MOMENTS, ...Array.from({ length: extraKills }, () => "random" as const)];
  }

  get missed(): readonly Moment[] {
    return this.pending;
  }

  startRun(): void {
    this.dueAt.clear();
    this.linesUntilRandom = Infinity;
  }

  observe(entry: LogEntry, now: number): void {
    for (const moment of REQUIRED_MOMENTS) this.watchWindow(moment, entry.event, now);
    // Counted from the run's first own line, so the kill before it always gets its resume line.
    if (RUN_STARTED.has(entry.event)) this.linesUntilRandom = 1 + Math.floor(this.random() * RANDOM_LINES);
    else this.linesUntilRandom -= 1;
    if (this.linesUntilRandom === 0 && this.pending.includes("random")) this.dueAt.set("random", now + this.random() * RANDOM_DELAY_MS);
  }

  private watchWindow(moment: RequiredMoment, event: string, now: number): void {
    const { opens, closes, delayMs } = WINDOWS[moment];
    if (event === closes) this.dueAt.delete(moment);
    if (event === opens && this.pending.includes(moment) && !this.dueAt.has(moment)) this.dueAt.set(moment, now + delayMs);
  }

  due(now: number): Moment | undefined {
    return [...this.dueAt].find(([, at]) => now >= at)?.[0];
  }

  killed(moment: Moment): void {
    this.pending.splice(this.pending.indexOf(moment), 1);
  }
}
