import type { FixerConfig } from "../../config/schema.js";

export interface FixerCommand {
  command: string;
  args: string[];
}

export const TIRION = "tirion";

export function fixerCommand(fixer: Pick<FixerConfig, "providerProfile" | "model">, folder: string, task: string): FixerCommand {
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
      task,
    ],
  };
}

const USAGE_LIMIT = [
  /usage limit/i,
  /limit (has been |was )?reached/i,
  /rate[ -]limit(ed)?/i,
  /quota (exceeded|reached)/i,
  /too many requests/i,
  /out of (extra )?usage/i,
  /\b429\b/,
];

/** True when Tirion's output says the provider refused for usage or rate limits, not because the fix failed. */
export function isUsageLimit(output: string): boolean {
  return USAGE_LIMIT.some((pattern) => pattern.test(output));
}

/** The end of a long output, for log.jsonl. */
export function trimOutput(output: string, maxChars = 2_000): string {
  const text = output.trim();
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}
