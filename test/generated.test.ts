import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { realChecks, resolveTestCommand } from "../src/agents/gatekeeper/checks.js";
import { classifyPath } from "../src/agents/gatekeeper/scope.js";
import { resolveFixScope } from "../src/config/fixScope.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetConfig } from "../src/config/schema.js";
import { LedgerStore } from "../src/ledger/store.js";
import { Logger } from "../src/log/logger.js";
import { OutputFile } from "../src/log/outputFile.js";
import { restoreGenerated, withGeneratedRestored } from "../src/vcs/generated.js";
import { FakeRepo } from "./fakeRepo.js";
import { tempDir, testTarget } from "./helpers.js";

const GENERATED = ["public/sitemap.xml", "public/robots.txt", "src/data/*-counts.json"];

function setup(): { repo: FakeRepo; log: Logger } {
  return { repo: new FakeRepo(), log: new Logger(join(tempDir(), "log.jsonl"), {}, false) };
}

describe("restoreGenerated", () => {
  it("restores only the changed files that match a generated path", async () => {
    const { repo, log } = setup();
    repo.changed = ["public/sitemap.xml", "src/data/drawio-library-counts.json", "src/App.js", "public/index.html"];
    const restored = await restoreGenerated({ run: repo.run, cwd: "site" }, { generatedPaths: GENERATED }, log);
    expect(restored).toEqual(["public/sitemap.xml", "src/data/drawio-library-counts.json"]);
    expect(repo.restored).toEqual(restored);
    expect(repo.changed).toEqual(["src/App.js", "public/index.html"]);
    const restore = repo.commands("git").find((args) => args[0] === "restore");
    expect(restore).toEqual(["restore", "--source=HEAD", "--staged", "--worktree", "--", ":(literal)public/sitemap.xml", ":(literal)src/data/drawio-library-counts.json"]);
  });

  it("runs no git command for a target without generated paths, and no restore when nothing changed", async () => {
    const { repo, log } = setup();
    await restoreGenerated({ run: repo.run, cwd: "site" }, { generatedPaths: [] }, log);
    expect(repo.calls).toEqual([]);
    await restoreGenerated({ run: repo.run, cwd: "site" }, { generatedPaths: GENERATED }, log);
    expect(repo.commands("git").map((args) => args[0])).toEqual(["diff"]);
  });

  it("restores after a failed step too", async () => {
    const { repo, log } = setup();
    const step = (): Promise<never> => {
      repo.changed = ["public/robots.txt"];
      return Promise.reject(new Error("build failed"));
    };
    await expect(withGeneratedRestored({ run: repo.run, cwd: "site" }, { generatedPaths: GENERATED }, log, step)).rejects.toThrow("build failed");
    expect(repo.restored).toEqual(["public/robots.txt"]);
  });
});

describe("generated paths in the fix scope", () => {
  it("blocks generated paths even when the target lists its own blocked paths", () => {
    const target = testTarget({ generatedPaths: ["public/sitemap.xml"], fixScope: { allowedPaths: ["public/**"], blockedPaths: ["scripts/**"] } });
    const scope = resolveFixScope({ fixScope: {} }, target);
    expect(scope.blockedPaths).toEqual(["scripts/**", "public/sitemap.xml"]);
    expect(classifyPath("public/sitemap.xml", scope)).toBe("blocked");
    expect(classifyPath("public/index.html", scope)).toBe("allowed");
  });

  it("blocks theSVG's and KanaDojo's generated files and theSVG's build generators", () => {
    const config = parseConfig(rawConfig);
    const scopeOf = (name: string) => {
      const target = config.targets.find((t) => t.name === name);
      if (!target) throw new Error(`no target ${name}`);
      return resolveFixScope(config, target);
    };
    const thesvg = scopeOf("thesvg");
    for (const file of ["public/llms-full.txt", "src/data/thesvg-version.json", "src/scripts/generate-api.ts", "package.json"]) {
      expect(classifyPath(file, thesvg)).toBe("blocked");
    }
    expect(classifyPath("src/app/icon/[slug]/page.tsx", thesvg)).toBe("allowed");
    const kana = scopeOf("kana-dojo");
    expect(classifyPath("public/sitemap.xml", kana)).toBe("blocked");
    expect(classifyPath("public/robots.txt", kana)).toBe("blocked");
    expect(classifyPath("features/Kana/components/Menu.tsx", kana)).toBe("allowed");
    expect(classifyPath("proxy.ts", kana)).toBe("not_allowed");
  });
});

async function checksFor(overrides: Partial<TargetConfig>, buildCode = 0) {
  const dir = tempDir();
  const logFile = join(dir, "log.jsonl");
  const repo = new FakeRepo();
  const commands: string[] = [];
  const checks = realChecks({
    config: parseConfig(rawConfig),
    target: testTarget({ folder: dir, generatedPaths: GENERATED, ...overrides }),
    ledger: await LedgerStore.open(join(dir, "ledger.json"), "2026-12-20", "2026-12-20T01:00:00.000Z"),
    log: new Logger(logFile, {}, false),
    runDir: dir,
    run: repo.run,
    exec: (command) => {
      commands.push(command);
      repo.changed = ["public/sitemap.xml"];
      return Promise.resolve({ code: buildCode, timedOut: false, tail: [] });
    },
    output: new OutputFile(join(dir, "servers", "site.log")),
    checkDisk: () => Promise.resolve(),
    restartSite: () => Promise.resolve("http://localhost:1"),
    browser: () => Promise.reject(new Error("no browser in unit tests")),
  });
  return { checks, commands, repo, log: () => readFileSync(logFile, "utf8") };
}

describe("Gatekeeper checks", () => {
  it("runs no tests and logs the reason when testCommand is null", async () => {
    const s = await checksFor({ testCommand: null });
    expect(await s.checks.runTests()).toBeNull();
    expect(s.commands).toEqual([]);
    expect(s.log()).toContain("testCommand is null in crew.config.ts");
  });

  it("restores the generated paths after a failed rebuild", async () => {
    const s = await checksFor({}, 1);
    expect((await s.checks.rebuild()).ok).toBe(false);
    expect(s.repo.restored).toEqual(["public/sitemap.xml"]);
    expect(s.repo.changed).toEqual([]);
  });
});

describe("resolveTestCommand", () => {
  const pkg = '{"scripts":{"test":"vitest run"}}';

  it("skips the tests with a reason when testCommand is null", () => {
    expect(resolveTestCommand(testTarget({ testCommand: null }), pkg)).toEqual({ command: null, reason: "testCommand is null in crew.config.ts" });
  });

  it("uses the configured command, else the package manager's test script", () => {
    expect(resolveTestCommand(testTarget({ testCommand: "pnpm test:brand" }), pkg)).toEqual({ command: "pnpm test:brand" });
    expect(resolveTestCommand(testTarget(), pkg)).toEqual({ command: "npm test" });
    expect(resolveTestCommand(testTarget(), "{}")).toEqual({ command: null, reason: "no test script in package.json" });
  });
});
