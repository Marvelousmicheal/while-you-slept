import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isRunId, listRunIds, runPaths } from "../run/runDir.js";
import { RunReader } from "./reader.js";
import { createWatchServer } from "./server.js";
import { SseHub } from "./sse.js";
import { POLL_MS, watchRun } from "./watcher.js";

/** The dashboard only ever listens on the loopback interface. */
export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 4200;
const HEARTBEAT_MS = 25_000;

export interface WatchOptions {
  runsDir: string;
  runId?: string;
  port: number;
  pollMs?: number;
}

export interface RunningWatch {
  runId: string;
  url: string;
  close(): Promise<void>;
}

export function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65_535) throw new Error(`Invalid port "${value}": use a number from 1 to 65535`);
  return port;
}

/** The run to watch: the one asked for, else the newest run folder. */
export function chooseWatchRun(runsDir: string, runId?: string): string {
  if (runId === undefined) {
    const newest = listRunIds(runsDir)[0];
    if (!newest) throw new Error(`No runs in ${runsDir}/ yet. Start one with: pnpm crew run`);
    return newest;
  }
  if (!isRunId(runId)) throw new Error(`Invalid run id "${runId}": use YYYY-MM-DD`);
  if (!existsSync(runPaths(runsDir, runId).dir)) throw new Error(`No run folder ${runsDir}/${runId}`);
  return runId;
}

/**
 * Re-reads the run and pushes what changed: the whole view when it differs from the last one sent,
 * and new log lines. Calls that arrive while a pass is waiting share it, so bursts of events coalesce.
 */
export function createPublisher(reader: RunReader, hub: SseHub): () => Promise<void> {
  let lastState = "";
  let queued: Promise<void> = Promise.resolve();
  let waiting = false;
  const publish = async (): Promise<void> => {
    const entries = await reader.refresh();
    const view = reader.view();
    const state = JSON.stringify(view);
    if (state !== lastState) hub.broadcast("state", view);
    lastState = state;
    if (entries.length > 0) hub.broadcast("log", { reset: false, entries, logUpdatedAt: reader.logUpdatedAt });
  };
  return () => {
    if (waiting) return queued;
    waiting = true;
    queued = queued.then(() => {
      waiting = false;
      return publish();
    });
    queued = queued.catch(() => undefined);
    return queued;
  };
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/** `crew watch`: serves the live dashboard for one run on 127.0.0.1. */
export async function startWatch(options: WatchOptions): Promise<RunningWatch> {
  const runId = chooseWatchRun(options.runsDir, options.runId);
  const reader = new RunReader(runPaths(options.runsDir, runId));
  const hub = new SseHub();
  const update = createPublisher(reader, hub);
  await update();
  const server = createWatchServer({ reader, hub });
  await listen(server, options.port);
  const stopWatching = watchRun(reader.paths, () => void update(), options.pollMs ?? POLL_MS);
  const heartbeat = setInterval(() => hub.heartbeat(), HEARTBEAT_MS);
  return {
    runId,
    url: `http://${HOST}:${(server.address() as AddressInfo).port}/`,
    close: () => {
      stopWatching();
      clearInterval(heartbeat);
      hub.close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
