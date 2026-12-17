import { describe, expect, it } from "vitest";
import { checkPageHtml, duplicateTitleGroups, hasRepeatedTitleSegment } from "../src/agents/auditor/seo/checks.js";
import { scoreFindings } from "../src/agents/auditor/types.js";

const GOOD = `<!doctype html><html lang="en"><head>
<title>Icons | theSVG</title>
<meta name="description" content="Free SVG icons">
<link rel="canonical" href="https://thesvg.org/icons">
<meta property="og:title" content="Icons"><meta property="og:description" content="Free">
<meta property="og:image" content="https://thesvg.org/og.png">
</head><body><h1>Icons</h1><img src="a.png" alt=""></body></html>`;

/** The raw HTML confs.tech's build serves for every route (trimmed). */
const CONFS_TECH = `<!doctype html><html lang="en"><head><title>confs.tech</title>
<meta content="Find your next tech conference" name="description"/>
<meta content="/logo.png" property="og:image"/><meta content="Confs.tech" property="og:title"/>
<meta content="Find your next tech conference" property="og:description"/>
</head><body><div id="root"></div></body></html>`;

const rules = (html: string): string[] => checkPageHtml(html).findings.map((f) => f.rule).sort();

describe("checkPageHtml", () => {
  it("finds nothing wrong with a complete page", () => {
    expect(checkPageHtml(GOOD)).toEqual({ title: "Icons | theSVG", findings: [] });
  });

  it("reports what a client-rendered confs.tech page is missing in its raw HTML", () => {
    expect(rules(CONFS_TECH)).toEqual(["seo-canonical-missing", "seo-h1-missing", "seo-og-image-relative"]);
    expect(checkPageHtml(CONFS_TECH).title).toBe("confs.tech");
  });

  it("reports a missing title, description, lang and Open Graph tags", () => {
    expect(rules("<html><head></head><body><h1>x</h1></body></html>")).toEqual([
      "seo-canonical-missing",
      "seo-html-lang-missing",
      "seo-meta-description-missing",
      "seo-og-description-missing",
      "seo-og-image-missing",
      "seo-og-title-missing",
      "seo-title-missing",
    ]);
  });

  it("reports empty values, a relative canonical, several h1s and images without alt", () => {
    const html = GOOD.replace("<title>Icons | theSVG</title>", "<title> </title>")
      .replace('content="Free SVG icons"', 'content=""')
      .replace("https://thesvg.org/icons", "/icons")
      .replace("<h1>Icons</h1>", "<h1>a</h1><h1>b</h1><img src=x>");
    expect(rules(html)).toEqual(["seo-canonical-relative", "seo-h1-multiple", "seo-img-alt-missing", "seo-meta-description-empty", "seo-title-empty"]);
  });

  it("reports a repeated title suffix", () => {
    const html = GOOD.replace("Icons | theSVG", "GitHub | theSVG | theSVG");
    expect(rules(html)).toEqual(["seo-title-repeated-suffix"]);
  });
});

describe("hasRepeatedTitleSegment", () => {
  it.each([
    ["GitHub | theSVG | theSVG", true],
    ["Kana – KanaDojo – KanaDojo", true],
    ["Home - Site - site", true],
    ["theSVG | Icons | theSVG", false],
    ["Single-word-title", false],
  ])("%s -> %s", (title, expected) => {
    expect(hasRepeatedTitleSegment(title)).toBe(expected);
  });
});

describe("duplicateTitleGroups", () => {
  it("groups pages that share a title and ignores missing titles", () => {
    const groups = duplicateTitleGroups([
      { path: "/", title: "confs.tech" },
      { path: "/ux", title: "confs.tech" },
      { path: "/about", title: "About" },
      { path: "/x", title: null },
      { path: "/y", title: null },
    ]);
    expect(groups).toEqual([{ title: "confs.tech", paths: ["/", "/ux"] }]);
  });
});

describe("scoreFindings", () => {
  it("weights each failing rule once by its worst impact", () => {
    expect(scoreFindings([])).toBe(100);
    expect(
      scoreFindings([
        { rule: "a", impact: "minor" },
        { rule: "a", impact: "critical" },
        { rule: "b", impact: "serious" },
      ]),
    ).toBe(85);
  });
});
