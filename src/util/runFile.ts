import { execFile } from "node:child_process";
import type { Timeouts } from "../config/schema.js";
import { KILL_GRACE_MS } from "./exec.js";
import { programPath } from "./programs.js";

export interface FileResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface FileOptions {
  cwd: string;
  timeoutMs?: number;
}

/** No shell, so arguments such as a PR body are never interpreted. */
export type FileRunner = (command: string, args: readonly string[], options: FileOptions) => Promise<FileResult>;

export type FileTimeouts = Pick<Timeouts, "gitMs" | "gitNetworkMs" | "ghMs">;

const GIT_NETWORK = new Set(["fetch", "push", "ls-remote"]);

export function fileTimeout(command: string, args: readonly string[], timeouts: FileTimeouts): number {
  if (command === "gh") return timeouts.ghMs;
  return command === "git" && GIT_NETWORK.has(args[0] ?? "") ? timeouts.gitNetworkMs : timeouts.gitMs;
}

export function fileRunner(timeouts: FileTimeouts): FileRunner {
  return (command, args, options) => runFile(command, args, { ...options, timeoutMs: options.timeoutMs ?? fileTimeout(command, args, timeouts) });
}

export const runFile = (command: string, args: readonly string[], options: Required<FileOptions>): Promise<FileResult> =>
  new Promise((resolve) => {
    const program = programPath(command);
    if (program === null) {
      resolve({ code: 127, stdout: "", stderr: `${command}: command not found`, timedOut: false });
      return;
    }
    const child = execFile(
      program,
      [...args],
      // SIGTERM first: git then removes its own lock files, which a SIGKILL would leave behind.
      { cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: 64 * 1024 * 1024, killSignal: "SIGTERM" },
      (error, stdout, stderr) => {
        clearTimeout(forceKill);
        const failure = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        const code = failure === null ? 0 : typeof failure.code === "number" ? failure.code : 1;
        const message = failure !== null && typeof failure.code === "string" ? failure.message : "";
        resolve({ code, stdout: String(stdout), stderr: `${String(stderr)}${message}`, timedOut: failure?.killed === true });
      },
    );
    const forceKill = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs + KILL_GRACE_MS);
  });

export async function mustRun(run: FileRunner, command: string, args: readonly string[], options: FileOptions): Promise<string> {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    const why = result.timedOut ? "timed out" : `exited with code ${result.code}`;
    throw new Error(`${command} ${args.join(" ")} ${why}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout.trim();
}
