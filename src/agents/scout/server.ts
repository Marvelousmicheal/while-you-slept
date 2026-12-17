import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sirv from "sirv";
import type { TargetConfig } from "../../config/schema.js";
import type { Logger } from "../../log/logger.js";
import { killTree, pipeLines, spawnShell } from "../../util/exec.js";
import { sleep } from "../../util/time.js";

export interface RunningSite {
  baseUrl: string;
  stop(): Promise<void>;
}

/** Serves a build folder; with `spaFallback`, unknown paths get index.html as a single-page app host does. */
export function serveStatic(dir: string, port: number, spaFallback: boolean): Promise<Server> {
  const handler = sirv(dir, { single: spaFallback, dev: false, etag: true, extensions: ["html"] });
  const server = createServer((req, res) => {
    handler(req, res, () => {
      res.statusCode = 404;
      res.setHeader("content-type", "text/plain");
      res.end("Not found");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** Polls `url` until it answers 200 or the timeout passes. */
export async function waitForUrl(url: string, timeoutMs: number, child?: ChildProcess): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode} before ${url} answered`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(500);
  }
  throw new Error(`${url} was not ready after ${timeoutMs} ms (${lastError})`);
}

/** Starts the target's site as its config says and waits until its base URL answers. */
export async function startSite(target: TargetConfig, readyMs: number, log: Logger): Promise<RunningSite> {
  const { serve } = target;
  if (serve.kind === "static") {
    const server = await serveStatic(join(target.folder, serve.dir), target.port, serve.spaFallback);
    log.info("server.started", { message: `static ${serve.dir} on ${target.baseUrl}`, spaFallback: serve.spaFallback });
    await waitForUrl(target.baseUrl, readyMs);
    return {
      baseUrl: target.baseUrl,
      stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }
  const child = spawnShell(serve.command, { cwd: target.folder, env: { PORT: String(target.port), ...target.env } });
  const tail: string[] = [];
  pipeLines(child, tail, (line) => log.info("server.output", { line }));
  log.info("server.started", { message: `${serve.command} on ${target.baseUrl}`, pid: child.pid });
  try {
    await waitForUrl(target.baseUrl, readyMs, child);
  } catch (error) {
    await killTree(child, "SIGKILL");
    throw error;
  }
  return { baseUrl: target.baseUrl, stop: () => killTree(child) };
}
