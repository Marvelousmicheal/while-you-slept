import type { TargetConfig } from "../config/schema.js";
import type { Logger } from "../log/logger.js";
import { firstMatch } from "../util/glob.js";
import { changedTrackedFiles, restoreFromHead, type Git } from "./git.js";

/** Only changed files matching a listed glob are restored, so no other change in the tree is ever touched. */
export async function restoreGenerated(repo: Git, target: Pick<TargetConfig, "generatedPaths">, log: Logger): Promise<string[]> {
  if (target.generatedPaths.length === 0) return [];
  const files = (await changedTrackedFiles(repo)).filter((file) => firstMatch(file, target.generatedPaths) !== null);
  await restoreFromHead(repo, files);
  if (files.length > 0) log.info("generated.restored", { message: files.join(", "), files });
  return files;
}

/** Restores after the step whether it passed or failed, so a build never leaves the tree dirty. */
export async function withGeneratedRestored<T>(repo: Git, target: Pick<TargetConfig, "generatedPaths">, log: Logger, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } finally {
    await restoreGenerated(repo, target, log);
  }
}
