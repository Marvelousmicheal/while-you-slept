import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type LogLevel = "info" | "warn" | "error";
export type LogData = Record<string, unknown>;

export interface LogContext {
  agent?: string;
  target?: string;
}

/**
 * Appends one JSON line per event to `log.jsonl`. Writes are synchronous so the log is complete up to
 * the moment a process is killed. Optionally echoes a short line to the console.
 */
export class Logger {
  constructor(
    private readonly path: string,
    private readonly context: LogContext = {},
    private readonly echo: boolean = true,
  ) {
    mkdirSync(dirname(path), { recursive: true });
  }

  child(context: LogContext): Logger {
    return new Logger(this.path, { ...this.context, ...context }, this.echo);
  }

  info(event: string, data: LogData = {}): void {
    this.write("info", event, data);
  }

  warn(event: string, data: LogData = {}): void {
    this.write("warn", event, data);
  }

  error(event: string, data: LogData = {}): void {
    this.write("error", event, data);
  }

  private write(level: LogLevel, event: string, data: LogData): void {
    const line = { ts: new Date().toISOString(), level, ...this.context, event, ...data };
    appendFileSync(this.path, `${JSON.stringify(line)}\n`);
    if (this.echo) console.log(formatConsoleLine(line.ts, level, this.context, event, data));
  }
}

function formatConsoleLine(ts: string, level: LogLevel, context: LogContext, event: string, data: LogData): string {
  const who = [context.agent, context.target].filter(Boolean).join("@");
  const message = typeof data.message === "string" ? ` ${data.message}` : "";
  const mark = level === "info" ? "" : ` [${level}]`;
  return `${ts.slice(11, 19)}${mark} ${who ? `${who} ` : ""}${event}${message}`;
}
