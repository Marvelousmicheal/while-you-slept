import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { checkScope, classifyPath, parseNumstat, scopeReason } from "../src/agents/gatekeeper/scope.js";
import { filesNamedBy, resolveFixScope, type FixScope } from "../src/config/fixScope.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetConfig } from "../src/config/schema.js";
import { matchesGlob } from "../src/util/glob.js";

const config = parseConfig(rawConfig);

function target(name: string): TargetConfig {
  const found = config.targets.find((t) => t.name === name);
  if (!found) throw new Error(`no target ${name}`);
  return found;
}

const confsScope = resolveFixScope(config, target("confs.tech"));

describe("matchesGlob", () => {
  it.each([
    ["src/App.js", "src/**", true],
    ["src/components/List/List.tsx", "src/**", true],
    ["srcx/App.js", "src/**", false],
    ["public/index.html", "public/**", true],
    ["scripts/build.js", "scripts/**", true],
    ["package.json", "package.json", true],
    ["packages/ui/package.json", "package.json", true],
    ["next.config.mjs", "*.config.*", true],
    ["src/config.ts", "*.config.*", false],
    ["server.js", "/server.*", true],
    ["src/server.js", "/server.*", false],
    ["src/a.tsx", "src/*.{ts,tsx}", true],
    ["src/deep/a.tsx", "src/*.{ts,tsx}", false],
    ["src/deep/a.tsx", "src/**/*.tsx", true],
    ["src/a.tsx", "src/**/*.tsx", true],
    ["src/a+b.ts", "src/a+b.ts", true],
  ])("%s against %s -> %s", (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});

describe("resolveFixScope", () => {
  it("defaults to the source folders plus public, and blocks build and deploy files", () => {
    expect(confsScope.allowedPaths).toEqual(["src/**", "public/**"]);
    expect(confsScope.blockedPaths).toEqual(expect.arrayContaining(["scripts/**", "config/**", ".github/**", "package.json", "package-lock.json", "*.config.*", "Dockerfile", "Procfile", "static.json"]));
    expect(confsScope).toMatchObject({ maxChangedFiles: 3, maxChangedLines: 80 });
  });

  it("blocks files the build or serve command names", () => {
    const custom = { ...target("confs.tech"), build: "node scripts/build.js && node ./tools/gen.mjs", serve: { kind: "command" as const, command: "node server/start.js -p 4101" } };
    expect(resolveFixScope(config, custom).blockedPaths).toEqual(expect.arrayContaining(["/scripts/build.js", "/tools/gen.mjs", "/server/start.js"]));
    expect(filesNamedBy("npx next start -p 4103")).toEqual([]);
    expect(filesNamedBy("npm run build")).toEqual([]);
  });

  it("takes each field from the target, then the crew, then the defaults", () => {
    const own = { ...target("thesvg"), fixScope: { maxChangedLines: 20, allowedPaths: ["src/app/**"] } };
    const scope = resolveFixScope({ fixScope: { maxChangedFiles: 5, maxChangedLines: 200 } }, own);
    expect(scope).toMatchObject({ allowedPaths: ["src/app/**"], maxChangedFiles: 5, maxChangedLines: 20 });
    expect(scope.blockedPaths).toContain("scripts/**");
  });
});

describe("classifyPath", () => {
  it("lets blocked win over allowed", () => {
    const scope = { allowedPaths: ["**"], blockedPaths: ["scripts/**"] };
    expect(classifyPath("scripts/build.js", scope)).toBe("blocked");
    expect(classifyPath("src/App.js", scope)).toBe("allowed");
    expect(classifyPath("public/tsconfig.config.json", confsScope)).toBe("blocked");
  });

  it("rejects files outside the allowed paths", () => {
    expect(classifyPath("README.md", confsScope)).toBe("not_allowed");
    expect(classifyPath("src/App.js", confsScope)).toBe("allowed");
  });
});

describe("parseNumstat", () => {
  it("reads added and removed lines, counting binary files as none", () => {
    expect(parseNumstat("3\t1\tsrc/App.js\n-\t-\tpublic/logo.png\n")).toEqual([
      { path: "src/App.js", added: 3, removed: 1 },
      { path: "public/logo.png", added: 0, removed: 0 },
    ]);
    expect(parseNumstat("")).toEqual([]);
  });
});

describe("checkScope", () => {
  const scope: FixScope = { ...confsScope, maxChangedFiles: 2, maxChangedLines: 10 };

  it("passes a small fix inside the allowed files", () => {
    const verdict = checkScope([{ path: "src/App.js", added: 4, removed: 2 }], scope);
    expect(verdict).toMatchObject({ ok: true, changedLines: 6, problems: [] });
  });

  it("names every file outside the allowed paths and why", () => {
    const verdict = checkScope(
      [
        { path: "scripts/build.js", added: 1, removed: 0 },
        { path: "src/App.js", added: 1, removed: 0 },
      ],
      scope,
    );
    expect(verdict.ok).toBe(false);
    expect(scopeReason(verdict)).toBe("the fix needs changes outside the allowed files: scripts/build.js (blocked)");
    expect(verdict.files.map((f) => f.verdict)).toEqual(["blocked", "allowed"]);
  });

  it("reports files that are not in the allowed paths", () => {
    expect(scopeReason(checkScope([{ path: "README.md", added: 1, removed: 1 }], scope))).toBe(
      "the fix needs changes outside the allowed files: README.md (not in the allowed paths)",
    );
  });

  it("enforces the file and line limits, counting added plus removed lines", () => {
    const files = ["a", "b", "c"].map((name) => ({ path: `src/${name}.js`, added: 3, removed: 1 }));
    expect(checkScope(files, scope).problems).toEqual([
      "the fix changes 3 files; at most 2 are allowed",
      "the fix changes 12 lines (added plus removed); at most 10 are allowed",
    ]);
    expect(checkScope([{ path: "src/a.js", added: 5, removed: 5 }], scope).ok).toBe(true);
  });
});
