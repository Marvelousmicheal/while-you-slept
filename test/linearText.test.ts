import { describe, expect, it } from "vitest";
import { titleSegments } from "../src/agents/auditor/seo/checks.js";
import { checkRobots } from "../src/agents/auditor/seo/site.js";
import { splitCssModuleClass } from "../src/agents/auditor/sourceGuess.js";
import { shortSlug } from "../src/agents/fixer/group.js";
import { normalizePagePath } from "../src/agents/scout/urls.js";
import { defaultAllowedPaths } from "../src/config/fixScope.js";
import { pathSlug } from "../src/util/hash.js";
import { restOfLine, trimBothOf, trimEndOf, trimStartOf } from "../src/util/text.js";
import { inlineTokens } from "../src/watch/inlineTokens.js";
import { isTableSeparator, renderMarkdown } from "../src/watch/markdown.js";
import { testTarget } from "./helpers.js";

const LONG = 200_000;
/** Quadratic matching of an input this long takes far longer than this; one pass takes a few milliseconds. */
const LINEAR_MS = 1_000;

describe("trimming one character", () => {
  it("trims every copy at the chosen end and nothing inside", () => {
    expect(trimStartOf("//a//b//", "/")).toBe("a//b//");
    expect(trimEndOf("//a//b//", "/")).toBe("//a//b");
    expect(trimBothOf("//a//b//", "/")).toBe("a//b");
    expect([trimStartOf("///", "/"), trimEndOf("///", "/"), trimBothOf("", "/")]).toEqual(["", "", ""]);
  });

  it("drops the space after a marker and refuses text that runs over a line break", () => {
    expect(restOfLine(" \t a b ")).toBe("a b ");
    expect(restOfLine("  ")).toBe("");
    expect(restOfLine(" a\rb")).toBeUndefined();
  });
});

describe("slugs and paths", () => {
  it("allows a source folder written with or without trailing slashes", () => {
    expect(defaultAllowedPaths(testTarget({ sourceDirs: ["src", "app/", "lib//"] }))).toEqual(["src/**", "app/**", "lib/**", "public/**"]);
  });

  it.each([
    ["rule:--Image alt!--", "image-alt"],
    ["rule:!!!", "issues"],
    [`rule:${"a".repeat(39)}-b`, "a".repeat(39)],
    ["src/components/Nav.tsx", "nav"],
  ])("makes a branch slug from %s without a dash at either end", (key, readable) => {
    expect(shortSlug(key)).toMatch(new RegExp(`^${readable}-[0-9a-f]{6}$`));
  });

  it.each([
    ["/", "index"],
    ["", "index"],
    ["//a//b//", "a_b"],
    ["/icon/github", "icon_github"],
  ])("names the screenshot of %j %s", (path, slug) => {
    expect(pathSlug(path)).toBe(slug);
  });

  it.each([
    ["/a///", "/a"],
    ["///", "/"],
    ["/a//b", "/a/b"],
  ])("normalizes the page path %s to %s", (href, path) => {
    expect(normalizePagePath(`http://localhost:1${href}`, "http://localhost:1")).toBe(path);
  });
});

describe("splitCssModuleClass", () => {
  it.each([
    ["Item_title__a1B2", ["Item", "title"]],
    ["Item_title__a1B", ["Item_title__a1B"]],
    ["Item_two_words__a1B2", ["Item", "two_words"]],
    ["Item_a__b__hash", ["Item", "a"]],
    ["Item_a___hash", ["Item", "a"]],
    ["Item__title__a1B2", ["Item__title__a1B2"]],
    ["1tem_title__a1B2", ["1tem_title__a1B2"]],
    ["_title__a1B2", ["_title__a1B2"]],
    ["plain", ["plain"]],
  ])("splits %s into %j", (name, parts) => {
    expect(splitCssModuleClass(name)).toEqual(parts);
  });
});

describe("titleSegments", () => {
  it.each([
    ["a | b", ["a", "b"]],
    ["a|b", ["a", "b"]],
    ["a   |   b", ["a", "b"]],
    ["a - b – c — d", ["a", "b", "c", "d"]],
    ["a-b -c d- e", ["a-b -c d- e"]],
    ["a  -  b", ["a ", " b"]],
    ["a | - b", ["a", "- b"]],
    ["a |  - b", ["a", "", "b"]],
    ["|a|", ["", "a", ""]],
    ["", [""]],
  ])("splits %j into %j", (title, segments) => {
    expect(titleSegments(title)).toEqual(segments);
  });
});

describe("robots.txt directives", () => {
  const problems = (line: string): string[] =>
    checkRobots({ status: 200, contentType: "text/plain", body: `User-agent: *\n${line}\nSitemap: https://x.org/sitemap.xml` }).problems;

  it("reads a directive with any space around its colon, or no value", () => {
    for (const line of ["Disallow:/a", "Disallow  :   /a:b", "Disallow:", "crawl-delay: 5"]) expect(problems(line), line).toEqual([]);
  });

  it("flags a line without a colon, with an unknown name or with text before the colon", () => {
    for (const line of ["Disallow /a", "Nope: x", "Dis allow: x", ": x"]) expect(problems(line)[0], line).toContain("not a robots.txt directive");
  });
});

describe("inlineTokens", () => {
  it("finds code and links with their positions", () => {
    expect(inlineTokens("x `a` [b](c)")).toEqual([
      { kind: "code", start: 2, end: 5, code: "a" },
      { kind: "link", start: 6, end: 12, label: "b", url: "c" },
    ]);
    expect(inlineTokens("[a[b](c)")).toMatchObject([{ start: 0, label: "a[b", url: "c" }]);
    expect(inlineTokens("[`a`](c)")).toMatchObject([{ kind: "link", label: "`a`" }]);
  });

  it("leaves empty and unclosed marks as text", () => {
    for (const text of ["``", "`a", "[](c)", "[a]()", "[a](b c)", "[a](b", "[a] (b)", "[a"]) expect(inlineTokens(text), text).toEqual([]);
  });
});

describe("markdown block marks", () => {
  it.each([
    ["|---|---|", true],
    ["---", true],
    ["| :--- | ---: |", true],
    ["|--|", false],
    ["||---|", false],
    ["|---||", false],
    ["|", false],
    ["", false],
  ])("isTableSeparator(%j) is %s", (line, expected) => {
    expect(isTableSeparator(line)).toBe(expected);
  });

  it("reads headings and list items whatever the space after their mark", () => {
    expect(renderMarkdown("##    a  b")).toBe('<h2 id="a-b">a  b</h2>');
    expect(renderMarkdown("####### a")).toBe("<p>####### a</p>");
    expect(renderMarkdown("#a")).toBe("<p>#a</p>");
    expect(renderMarkdown("-    a\n12.\tb")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(renderMarkdown("-a")).toBe("<p>-a</p>");
    expect(renderMarkdown("- ")).toBe("<ul><li></li></ul>");
  });
});

describe("long hostile input", () => {
  it.each<[string, () => unknown]>([
    ["slashes", () => [pathSlug(`${"/".repeat(LONG)}a`.repeat(2)), trimEndOf(`${"/".repeat(LONG)}a`, "/")]],
    ["dashes", () => shortSlug(`rule:${"-".repeat(LONG)}a`)],
    ["title spaces", () => titleSegments(`a${" ".repeat(LONG)}b`)],
    ["class underscores", () => splitCssModuleClass(`a_b${"__a".repeat(LONG)}!`)],
    ["open brackets", () => inlineTokens("[".repeat(LONG))],
    ["open links", () => inlineTokens("[a](".repeat(LONG))],
    ["heading spaces", () => renderMarkdown(`#${" ".repeat(LONG)}\r`)],
    ["list spaces", () => renderMarkdown(`-${" ".repeat(LONG)}a\rb`)],
    ["table cells", () => isTableSeparator(`${"|---".repeat(LONG)}x`)],
    ["robots spaces", () => checkRobots({ status: 200, contentType: "text/plain", body: `Allow:${" ".repeat(LONG)}a\rb` })],
  ])("handles %s in one pass", (_name, run) => {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(LINEAR_MS);
  });
});
