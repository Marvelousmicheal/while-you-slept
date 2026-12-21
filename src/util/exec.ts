import { spawn, type ChildProcess } from "node:child_process";
import treeKill from "tree-kill";

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
}

export interface ExecResult {
  code: number | null;
  timedOut: boolean;
  tail: string[];
}

/** Runs a shell command; tests replace it with a fake. */
export type CommandRunner = (command: string, options: ExecOptions) => Promise<ExecResult>;

/** The last lines of output kept in memory; a failure puts them in the activity log. */
export const TAIL_LINES = 20;

/** Its own process group, so `killTree` stops everything the command started. */
export function spawnShell(command: string, options: Omit<ExecOptions, "timeoutMs">): ChildProcess {
  return spawn(command, {
    cwd: options.cwd,
    shell: true,
    detached: process.platform !== "win32",
    env: { ...process.env, CI: "true", BROWSER: "none", ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function killTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => treeKill(pid, signal, () => resolve()));
}

export function pipeLines(
  child: ChildProcess,
  tail: string[],
  onLine?: (line: string, stream: "stdout" | "stderr") => void,
): void {
  for (const stream of ["stdout", "stderr"] as const) {
    let buffered = "";
    const keep = (line: string): void => {
      if (line.trim() === "") return;
      tail.push(line);
      if (tail.length > TAIL_LINES) tail.shift();
      onLine?.(line, stream);
    };
    child[stream]?.setEncoding("utf8");
    child[stream]?.on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? "";
      lines.forEach(keep);
    });
    child[stream]?.on("end", () => keep(buffered));
  }
}

export function runCommand(command: string, options: ExecOptions): Promise<ExecResult> {
  const child = spawnShell(command, options);
  const tail: string[] = [];
  pipeLines(child, tail, options.onLine);
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void killTree(child, "SIGKILL");
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, tail });
    });
  });
}
