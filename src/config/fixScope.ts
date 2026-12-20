import type { CrewConfig, TargetConfig } from "./schema.js";

export interface FixScope {
  allowedPaths: string[];
  blockedPaths: string[];
  maxChangedFiles: number;
  maxChangedLines: number;
}

export const DEFAULT_MAX_CHANGED_FILES = 3;
export const DEFAULT_MAX_CHANGED_LINES = 80;

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

export const DEFAULT_BLOCKED_PATHS: readonly string[] = [
  "scripts/**",
  "config/**",
  ".github/**",
  "package.json",
  ...LOCKFILES,
  "*.config.*",
  "Dockerfile",
  "Procfile",
  "static.json",
  "/server.*",
];

const FILE_TOKEN = /^[\w@./-]*[\w-]\.[a-z][a-z0-9]*$/i;

/** Files a shell command names, such as `scripts/build.js` in `node scripts/build.js`. */
export function filesNamedBy(command: string): string[] {
  return command
    .split(/\s+/)
    .filter((token) => !token.startsWith("-") && !token.includes("://") && FILE_TOKEN.test(token))
    .map((token) => token.replace(/^\.\//, ""));
}

function commandFiles(target: TargetConfig): string[] {
  const serve = target.serve.kind === "command" ? target.serve.command : "";
  return [...filesNamedBy(target.build), ...filesNamedBy(serve)].map((file) => `/${file}`);
}

export function defaultAllowedPaths(target: TargetConfig): string[] {
  return [...new Set([...target.sourceDirs.map((dir) => `${dir.replace(/\/+$/, "")}/**`), "public/**"])];
}

export function defaultBlockedPaths(target: TargetConfig): string[] {
  return [...new Set([...DEFAULT_BLOCKED_PATHS, ...commandFiles(target)])];
}

/**
 * Each field comes from the target, else from the crew-wide `fixScope`, else from the defaults.
 * The target's generated paths are always blocked, since its build overwrites them.
 */
export function resolveFixScope(config: Pick<CrewConfig, "fixScope">, target: TargetConfig): FixScope {
  const own = target.fixScope;
  const crew = config.fixScope;
  const blocked = own.blockedPaths ?? crew.blockedPaths ?? defaultBlockedPaths(target);
  return {
    allowedPaths: own.allowedPaths ?? crew.allowedPaths ?? defaultAllowedPaths(target),
    blockedPaths: [...new Set([...blocked, ...target.generatedPaths])],
    maxChangedFiles: own.maxChangedFiles ?? crew.maxChangedFiles ?? DEFAULT_MAX_CHANGED_FILES,
    maxChangedLines: own.maxChangedLines ?? crew.maxChangedLines ?? DEFAULT_MAX_CHANGED_LINES,
  };
}
