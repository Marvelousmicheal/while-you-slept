import type { CheckResult } from "../../../ledger/schema.js";
import { parseSitemap } from "../../scout/urls.js";

const ROBOTS_DIRECTIVES = new Set(["user-agent", "allow", "disallow", "sitemap", "crawl-delay", "host", "clean-param"]);

export interface FetchedText {
  status: number;
  contentType: string;
  body: string;
}

/** Checks a robots.txt response: reachable, plain text, known directives, groups before rules, a sitemap. */
export function checkRobots(response: FetchedText): CheckResult {
  const problems: string[] = [];
  if (response.status !== 200) return { ok: false, problems: [`robots.txt answered HTTP ${response.status}`] };
  if (!response.contentType.startsWith("text/plain")) problems.push(`robots.txt is served as "${response.contentType}", not text/plain`);
  if (/<html/i.test(response.body)) problems.push("robots.txt returns an HTML page (likely an SPA fallback)");
  let inGroup = false;
  let sitemapSeen = false;
  response.body.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*/, "").trim();
    if (line === "") return;
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    const directive = match?.[1]?.toLowerCase();
    if (!match || directive === undefined || !ROBOTS_DIRECTIVES.has(directive)) {
      problems.push(`line ${index + 1}: not a robots.txt directive: "${line}"`);
      return;
    }
    if (directive === "user-agent") inGroup = true;
    else if (directive === "sitemap") {
      sitemapSeen = true;
      if (!/^https?:\/\//.test(match[2] ?? "")) problems.push(`line ${index + 1}: Sitemap must be an absolute URL`);
    } else if (!inGroup) problems.push(`line ${index + 1}: "${line}" comes before any User-agent line`);
    else if (sitemapSeen && (directive === "allow" || directive === "disallow")) {
      problems.push(`line ${index + 1}: "${line}" after the Sitemap line looks misplaced (it still belongs to the last User-agent group)`);
    }
  });
  if (!sitemapSeen) problems.push("robots.txt has no Sitemap line");
  return { ok: problems.length === 0, problems };
}

/** Checks a sitemap.xml response: reachable, XML, parses, and every location is an absolute URL. */
export function checkSitemap(response: FetchedText): CheckResult {
  if (response.status !== 200) return { ok: false, problems: [`sitemap.xml answered HTTP ${response.status}`] };
  const problems: string[] = [];
  if (!/xml/.test(response.contentType)) problems.push(`sitemap.xml is served as "${response.contentType}", not XML`);
  try {
    const { locs } = parseSitemap(response.body);
    if (locs.length === 0) problems.push("sitemap.xml lists no URLs");
    const relative = locs.filter((loc) => !/^https?:\/\//.test(loc));
    if (relative.length > 0) problems.push(`${relative.length} <loc> values are not absolute URLs, e.g. "${relative[0]}"`);
  } catch (error) {
    problems.push(`sitemap.xml does not parse: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { ok: problems.length === 0, problems };
}

export async function fetchText(url: string): Promise<FetchedText> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
  return { status: response.status, contentType: response.headers.get("content-type") ?? "", body: await response.text() };
}
