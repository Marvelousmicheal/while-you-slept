import { execFile } from "node:child_process";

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

/** Runs a program with arguments (no shell); tests replace it with a fake. */
export type FileRunner = (command: string, args: readonly string[], options: FileOptions) => Promise<FileResult>;

const DEFAULT_TIMEOUT_MS = 2 * 60_000;

export const runFile: FileRunner = (command, args, options) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { cwd: options.cwd, timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, killSignal: "SIGKILL" },
      (error, stdout, stderr) => {
        const failure = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        const code = failure === null ? 0 : typeof failure.code === "number" ? failure.code : 1;
        const message = failure !== null && typeof failure.code === "string" ? failure.message : "";
        resolve({ code, stdout: String(stdout), stderr: `${String(stderr)}${message}`, timedOut: failure?.killed === true });
      },
    );
  });

/** The trimmed stdout of a run that must succeed. */
export async function mustRun(run: FileRunner, command: string, args: readonly string[], options: FileOptions): Promise<string> {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    const why = result.timedOut ? "timed out" : `exited with code ${result.code}`;
    throw new Error(`${command} ${args.join(" ")} ${why}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout.trim();
}
