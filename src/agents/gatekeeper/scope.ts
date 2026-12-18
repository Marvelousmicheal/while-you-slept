import type { FixScope } from "../../config/fixScope.js";
import { firstMatch } from "../../util/glob.js";

export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
}

export type FileVerdict = "allowed" | "blocked" | "not_allowed";

export interface ScopedFile extends ChangedFile {
  verdict: FileVerdict;
}

export interface ScopeVerdict {
  ok: boolean;
  files: ScopedFile[];
  changedLines: number;
  problems: string[];
}

const VERDICT_LABEL: Readonly<Record<FileVerdict, string>> = {
  allowed: "allowed",
  blocked: "blocked",
  not_allowed: "not in the allowed paths",
};

/** Binary files show `-` for their line counts and count as no lines. */
export function parseNumstat(output: string): ChangedFile[] {
  return output
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((parts) => parts.length >= 3 && parts[2] !== "")
    .map(([added = "", removed = "", ...path]) => ({ path: path.join("\t"), added: Number(added) || 0, removed: Number(removed) || 0 }));
}

export function classifyPath(path: string, scope: Pick<FixScope, "allowedPaths" | "blockedPaths">): FileVerdict {
  if (firstMatch(path, scope.blockedPaths) !== null) return "blocked";
  return firstMatch(path, scope.allowedPaths) === null ? "not_allowed" : "allowed";
}

function outsideProblem(files: readonly ScopedFile[]): string[] {
  const outside = files.filter((file) => file.verdict !== "allowed");
  if (outside.length === 0) return [];
  const list = outside.map((file) => `${file.path} (${VERDICT_LABEL[file.verdict]})`).join(", ");
  return [`the fix needs changes outside the allowed files: ${list}`];
}

function limitProblems(fileCount: number, lines: number, scope: FixScope): string[] {
  const problems: string[] = [];
  if (fileCount > scope.maxChangedFiles) problems.push(`the fix changes ${fileCount} files; at most ${scope.maxChangedFiles} are allowed`);
  if (lines > scope.maxChangedLines) problems.push(`the fix changes ${lines} lines (added plus removed); at most ${scope.maxChangedLines} are allowed`);
  return problems;
}

export function checkScope(changed: readonly ChangedFile[], scope: FixScope): ScopeVerdict {
  const files = changed.map((file) => ({ ...file, verdict: classifyPath(file.path, scope) }));
  const changedLines = files.reduce((sum, file) => sum + file.added + file.removed, 0);
  const problems = [...outsideProblem(files), ...limitProblems(files.length, changedLines, scope)];
  return { ok: problems.length === 0, files, changedLines, problems };
}

export function scopeReason(verdict: ScopeVerdict): string {
  return verdict.problems.join("; ");
}
