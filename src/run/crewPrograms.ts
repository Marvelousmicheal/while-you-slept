import { TIRION } from "../agents/fixer/command.js";
import type { TargetConfig } from "../config/schema.js";
import type { Logger } from "../log/logger.js";
import { leadingProgram, programPath } from "../util/programs.js";

type TargetCommands = Pick<TargetConfig, "install" | "build" | "serve" | "testCommand">;

function targetPrograms({ install, build, serve, testCommand }: TargetCommands): string[] {
  const commands = [install, build, serve.kind === "command" ? serve.command : "", testCommand ?? ""];
  return commands.flatMap((command) => leadingProgram(command) ?? []);
}

/** Every later spawn uses the paths found here. */
export function resolveCrewPrograms(targets: readonly TargetCommands[], log: Logger): void {
  const names = [...new Set(["git", "gh", "ps", TIRION, ...targets.flatMap((target) => targetPrograms(target))])];
  const programs = Object.fromEntries(names.map((name) => [name, programPath(name)]));
  const missing = names.filter((name) => programs[name] === null);
  const found = names.filter((name) => programs[name] !== null).map((name) => `${name}: ${programs[name]}`);
  log.info("run.programs", { message: found.join(", "), programs });
  if (missing.length > 0) log.warn("run.programs_missing", { message: `no program on PATH for ${missing.join(", ")}`, missing });
}
