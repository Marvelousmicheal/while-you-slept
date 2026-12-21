import { spawn, type ChildProcess } from "node:child_process";
import type { Logger } from "../log/logger.js";

const CAFFEINATE = "/usr/bin/caffeinate";

export interface AwakeHost {
  platform: NodeJS.Platform;
  pid: number;
  spawn(command: string, args: string[]): ChildProcess;
}

const thisHost: AwakeHost = {
  platform: process.platform,
  pid: process.pid,
  spawn: (command, args) => spawn(command, args, { stdio: "ignore" }),
};

/** `-w` ends caffeinate with the crew, even a killed one, so it needs no timeout. */
export function keepAwake(log: Logger, host: AwakeHost = thisHost): void {
  if (host.platform !== "darwin") return;
  const child = host.spawn(CAFFEINATE, ["-i", "-w", String(host.pid)]);
  child.once("spawn", () => log.info("run.keep_awake", { message: "caffeinate keeps this Mac awake until the crew ends", pid: child.pid }));
  child.once("error", () => undefined);
  child.unref();
}
