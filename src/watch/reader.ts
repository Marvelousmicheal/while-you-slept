import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Ledger } from "../ledger/schema.js";
import type { RunPaths } from "../run/runDir.js";
import { completeLines, parseLogText, timelineMarker, type LogEntry, type TimelineMarker } from "./logEntries.js";
import { isImageFile } from "./safePath.js";
import { buildView, parseLedgerText, type DashboardView, type RunFiles } from "./view.js";

/** The most log bytes read in one pass, so a huge backlog is read in steps. */
const MAX_LOG_READ = 4 * 1024 * 1024;
/** Timeline markers kept from the whole log (the newest win). */
const MAX_MARKERS = 500;

async function statOf(path: string): Promise<{ size: number; mtimeMs: number } | undefined> {
  try {
    const info = await stat(path);
    return { size: info.size, mtimeMs: info.mtimeMs };
  } catch {
    return undefined;
  }
}

async function readBytes(path: string, position: number, length: number): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function listImages(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(isImageFile).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Screenshot file names per target folder under `screenshotsDir`. */
export async function listScreenshots(screenshotsDir: string): Promise<Record<string, string[]>> {
  let entries;
  try {
    entries = await readdir(screenshotsDir, { withFileTypes: true });
  } catch {
    return {};
  }
  const targets = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const lists = await Promise.all(targets.map((name) => listImages(join(screenshotsDir, name))));
  return Object.fromEntries(targets.map((name, i) => [name, lists[i] ?? []]));
}

/**
 * Reads one run folder without ever writing to it. Every read is a plain read-only open; a missing,
 * torn or invalid file leaves the last good state in place and is simply read again next time.
 */
export class RunReader {
  private ledger: Ledger | undefined;
  private ledgerStamp = "";
  private logOffset = 0;
  private files: RunFiles = { screenshots: {}, reportAvailable: false };
  private recentEntries: LogEntry[] = [];
  private markers: TimelineMarker[] = [];
  /** When log.jsonl last changed, as an ISO time; null until it exists. */
  logUpdatedAt: string | null = null;

  constructor(
    readonly paths: RunPaths,
    private readonly keepEntries = 300,
  ) {}

  /** Re-reads whatever changed and returns the log lines added since the last call. */
  async refresh(): Promise<LogEntry[]> {
    const [entries] = await Promise.all([this.readNewLogLines(), this.refreshLedger(), this.refreshFiles()]);
    this.recentEntries = [...this.recentEntries, ...entries].slice(-this.keepEntries);
    const markers = entries.map(timelineMarker).filter((m): m is TimelineMarker => m !== undefined);
    this.markers = [...this.markers, ...markers].slice(-MAX_MARKERS);
    return entries;
  }

  view(now: number = Date.now()): DashboardView {
    return buildView(this.paths.runId, this.ledger, this.files, { logUpdatedAt: this.logUpdatedAt, now, logMarkers: this.markers });
  }

  /** The newest log lines kept in memory, oldest first. */
  recent(): LogEntry[] {
    return [...this.recentEntries];
  }

  private async refreshLedger(): Promise<void> {
    const info = await statOf(this.paths.ledger);
    const stamp = info ? `${info.mtimeMs}:${info.size}` : "";
    if (!info || stamp === this.ledgerStamp) return;
    const parsed = parseLedgerText(await readFile(this.paths.ledger, "utf8").catch(() => ""));
    if (!parsed) return;
    this.ledger = parsed;
    this.ledgerStamp = stamp;
  }

  private async readNewLogLines(): Promise<LogEntry[]> {
    const info = await statOf(this.paths.log);
    if (!info) return [];
    this.logUpdatedAt = new Date(info.mtimeMs).toISOString();
    if (info.size < this.logOffset) {
      this.logOffset = 0;
      this.recentEntries = [];
      this.markers = [];
    }
    if (info.size === this.logOffset) return [];
    const length = Math.min(info.size - this.logOffset, MAX_LOG_READ);
    try {
      const { text, consumed } = completeLines(await readBytes(this.paths.log, this.logOffset, length));
      this.logOffset += consumed;
      return parseLogText(text);
    } catch {
      return [];
    }
  }

  private async refreshFiles(): Promise<void> {
    const [screenshots, report] = await Promise.all([listScreenshots(this.paths.screenshots), statOf(this.paths.report)]);
    this.files = { screenshots, reportAvailable: report !== undefined };
  }
}
