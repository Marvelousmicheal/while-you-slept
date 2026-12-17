import { config as loadDotenv } from "dotenv";
import { crewConfigSchema, type CrewConfig, type TargetConfig } from "./schema.js";
import rawConfig from "../../crew.config.js";

/** Loads `.env` (if present) and returns the validated crew config. */
export function loadConfig(): CrewConfig {
  loadDotenv({ quiet: true });
  return crewConfigSchema.parse(rawConfig);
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
