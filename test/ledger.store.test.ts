import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LedgerStore, readLedger } from "../src/ledger/store.js";
import { upsertIssue } from "../src/ledger/transitions.js";
import { tempPathFor } from "../src/util/atomicWrite.js";
import { candidate, tempDir } from "./helpers.js";

const NOW = "2026-12-17T22:00:00.000Z";

describe("LedgerStore", () => {
  it("creates a valid ledger file on first open", async () => {
    const path = join(tempDir(), "run", "ledger.json");
    const store = await LedgerStore.open(path, "2026-12-17", NOW);
    expect(store.resumed).toBe(false);
    const onDisk = await readLedger(path);
    expect(onDisk?.runId).toBe("2026-12-17");
    expect(onDisk?.issues).toEqual([]);
  });

  it("reopens an existing ledger as a resume and keeps its contents", async () => {
    const path = join(tempDir(), "ledger.json");
    const first = await LedgerStore.open(path, "r1", NOW);
    await first.update((draft) => {
      upsertIssue(draft, candidate(), NOW);
    });
    const second = await LedgerStore.open(path, "ignored", NOW);
    expect(second.resumed).toBe(true);
    expect(second.snapshot().runId).toBe("r1");
    expect(second.snapshot().issues).toHaveLength(1);
  });

  it("leaves no temp file behind after a save", async () => {
    const dir = tempDir();
    const store = await LedgerStore.open(join(dir, "ledger.json"), "r1", NOW);
    await store.update((draft) => {
      draft.endedAt = NOW;
    });
    expect(readdirSync(dir)).toEqual(["ledger.json"]);
  });

  it("keeps the last good ledger when a crash left a half-written temp file", async () => {
    const dir = tempDir();
    const path = join(dir, "ledger.json");
    const store = await LedgerStore.open(path, "r1", NOW);
    await store.update((draft) => {
      upsertIssue(draft, candidate(), NOW);
    });
    // Simulate a kill between writing the temp file and renaming it.
    writeFileSync(tempPathFor(path), '{"version":1,"runId":"torn');
    const reopened = await LedgerStore.open(path, "r1", NOW);
    expect(reopened.snapshot().issues).toHaveLength(1);
    expect(existsSync(tempPathFor(path))).toBe(false);
  });

  it("serialises concurrent updates so none is lost", async () => {
    const path = join(tempDir(), "ledger.json");
    const store = await LedgerStore.open(path, "r1", NOW);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update((draft) => {
          upsertIssue(draft, candidate({ selector: `#el-${i}` }), NOW);
        }),
      ),
    );
    const onDisk = JSON.parse(readFileSync(path, "utf8")) as { issues: unknown[] };
    expect(onDisk.issues).toHaveLength(20);
  });

  it("rejects an update that would make the ledger invalid and keeps the old state", async () => {
    const path = join(tempDir(), "ledger.json");
    const store = await LedgerStore.open(path, "r1", NOW);
    await expect(
      store.update((draft) => {
        (draft as { version: number }).version = 2;
      }),
    ).rejects.toThrow();
    expect(store.snapshot().version).toBe(1);
    await store.update((draft) => {
      draft.endedAt = NOW;
    });
    expect((await readLedger(path))?.endedAt).toBe(NOW);
  });

  it("refuses to load a ledger with the wrong shape", async () => {
    const path = join(tempDir(), "ledger.json");
    writeFileSync(path, JSON.stringify({ version: 1, runId: "x" }));
    await expect(readLedger(path)).rejects.toThrow(/invalid/);
  });
});
