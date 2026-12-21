import { spawn, type ChildProcess } from "node:child_process";
import treeKill from "tree-kill";
import { crewChildren } from "./children.js";
import { withProgramPath } from "./programs.js";
import { settleWithin } from "./timeout.js";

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

export type CommandRunner = (command: string, options: ExecOptions) => Promise<ExecResult>;

export const TAIL_LINES = 20;
/** How long a killed command may hold on before it is killed harder or given up on. */
export const KILL_GRACE_MS = 5_000;

/** Its own process group, so everything the command started can be killed with it. */
export function spawnShell(command: string, options: Omit<ExecOptions, "timeoutMs">): ChildProcess {
  const child = spawn(withProgramPath(command), {
    cwd: options.cwd,
    shell: true,
    detached: process.platform !== "win32",
    env: { ...process.env, CI: "true", BROWSER: "none", ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  crewChildren.track(child, command);
  return child;
}

function hasExited(child: ChildProcess): boolean {
  return child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

/** tree-kill lists the children with `pgrep`, which has no timeout of its own. */
async function killTree(pid: number, signal: NodeJS.Signals): Promise<void> {
  await settleWithin(new Promise<void>((resolve) => treeKill(pid, signal, () => resolve())), KILL_GRACE_MS);
}

/** Asks first, then kills whatever is left after `graceMs`, so a stuck server never holds up the crew. */
export async function stopChild(child: ChildProcess, graceMs: number, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const { pid } = child;
  if (pid === undefined || hasExited(child)) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  await killTree(pid, signal);
  if (hasExited(child) || (await settleWithin(exited, graceMs))) return;
  killGroup(pid);
  await settleWithin(exited, graceMs);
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
      for (const line of lines) keep(line);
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
      // A process that left the group can hold the output open for ever, so the wait for `close` ends here too.
      void stopChild(child, KILL_GRACE_MS, "SIGKILL").then(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve({ code: null, timedOut, tail });
      });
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
