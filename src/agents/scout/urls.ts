import { XMLParser } from "fast-xml-parser";

const SKIPPED_EXTENSIONS = /\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|xml|txt|json|css|js|map|woff2?)$/i;

/**
 * The page path for an href found on `baseUrl`'s site, or undefined when it points elsewhere or at a
 * file. Query strings and hashes are dropped; a trailing slash is removed (except for `/`).
 */
export function normalizePagePath(href: string, baseUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href, baseUrl);
  } catch {
    return undefined;
  }
  if (url.origin !== new URL(baseUrl).origin) return undefined;
  if (!/^https?:$/.test(url.protocol)) return undefined;
  const path = url.pathname.replace(/\/{2,}/g, "/");
  if (SKIPPED_EXTENSIONS.test(path)) return undefined;
  return path.length > 1 ? path.replace(/\/+$/, "") : "/";
}

/** The `<loc>` values of a sitemap (or the child sitemaps of a sitemap index). */
export function parseSitemap(xml: string): { kind: "urlset" | "index"; locs: string[] } {
  const parser = new XMLParser({ ignoreAttributes: true, isArray: (name) => name === "url" || name === "sitemap" });
  const doc = parser.parse(xml) as {
    urlset?: { url?: { loc?: unknown }[] };
    sitemapindex?: { sitemap?: { loc?: unknown }[] };
  };
  const locs = (entries: { loc?: unknown }[] | undefined): string[] =>
    (entries ?? []).map((entry) => (typeof entry.loc === "string" ? entry.loc.trim() : "")).filter(Boolean);
  if (doc.sitemapindex) return { kind: "index", locs: locs(doc.sitemapindex.sitemap) };
  if (doc.urlset) return { kind: "urlset", locs: locs(doc.urlset.url) };
  throw new Error("Not a sitemap: no <urlset> or <sitemapindex>");
}

/**
 * Page paths from a sitemap's locations. A sitemap lists production URLs, so only the path is kept and
 * the page is then audited on the local base URL.
 */
export function sitemapPaths(locs: readonly string[], baseUrl: string): string[] {
  const paths = locs
    .map((loc) => {
      try {
        return normalizePagePath(new URL(loc).pathname, baseUrl);
      } catch {
        return undefined;
      }
    })
    .filter((path): path is string => path !== undefined);
  return [...new Set(paths)];
}

/** Seed pages first, then the rest, without duplicates, capped at `cap`. */
export function mergePageLists(seeds: readonly string[], found: readonly string[], cap: number): string[] {
  return [...new Set([...seeds, ...found])].slice(0, cap);
}
