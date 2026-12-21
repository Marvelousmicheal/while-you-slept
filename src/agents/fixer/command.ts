import type { FixerConfig } from "../../config/schema.js";
import type { SubagentOutcome } from "./tirion.js";

export interface FixerCommand {
  command: string;
  args: string[];
}

export const TIRION = "tirion";

/** The task travels in a file: its selectors and snippets hold `$`, backticks and brackets that Omega's sandbox refuses in argv. */
export function fixerCommand(fixer: Pick<FixerConfig, "providerProfile" | "model">, folder: string, taskFile: string): FixerCommand {
  return {
    command: TIRION,
    args: [
      "-C",
      folder,
      "--mode",
      "build",
      "--access",
      "workspace",
      "--build-provider-profile",
      fixer.providerProfile,
      "--build-base-model",
      fixer.model,
      "--prompt",
      `@${taskFile}`,
    ],
  };
}

const PLAIN_ARGUMENT = /^[A-Za-z0-9@._:/=+-]+$/;

/** Why the command must not launch, or undefined when every argument is plain enough for the sandbox's allowlist guard. */
export function unsafeArgumentReason(command: FixerCommand): string | undefined {
  const unsafe = command.args.find((arg) => !PLAIN_ARGUMENT.test(arg));
  if (unsafe === undefined) return undefined;
  return `crew error: refusing to launch ${command.command}: argument ${JSON.stringify(unsafe)} has characters outside A-Z a-z 0-9 @ . _ : / = + -`;
}

const LAUNCH_REFUSAL = [/Sandbox command is not in commandAllowlist/, /\bspawn \S+ ENOENT\b/, /command not found/i];

/** The subagent never started (the sandbox refused the command or it was not found), so no fix was tried. */
export function isLaunchRefusal(outcome: Pick<SubagentOutcome, "status" | "output">): boolean {
  return outcome.status === "failed" && LAUNCH_REFUSAL.some((pattern) => pattern.test(outcome.output));
}

const USAGE_LIMIT = [
  /usage limit/i,
  /limit (has been |was )?reached/i,
  /rate[ -]limit(ed)?/i,
  /quota (exceeded|reached|exhausted)/i,
  /too many requests/i,
  /out of (extra )?usage/i,
  /\b429\b/,
];

/** A usage or rate limit is not a failed fix: the group goes back to `assigned` for the next run. */
export function isUsageLimit(output: string): boolean {
  return USAGE_LIMIT.some((pattern) => pattern.test(output));
}

export function trimOutput(output: string, maxChars = 2_000): string {
  const text = output.trim();
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}
