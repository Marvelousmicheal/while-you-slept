import type { Browser, BrowserContext } from "playwright";
import type { Timeouts } from "../../config/schema.js";
import { settleWithin, withTimeout } from "../../util/timeout.js";
import { normalizePagePath } from "./urls.js";

export type CrawlTimeouts = Pick<Timeouts, "pageLoadMs" | "pageAuditMs" | "browserMs">;

async function readLinks(context: BrowserContext, url: string, timeouts: CrawlTimeouts): Promise<string[]> {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: timeouts.pageLoadMs });
    return await page.$$eval("a[href]", (links) => links.map((a) => a.getAttribute("href") ?? ""));
  } finally {
    await settleWithin(page.close(), timeouts.browserMs);
  }
}

/** Rendered with Playwright so client-side apps show their links. */
export async function crawlSite(
  browser: Browser,
  baseUrl: string,
  seeds: readonly string[],
  cap: number,
  timeouts: CrawlTimeouts,
): Promise<string[]> {
  const known = new Set<string>(seeds.length > 0 ? seeds : ["/"]);
  const queue = [...known];
  const context = await withTimeout(browser.newContext(), timeouts.browserMs, "opening a browser context");
  try {
    while (queue.length > 0 && known.size < cap) {
      const path = queue.shift();
      if (path === undefined) break;
      // A page that fails to load is still audited (and reported) by the Auditor.
      const links = await withTimeout(readLinks(context, new URL(path, baseUrl).href, timeouts), timeouts.pageAuditMs, `crawling ${path}`).catch(() => []);
      for (const href of links) {
        const found = normalizePagePath(href, baseUrl);
        if (found === undefined || known.has(found) || known.size >= cap) continue;
        known.add(found);
        queue.push(found);
      }
    }
  } finally {
    await settleWithin(context.close(), timeouts.browserMs);
  }
  return [...known];
}
