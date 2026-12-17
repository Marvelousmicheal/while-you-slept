import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { headFile, rankFiles, readSourceFiles, splitCssModuleClass, tokensFor } from "../src/agents/auditor/sourceGuess.js";
import { tempDir } from "./helpers.js";

describe("tokensFor", () => {
  it("splits CSS-module classes and drops generic names", () => {
    expect(splitCssModuleClass("ConferenceItem_title__a1B2c")).toEqual(["ConferenceItem", "title"]);
    expect(splitCssModuleClass("plain-class")).toEqual(["plain-class"]);
    expect(tokensFor(".ConferenceItem_location__x9Y8z > .container", "")).toEqual({ strong: ["ConferenceItem", "location"], weak: [] });
  });

  it("takes ids, classes, attribute values and short text from the snippet", () => {
    const tokens = tokensFor("#search", '<input id="search" class="SearchBox" placeholder="Search conferences">');
    expect(tokens).toEqual({ strong: ["search", "SearchBox"], weak: ["Search conferences"] });
    expect(tokensFor("a", "<a href=/x>Submit a conference</a>").weak).toEqual(["Submit a conference"]);
  });
});

describe("rankFiles", () => {
  const files = [
    { path: "src/components/Search/Search.tsx", text: 'placeholder="Search conferences" className={styles.SearchBox}' },
    { path: "src/components/Search/Search.module.scss", text: ".SearchBox { color: red }" },
    { path: "src/components/Footer/Footer.tsx", text: "Submit a conference" },
  ];

  it("prefers a component with strong hits and marks it high confidence", () => {
    expect(rankFiles({ strong: ["SearchBox"], weak: ["Search conferences"] }, files)).toEqual({
      path: "src/components/Search/Search.tsx",
      confidence: "high",
      matchedOn: ["SearchBox", "Search conferences"],
    });
  });

  it("marks a text-only match low confidence, and returns null on no match", () => {
    expect(rankFiles({ strong: [], weak: ["Submit a conference"] }, files)?.confidence).toBe("low");
    expect(rankFiles({ strong: ["Nothing"], weak: [] }, files)).toBeNull();
  });
});

describe("readSourceFiles and headFile", () => {
  it("walks source folders, skipping dependencies and build output", () => {
    const dir = tempDir();
    for (const path of ["src/a.tsx", "src/node_modules/x.js", "src/build/y.js", "src/img.png", "public/index.html"]) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), "x");
    }
    expect(readSourceFiles(dir, ["src", "public", "missing"]).map((f) => f.path).sort()).toEqual(["public/index.html", "src/a.tsx"]);
    expect(headFile(dir)?.path).toBe("public/index.html");
    expect(headFile(tempDir())).toBeNull();
  });
});
