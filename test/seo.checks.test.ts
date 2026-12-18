import { describe, expect, it } from "vitest";
import { checkPageSeo, duplicateTitleGroups, hasRepeatedTitleSegment, pageCheckSource } from "../src/agents/auditor/seo/checks.js";
import { scoreFindings } from "../src/agents/auditor/types.js";

const GOOD = `<!doctype html><html lang="en"><head>
<title>Icons | theSVG</title>
<meta name="description" content="Free SVG icons">
<link rel="canonical" href="https://thesvg.org/icons">
<meta property="og:title" content="Icons"><meta property="og:description" content="Free">
<meta property="og:image" content="https://thesvg.org/og.png"><meta name="twitter:card" content="summary">
</head><body><h1>Icons</h1><img src="a.png" alt=""></body></html>`;

/** The raw HTML confs.tech's build serves for every route (trimmed). */
const CONFS_TECH = `<!doctype html><html lang="en"><head><title>confs.tech</title>
<meta content="Find your next tech conference" name="description"/>
<meta content="/logo.png" property="og:image"/><meta content="Confs.tech" property="og:title"/>
<meta content="Find your next tech conference" property="og:description"/>
</head><body><div id="root"></div></body></html>`;

/** confs.tech's DOM after React and react-helmet have run (trimmed). */
const CONFS_TECH_RENDERED = `<!DOCTYPE html><html lang="en"><head><title>JavaScript conferences in 2027 | Confs.tech</title>
<meta name="description" content="JavaScript conferences in 2027">
<link rel="canonical" href="https://confs.tech/javascript">
<meta content="/logo.png" property="og:image"/></head>
<body><div id="root"><h1>JavaScript conferences</h1><img src="/a.png"></div></body></html>`;

const serverSeo = (html: string) => checkPageSeo({ raw: html, rendered: html }, "server");
const rules = (html: string): string[] => serverSeo(html).findings.map((f) => f.rule).sort();
const sources = (findings: readonly { rule: string; source?: string }[]) => Object.fromEntries(findings.map((f) => [f.rule, f.source]));

describe("checkPageSeo on a server-rendered target", () => {
  it("finds nothing wrong with a complete page", () => {
    expect(serverSeo(GOOD)).toEqual({ title: "Icons | theSVG", findings: [] });
  });

  it("reads every check from the raw HTML", () => {
    const seo = checkPageSeo({ raw: CONFS_TECH, rendered: CONFS_TECH_RENDERED }, "server");
    expect(seo.findings.map((f) => f.rule).sort()).toEqual(["seo-canonical-missing", "seo-h1-missing", "seo-og-image-relative", "seo-twitter-card-missing"]);
    expect(seo.findings.every((f) => f.source === "raw")).toBe(true);
    expect(seo.title).toBe("confs.tech");
  });

  it("reports a missing title, description, lang, Open Graph and Twitter tags", () => {
    expect(rules("<html><head></head><body><h1>x</h1></body></html>")).toEqual([
      "seo-canonical-missing",
      "seo-html-lang-missing",
      "seo-meta-description-missing",
      "seo-og-description-missing",
      "seo-og-image-missing",
      "seo-og-title-missing",
      "seo-title-missing",
      "seo-twitter-card-missing",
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

describe("checkPageSeo on a client-rendered target", () => {
  const seo = checkPageSeo({ raw: CONFS_TECH, rendered: CONFS_TECH_RENDERED }, "client");

  it("reads the title, description, canonical, lang, h1 and image alt from the rendered page", () => {
    expect(seo.title).toBe("JavaScript conferences in 2027 | Confs.tech");
    expect(sources(seo.findings)).toEqual({
      "seo-img-alt-missing": "rendered",
      "seo-og-image-relative": "raw",
      "seo-twitter-card-missing": "raw",
    });
  });

  it("keeps the Open Graph and Twitter tags on the raw HTML, which social previews read", () => {
    const ogOnlyInDom = CONFS_TECH_RENDERED.replace("</head>", '<meta name="twitter:card" content="summary"><meta property="og:title" content="x"></head>');
    const rawWithoutOg = CONFS_TECH.replace(/<meta content="[^"]*" property="og:title"\/>/, "");
    const found = checkPageSeo({ raw: rawWithoutOg, rendered: ogOnlyInDom }, "client").findings.map((f) => f.rule);
    expect(found).toEqual(expect.arrayContaining(["seo-og-title-missing", "seo-twitter-card-missing"]));
  });

  it("checks the title suffix on the rendered title", () => {
    const repeated = CONFS_TECH_RENDERED.replace("| Confs.tech</title>", "| Confs.tech | Confs.tech</title>");
    const finding = checkPageSeo({ raw: CONFS_TECH, rendered: repeated }, "client").findings.find((f) => f.rule === "seo-title-repeated-suffix");
    expect(finding?.source).toBe("rendered");
  });

  it("maps the rendering mode to the HTML the page checks read", () => {
    expect(pageCheckSource("client")).toBe("rendered");
    expect(pageCheckSource("server")).toBe("raw");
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
