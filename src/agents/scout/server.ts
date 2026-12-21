import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sirv from "sirv";
import type { TargetConfig } from "../../config/schema.js";
import type { Logger } from "../../log/logger.js";
import type { OutputFile } from "../../log/outputFile.js";
import { killTree, pipeLines, spawnShell } from "../../util/exec.js";
import { sleep } from "../../util/time.js";

export interface RunningSite {
  baseUrl: string;
  stop(): Promise<void>;
}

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

interface StartedServer {
  name: string;
  child?: ChildProcess;
  tail: string[];
  stop(signal?: NodeJS.Signals): Promise<void>;
}

async function startServer(target: TargetConfig, output: OutputFile): Promise<StartedServer> {
  const { serve } = target;
  if (serve.kind === "static") {
    const server = await serveStatic(join(target.folder, serve.dir), target.port, serve.spaFallback);
    return { name: `static ${serve.dir}`, tail: [], stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }
  output.section(`server: ${serve.command}`);
  const child = spawnShell(serve.command, { cwd: target.folder, env: { PORT: String(target.port), ...target.env } });
  const tail: string[] = [];
  pipeLines(child, tail, output.line);
  return { name: serve.command, child, tail, stop: (signal) => killTree(child, signal) };
}

export async function startSite(target: TargetConfig, readyMs: number, log: Logger, output: OutputFile): Promise<RunningSite> {
  const server = await startServer(target, output);
  const { name, child, tail } = server;
  log.info("server.started", { message: `${name} on ${target.baseUrl}`, pid: child?.pid });
  try {
    await waitForUrl(target.baseUrl, readyMs, child);
  } catch (error) {
    log.error("server.not_ready", { message: `${error instanceof Error ? error.message : String(error)}; full output in ${output.path}`, output: tail });
    await server.stop("SIGKILL");
    throw error;
  }
  return {
    baseUrl: target.baseUrl,
    stop: async () => {
      await server.stop();
      log.info("server.stopped", { message: `${name} on ${target.baseUrl}` });
    },
  };
}
