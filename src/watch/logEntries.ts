/** How the dashboard marks a log line: crew resumes and Omega handoffs stand out. */
export type LogHighlight = "resume" | "handoff" | null;

/** One `log.jsonl` line, reduced to what the dashboard shows. */
export interface LogEntry {
  ts: string;
  level: string;
  agent: string;
  target: string | null;
  event: string;
  message: string;
  highlight: LogHighlight;
}

/** A point on the night timeline: a target stage change, a crew resume or an Omega handoff. */
export interface TimelineMarker {
  at: string;
  kind: "stage" | "resume" | "handoff";
  target: string | null;
  label: string;
}

/** Log events that mark a target stage change; start, finish and resumes come from the ledger. */
const STAGE_EVENTS: Readonly<Record<string, string>> = {
  "scout.done": "Scouted",
  "audit.done": "Audited",
  "target.failed": "Failed",
};
/** Omega's own input and output nodes are not role handoffs. */
const NOT_HANDOFFS = new Set(["input finished", "output finished"]);

/** Long messages (stack traces, browser logs) are cut to keep the page light. */
export const MAX_MESSAGE_LENGTH = 400;

const RESUME_EVENTS = new Set(["run.resumed", "omega.resume"]);
const NEWLINE = 0x0a;

export function highlightOf(event: string): LogHighlight {
  if (RESUME_EVENTS.has(event)) return "resume";
  return event === "omega.handoff" ? "handoff" : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function shorten(message: string): string {
  return message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : message;
}

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Parses one log line; undefined for a torn or foreign line. */
export function parseLogLine(line: string): LogEntry | undefined {
  const record = parseJsonObject(line);
  const ts = text(record?.ts);
  const event = text(record?.event);
  if (!record || !ts || !event) return undefined;
  return {
    ts,
    level: text(record.level) ?? "info",
    agent: text(record.agent) ?? "crew",
    target: text(record.target),
    event,
    message: shorten(text(record.message) ?? ""),
    highlight: highlightOf(event),
  };
}

/** The timeline marker a log entry stands for, if any. */
export function timelineMarker(entry: LogEntry): TimelineMarker | undefined {
  const stage = STAGE_EVENTS[entry.event];
  if (stage) return { at: entry.ts, kind: "stage", target: entry.target, label: stage };
  if (entry.highlight !== "handoff" || NOT_HANDOFFS.has(entry.message)) return undefined;
  return { at: entry.ts, kind: "handoff", target: entry.target, label: `Handoff: ${entry.message}` };
}

/** Parses newline-separated log text, skipping blank and unreadable lines. */
export function parseLogText(chunk: string): LogEntry[] {
  return chunk
    .split("\n")
    .map(parseLogLine)
    .filter((entry): entry is LogEntry => entry !== undefined);
}

/**
 * Splits bytes read from the log at the last newline. Only complete lines are used, so a line the
 * crew is still writing (or a multi-byte character cut in half) is read again on the next pass.
 */
export function completeLines(bytes: Uint8Array): { text: string; consumed: number } {
  const consumed = bytes.lastIndexOf(NEWLINE) + 1;
  return { text: Buffer.from(bytes.subarray(0, consumed)).toString("utf8"), consumed };
}
