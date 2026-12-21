import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawConfig from "../crew.config.js";
import { ensureBuilt, runScout, type ScoutDeps } from "../src/agents/scout/index.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetStage } from "../src/ledger/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { advanceStage, targetRecord } from "../src/ledger/transitions.js";
import { Logger } from "../src/log/logger.js";
import { OutputFile } from "../src/log/outputFile.js";
import { BUILD_MARKER, readMarker } from "../src/vcs/buildMarker.js";
import { FakeRepo } from "./fakeRepo.js";
import { tempDir, testTarget } from "./helpers.js";

interface Setup {
  deps: ScoutDeps;
  repo: FakeRepo;
  folder: string;
  builds: string[];
  events: () => string[];
}

async function setup(buildCode = 0): Promise<Setup> {
  const dir = tempDir();
  const folder = join(dir, "site");
  mkdirSync(join(folder, "node_modules"), { recursive: true });
  const repo = new FakeRepo();
  const target = testTarget({ folder, buildOutput: "build" });
  const builds: string[] = [];
  const logFile = join(dir, "log.jsonl");
  const deps: ScoutDeps = {
    config: parseConfig(rawConfig),
    target,
    ledger: await LedgerStore.open(join(dir, "ledger.json"), "2026-12-18", "2026-12-18T01:00:00.000Z"),
    log: new Logger(logFile, {}, false),
    run: repo.run,
    exec: (command) => {
      builds.push(command);
      mkdirSync(join(folder, "build"), { recursive: true });
      return Promise.resolve({ code: buildCode, timedOut: false, tail: [] });
    },
    checkDisk: () => Promise.resolve(),
    output: new OutputFile(join(dir, "servers", "site.log")),
    ensureSite: () => Promise.resolve(target.baseUrl),
    browser: () => Promise.reject(new Error("no browser in unit tests")),
  };
  const events = (): string[] =>
    readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { event: string }).event);
  return { deps, repo, folder, builds, events };
}

function freshBuild(s: Setup, sha: string): void {
  mkdirSync(join(s.folder, "build"), { recursive: true });
  writeFileSync(join(s.folder, BUILD_MARKER), JSON.stringify({ sha, clean: true, builtAt: "t" }));
}

const repoOf = (s: Setup) => ({ run: s.repo.run, cwd: s.folder });

describe("ensureBuilt", () => {
  it("reuses a fresh build of main", async () => {
    const s = await setup();
    freshBuild(s, "sha0");
    expect(await ensureBuilt(s.deps)).toBe(false);
    expect(s.builds).toEqual([]);
    expect(s.events()).toContain("build.skipped");
  });

  it("rebuilds when build/ exists without a marker, and records main's sha", async () => {
    const s = await setup();
    mkdirSync(join(s.folder, "build"));
    expect(await ensureBuilt(s.deps)).toBe(true);
    expect(s.builds).toEqual([s.deps.target.build]);
    expect(s.events()).toContain("build.stale");
    expect(await readMarker(repoOf(s))).toMatchObject({ sha: "sha0", clean: true });
  });

  it("rebuilds a build left by a fix branch", async () => {
    const s = await setup();
    freshBuild(s, "sha-fix");
    expect(await ensureBuilt(s.deps)).toBe(true);
    expect(await readMarker(repoOf(s))).toMatchObject({ sha: "sha0" });
  });

  it("checks out main first when the clean tree is on a fix branch", async () => {
    const s = await setup();
    s.repo.heads.set("night-shift/site/index-f43ecd", "sha-fix");
    s.repo.current = "night-shift/site/index-f43ecd";
    freshBuild(s, "sha-fix");
    expect(await ensureBuilt(s.deps)).toBe(true);
    expect(s.repo.current).toBe("main");
    expect(await readMarker(repoOf(s))).toMatchObject({ sha: "sha0" });
  });

  it("stops the target on a dirty tree without checking out, building or discarding anything", async () => {
    const s = await setup();
    s.repo.current = "night-shift/site/index-f43ecd";
    s.repo.heads.set(s.repo.current, "sha-fix");
    s.repo.dirty = " M src/App.js";
    await expect(ensureBuilt(s.deps)).rejects.toThrow(/uncommitted changes on night-shift\/site\/index-f43ecd/);
    expect(s.repo.current).toBe("night-shift/site/index-f43ecd");
    expect(s.repo.dirty).not.toBe("");
    expect(s.repo.commands("git").some((args) => ["checkout", "stash", "reset"].includes(args[0] ?? ""))).toBe(false);
    expect(s.builds).toEqual([]);
  });

  it.each([0, 1])("restores only the generated paths after a build that exits with %i", async (code) => {
    const s = await setup(code);
    s.deps.target.generatedPaths = ["public/sitemap.xml"];
    const exec = s.deps.exec;
    s.deps.exec = (command, options) => {
      s.repo.changed = ["public/sitemap.xml", "src/keep.js"];
      return exec(command, options);
    };
    const built = ensureBuilt(s.deps);
    if (code === 0) await built;
    else await expect(built).rejects.toThrow(/exited with code 1/);
    expect(s.repo.restored).toEqual(["public/sitemap.xml"]);
    expect(s.repo.changed).toEqual(["src/keep.js"]);
  });

  it("leaves no marker when the build fails", async () => {
    const s = await setup(1);
    freshBuild(s, "sha-fix");
    await expect(ensureBuilt(s.deps)).rejects.toThrow(/exited with code 1/);
    expect(existsSync(join(s.folder, BUILD_MARKER))).toBe(false);
  });
});

async function resumeAt(s: Setup, stage: TargetStage): Promise<void> {
  await s.deps.ledger.update((draft) => advanceStage(targetRecord(draft, s.deps.target.name), stage, "t"));
}

describe("runScout page discovery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the path of sitemap URLs on a production host and fetches the page from the local base URL", async () => {
    const s = await setup();
    s.deps.target.seedPages = ["/", "/kana"];
    const xml = "<urlset><url><loc>https://kanadojo.com/</loc></url><url><loc>https://kanadojo.com/kana</loc></url><url><loc>https://kanadojo.com/kanji/</loc></url></urlset>";
    const fetched: string[] = [];
    vi.stubGlobal("fetch", (url: URL) => {
      fetched.push(url.href);
      return Promise.resolve(new Response(xml, { headers: { "content-type": "application/xml" } }));
    });
    await runScout(s.deps);
    const base = s.deps.target.baseUrl;
    expect(fetched).toEqual([`${base}/sitemap.xml`]);
    const pages = s.deps.ledger.snapshot().targets.site?.pages ?? [];
    expect(pages.map((p) => [p.path, p.url, p.source])).toEqual([
      ["/", `${base}/`, "seed"],
      ["/kana", `${base}/kana`, "seed"],
      ["/kanji", `${base}/kanji`, "sitemap"],
    ]);
  });
});

describe("runScout on resume", () => {
  it("rebuilds a stale build before an unfinished baseline audit", async () => {
    const s = await setup();
    await resumeAt(s, "scouted");
    freshBuild(s, "sha-fix");
    expect((await runScout(s.deps)).skipped).toBe(true);
    expect(s.builds).toEqual([s.deps.target.build]);
  });

  it("does not rebuild once the baseline audit is done", async () => {
    const s = await setup();
    await resumeAt(s, "audited");
    freshBuild(s, "sha-fix");
    expect((await runScout(s.deps)).skipped).toBe(true);
    expect(s.builds).toEqual([]);
  });
});
