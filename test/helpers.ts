import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IssueCandidate, PageRecord } from "../src/ledger/schema.js";

export function tempDir(prefix = "wys-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function candidate(overrides: Partial<IssueCandidate> = {}): IssueCandidate {
  return {
    target: "site",
    kind: "a11y",
    rule: "image-alt",
    impact: "critical",
    selector: "img.logo",
    snippet: '<img class="logo">',
    message: "Images must have alternative text",
    helpUrl: null,
    pages: ["/"],
    sourceFile: null,
    ...overrides,
  };
}

export function page(path: string, overrides: Partial<PageRecord> = {}): PageRecord {
  return {
    path,
    url: `http://localhost:1${path}`,
    source: "sitemap",
    audited: false,
    title: null,
    screenshot: null,
    a11yScore: null,
    seoScore: null,
    error: null,
    ...overrides,
  };
}
