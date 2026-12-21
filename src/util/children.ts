import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const childSchema = z.object({ pid: z.number().int().positive(), command: z.string(), startedAt: z.number() });
export type ChildRecord = z.infer<typeof childSchema>;

/** Children run in their own process groups, so they outlive a killed crew; this file lets the next start find them. */
export class ChildRegistry {
  private readonly running = new Map<number, ChildRecord>();
  private file: string | undefined;

  recordIn(file: string): void {
    this.file = file;
    this.save();
  }

  track(child: ChildProcess, command: string): void {
    const { pid } = child;
    if (pid === undefined) return;
    this.running.set(pid, { pid, command, startedAt: Date.now() });
    this.save();
    child.once("exit", () => {
      this.running.delete(pid);
      this.save();
    });
  }

  list(): ChildRecord[] {
    return [...this.running.values()];
  }

  private save(): void {
    if (this.file === undefined) return;
    try {
      writeFileSync(this.file, JSON.stringify(this.list()));
    } catch {
      // Runs in exit handlers, where a throw (such as a full disk) would end the crew; the list only matters after a crash.
    }
  }
}

export const crewChildren = new ChildRegistry();

/** A file torn by a crash names no child, the same as a missing one. */
export function readChildRecords(file: string): ChildRecord[] {
  try {
    return z.array(childSchema).parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return [];
  }
}
