import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Ledger } from "../ledger/schema.js";
import type { RunPaths } from "../run/runDir.js";
import { completeLines, finishedAt, parseLogText, timelineMarker, type LogEntry, type TimelineMarker } from "./logEntries.js";
import { isImageFile } from "./safePath.js";
import { buildView, parseLedgerText, type DashboardView, type RunFiles } from "./view.js";

/** The most log bytes read in one pass, so a huge backlog is read in steps. */
const MAX_LOG_READ = 4 * 1024 * 1024;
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
    return (await readdir(dir)).filter((name) => isImageFile(name)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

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

/** Never writes to the run folder; a missing, torn or invalid file keeps the last good state and is read again next time. */
export class RunReader {
  private ledger: Ledger | undefined;
  private ledgerStamp = "";
  private logOffset = 0;
  private files: RunFiles = { screenshots: {}, reportAvailable: false };
  private recentEntries: LogEntry[] = [];
  private markers: TimelineMarker[] = [];
  private lastLogAt: string | null = null;
  private finishedAt: string | null = null;
  logUpdatedAt: string | null = null;

  constructor(
    readonly paths: RunPaths,
    private readonly keepEntries = 300,
  ) {}

  async refresh(): Promise<LogEntry[]> {
    const [entries] = await Promise.all([this.readNewLogLines(), this.refreshLedger(), this.refreshFiles()]);
    this.recentEntries = [...this.recentEntries, ...entries].slice(-this.keepEntries);
    this.lastLogAt = entries.at(-1)?.ts ?? this.lastLogAt;
    this.finishedAt = finishedAt(entries, this.finishedAt);
    const markers = entries.map((entry) => timelineMarker(entry)).filter((m): m is TimelineMarker => m !== undefined);
    this.markers = [...this.markers, ...markers].slice(-MAX_MARKERS);
    return entries;
  }

  view(now: number = Date.now()): DashboardView {
    const { logUpdatedAt, lastLogAt, finishedAt, markers: logMarkers } = this;
    return buildView(this.paths.runId, this.ledger, this.files, { logUpdatedAt, lastLogAt, finishedAt, now, logMarkers });
  }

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
      this.finishedAt = null;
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
