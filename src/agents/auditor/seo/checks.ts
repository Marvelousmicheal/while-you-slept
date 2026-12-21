import { load, type CheerioAPI } from "cheerio";
import type { Rendering } from "../../../config/schema.js";
import type { HtmlSource } from "../../../ledger/schema.js";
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

function isSpace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}

function skipSpace(text: string, from: number): number {
  let at = from;
  while (isSpace(text[at])) at += 1;
  return at;
}

const TITLE_DASHES = new Set(["-", "–", "—"]);

/** Splits on `|`, with or without spaces, and on a dash with spaces around it, in one pass over the title. */
export function titleSegments(title: string): string[] {
  const segments: string[] = [];
  let start = 0;
  let at = 0;
  while (at < title.length) {
    const mark = skipSpace(title, at);
    const spaced = mark > at && isSpace(title[mark + 1]);
    if (title[mark] === "|") {
      segments.push(title.slice(start, at));
      // A pipe with one space before it takes only one after it, so a dash next to it still finds its own space.
      start = spaced && mark - at === 1 ? mark + 2 : skipSpace(title, mark + 1);
      at = start;
    } else if (spaced && TITLE_DASHES.has(title[mark] ?? "")) {
      segments.push(title.slice(start, mark - 1));
      start = mark + 2;
      at = start;
    } else at = mark + 1;
  }
  return [...segments, title.slice(start)];
}

export function hasRepeatedTitleSegment(title: string): boolean {
  const parts = titleSegments(title)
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
  if (title === null) return [finding("seo-title-missing", "serious", "The page has no <title>.", "head")];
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

function twitterChecks($: CheerioAPI): Finding[] {
  const card = $('meta[name="twitter:card"]').attr("content");
  return card === undefined || card.trim() === "" ? [finding("seo-twitter-card-missing", "minor", "No twitter:card meta tag.", "head")] : [];
}

function contentChecks($: CheerioAPI): Finding[] {
  const found: Finding[] = [];
  const h1Count = $("h1").length;
  if (h1Count === 0) found.push(finding("seo-h1-missing", "moderate", "The page has no <h1>.", "body"));
  if (h1Count > 1) found.push(finding("seo-h1-multiple", "minor", `The page has ${h1Count} <h1> elements.`, "h1", $.html($("h1").eq(1))));
  const noAlt = $("img:not([alt])");
  if (noAlt.length > 0) {
    found.push(finding("seo-img-alt-missing", "serious", `${noAlt.length} <img> without an alt attribute.`, "img:not([alt])", $.html(noAlt.first())));
  }
  return found;
}

export interface PageHtml {
  raw: string;
  rendered: string;
}

export interface PageSeo {
  title: string | null;
  findings: Finding[];
}

/** Social previews never run JavaScript, so Open Graph and Twitter tags are always read from the raw HTML. */
export function pageCheckSource(rendering: Rendering): HtmlSource {
  return rendering === "client" ? "rendered" : "raw";
}

function tagged(findings: readonly Finding[], source: HtmlSource): Finding[] {
  return findings.map((f) => ({ ...f, source }));
}

export function checkPageSeo(html: PageHtml, rendering: Rendering): PageSeo {
  const source = pageCheckSource(rendering);
  const raw = load(html.raw);
  const page = source === "raw" ? raw : load(html.rendered);
  return {
    title: readTitle(page),
    findings: [
      ...tagged([...titleChecks(page), ...metaChecks(page), ...contentChecks(page)], source),
      ...tagged([...openGraphChecks(raw), ...twitterChecks(raw)], "raw"),
    ],
  };
}

export function duplicateTitleGroups(pages: readonly { path: string; title: string | null }[]): { title: string; paths: string[] }[] {
  const byTitle = new Map<string, string[]>();
  for (const page of pages) {
    if (!page.title) continue;
    byTitle.set(page.title, [...(byTitle.get(page.title) ?? []), page.path]);
  }
  return [...byTitle.entries()].filter(([, paths]) => paths.length > 1).map(([title, paths]) => ({ title, paths }));
}
