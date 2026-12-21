import { statfs } from "node:fs/promises";
import type { Logger } from "../log/logger.js";

const GB = 1024 ** 3;

export class LowDiskError extends Error {}

export type FreeDiskGb = (path: string) => Promise<number>;

export const freeDiskGb: FreeDiskGb = async (path) => {
  const { bavail, bsize } = await statfs(path);
  return (bavail * bsize) / GB;
};

export interface DiskCheck {
  target: string;
  folder: string;
  minGb: number;
  log: Logger;
  freeGb?: FreeDiskGb;
}

export async function assertFreeDisk({ target, folder, minGb, log, freeGb = freeDiskGb }: DiskCheck): Promise<void> {
  const free = await freeGb(folder);
  if (free >= minGb) return;
  const message = `only ${free.toFixed(1)} GB free on ${target}'s volume, below minFreeDiskGb (${minGb}); not building, skipping this turn`;
  log.error("target.low_disk", { message, target, freeGb: Number(free.toFixed(1)), minFreeDiskGb: minGb });
  throw new LowDiskError(message);
}
