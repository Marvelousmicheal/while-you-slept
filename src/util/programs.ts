import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";

const LOOKUP_MS = 10_000;
const LEADING_PROGRAM = /^[A-Za-z][\w.+-]*(?=\s|$)/;

const resolved = new Map<string, string | null>();

/** The shell's own lookup tells a program from a builtin such as `cd`, which macOS also ships as a file. */
function lookUp(name: string): string | null {
  try {
    const found = execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", name], { encoding: "utf8", timeout: LOOKUP_MS, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return isAbsolute(found) ? found : null;
  } catch {
    return null;
  }
}

/** Searches `PATH` once per name, so a later change to it never swaps the program. Null when there is no such program. */
export function programPath(name: string): string | null {
  if (isAbsolute(name)) return name;
  const known = resolved.get(name);
  if (known !== undefined) return known;
  const path = lookUp(name);
  resolved.set(name, path);
  return path;
}

export function leadingProgram(command: string): string | null {
  return LEADING_PROGRAM.exec(command)?.[0] ?? null;
}

/** A command that starts with a builtin, an assignment or a path of its own stays as it is. */
export function withProgramPath(command: string): string {
  const name = leadingProgram(command);
  const path = name === null ? null : programPath(name);
  if (name === null || path === null) return command;
  return `'${path.replaceAll("'", String.raw`'\''`)}'${command.slice(name.length)}`;
}
