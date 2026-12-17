import type { Browser } from "playwright";
import { normalizePagePath } from "./urls.js";

/**
 * Breadth-first crawl of same-origin links, rendered with Playwright so client-side apps show their
 * links. Stops once `cap` pages are known.
 */
export async function crawlSite(
  browser: Browser,
  baseUrl: string,
  seeds: readonly string[],
  cap: number,
  pageLoadMs: number,
): Promise<string[]> {
  const known = new Set<string>(seeds.length > 0 ? seeds : ["/"]);
  const queue = [...known];
  const context = await browser.newContext();
  try {
    while (queue.length > 0 && known.size < cap) {
      const path = queue.shift();
      if (path === undefined) break;
      const page = await context.newPage();
      try {
        await page.goto(new URL(path, baseUrl).href, { waitUntil: "networkidle", timeout: pageLoadMs });
        const hrefs = await page.$$eval("a[href]", (links) => links.map((a) => a.getAttribute("href") ?? ""));
        for (const href of hrefs) {
          const found = normalizePagePath(href, baseUrl);
          if (found === undefined || known.has(found) || known.size >= cap) continue;
          known.add(found);
          queue.push(found);
        }
      } catch {
        // A page that fails to load is still audited (and reported) by the Auditor.
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
  return [...known];
}
