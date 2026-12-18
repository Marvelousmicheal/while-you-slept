import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILD_MARKER, decideFreshness, markedBuild, readMarker, writeMarker, type FreshnessInput } from "../src/vcs/buildMarker.js";
import type { Git } from "../src/vcs/git.js";
import { FakeRepo } from "./fakeRepo.js";
import { tempDir } from "./helpers.js";

const FRESH: FreshnessInput = {
  tree: { branch: "main", sha: "abc1234", clean: true },
  mainSha: "abc1234",
  marker: { sha: "abc1234", clean: true, builtAt: "2026-12-18T01:00:00.000Z" },
  outputPresent: true,
};

function stale(overrides: Partial<FreshnessInput>): string {
  const decision = decideFreshness({ ...FRESH, ...overrides });
  if (decision.fresh) throw new Error("expected a stale build");
  return decision.reason;
}

describe("decideFreshness", () => {
  it("reuses a clean build of main's HEAD", () => {
    expect(decideFreshness(FRESH)).toEqual({ fresh: true });
  });

  it("rebuilds when the marker is missing", () => {
    expect(stale({ marker: null })).toMatch(/marker is missing/);
  });

  it("rebuilds when the build was made from another sha, such as a fix branch", () => {
    expect(stale({ marker: { ...FRESH.marker!, sha: "f43ecd9" } })).toBe("the build was made from f43ecd9, main is at abc1234");
  });

  it("rebuilds when the tree is dirty now or was dirty at build time", () => {
    expect(stale({ tree: { ...FRESH.tree, clean: false } })).toMatch(/uncommitted changes/);
    expect(stale({ marker: { ...FRESH.marker!, clean: false } })).toMatch(/dirty working tree/);
  });

  it("rebuilds when the target is not on main", () => {
    expect(stale({ tree: { ...FRESH.tree, branch: "night-shift/site/index-f43ecd" } })).toMatch(/on night-shift\/site\/index-f43ecd, not main/);
  });

  it("rebuilds when the build output is gone", () => {
    expect(stale({ outputPresent: false })).toMatch(/output is missing/);
  });
});

function fakeGit(): { repo: Git; fake: FakeRepo } {
  const fake = new FakeRepo();
  return { fake, repo: { run: fake.run, cwd: tempDir() } };
}

describe("the build marker", () => {
  it("records the sha and cleanliness, excluded from git once", async () => {
    const { repo } = fakeGit();
    await writeMarker(repo, { branch: "main", sha: "sha0", clean: true }, "t1");
    await writeMarker(repo, { branch: "main", sha: "sha0", clean: true }, "t2");
    expect(await readMarker(repo)).toEqual({ sha: "sha0", clean: true, builtAt: "t2" });
    expect(readFileSync(join(repo.cwd, ".git/info/exclude"), "utf8")).toBe(`/${BUILD_MARKER}*\n`);
  });

  it("treats a malformed marker as missing", async () => {
    const { repo } = fakeGit();
    writeFileSync(join(repo.cwd, BUILD_MARKER), "{not json");
    expect(await readMarker(repo)).toBeNull();
  });

  it("writes the marker after a successful build, from the tree state before it", async () => {
    const { repo, fake } = fakeGit();
    await markedBuild(repo, () => {
      fake.dirty = " M generated.js";
      return Promise.resolve(true);
    }, (ok) => ok);
    expect(await readMarker(repo)).toMatchObject({ sha: "sha0", clean: true });
  });

  it("leaves no marker after a failed or thrown build", async () => {
    const { repo } = fakeGit();
    await writeMarker(repo, { branch: "main", sha: "sha0", clean: true }, "t1");
    await markedBuild(repo, () => Promise.resolve(false), (ok) => ok);
    expect(existsSync(join(repo.cwd, BUILD_MARKER))).toBe(false);
    await writeMarker(repo, { branch: "main", sha: "sha0", clean: true }, "t1");
    await expect(markedBuild(repo, () => Promise.reject(new Error("boom")), () => true)).rejects.toThrow("boom");
    expect(existsSync(join(repo.cwd, BUILD_MARKER))).toBe(false);
  });
});
