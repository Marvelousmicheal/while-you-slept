import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import type { FixerCommand } from "./command.js";

export interface SubagentOutcome {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  exitCode: number;
  output: string;
  durationMs: number;
}

export interface SubagentOptions {
  cwd: string;
  timeoutMs: number;
  task: string;
  onOutput: (chunk: string) => void;
}

export type TirionRunner = (command: FixerCommand, options: SubagentOptions) => Promise<SubagentOutcome>;

/**
 * Runs Tirion as an Omega CLI subagent: Omega enforces the timeout and kills a hung run, and the
 * result says whether it succeeded, failed, timed out or was cancelled.
 */
export const runTirionSubagent: TirionRunner = async (command, options) => {
  const sandbox = new LocalSandbox({
    mode: "local",
    root: options.cwd,
    // Tirion needs the user's environment (HOME, PATH, its own config) to find its provider profile.
    inheritEnv: true,
    network: "full",
    tempDirectory: "shared",
    commandAllowlist: [command.command],
    timeoutMs: options.timeoutMs,
  });
  const profile = createShellSubagentProfile({
    id: "tirion-fixer",
    name: "Tirion fixer",
    runtime: "code-agent",
    command: command.command,
    args: command.args,
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
  });
  const result = await new CommandSubagentRunner({ defaultTimeoutMs: options.timeoutMs }).run({
    task: options.task,
    profile,
    sandbox,
    stdin: "",
    timeoutMs: options.timeoutMs,
    onStdoutChunk: options.onOutput,
    onStderrChunk: options.onOutput,
  });
  return { status: result.status, exitCode: result.exitCode, output: `${result.stdout}\n${result.stderr}`, durationMs: result.durationMs };
};
