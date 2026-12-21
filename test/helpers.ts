import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import rawConfig from "../crew.config.js";
import { parseConfig } from "../src/config/load.js";
import type { TargetConfig } from "../src/config/schema.js";
import type { IssueCandidate, PageRecord } from "../src/ledger/schema.js";
import type { Clock } from "../src/util/time.js";

export function testTarget(overrides: Partial<TargetConfig> = {}): TargetConfig {
  const [base] = parseConfig(rawConfig).targets;
  if (!base) throw new Error("crew.config.ts has no targets");
  return { ...base, name: "site", ...overrides };
}

export class FakeClock implements Clock {
  constructor(private time: number) {}

  now(): number {
    return this.time;
  }

  sleep(ms: number): Promise<void> {
    this.time += ms;
    return Promise.resolve();
  }
}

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
