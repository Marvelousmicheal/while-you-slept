import { describe, expect, it } from "vitest";
import { renderReport } from "../src/agents/reporter/render.js";
import { newLedger } from "../src/ledger/store.js";
import { emptyTargetRecord, upsertIssue } from "../src/ledger/transitions.js";
import { candidate, page } from "./helpers.js";

const START = "2026-12-17T22:00:00.000Z";

function ledger() {
  const l = newLedger("2026-12-17", START);
  l.endedAt = "2026-12-17T23:05:09.000Z";
  l.resumes.push({ at: "2026-12-17T22:30:00.000Z", message: "resumed at issue 1 of 2, step: auditing (site: 1 of 2 pages audited)" });
  l.targets.site = {
    ...emptyTargetRecord("site"),
    stage: "done",
    pages: [page("/", { audited: true, a11yScore: 80, seoScore: 90, screenshot: "screenshots/site/index.png" }), page("/x", { audited: true, error: "HTTP 500" })],
    siteChecks: { robots: { ok: false, problems: ["robots.txt has no Sitemap line"] }, sitemap: { ok: true, problems: [] } },
  };
  upsertIssue(l, candidate({ target: "site", helpUrl: "https://dequeuniversity.com/rules/axe/4.10/image-alt", sourceFile: { path: "src/Logo.tsx", confidence: "high", matchedOn: ["logo"] } }), START);
  upsertIssue(l, candidate({ target: "site", kind: "seo", rule: "seo-h1-missing", impact: "moderate", selector: "body", message: "No | h1", pages: ["/", "/a", "/b", "/c"], key: "seo-h1-missing" }), START);
  return l;
}

describe("renderReport", () => {
  const report = renderReport(ledger(), ["site"], "2026-12-18T06:00:00.000Z");

  it("opens with the greeting and a one-line summary", () => {
    expect(report.split("\n").slice(0, 5)).toEqual([
      "# Morning report: 2026-12-17",
      "",
      "Good morning. Here is what happened while you were asleep.",
      "",
      "**1 page audited on 1 site: 2 issues found (1 accessibility, 1 SEO), 0 pull requests opened, 0 need a human.**",
    ]);
  });

  it("lists timing and resumes", () => {
    expect(report).toContain("- Duration: 1h 05m 09s");
    expect(report).toContain("  - 2026-12-17T22:30:00.000Z: resumed at issue 1 of 2, step: auditing");
  });

  it("has a per-target section with scores, site checks, issues, failures and screenshots", () => {
    expect(report).toContain("Average scores: accessibility 80, SEO 90");
    expect(report).toContain("- robots.txt: robots.txt has no Sitemap line");
    expect(report).toContain("| critical | a11y | [image-alt](https://dequeuniversity.com/rules/axe/4.10/image-alt) | 1 | `/` | `img.logo` | `src/Logo.tsx` (high) |");
    expect(report).toContain("| moderate | seo | seo-h1-missing | 1 | `/`, `/a`, `/b` +1 | No \\| h1 | unknown |");
    expect(report).toContain("- `/x`: HTTP 500");
    expect(report).toContain("- [`/`](screenshots/site/index.png)");
  });

  it("shows empty fix and needs-human sections in phase 1", () => {
    expect(report).toMatch(/## Fixes opened as pull requests\n\nNone yet\.\n\n## Needs a human\n\nNone yet\.\n$/);
  });
});
