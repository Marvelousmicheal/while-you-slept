import { config as loadDotenv } from "dotenv";
import { crewConfigSchema, type CrewConfig, type CrewConfigInput, type TargetConfig } from "./schema.js";
import rawConfig from "../../crew.config.js";

/** `CREW_FIXER_PROFILE` and `CREW_FIXER_MODEL` switch the Fixer's Tirion profile and model without editing the config. */
export function withEnvOverrides(input: CrewConfigInput, env: NodeJS.ProcessEnv): CrewConfigInput {
  const profile = env.CREW_FIXER_PROFILE?.trim();
  const model = env.CREW_FIXER_MODEL?.trim();
  return {
    ...input,
    fixer: {
      ...input.fixer,
      ...(profile ? { providerProfile: profile } : {}),
      ...(model ? { model } : {}),
    },
  };
}

export function parseConfig(input: CrewConfigInput, env: NodeJS.ProcessEnv = {}): CrewConfig {
  return crewConfigSchema.parse(withEnvOverrides(input, env));
}

/** Loads `.env` (if present) and returns the validated crew config. */
export function loadConfig(): CrewConfig {
  loadDotenv({ quiet: true });
  return parseConfig(rawConfig, process.env);
}

/** The enabled targets, or the one named target (enabled or not) when a name is given. */
export function selectTargets(config: CrewConfig, name?: string): TargetConfig[] {
  if (name === undefined) return config.targets.filter((t) => t.enabled);
  const target = config.targets.find((t) => t.name === name);
  if (!target) {
    const known = config.targets.map((t) => t.name).join(", ");
    throw new Error(`Unknown target "${name}". Known targets: ${known}`);
  }
  return [target];
}
