import { describe, expect, it } from "vitest";
import { renderReport } from "../src/agents/reporter/render.js";
import { newLedger } from "../src/ledger/store.js";
import { alreadyProposedReason, emptyTargetRecord, HELD_REASON, upsertIssue } from "../src/ledger/transitions.js";
import { candidate, page } from "./helpers.js";

const START = "2026-12-17T22:00:00.000Z";
const LOGO = { path: "src/Logo.tsx", confidence: "high" as const, matchedOn: ["logo"] };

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
  upsertIssue(l, candidate({ target: "site", helpUrl: "https://dequeuniversity.com/rules/axe/4.10/image-alt", sourceFile: LOGO }), START);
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
      "**1 page audited on 1 site: 2 problems on 2 elements found (1 accessibility, 1 SEO), 0 pull requests opened, 0 fixes passed checks with the PR held, 0 need a human, 2 still open.**",
    ]);
  });

  it("names the last usage limit and its reset", () => {
    const l = ledger();
    l.usageLimit = { hitAt: START, resetsAt: "2026-12-18T02:00:00.000Z", waitingUntil: null };
    expect(renderReport(l, ["site"], START)).toContain(`- Last usage limit: hit at ${START}, resets at 2026-12-18T02:00:00.000Z`);
    expect(report).not.toContain("usage limit");
  });

  it("says how long the crew kept watch and what it found", () => {
    const l = ledger();
    l.watch = {
      since: "2026-12-17T22:40:00.000Z", until: "2026-12-17T23:05:00.000Z", endedAt: "2026-12-17T23:05:00.000Z",
      nextPrCheckAt: START, nextMainCheckAt: START, prChecks: 10, mainChecks: 1, findings: [],
    };
    const kept = "- Kept watch: from 2026-12-17T22:40:00.000Z to 2026-12-17T23:05:00.000Z, 10 pull request checks and 1 main branch check";
    expect(renderReport(l, ["site"], START)).toContain(`${kept}; nothing new found\n`);
    l.watch.findings.push("main moved on site");
    upsertIssue(l, candidate({ rule: "label", selector: "input" }), "2026-12-17T22:50:00.000Z");
    expect(renderReport(l, ["site"], START)).toContain(`${kept}; found: main moved on site; 1 new problem\n`);
    expect(report).not.toContain("Kept watch");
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

  it("lists fixes with PR links, Sonar results and screenshots, and the needs-a-human reasons", () => {
    const l = ledger();
    const [fixed, stuck] = l.issues;
    if (!fixed || !stuck) throw new Error("no issues");
    Object.assign(fixed, {
      state: "pr_opened", branch: "night-shift/site/logo-abc123", prUrl: "https://github.com/me/site/pull/4", attempts: 1,
      sonar: { status: "passed", detail: "quality gate passed", at: START },
    });
    Object.assign(stuck, { state: "needs_human", reason: "Gatekeeper: tests failed" });
    const text = renderReport(l, ["site"], "2026-12-18T06:00:00.000Z");
    expect(text).toContain("1 pull request opened, 0 fixes passed checks with the PR held, 1 need a human, 0 still open.");
    expect(text).toContain(
      "| site | image-alt | `src/Logo.tsx` | [#4](https://github.com/me/site/pull/4) | passed: quality gate passed | 1 | [before](screenshots/site/index.png) / [after](screenshots/site/after/logo-abc123/index.png) |",
    );
    expect(text).toContain("- seo-h1-missing on site: Gatekeeper: tests failed");
  });

  it("counts problems, not elements, in the headline, the target's heading and the needs-a-human list", () => {
    const l = newLedger("2026-12-20", START);
    l.targets.site = emptyTargetRecord("site");
    for (let i = 0; i < 1200; i += 1) upsertIssue(l, candidate({ rule: "color-contrast", selector: `#c${i}` }), START);
    upsertIssue(l, candidate({ rule: "label", selector: "input", sourceFile: LOGO }), START);
    for (const issue of l.issues.slice(0, 1200)) Object.assign(issue, { state: "needs_human", reason: "tests failed" });
    const text = renderReport(l, ["site"], START);
    expect(text).toContain("2 problems on 1,201 elements found (1,201 accessibility, 0 SEO)");
    expect(text).toContain("1 need a human, 1 still open.");
    expect(text).toContain("### Found 2 problems on 1,201 elements");
    expect(text.match(/^- color-contrast on site.*$/gm)).toEqual(["- color-contrast on site (1,200 elements): tests failed"]);
  });

  it("shows whether an SEO issue came from the raw or the rendered page", () => {
    const l = ledger();
    upsertIssue(l, candidate({ kind: "seo", rule: "seo-canonical-missing", impact: "moderate", selector: "head", message: "No canonical", key: "seo-canonical-missing", seoSource: "rendered" }), START);
    upsertIssue(l, candidate({ kind: "seo", rule: "seo-og-image-missing", impact: "minor", selector: "head", message: "No og:image", key: "seo-og-image-missing", seoSource: "raw" }), START);
    const text = renderReport(l, ["site"], "2026-12-18T06:00:00.000Z");
    expect(text).toContain("| moderate | seo (rendered page) | seo-canonical-missing |");
    expect(text).toContain("| minor | seo (raw HTML) | seo-og-image-missing |");
  });

  it("lists a group held by --no-pr as passed checks, PR held, and not as still open", () => {
    const l = ledger();
    for (const issue of l.issues) Object.assign(issue, { state: "verifying", branch: "night-shift/site/logo-abc123", attempts: 1, reason: HELD_REASON, sourceFile: LOGO });
    const text = renderReport(l, ["site"], "2026-12-18T06:00:00.000Z");
    expect(text).toContain("0 pull requests opened, 1 fix passed checks with the PR held, 0 need a human, 0 still open.");
    expect(text).toContain("## Passed checks, PR held");
    expect(text).toContain("| site | image-alt, seo-h1-missing | `src/Logo.tsx` | `night-shift/site/logo-abc123` | 1 |");
  });

  it("counts all three sites in the summary, gives each its own section and lists the rounds", () => {
    const l = newLedger("2026-12-20", START);
    for (const name of ["confs.tech", "thesvg", "kana-dojo"]) {
      l.targets[name] = { ...emptyTargetRecord(name), stage: "audited", pages: [page("/", { audited: true, a11yScore: 90, seoScore: 90 })] };
      upsertIssue(l, candidate({ target: name }), START);
    }
    l.schedule = { round: 2, current: null, finished: ["confs.tech"], turns: { "confs.tech": 2, thesvg: 2, "kana-dojo": 1 } };
    const text = renderReport(l, ["confs.tech", "thesvg", "kana-dojo"], "2026-12-20T06:00:00.000Z");
    expect(text).toContain("**3 pages audited on 3 sites: 3 problems on 3 elements found");
    expect(text.match(/^## (confs\.tech|thesvg|kana-dojo)$/gm)).toEqual(["## confs.tech", "## thesvg", "## kana-dojo"]);
    expect(text).toContain("- Rounds of turns between sites: 2 (confs.tech: 2 turns, thesvg: 2 turns, kana-dojo: 1 turn)");
  });

  it("counts a PR an earlier run opened as a PR, notes it as already open and not as still open", () => {
    const l = ledger();
    const url = "https://github.com/me/site/pull/1";
    for (const issue of l.issues) Object.assign(issue, { state: "pr_opened", prUrl: url, branch: "night-shift/site/logo-abc123", reason: alreadyProposedReason(url) });
    const text = renderReport(l, ["site"], "2026-12-18T06:00:00.000Z");
    expect(text).toContain("1 pull request opened");
    expect(text).toContain("0 still open");
    expect(text).toContain(`[#1](${url}) (already open)`);
  });

  it("shows empty fix and needs-human sections in phase 1", () => {
    expect(report).toMatch(/## Fixes opened as pull requests\n\nNone yet\.\n\n## Needs a human\n\nNone yet\.\n$/);
  });
});
