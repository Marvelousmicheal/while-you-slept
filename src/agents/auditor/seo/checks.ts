import { load, type CheerioAPI } from "cheerio";
import type { Finding } from "../types.js";

const SNIPPET_MAX = 300;

export function truncate(text: string, max = SNIPPET_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function finding(rule: string, impact: Finding["impact"], message: string, selector: string, snippet = ""): Finding {
  return { rule, impact, message, selector, snippet: truncate(snippet), helpUrl: null };
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** True when a title repeats a segment back to back, e.g. `Icons | theSVG | theSVG`. */
export function hasRepeatedTitleSegment(title: string): boolean {
  const parts = title
    .split(/\s[|–—-]\s|\s*\|\s*/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  return parts.some((part, i) => i > 0 && part === parts[i - 1]);
}

export function readTitle($: CheerioAPI): string | null {
  const title = $("head > title").first();
  return title.length === 0 ? null : title.text().trim();
}

function titleChecks($: CheerioAPI): Finding[] {
  const title = readTitle($);
  if (title === null) return [finding("seo-title-missing", "serious", "The page has no <title> in its HTML.", "head")];
  if (title === "") return [finding("seo-title-empty", "serious", "The <title> is empty.", "head > title", "<title></title>")];
  if (hasRepeatedTitleSegment(title)) {
    return [finding("seo-title-repeated-suffix", "moderate", `The title repeats a segment: "${title}".`, "head > title", `<title>${title}</title>`)];
  }
  return [];
}

function metaChecks($: CheerioAPI): Finding[] {
  const found: Finding[] = [];
  const description = $('meta[name="description"]').attr("content");
  if (description === undefined) found.push(finding("seo-meta-description-missing", "serious", "No <meta name=\"description\">.", "head"));
  else if (description.trim() === "") found.push(finding("seo-meta-description-empty", "serious", "The meta description is empty.", 'meta[name="description"]'));
  const canonical = $('link[rel="canonical"]').attr("href");
  if (canonical === undefined) found.push(finding("seo-canonical-missing", "moderate", "No <link rel=\"canonical\">.", "head"));
  else if (!isAbsoluteHttpUrl(canonical)) {
    found.push(finding("seo-canonical-relative", "moderate", `The canonical URL is not absolute: "${canonical}".`, 'link[rel="canonical"]', $.html($('link[rel="canonical"]').first())));
  }
  const lang = $("html").attr("lang");
  if (lang === undefined || lang.trim() === "") found.push(finding("seo-html-lang-missing", "serious", "The <html> element has no lang attribute.", "html"));
  return found;
}

function openGraphChecks($: CheerioAPI): Finding[] {
  const found: Finding[] = [];
  for (const property of ["og:title", "og:description", "og:image"]) {
    const content = $(`meta[property="${property}"]`).attr("content");
    if (content === undefined || content.trim() === "") {
      found.push(finding(`seo-${property.replace(":", "-")}-missing`, "minor", `No ${property} meta tag.`, "head"));
    }
  }
  const image = $('meta[property="og:image"]');
  const imageUrl = image.attr("content");
  if (imageUrl && !isAbsoluteHttpUrl(imageUrl)) {
    found.push(finding("seo-og-image-relative", "moderate", `og:image must be an absolute URL; it is "${imageUrl}".`, 'meta[property="og:image"]', $.html(image.first())));
  }
  return found;
}

function contentChecks($: CheerioAPI): Finding[] {
  const found: Finding[] = [];
  const h1Count = $("h1").length;
  if (h1Count === 0) found.push(finding("seo-h1-missing", "moderate", "The HTML has no <h1> (crawlers that do not run JavaScript see none).", "body"));
  if (h1Count > 1) found.push(finding("seo-h1-multiple", "minor", `The HTML has ${h1Count} <h1> elements.`, "h1", $.html($("h1").eq(1))));
  const noAlt = $("img:not([alt])");
  if (noAlt.length > 0) {
    found.push(finding("seo-img-alt-missing", "serious", `${noAlt.length} <img> without an alt attribute in the HTML.`, "img:not([alt])", $.html(noAlt.first())));
  }
  return found;
}

/** The checks that look at a page's raw HTML, as a crawler that runs no JavaScript sees it. */
export function checkPageHtml(html: string): { title: string | null; findings: Finding[] } {
  const $ = load(html);
  return { title: readTitle($), findings: [...titleChecks($), ...metaChecks($), ...openGraphChecks($), ...contentChecks($)] };
}

/** Groups pages that share a non-empty title; each group with more than one page is a finding. */
export function duplicateTitleGroups(pages: readonly { path: string; title: string | null }[]): { title: string; paths: string[] }[] {
  const byTitle = new Map<string, string[]>();
  for (const page of pages) {
    if (!page.title) continue;
    byTitle.set(page.title, [...(byTitle.get(page.title) ?? []), page.path]);
  }
  return [...byTitle.entries()].filter(([, paths]) => paths.length > 1).map(([title, paths]) => ({ title, paths }));
}
