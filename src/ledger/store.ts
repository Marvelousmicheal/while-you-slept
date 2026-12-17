import { mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "../util/atomicWrite.js";
import { ledgerSchema, type Ledger } from "./schema.js";

export function newLedger(runId: string, startedAt: string): Ledger {
  return { version: 1, runId, startedAt, endedAt: null, resumes: [], targets: {}, issues: [] };
}

/** Reads and validates a ledger file; undefined when the file does not exist. */
export async function readLedger(path: string): Promise<Ledger | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = ledgerSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`Ledger ${path} is invalid: ${parsed.error.message}`);
  return parsed.data;
}

/** Removes temp files a crash mid-write left behind; the renamed ledger is always the last good one. */
export async function removeStaleTempFiles(path: string): Promise<string[]> {
  const dir = dirname(path);
  const prefix = `.${basename(path)}.tmp-`;
  const stale = (await readdir(dir)).filter((name) => name.startsWith(prefix));
  await Promise.all(stale.map((name) => unlink(join(dir, name))));
  return stale;
}

/**
 * The ledger on disk and in memory. Every change goes through `update`, which applies the change to a
 * copy, validates it and writes it atomically. Writes are queued, so they land one at a time, in order.
 */
export class LedgerStore {
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    readonly path: string,
    private current: Ledger,
    readonly resumed: boolean,
  ) {}

  /** Opens the ledger at `path`, creating it when absent. */
  static async open(path: string, runId: string, now: string): Promise<LedgerStore> {
    await mkdir(dirname(path), { recursive: true });
    await removeStaleTempFiles(path);
    const existing = await readLedger(path);
    const store = new LedgerStore(path, existing ?? newLedger(runId, now), existing !== undefined);
    if (!existing) await store.update(() => undefined);
    return store;
  }

  /** A deep copy of the current ledger. */
  snapshot(): Ledger {
    return structuredClone(this.current);
  }

  /** Applies `change` to a copy of the ledger, validates it and saves it. Resolves once it is on disk. */
  update(change: (draft: Ledger) => void): Promise<Ledger> {
    const run = async (): Promise<Ledger> => {
      const draft = structuredClone(this.current);
      change(draft);
      const valid = ledgerSchema.parse(draft);
      await writeFileAtomic(this.path, `${JSON.stringify(valid, null, 2)}\n`);
      this.current = valid;
      return structuredClone(valid);
    };
    const result = this.queue.then(run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
