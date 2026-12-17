import { describe, expect, it } from "vitest";
import { checkRobots, checkSitemap } from "../src/agents/auditor/seo/site.js";
import { mergePageLists, normalizePagePath, parseSitemap, sitemapPaths } from "../src/agents/scout/urls.js";

const text = (body: string, contentType = "text/plain; charset=utf-8", status = 200) => ({ status, contentType, body });

/** confs.tech's robots.txt as shipped: a stray `Allow: /` after the Sitemap line. */
const CONFS_ROBOTS = "# Allow all crawlers\nUser-agent: *\nAllow: /\n\n# Sitemap location\nSitemap: https://confs.tech/sitemap.xml\nAllow: /\n";

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://confs.tech/</loc></url>
  <url><loc>https://confs.tech/javascript</loc><priority>0.9</priority></url>
  <url><loc>https://confs.tech/ux/</loc></url>
</urlset>`;

describe("checkRobots", () => {
  it("accepts a clean robots.txt", () => {
    expect(checkRobots(text("User-agent: *\nDisallow: /admin\nSitemap: https://x.org/sitemap.xml\n"))).toEqual({ ok: true, problems: [] });
  });

  it("flags the rule after confs.tech's Sitemap line", () => {
    const result = checkRobots(text(CONFS_ROBOTS));
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([expect.stringMatching(/^line 7: "Allow: \/" after the Sitemap line/)]);
  });

  it("flags unknown lines, rules before a group, no sitemap, HTML and a wrong type", () => {
    const result = checkRobots(text("Allow: /\n<html>\nUser-agent: *\n", "text/html"));
    expect(result.problems).toEqual([
      'robots.txt is served as "text/html", not text/plain',
      "robots.txt returns an HTML page (likely an SPA fallback)",
      'line 1: "Allow: /" comes before any User-agent line',
      'line 2: not a robots.txt directive: "<html>"',
      "robots.txt has no Sitemap line",
    ]);
  });

  it("fails on a missing file", () => {
    expect(checkRobots(text("", "text/plain", 404)).problems).toEqual(["robots.txt answered HTTP 404"]);
  });
});

describe("checkSitemap", () => {
  it("accepts a valid sitemap", () => {
    expect(checkSitemap(text(SITEMAP, "application/xml"))).toEqual({ ok: true, problems: [] });
  });

  it("flags relative locations, a wrong type and unparseable XML", () => {
    expect(checkSitemap(text("<urlset><url><loc>/a</loc></url></urlset>", "text/html")).problems).toEqual([
      'sitemap.xml is served as "text/html", not XML',
      '1 <loc> values are not absolute URLs, e.g. "/a"',
    ]);
    expect(checkSitemap(text("<html></html>", "text/xml")).problems[0]).toMatch(/does not parse/);
  });
});

describe("sitemap and URL handling", () => {
  const base = "http://localhost:4101";

  it("parses a urlset and a sitemap index", () => {
    expect(parseSitemap(SITEMAP)).toEqual({ kind: "urlset", locs: ["https://confs.tech/", "https://confs.tech/javascript", "https://confs.tech/ux/"] });
    const index = "<sitemapindex><sitemap><loc>https://x.org/a.xml</loc></sitemap></sitemapindex>";
    expect(parseSitemap(index)).toEqual({ kind: "index", locs: ["https://x.org/a.xml"] });
  });

  it("maps production locations to local paths", () => {
    expect(sitemapPaths(parseSitemap(SITEMAP).locs, base)).toEqual(["/", "/javascript", "/ux"]);
  });

  it.each([
    ["/ux?x=1#top", "/ux"],
    ["ux/", "/ux"],
    ["http://localhost:4101//a//b/", "/a/b"],
    ["https://github.com/x", undefined],
    ["mailto:a@b.c", undefined],
    ["/logo.png", undefined],
    ["/", "/"],
  ])("normalizes %s to %s", (href, expected) => {
    expect(normalizePagePath(href, base)).toBe(expected);
  });

  it("puts seed pages first, dedupes and caps", () => {
    expect(mergePageLists(["/", "/js"], ["/a", "/", "/b", "/c"], 4)).toEqual(["/", "/js", "/a", "/b"]);
  });
});
