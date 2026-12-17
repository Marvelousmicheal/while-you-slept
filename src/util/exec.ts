import { spawn, type ChildProcess } from "node:child_process";
import treeKill from "tree-kill";

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** Receives each output line (stdout and stderr). */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
}

export interface ExecResult {
  code: number | null;
  timedOut: boolean;
  /** The last lines of output, for error messages. */
  tail: string[];
}

const TAIL_LINES = 30;

/** Starts a shell command in its own process group with the crew's environment additions. */
export function spawnShell(command: string, options: Omit<ExecOptions, "timeoutMs">): ChildProcess {
  return spawn(command, {
    cwd: options.cwd,
    shell: true,
    detached: process.platform !== "win32",
    env: { ...process.env, CI: "true", BROWSER: "none", ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Kills a process and everything it started. */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => treeKill(pid, signal, () => resolve()));
}

/** Forwards a stream to `onLine` one line at a time and keeps the last lines in `tail`. */
export function pipeLines(
  child: ChildProcess,
  tail: string[],
  onLine?: (line: string, stream: "stdout" | "stderr") => void,
): void {
  for (const stream of ["stdout", "stderr"] as const) {
    let buffered = "";
    child[stream]?.setEncoding("utf8");
    child[stream]?.on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim() === "") continue;
        tail.push(line);
        if (tail.length > TAIL_LINES) tail.shift();
        onLine?.(line, stream);
      }
    });
  }
}

/** Runs a shell command to completion, killing its process tree when it runs past the timeout. */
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
