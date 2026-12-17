import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";
import { IMPACTS, type Impact } from "../../ledger/schema.js";
import { truncate } from "./seo/checks.js";
import type { Finding } from "./types.js";

function toImpact(value: string | null | undefined): Impact {
  return IMPACTS.includes(value as Impact) ? (value as Impact) : "moderate";
}

/** Runs axe-core on a loaded page; each failing element is one finding. */
export async function runAxe(page: Page): Promise<Finding[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map((node) => ({
      rule: violation.id,
      impact: toImpact(node.impact ?? violation.impact),
      message: violation.help,
      selector: node.target.map((part) => (Array.isArray(part) ? part.join(" ") : String(part))).join(" "),
      snippet: truncate(node.html),
      helpUrl: violation.helpUrl,
    })),
  );
}
