import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { programPath } from "../../util/programs.js";
import { withTimeout } from "../../util/timeout.js";
import type { FixerCommand } from "./command.js";

/** Omega stops Tirion at its timeout; this only ends the wait if Omega itself never answers. */
const RUNNER_SLACK_MS = 60_000;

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

/** Run through Omega so a hung run is killed at the timeout and recorded as `timed_out`. */
export const runTirionSubagent: TirionRunner = async (command, options) => {
  const program = programPath(command.command);
  if (program === null) return { status: "failed", exitCode: 127, output: `${command.command}: command not found`, durationMs: 0 };
  const sandbox = new LocalSandbox({
    mode: "local",
    root: options.cwd,
    // Tirion needs the user's environment (HOME, PATH, its own config) to find its provider profile.
    inheritEnv: true,
    network: "full",
    tempDirectory: "shared",
    commandAllowlist: [program],
    timeoutMs: options.timeoutMs,
  });
  const profile = createShellSubagentProfile({
    id: "tirion-fixer",
    name: "Tirion fixer",
    runtime: "code-agent",
    command: program,
    args: command.args,
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
  });
  const run = new CommandSubagentRunner({ defaultTimeoutMs: options.timeoutMs }).run({
    task: options.task,
    profile,
    sandbox,
    stdin: "",
    timeoutMs: options.timeoutMs,
    onStdoutChunk: options.onOutput,
    onStderrChunk: options.onOutput,
  });
  const result = await withTimeout(run, options.timeoutMs + RUNNER_SLACK_MS, "the Tirion runner");
  return { status: result.status, exitCode: result.exitCode, output: `${result.stdout}\n${result.stderr}`, durationMs: result.durationMs };
};
